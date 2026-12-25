// ui/server/run-start.mjs — starting a run: `startRun(body, origin)` checks a run request and starts or schedules it, for
// POST /api/run and for every start the server makes itself. It answers { status, body } and knows no request.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ASK_ID_RE, findCard as askFindCard, getThread as askGetThread, linkRun as askLinkRun, updateRunLink as askUpdateRunLink,
} from '../../src/core/ask/store.mjs';
import { cardEngineRefusal, cardGuardrails } from '../../src/core/ask/proposal.mjs';
import { cardFollowsSeries, cardOwnedByTicket, cardStateRefusal } from '../../src/core/ask/schedule-card.mjs';
import { chatCardBranchGate, fixedBranchRef } from '../../src/core/chat-source-branch-gate.mjs';
import { claudeRunSignedOut } from '../../src/core/claude-auth.mjs';
import { mockEnabled } from '../../src/core/claude-runner.mjs';
import { workflowNeedsModel } from '../../src/core/broker-routing.mjs';
import { listModels } from '../../src/core/config.mjs';
import { clearPendingCardComments, peekPendingCardComments } from '../../src/core/diff-comments.mjs';
import { flagEnabled } from '../../src/core/flags.mjs';
import { gitState } from '../../src/core/git-available.mjs';
import { DEFAULT_WORKFLOW_ID, capabilitiesOf } from '../../src/core/graph/builtin-workflows.mjs';
import { defaultGuardrailSetId } from '../../src/core/guardrail-store.mjs';
import { callerStartOrigin, resolveIdentity, sharedNameOf } from '../../src/core/identity.mjs';
import { checkStartPair } from '../../src/core/memory-defrag-model.mjs';
import { validateMemoryScope } from '../../src/core/memory-sync.mjs';
import { listProfileIds } from '../../src/core/plugin-config.mjs';
import { checkRunPrBody } from '../../src/core/pr-auto.mjs';
import { CLAUDE_SIGNED_OUT_CODE, CLAUDE_SIGNED_OUT_MESSAGE } from '../../src/core/preflight.mjs';
import { workModeForStart } from '../../src/core/project-kind.mjs';
import { getProjectByPath, normalizeProjectPath } from '../../src/core/projects.mjs';
import { composeAttachedPrompt, resolveRunAttachments } from '../../src/core/requirements/attach.mjs';
import { withStagedRunFiles } from '../../src/core/requirements/attachment-job.mjs';
import { STATUS as REQUIREMENTS_STATUS } from '../../src/core/requirements/routes.mjs';
import { checkRunOverlay, overlayWorkflowRefusal, parseRunOverlay } from '../../src/core/run-overlay.mjs';
import { planAtStart } from '../../src/core/run-plan-start.mjs';
import { presetRefusals } from '../../src/core/run-presets-check.mjs';
import { readPreset } from '../../src/core/run-presets-store.mjs';
import { releaseRound } from '../../src/core/run-rounds.mjs';
import { checkBudget, checkGuardrailSet } from '../../src/core/run-start-checks.mjs';
import { runExecEnvOpts } from '../../src/core/settings-cascade.mjs';
import { isNoProjectWorkDir, projectKey } from '../../src/core/store.mjs';
import { holdTryOrch, tryStartRefusal, workflowTestOf } from '../../src/core/workflow-tests/start.mjs';
import { assertRunnableWorkflow } from '../../src/core/workflows.mjs';
import { errText } from '../../src/shared/error-text.mjs';
import { NO_PROJECT_ERRORS } from '../../src/shared/no-project.mjs';
import { closedProposal } from '../../src/shared/old-shaper-card.mjs';
import { setupFromBody } from '../../src/shared/run-presets.mjs';
import { normaliseLabels } from '../../src/shared/run-labels.mjs';
import { normaliseTags } from '../../src/shared/run-tags.mjs';
import { errorResponse } from '../routes/http.mjs';
import {
  answer, bad, continuedRound, earlyStartRefusal, fallbackRunTitle, normalizeRunSource, runEngineOpts, storedDefaultTags,
} from './run-start-body.mjs';
import { createRunTargets } from './run-start-targets.mjs';

const objectOr = (v) => (v && typeof v === 'object' ? v : null);

/** The names of an in-process start's extras that are not simply the origin's with an underscore. */
const ORIGIN_NAMES = { _internal: 'scheduled', _workspaceScan: 'scan' };
/**
 * The origin of a start made inside the server: the caller, and every `_x` of `given` as the field `x`. `_dropOnceCopied`
 * is no part of it: whoever starts the run acts on it once the start has answered.
 */
export function originFrom(caller, given) {
  const origin = {};
  for (const [name, value] of Object.entries(given)) {
    if (name.startsWith('_') && name !== '_dropOnceCopied') origin[ORIGIN_NAMES[name] ?? name.slice(1)] = value;
  }
  return { ...origin, caller };
}

/**
 * @typedef {object} RunOrigin who a start is made for, and what only the server may say about it. POST /api/run gives
 *   `caller` alone: no field is ever read from a request or its body.
 * @property {{name: string, source: string}} caller   resolveIdentity's answer: whose presets and keys count, and who started it
 * @property {string} [startedBy]         another name for the starter, with `startedBySource` (an automation, a chat person)
 * @property {string} [startedBySource]
 * @property {string} [runId]             the id of the new run, when files were staged for it
 * @property {{ticket: object, runNowBy?: string, runNowBySource?: string}} [scheduled]   the due ticket this start fires
 * @property {object} [scan]              the target of a workspace scan
 * @property {object} [workflowTest]      the test try this run is
 * @property {string} [prWatchRunId]      the run whose pull request Watch PR fixes
 * @property {{runId: string, member?: string}} [resolveOf]   the run whose conflict this one resolves
 * @property {{pipelineId: string}} [roundOf]   the run this one is a round of
 * @property {{ref: string}} [mergeIn]    a branch to merge in first
 * @property {{plugin: string, taskId: string}} [reportTo]   the ticket to report back to
 * @property {string[]} [extrasPaths]     staged files, in place of body.extras
 * @property {boolean} [automation]       a Git event automation started it
 * @property {boolean} [cardStart]        a changes or route card started it: its tags are stored data
 */

/**
 * @param {object} ctx the server context
 * @param {{
 *   requirementsRunSummary: Function,   the state of a feature's run (src/core/requirements/start.mjs)
 *   brokerRefusalFor: (personOf: () => string|null, modelIds: string[]) => Promise<string|null>,   the keys a person lacks
 * }} deps
 */
export function createRunStart(ctx, deps) {
const targets = createRunTargets(ctx);

/**
 * Start a run, or store it as a schedule.
 * body (one project): { projectDir, prompt?, promptMarkdown?, title?, mock? }
 * body (workspace):   { workspaceId, prompt?, ... }, never beside projectDir (§2.6)
 * The checks fill in `body` itself (the branch, the tags, the run place): a schedule stores it.
 * @param {object|undefined} body
 * @param {RunOrigin} origin
 * @returns {Promise<{status: number, body: object}>}
 */
async function startRun(body, origin) {
  // B2: a draining server starts nothing new (the scan arm and the scheduler come through here too).
  if (ctx.DRAIN.on) return answer(503, ctx.DRAIN_REFUSAL);
  let start = null, started = false;
  try {
    start = await readStart(body || {}, origin);
    if (start.status) return start;
    const made = await (start.noProject ? targets.withoutProject : start.hasWorkspace ? targets.inWorkspace : targets.inProject)(start);
    const out = made.orch ? await goLive(start, made) : made;
    started = out.status < 300;
    return out;
  } catch (err) {
    return errorResponse(err);
  } finally {
    start?.releaseScope?.();   // the run is registered by now, or there is none
    // A refused conflict fix gives its round number back, so the next start does not skip it.
    if (!started && start?.continued) releaseRound(start.continued.pipelineId, start.continued.round);
  }
}

/** The checks every start shares, in the order a person meets them: the refusal's answer, or what they read from the request. */
async function readStart(body, origin) {
  // Scheduled runs: `internal` is the due ticket fireTicket() starts through this same gate. Its id IS the runId, and
  // the stored request may hold CLI-only options.
  const internal = objectOr(origin.scheduled);
  // Workspace scan (wf_workspace_scan): the scan starter hands the target in-process — a workspace
  // that may not exist yet ({ id, name, projectPaths, description:'' }, D3).
  const scanTarget = objectOr(origin.scan);
  const workflowTest = workflowTestOf({ _workflowTest: origin.workflowTest }), tryRefusal = tryStartRefusal(workflowTest, body);   // workflow tests (D20–D23, D42)
  if (tryRefusal) return bad(tryRefusal);
  const stored = internal && body.internal && typeof body.internal === 'object' ? body.internal : {};
  // Who started it (identity.mjs): the caller; a scheduled run keeps the identity of whoever scheduled it (stored
  // with the request, never taken from an HTTP body). "Run now" credits whoever clicked it; a timer firing credits the scheduler.
  const { startedBy, startedBySource } = callerStartOrigin(origin, { internal, stored });

  // Mutual exclusion: exactly one of workspaceId / projectDir / noProject (§2.6, P3 CONTRACT §3).
  if (body.noProject !== undefined && body.noProject !== null && typeof body.noProject !== 'boolean') {
    return bad(NO_PROJECT_ERRORS.type);
  }
  const noProject = body.noProject === true;
  const hasWorkspace = typeof body.workspaceId === 'string' && body.workspaceId.trim();
  const hasProjectDir = typeof body.projectDir === 'string' && body.projectDir.trim();
  if (noProject && (hasWorkspace || hasProjectDir)) return bad(NO_PROJECT_ERRORS.target);
  if (hasWorkspace && hasProjectDir) {
    return bad('provide workspaceId OR projectDir, not both');
  }
  if (!noProject && !hasWorkspace && !hasProjectDir) {
    return bad(NO_PROJECT_ERRORS.target);
  }
  // P3-D11: a run's own work folder is never a project (it would run in git mode under the reserved key).
  if (hasProjectDir && isNoProjectWorkDir(body.projectDir)) return bad(NO_PROJECT_ERRORS.register);
  // L7: a run without a project is never scheduled, chained or started from a previous run's branch (yet).
  if (noProject && (body.scheduledFor != null || body.repeat != null || body.after != null
    || (body.sourceFromPrevious != null && body.sourceFromPrevious !== false))) {
    return bad(NO_PROJECT_ERRORS.schedule);
  }

  // Run presets (#712): a start from a preset is checked as a whole first, so the named broken items win over the
  // per-field 400s below. The check runs on the body being started — the person's in-form replacements count.
  // A fired ticket reads its preset as the person who scheduled it (stored at schedule time, never from HTTP).
  const presetOwner = internal ? (typeof stored.presetOwner === 'string' && stored.presetOwner ? stored.presetOwner : null) : sharedNameOf(origin.caller);
  let presetRow = null;
  if (body.presetId !== undefined) {
    presetRow = readPreset(body.presetId, { owner: presetOwner });
    // 404 like the preset routes: a missing and another person's preset answer the same (R-sec-3).
    if (!presetRow) return answer(404, { error: `preset ${JSON.stringify(String(body.presetId).slice(0, 40))} not found` });
    const pinned = presetRow.scope;
    const bodyDir = body.workspaceId ? null : normalizeProjectPath(body.projectDir);
    if (pinned.kind === 'project' && (!bodyDir || projectKey(bodyDir) !== pinned.ref)) {
      return bad(`preset "${presetRow.name}" is pinned to project ${pinned.ref}`);
    }
    if (pinned.kind === 'workspace' && body.workspaceId !== pinned.ref) return bad(`preset "${presetRow.name}" is pinned to workspace ${pinned.ref}`);
    // body.overlay is not parsed until the overlay block below; shape-check it here so a malformed
    // overlay is the usual 400, never a TypeError inside presetRefusals (the catch would send 500).
    const shaped = body.overlay === undefined || body.overlay === null ? { overlay: null } : parseRunOverlay(body.overlay);
    if (shaped.error) return bad(shaped.error);
    const setup = { ...setupFromBody(body, { scope: 'project' }), overlay: shaped.overlay || undefined };   // the body being started, branch names included
    const target = body.workspaceId ? { workspaceId: body.workspaceId } : { projectDir: body.projectDir };
    const broken = await presetRefusals(setup, await ctx.presetCheckCtx(pinned, target, setup, { probeEngine: false }));
    if (broken.length) {
      return answer(409, { error: `Preset "${presetRow.name}" cannot start: ${broken.map((b) => b.message).join('; ')}`, code: 'preset-broken', broken });
    }
  }

  // Ask Worca card link (§8.1): both or neither; the thread must exist and
  // the card must still be `proposed` BEFORE any run state is created.
  const hasAskThread = body.askThreadId !== undefined && body.askThreadId !== null;
  const hasAskCard = body.askCardId !== undefined && body.askCardId !== null;
  let askLink = null;
  if (hasAskThread || hasAskCard) {
    if (!hasAskThread || !hasAskCard) {
      return bad('askThreadId and askCardId must be provided together');
    }
    if (typeof body.askThreadId !== 'string' || !ASK_ID_RE.test(body.askThreadId)
      || typeof body.askCardId !== 'string' || !ASK_ID_RE.test(body.askCardId)) {
      return bad('invalid askThreadId or askCardId');
    }
    if (!askGetThread(body.askThreadId)) return bad('unknown askThreadId');
    const found = askFindCard(body.askThreadId, body.askCardId);
    if (!found) return bad('unknown askCardId');
    if (['run-sequence', 'sequence-stop'].includes(found.block.card?.type)) return bad(`card is a ${found.block.card.type} card`); // its own door (plan 04)
    const ownScheduledCard = !!internal && cardOwnedByTicket(found.block, internal.ticket);
    if (found.block.state !== 'proposed' && !ownScheduledCard) {
      return answer(409, { error: cardStateRefusal(found.block) });
    }
    // An old Shaper proposal (plan 08, D14) is never pressed again. Its own ticket still fires: a nudge card's
    // Schedule… stored the plain request, which is no old Shaper work (C7); a shaped one meets the gate.
    if (!ownScheduledCard && closedProposal(found.block.card)) return answer(409, { error: 'card is from an earlier version of Worca' });
    askLink = { threadId: body.askThreadId, cardId: body.askCardId };
    // The card's Runs in pick (docs/e2b.md): a request with no execEnv key at all comes from a page older than the
    // field, so the run goes where the card said. The card's own "Default" sends '' and keeps the default.
    const cardExecEnv = found.block.card && found.block.card.execEnv;
    if (!Object.hasOwn(body, 'execEnv') && typeof cardExecEnv === 'string' && cardExecEnv) body.execEnv = cardExecEnv;
  }

  // Run on the source branch: an explicit boolean, validated before a schedule stores it.
  if (body.sameAsSource !== undefined && body.sameAsSource !== null && typeof body.sameAsSource !== 'boolean') {
    return bad('sameAsSource must be true or false');
  }
  // Smart run naming markers (flag smartRunNaming): explicit booleans, validated before a schedule stores the body.
  for (const k of ['featureBranchSuggested', 'featureBranchFallback']) {
    if (body[k] !== undefined && body[k] !== null && typeof body[k] !== 'boolean') return bad(`${k} must be true or false`);
  }
  // The form's untouched fallback name: today's name is derived by the harness (with the run id), not sent.
  if (flagEnabled('smartRunNaming') && body.featureBranchFallback === true) delete body.featureBranch;
  // The same name for both, without the flag: refuse now with the way out, instead of accepting the run
  // and failing it at setup ("they must differ") — or, on a repeating schedule, silently running on a
  // date-suffixed copy. Never inferred: chains, schedules and Ask carry the mode as data.
  const sameNameAs = (sources) => {
    if (noProject || body.sameAsSource === true || typeof body.featureBranch !== 'string' || !body.featureBranch.trim()) return null;
    const twin = sources.find((s) => typeof s === 'string' && s.trim() === body.featureBranch.trim());
    return twin ? `the new branch and the source branch are both "${twin.trim()}": to commit onto it, set sameAsSource (Run on the source branch); otherwise name another branch` : null;
  };
  const sameName = sameNameAs([body.sourceBranch]);
  if (sameName) return bad(sameName);
  // Scheduled runs: `scheduledFor` (one-shot) and/or `repeat` (recurring) turn this
  // request into a TICKET instead of a run. Parsed here so a bad time is a clean 400
  // before anything else; everything below still validates the request, so a schedule
  // fails fast now and is validated AGAIN when it starts.
  let sched = null;
  if (!internal && (body.scheduledFor != null || body.repeat != null || body.after != null || (body.sourceFromPrevious != null && body.sourceFromPrevious !== false))) {
    const parsed = ctx.parseScheduleRequest(body);
    if (!parsed.ok) return bad(parsed.error);
    sched = parsed;
  }

  const given = { sourceBranch: body.sourceBranch, sourceBranchByKey: body.sourceBranchByKey };
  // Chat runs: source branch — a chat card's Start/Schedule with no branch is re-checked now (never a fired ticket or a sourceFromPrevious chain), before anything is written.
  const refused = askLink && !internal && !sched?.sourceFromPrevious && !body.sourceFromPrevious   // also fills a Fixed branch into the body
    ? await chatCardBranchGate(body, { workspace: !!hasWorkspace, resolveRef: fixedBranchRef }) : null;
  if (refused) return answer(400, refused);
  // A Fixed branch filled in just now gets the same-name check the named branch got above.
  const givenByKey = given.sourceBranchByKey && typeof given.sourceBranchByKey === 'object' ? given.sourceBranchByKey : {};
  const filled = sameNameAs([body.sourceBranch === given.sourceBranch ? null : body.sourceBranch,
    ...Object.entries(body.sourceBranchByKey && typeof body.sourceBranchByKey === 'object' ? body.sourceBranchByKey : {}).filter(([k, v]) => givenByKey[k] !== v).map(([, v]) => v)]);
  if (filled) return bad(filled);

  // ── Shared resolution (factored BEFORE the target branch, §2.6) ──────────
  // NEW (plugins §7.3): body.source is the task-source descriptor; shape-check
  // only and pass through — the orchestrator resolves it exactly once. Absent
  // -> the legacy branch below runs byte-identical.
  const sourceCheck = normalizeRunSource(body.source, { automation: !!origin.automation });
  if (sourceCheck && !sourceCheck.ok) return bad(sourceCheck.error);
  const source = sourceCheck ? sourceCheck.source : null;

  // A multiProfile source without a profile would run against the (empty)
  // default bucket and die mid-pipeline with a confusing connector error —
  // reject it here, at submit, where the client can still fix it. The same
  // goes for a profile that is no longer IN the roster (deleted in another
  // tab after the client resolved it) and for a profile supplied to a source
  // that does not use them (it would read a phantom bucket instead of the
  // real config). A broken or uninstalled plugin is left for
  // resolveTaskInput to report.
  if (source && source.type === 'plugin') {
    const m = ctx.readInstalledManifest(source.plugin);
    const ts = m && (m.taskSources || []).find((s) => s.id === source.sourceId);
    if (ts && ts.multiProfile) {
      if (!source.profile) {
        return bad(`source.profile is required: task source "${source.sourceId}" has per-profile configuration`);
      }
      if (!listProfileIds(source.plugin).includes(source.profile)) {
        return bad(`plugin "${source.plugin}" has no profile "${source.profile}". It may have been deleted; re-select one`);
      }
    } else if (ts && source.profile) {
      return bad(`task source "${source.sourceId}" does not use profiles, so omit source.profile`);
    }
  }

  // FEAT-21: attached features: only seqs cross the boundary, re-resolved here from the newest start; before the prompt rule.
  const attach = await resolveRunAttachments(body, { noProject, hasWorkspace, source },
    { flagEnabled, resolveProjectDir: normalizeProjectPath, projectKey, runSummary: deps.requirementsRunSummary, httpStatus: REQUIREMENTS_STATUS });
  if (attach.refusal) return answer(attach.refusal.status, attach.refusal.body);
  const attachedRequirements = attach.attached;

  // prompt OR promptMarkdown. promptMarkdown is treated as the prompt text.
  let prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt : undefined;
  let promptMarkdown =
    typeof body.promptMarkdown === 'string' && body.promptMarkdown.trim() ? body.promptMarkdown : undefined;
  if (attachedRequirements.length) {
    if (promptMarkdown) promptMarkdown = composeAttachedPrompt(attach.items, promptMarkdown);
    else if (prompt) prompt = composeAttachedPrompt(attach.items, prompt);
    else promptMarkdown = composeAttachedPrompt(attach.items, '');
  }
  const effectivePrompt = prompt || promptMarkdown;
  if (source && effectivePrompt) return bad('provide source OR prompt/promptMarkdown, not both');
  if (!source && !effectivePrompt && body.plan == null) return bad('prompt or promptMarkdown is required');

  // UI Markdown runs carry provenance (spec §10): absent an explicit
  // body.source, a promptMarkdown-only body maps to the markdown source type.
  // prompt.md bytes and every legacy guard/message stay identical; only the
  // new source_type column differs ('markdown' instead of the default).
  const effectiveSource = source
    || (promptMarkdown && !prompt ? { type: 'markdown', promptText: promptMarkdown } : null);

  const mock = !!body.mock || ctx.serverMockMode();

  // Optional workflowId selects a saved (or built-in default) topology. The
  // orchestrator resolves topology + per-project run-config into an executable
  // plan at run start; here we only normalize + reject an unknown id up front
  // so the client gets a clean 400 instead of a mid-run error event. A `shape` key is not read (plan 08).
  const workflowId = (typeof body.workflowId === 'string' && body.workflowId.trim()) || DEFAULT_WORKFLOW_ID;
  // ONE gate for every run entry point, ONE status: unknown (today's text) and
  // archived (the upgrade explanation the UI shows verbatim) answer 400 through
  // badRequest. A graph row runs on the graph engine — createOrchestratorFor
  // routes it off the row's version.
  let workflowRow;
  try {
    workflowRow = await assertRunnableWorkflow(workflowId, workflowTest ? { use: workflowTest.use } : {});   // D23: check what runs
  } catch (err) {
    return bad(errText(err));
  }

  // The Workspace scan workflow starts only through the scan starter: a hand-built body would run
  // a read-only scan the launch never validated (D2).
  if (capabilitiesOf(workflowId).needsWorkspace && !scanTarget) {
    return bad('the workspace scan starts from the Workspaces view');
  }
  // Credential broker: the run's own model, when the request names one, is checked here
  // (an instant refusal); the harness then checks every node's model before it spawns
  // anything (run-harness.mjs#_brokerPreflight). A workflow with no agent card (script and
  // flow cards only) never spawns a model, so it needs no key.
  if (!internal && body.mock !== true && !mockEnabled({}) && typeof body.model === 'string' && body.model.trim()
    && workflowNeedsModel(workflowRow)) {
    const refusal = await deps.brokerRefusalFor(() => sharedNameOf(origin.caller), [body.model.trim()]);
    if (refusal) return answer(409, { error: refusal, code: 'credential-missing' });
  }
  // Agent memory (§7.3): the defragment run option — ONE gate for every entry point (the CLI
  // and Ask's proposal validator call the same helper). Before the target lookup.
  if (body.memoryScope != null && typeof body.memoryScope !== 'string') return bad('memoryScope must be "global" or "project"');
  const memoryScope = typeof body.memoryScope === 'string' && body.memoryScope.trim() ? body.memoryScope.trim() : null;
  const scopeReason = validateMemoryScope({ workflowId, memoryScope, isWorkspace: !!hasWorkspace });
  if (scopeReason) return bad(scopeReason);
  if (noProject && memoryScope === 'project') return bad(NO_PROJECT_ERRORS.memory);   // U13 + CONTRACT §3: global memory only
  // #943: a run without memory — no notes load, none are written. A defragment run IS memory: never with it.
  if (body.noMemory != null && typeof body.noMemory !== 'boolean') return bad('noMemory must be true or false');
  const noMemory = body.noMemory === true;
  if (noMemory && memoryScope) return bad('noMemory cannot be set on a Memory defragment run');
  const prBody = checkRunPrBody(body.pr);   // before any side effect: a refused pr creates no run and no ticket
  if (!prBody.ok) return bad(prBody.error);
  // Settings › Memory: a defragment run may name its model/effort PAIR at start — tier 1, above
  // the setting (memory-defrag-model.mjs). Defragment runs only: every other workflow picks its
  // models per node, and a body model there stays ignored exactly as before. The shape here; the
  // catalog check needs the target project (below).
  let startPair = null;
  if (memoryScope) {
    const shape = checkStartPair(body, null);
    if (shape.error) return bad(shape.error);
    startPair = shape.pair;
  }
  // Human in the loop (spec D15): the body wins, else the project's stored
  // switch, else on. Resolved per target below (it needs the project dir).
  const bodyHumanInLoop = typeof body.humanInLoop === 'boolean' ? body.humanInLoop : null;
  // Night mode per-run opt-in (src/core/night/*). A scheduled ticket keeps the whole request
  // body, so the flag survives the wait.
  if (body.nightMode !== undefined && typeof body.nightMode !== 'boolean') return bad('nightMode must be true or false');
  const nightMode = body.nightMode === true;
  // Run tags (#718): normalised once, written back so a stored schedule keeps the clean list and
  // its firing re-validates it. Absent = no tags (legacy bodies unchanged). An explicit [] stays []:
  // "no tags", which also opts an `after` run out of inheriting its predecessor's tags.
  // A person's tags must be key:value; the project's stored defaults (the form pre-fills them) may keep a
  // bare key saved before that rule.
  // Enforced tags (D10): fired tickets were checked by fireTicket; system and follow-up starts keep today's behaviour.
  // Their tags are stored data (a ticket's request, a predecessor's or parent's tags, a changes/route card's origin
  // run's tags), so the key:value rule skips them too.
  const tagExempt = !!internal?.ticket || !!scanTarget || !!origin.resolveOf || !!origin.prWatchRunId || !!origin.workflowTest   // review I2: a hidden try carries no run tags
    || origin.startedBy === 'pr-watch' || !!origin.automation || capabilitiesOf(body.workflowId).takesMemoryScope
    || origin.cardStart === true;   // Shaper s5 (D19): a run started from a changes/route card; its tags are the origin's stored tags
  if (body.tags !== undefined) {
    const t = normaliseTags(body.tags, tagExempt ? {} : { strict: true, keep: storedDefaultTags(body.projectDir) });
    if (t.errors.length) return bad(`tags: ${t.errors[0]}`);
    body.tags = t.tags;
  }
  // s2: labels a start carries (inherited by a chained, Shaper, round or Watch PR run). A person's bad label is a 400;
  // stored data (exempt starts) drops a bad entry instead.
  let labels = [];
  if (body.labels !== undefined) {
    const n = normaliseLabels(tagExempt && Array.isArray(body.labels) ? body.labels.filter((l) => !normaliseLabels([l]).errors.length) : body.labels);
    if (n.errors.length) return bad(`labels: ${n.errors[0]}`);
    labels = n.labels;
    body.labels = labels;
  }

  // Optional guardrailsId selects the named guardrail set that IS this run's
  // policy (applied uniformly to every member — guardrails are per-run only).
  // Absent/blank/null normalizes to the install's default set (Normal on a
  // fresh install, Permissive on one from before v81 — defaultGuardrailSetId), except a Chat-card start: Permissive only when picked on the card (D9 / R-sec-2, cardGuardrails).
  // A NON-STRING value is a caller bug and 400s (normalizing it
  // away would silently drop the requested policy). Unknown ids 400 up
  // front, like workflowId.
  if (body.guardrailsId != null && typeof body.guardrailsId !== 'string') {
    return bad('guardrailsId must be a string');
  }
  const { guardrailsId, guardrailsNote } = cardGuardrails({ askLink, cardStart: origin.cardStart === true, guardrailsId: body.guardrailsId, fallback: defaultGuardrailSetId });
  if (!(await checkGuardrailSet(guardrailsId)).ok) {
    return bad(`unknown guardrailsId "${guardrailsId}"`);
  }
  // MCP registry (§6.2, D16): the per-run opt-out. Shape-checked here; entries that are not a
  // membership of the target's sets are dropped per target below — a stored schedule keeps the
  // body as sent, so its firing drops what is unknown by then.
  const optOut = ctx.parseMcpOptOut(body.mcpOptOut);
  if (optOut.error) return bad(optOut.error);

  // Run body's engine/consent fields (harness bridge §10.4). `{}` for a default/Claude body,
  // so both `claude:` blocks below keep exactly today's keys.
  const engineShape = runEngineOpts(body, hasWorkspace ? { workspace: true } : { projectDir: normalizeProjectPath(body.projectDir) });
  if (engineShape.error) return bad(engineShape.error);
  const runEngine = engineShape.opts;
  const cardRefusal = cardEngineRefusal(guardrailsNote, runEngine); if (cardRefusal) return answer(409, cardRefusal);   // a moved card start on an engine Normal cannot hold
  // Signed out with no routed model, a Claude run can only fail on its first call: say so now, not as a paused run.
  if (!internal && !scanTarget && body.mock !== true && !mockEnabled({}) && (runEngine.engine || 'claude') === 'claude'
    && workflowNeedsModel(workflowRow)
    && await claudeRunSignedOut(hasWorkspace ? '' : (normalizeProjectPath(body.projectDir) || ''))) {
    return answer(409, { code: CLAUDE_SIGNED_OUT_CODE, error: CLAUDE_SIGNED_OUT_MESSAGE });
  }
  // Where the run executes (e2b mode): `{}` for a local run, spread at the TOP level of the options.
  // A Folder project or a run without a project cannot take a saved remote default (no git bundle to send in).
  const execProjectDir = hasWorkspace || noProject ? null : normalizeProjectPath(body.projectDir);
  const execWorkMode = noProject ? 'none'
    : execProjectDir ? workModeForStart({ projectDir: execProjectDir }, { getProjectByPath, gitAvailable: (await gitState()).available }) : 'git';
  const execEnvShape = runExecEnvOpts(body, hasWorkspace ? { workspace: true } : { projectDir: execProjectDir, workMode: execWorkMode }, runEngine.engine || 'claude');
  if (execEnvShape.error) return bad(execEnvShape.error);

  // Per-run agent picks (the Ask run card's lane; docs/models.md "Per-agent models for one run"): `overlay.nodes`
  // merges PER NODE over the project's saved agent settings for THIS run only and never writes them. Checked here
  // against the workflow's agent nodes and the catalog the run's engine runs (src/core/run-overlay.mjs — the
  // propose_run validator's checks); a schedule stores the checked overlay and its ticket fires it verbatim.
  let runOverlay = null;
  if (body.overlay !== undefined && body.overlay !== null) {
    const shape = parseRunOverlay(body.overlay);
    if (shape.error) return bad(shape.error);
    runOverlay = shape.overlay;
  }
  if (runOverlay) {
    const refusal = overlayWorkflowRefusal(workflowRow, { scan: !!scanTarget });
    if (refusal) return bad(refusal);
    if (!internal) {
      const checked = checkRunOverlay(runOverlay.nodes, {
        workflow: workflowRow, engine: runEngine.engine || 'claude', wires: runOverlay.wires,
        models: await listModels(hasWorkspace ? '' : (normalizeProjectPath(body.projectDir) || '')),
      });
      if (checked.errors.length) return bad(checked.errors.join('; '));
      runOverlay = {
        ...(Object.keys(checked.nodes).length ? { nodes: checked.nodes } : {}),
        ...(Object.keys(checked.wires).length ? { wires: checked.wires } : {}),
      };
    }
  }

  // Budget gate: no new pipelines while the total window is spent (F6).
  const { budget, blocked } = checkBudget({ scheduling: !!sched });
  if (blocked) return answer(403, { error: 'total cost limit reached', budget });

  const runId = internal ? internal.ticket.id : (origin.runId || randomUUID());
  const planStart = await planAtStart(body, { internal, stored, sched, runId, workflow: workflowRow, target: { noProject, projectDir: execProjectDir, workspaceId: hasWorkspace ? body.workspaceId.trim() : null, projectKey: body.plan != null && execProjectDir ? (execWorkMode !== 'git' && getProjectByPath(execProjectDir)?.key) || projectKey(execProjectDir) : null } }); if (planStart.refusal) return bad(planStart.refusal);   // plan 03 C7: read now, copied by stage() below
  const title = (typeof body.title === 'string' && body.title.trim()) || planStart.plan?.title || fallbackRunTitle(effectivePrompt, source);

  // Materialize any uploaded extra files to a temp dir; the orchestrator's
  // createPipeline copies them into <pipeline>/extras/.
  // A ticket's extras were staged durably when it was scheduled (the OS temp dir
  // does not survive a reboot); a schedule stages them below, once it is validated.
  // A requirements start hands its files' staged copies in-process; they replace body.extras.
  // `sched` would drop them, but never meets them: a requirements start's body carries no schedule fields.
  const handed = Array.isArray(origin.extrasPaths) ? origin.extrasPaths.filter((x) => typeof x === 'string' && fs.existsSync(x)) : null;
  const extras = [...(internal
    ? (Array.isArray(stored.extrasPaths) ? stored.extrasPaths.filter((x) => typeof x === 'string' && fs.existsSync(x)) : [])
    : (sched ? [] : handed || await ctx.writeExtras(runId, body.extras, null, (planStart.plan?.extras ?? []).map((x) => path.basename(x))))), ...(planStart.plan?.extras ?? [])];   // the plan's copy last

  // #620 Resolve in a pipeline: the run it resolves.
  const resolveOf = typeof objectOr(origin.resolveOf)?.runId === 'string' ? origin.resolveOf : null;
  // A round of an earlier run (Ask for changes → Start round n, or a Watch PR fix run).
  const givenRound = typeof objectOr(origin.roundOf)?.pipelineId === 'string' ? origin.roundOf : null;
  // A conflict fix a person or the chat starts on an earlier run's head branch is that run's next round too.
  const continues = execProjectDir && !givenRound && !resolveOf && !sched && !internal?.ticket?.resumePipelineId && typeof body.rerunOf !== 'string'
    && !origin.automation && !origin.prWatchRunId && startedBy !== 'pr-watch' && !workflowTest && !scanTarget && !memoryScope;
  const continued = continues ? await continuedRound(body, execProjectDir) : null;
  const roundOf = givenRound || continued;
  // A requirements start's ticket (Report back).
  const reportTo = typeof objectOr(origin.reportTo)?.plugin === 'string' && typeof origin.reportTo.taskId === 'string' ? origin.reportTo : null;
  // Run on the source branch (explicit flag — never inferred from feature === source): the run
  // auto-names its hidden branch, so a typed feature name is ignored (and never date-suffixed).
  // A Workspace scan or a memory defragment lands no work: the flag does not apply there.
  const sameAsSource = body.sameAsSource === true && !scanTarget && !memoryScope;
  // PR when the run finishes: these runs never open one through the finisher (src/shared/pr-auto.mjs PR_EXEMPT); a test try never does.
  const prExempt = workflowTest ? 'workflow-test' : origin.automation ? 'automation' : origin.prWatchRunId || origin.startedBy === 'pr-watch' ? 'pr-watch' : resolveOf ? 'resolve' : givenRound ? 'round' : scanTarget || memoryScope || capabilitiesOf(workflowId).runsAlone ? 'no-work' : sameAsSource ? 'same-as-source' : null;
  // Smart run naming: a title that was given is kept (typed, or suggested on the form); read at start and at fire time.
  const smartNamingOn = flagEnabled('smartRunNaming');
  const titleLocked = (smartNamingOn && typeof body.title === 'string' && !!body.title.trim()) || !!planStart.plan;   // D9: a plan's title is kept
  const branch = {
    source: typeof body.sourceBranch === 'string' && body.sourceBranch.trim()
      ? body.sourceBranch.trim() : null,
    feature: !sameAsSource && typeof body.featureBranch === 'string' && body.featureBranch.trim()
      ? body.featureBranch.trim() : null,
    ...(resolveOf ? { resolves: { runId: resolveOf.runId, member: resolveOf.member || null } } : {}),
    ...(roundOf ? { roundOf } : {}), ...(typeof origin.mergeIn?.ref === 'string' ? { mergeIn: { ref: origin.mergeIn.ref } } : {}),   // in-process only (Watch PR, resolve), never body.mergeIn
    ...(sameAsSource ? { sameAsSource: true } : {}),
    ...(smartNamingOn && !sameAsSource && body.featureBranchSuggested === true ? { suggested: true } : {}),
    ...(smartNamingOn && !sameAsSource && body.featureBranchFallback === true ? { legacy: true } : {}),
  };
  const syncBody = {
    before: typeof body.syncBeforeStart === 'boolean' ? body.syncBeforeStart : null,         // null = project default
    policy: body.syncPolicy === 'origin' || body.syncPolicy === 'last-fetch' ? body.syncPolicy : null,
    onDiverged: body.syncOnDiverged === 'origin' || body.syncOnDiverged === 'fail' ? body.syncOnDiverged : null,  // schedules
  };
  // Scans are read-only (C10) and memory defrag is a reserved workflow: never sync them.
  const syncAllowed = !scanTarget && !memoryScope && !workflowTest;   // 3a: a try never syncs (Worca's copy has no remote)

  return {
    body, origin, internal, stored, scanTarget, workflowTest, noProject, hasWorkspace, startedBy, startedBySource, presetRow,
    presetOwner, askLink, sched, budget, runId, planStart, title, extras, effectivePrompt, effectiveSource, attachedRequirements, mock,
    workflowId, guardrailsId, guardrailsNote, runEngine, execEnv: execEnvShape.opts, runOverlay, mcpOptOutList: optOut.list, memoryScope,
    noMemory, startPair, bodyHumanInLoop, nightMode, tagExempt, labels, reportTo, branch, titleLocked, prBody, prExempt, syncBody,
    syncAllowed, continued,
  };
}

/** Register a run that is built, tell the chat card and the tabs, and launch it. */
async function goLive(start, { orch, entry }) {
  const { internal, scanTarget, workflowTest, noProject, presetRow, askLink, runId, planStart, runEngine } = start;
  // The engine gate's early refusals answer here, before the run is registered or
  // announced, so New pipeline can show them inline and offer the consent when it
  // lifts them. run() checks them all again, with the node-level ones, which still
  // arrive as the run's error event. Every start, whatever the default harness: a step may be pinned to another one.
  // The e2b preflight (single-project, a remote engine and its sign-in, …) is refused here too, before anything is announced.
  const refused = await earlyStartRefusal(orch, runEngine, presetRow);
  if (refused) return answer(409, refused);
  const staged = planStart.plan ? await planStart.plan.stage() : {}; if (staged.refusal) return bad(staged.refusal);   // D16: copied after the last refusal that awaits; dropped on each 409 below

  if (internal) {
    entry.ticketId = internal.ticket.id;
    entry.scheduleId = internal.ticket.scheduleId || null;
    entry.scheduledFor = internal.ticket.runAt;
  }
  if (workflowTest) entry.isTest = true;   // D21: hidden from every tab, list and chat
  ctx.runs.set(runId, entry);
  ctx.wireRun(entry);
  try { holdTryOrch(workflowTest, orch, runId); } catch (err) { ctx.runs.delete(runId); void planStart.plan?.drop(); ctx.syncKeepAwake(); throw err; }   // correction 7
  if (askLink) {
    // Card-state TOCTOU: awaits (source-ref check, budget) sit between Hunk
    // B's `proposed` check and here — a concurrent Start may have flipped
    // the card already. That is a LOST RACE, not a detail to log: the loser
    // must not launch a second pipeline for the same card (review of PR #376).
    // Withdraw the run entry (nothing has run or been announced yet) and 409.
    const still = askFindCard(askLink.threadId, askLink.cardId);
    const stillOwn = !!internal && !!still && cardOwnedByTicket(still.block, internal.ticket);
    if (!still || (still.block.state !== 'proposed' && !stillOwn)) {
      ctx.runs.delete(runId); void planStart.plan?.drop();
      ctx.syncKeepAwake();
      // Lost to a schedule made in another tab: say the way on, as the gate above does.
      const lost = still && still.block.state === 'scheduled' ? cardStateRefusal(still.block) : `card is no longer proposed (${still ? still.block.state : 'gone'})`;
      return answer(409, { error: lost });
    }
    // A series card (#1567) stays `scheduled` — flipped to `started` it would refuse the next occurrence (schedule-card.mjs).
    const series = !!internal && cardFollowsSeries(still.block, internal.ticket);
    try {
      askLinkRun(askLink.threadId, { runId, cardId: askLink.cardId, status: entry.status, origin: 'card' });
      if (!series) ctx.flipCard(askLink.threadId, askLink.cardId, { state: 'started', runId, starting: null, held: null });   // C4: Worca's start or a click, either clears both
      // The card's pending comment ids move onto the link row, keyed by the minted
      // UUID exactly as pipeline_id is before it exists. Consumed one-shot: a card
      // launches at most once (a series card's FIRST occurrence takes them). Own try/catch — comment bookkeeping must never
      // abort the card flip or the run.
      try {
        // Read, WRITE, then consume — not consume-then-write. A combined take()
        // deletes the rows it returns, so if askUpdateRunLink throws in between (its
        // catch here only logs) the ids are gone and the sent_run_id stamp is lost
        // with no way to recover them. peek/commit keeps the delete on the success
        // path only; a second launch of the same one-off card cannot happen anyway
        // (the card must be in state 'proposed' above).
        const pendingComments = peekPendingCardComments(askLink.cardId);
        if (pendingComments.length) {
          askUpdateRunLink(askLink.threadId, runId, { commentIds: pendingComments });
          clearPendingCardComments(askLink.cardId);
        }
      } catch (e) { console.error('[diff-comments] pending-card handoff failed:', e && e.message ? e.message : e); }
      ctx.attachAskFollower(orch, { threadId: askLink.threadId, runId, cardId: askLink.cardId });
    } catch (err) {
      console.error(`[worca-ui] ask run link failed: ${err && err.message ? err.message : err}`);
    }
  }
  if (!entry.isTest) ctx.announceRun(entry);   // D21: never in a tab's run list

  launchEntry(entry, () => orch.run());
  if (planStart.plan && !internal) dropStagedOnceCopied(runId, planStart.plan.drop);   // after launch: a run ending before its pipeline drops it too

  // A scan's launcher needs the card attribution the wizard cannot compute (the key is a hash).
  return answer(200, scanTarget
    ? { runId, workspaceId: entry.workspaceId, title: entry.title, projectDir: entry.projectDir, projectNames: entry.projectNames }
    : noProject ? { runId, pipelineId: entry.pipelineId } : { runId });
}

/**
 * Run a live entry without waiting for it; all progress is surfaced through events. The promise is kept on the entry: a Stop
 * of the run once it paused waits for its pause to finish unwinding (stopPausedPipelineOnce).
 * @param {object} entry
 * @param {() => Promise<*>} start
 * @param {{onClaimLost?: () => void}} [on] called in place of the usual ending when another resume or a stop took the row first:
 *   this entry never ran, so there is no error to show
 */
function launchEntry(entry, start, { onClaimLost = null } = {}) {
  let claimLost = false;
  entry.launch = Promise.resolve()
    .then(start)
    .catch((err) => {
      if (onClaimLost && err?.code === 'RESUME_CLAIM_LOST') { claimLost = true; return; }
      const event = { runId: entry.id, type: 'error', message: errText(err) };
      entry.status = 'error';
      entry.events.push(event);
      ctx.broadcastFor(entry, event);   // a tab would upsert a phantom run from this runId (app.js handleServerMessage)
      ctx.resolvePending(entry, { reason: 'error' });   // an ended run is asked nothing (#1659)
      ctx.syncKeepAwake();
    })
    .finally(() => {
      entry.settled = true;
      if (claimLost) { onClaimLost(); return; }
      // #620: the harness's post-run base check landed after the run's last frame; History re-reads it.
      ctx.broadcast({ type: 'pipelines-changed', action: 'updated', settledRunId: entry.id });
      ctx.afterRunSettled(entry.orch);
    });
}

/** A requirements start's staged copies go once createPipeline has copied them into <pipeline>/extras: the run
 *  and its agents read only that copy (run-harness _collectExtras; createPipeline is the one reader of opts.extras, and
 *  `orch.pipeline` is set only when it returned), or when the run ends before it got that far. Best effort: `drop`
 *  logs a failure. */
function dropStagedOnceCopied(runId, drop) {
  const entry = ctx.runs.get(runId);
  const orch = entry && entry.orch;
  if (!orch) { void drop(); return; }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (typeof orch.off === 'function') orch.off('state', check); else if (typeof orch.removeListener === 'function') orch.removeListener('state', check);
    void drop();
  };
  const check = () => { if (orch.pipeline && orch.pipeline.dir) finish(); };
  ctx.subscribe(orch, 'state', check);
  if (entry.launch && typeof entry.launch.finally === 'function') entry.launch.finally(finish);
  check();
}

/** Start a run the server makes itself. `extrasFiles` ([{ id?, name, path, sha256? }], a requirements start) are staged into
 *  the run's extras folder first; a refused start removes them again (withStagedRunFiles), a started one once its pipeline
 *  has its own copy. `viewer` is the person Worca starts for. `internal` is the due ticket, or null. */
async function invokeStartRun(body, internal, { startedBy = null, startedBySource = null, runId = null, prWatchRunId = null, roundOf = null, extrasFiles = null, reportTo = null, automation = false, mergeIn = null, workflowTest = null, viewer = null } = {}) {
  const files = Array.isArray(extrasFiles) && extrasFiles.length ? extrasFiles : null;
  const id = files ? (runId || randomUUID()) : runId;   // the extras folder is named by the run id
  const caller = resolveIdentity(viewer ? ctx.chatActorReq(viewer) : { headers: {} });
  const run = async (extrasPaths, staged = null) => {
    const out = await startRun(body, { caller, scheduled: internal, startedBy, startedBySource, runId: id, prWatchRunId, roundOf, extrasPaths, reportTo, automation, mergeIn, workflowTest });
    if (staged && out.status >= 200 && out.status <= 299) dropStagedOnceCopied(id, staged.drop);
    return out;
  };
  return files ? withStagedRunFiles(id, files, run) : run(null);
}

/** Start a run as `req`'s caller, with server-only extras: `extra._x` is the origin's `x`. Not invokeStartRun, whose starts
 *  have no request. `extra._dropOnceCopied` removes copies of an origin run's files (run-inherit.mjs): called once the new run
 *  has its own, or at once when it did not start. */
async function startRunAs(req, body, extra = {}) {
  const out = await startRun(body, originFrom(resolveIdentity(req), extra));
  const drop = extra._dropOnceCopied;
  if (typeof drop === 'function') { if (out.status === 200 && out.body?.runId) dropStagedOnceCopied(out.body.runId, drop); else void drop(); }
  return out;
}

return { startRun, launchEntry, invokeStartRun, startRunAs };
}
