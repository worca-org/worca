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

const ORIGIN_NAMES = { _internal: 'scheduled', _workspaceScan: 'scan' };
export function originFrom(caller, given) {
  const origin = {};
  for (const [name, value] of Object.entries(given)) {
    if (name.startsWith('_') && name !== '_dropOnceCopied') origin[ORIGIN_NAMES[name] ?? name.slice(1)] = value;
  }
  return { ...origin, caller };
}

export function createRunStart(ctx, deps) {
const targets = createRunTargets(ctx);

async function startRun(body, origin) {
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
    // Why: Not earlier: until the run is registered, a second defragment of this scope would start beside it.
    start?.releaseScope?.();
    if (!started && start?.continued) releaseRound(start.continued.pipelineId, start.continued.round);
  }
}

async function readStart(body, origin) {
  const internal = objectOr(origin.scheduled);
  const scanTarget = objectOr(origin.scan);
  const workflowTest = workflowTestOf({ _workflowTest: origin.workflowTest }), tryRefusal = tryStartRefusal(workflowTest, body);
  if (tryRefusal) return bad(tryRefusal);
  const stored = internal && body.internal && typeof body.internal === 'object' ? body.internal : {};
  const { startedBy, startedBySource } = callerStartOrigin(origin, { internal, stored });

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
  if (hasProjectDir && isNoProjectWorkDir(body.projectDir)) return bad(NO_PROJECT_ERRORS.register);
  if (noProject && (body.scheduledFor != null || body.repeat != null || body.after != null
    || (body.sourceFromPrevious != null && body.sourceFromPrevious !== false))) {
    return bad(NO_PROJECT_ERRORS.schedule);
  }

  const presetOwner = internal ? (typeof stored.presetOwner === 'string' && stored.presetOwner ? stored.presetOwner : null) : sharedNameOf(origin.caller);
  let presetRow = null;
  if (body.presetId !== undefined) {
    presetRow = readPreset(body.presetId, { owner: presetOwner });
    if (!presetRow) return answer(404, { error: `preset ${JSON.stringify(String(body.presetId).slice(0, 40))} not found` });
    const pinned = presetRow.scope;
    const bodyDir = body.workspaceId ? null : normalizeProjectPath(body.projectDir);
    if (pinned.kind === 'project' && (!bodyDir || projectKey(bodyDir) !== pinned.ref)) {
      return bad(`preset "${presetRow.name}" is pinned to project ${pinned.ref}`);
    }
    if (pinned.kind === 'workspace' && body.workspaceId !== pinned.ref) return bad(`preset "${presetRow.name}" is pinned to workspace ${pinned.ref}`);
    const shaped = body.overlay === undefined || body.overlay === null ? { overlay: null } : parseRunOverlay(body.overlay);
    if (shaped.error) return bad(shaped.error);
    const setup = { ...setupFromBody(body, { scope: 'project' }), overlay: shaped.overlay || undefined };
    const target = body.workspaceId ? { workspaceId: body.workspaceId } : { projectDir: body.projectDir };
    const broken = await presetRefusals(setup, await ctx.presetCheckCtx(pinned, target, setup, { probeEngine: false }));
    if (broken.length) {
      return answer(409, { error: `Preset "${presetRow.name}" cannot start: ${broken.map((b) => b.message).join('; ')}`, code: 'preset-broken', broken });
    }
  }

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
    if (['run-sequence', 'sequence-stop'].includes(found.block.card?.type)) return bad(`card is a ${found.block.card.type} card`);
    const ownScheduledCard = !!internal && cardOwnedByTicket(found.block, internal.ticket);
    if (found.block.state !== 'proposed' && !ownScheduledCard) {
      return answer(409, { error: cardStateRefusal(found.block) });
    }
    if (!ownScheduledCard && closedProposal(found.block.card)) return answer(409, { error: 'card is from an earlier version of Worca' });
    askLink = { threadId: body.askThreadId, cardId: body.askCardId };
    const cardExecEnv = found.block.card && found.block.card.execEnv;
    if (!Object.hasOwn(body, 'execEnv') && typeof cardExecEnv === 'string' && cardExecEnv) body.execEnv = cardExecEnv;
  }

  if (body.sameAsSource !== undefined && body.sameAsSource !== null && typeof body.sameAsSource !== 'boolean') {
    return bad('sameAsSource must be true or false');
  }
  for (const k of ['featureBranchSuggested', 'featureBranchFallback']) {
    if (body[k] !== undefined && body[k] !== null && typeof body[k] !== 'boolean') return bad(`${k} must be true or false`);
  }
  if (flagEnabled('smartRunNaming') && body.featureBranchFallback === true) delete body.featureBranch;
  const sameNameAs = (sources) => {
    if (noProject || body.sameAsSource === true || typeof body.featureBranch !== 'string' || !body.featureBranch.trim()) return null;
    const twin = sources.find((s) => typeof s === 'string' && s.trim() === body.featureBranch.trim());
    return twin ? `the new branch and the source branch are both "${twin.trim()}": to commit onto it, set sameAsSource (Run on the source branch); otherwise name another branch` : null;
  };
  const sameName = sameNameAs([body.sourceBranch]);
  if (sameName) return bad(sameName);
  let sched = null;
  if (!internal && (body.scheduledFor != null || body.repeat != null || body.after != null || (body.sourceFromPrevious != null && body.sourceFromPrevious !== false))) {
    const parsed = ctx.parseScheduleRequest(body);
    if (!parsed.ok) return bad(parsed.error);
    sched = parsed;
  }

  const given = { sourceBranch: body.sourceBranch, sourceBranchByKey: body.sourceBranchByKey };
  // Why: Not for a fired ticket: a branch setting changed since would refuse a run already accepted.
  const refused = askLink && !internal && !sched?.sourceFromPrevious && !body.sourceFromPrevious
    ? await chatCardBranchGate(body, { workspace: !!hasWorkspace, resolveRef: fixedBranchRef }) : null;
  if (refused) return answer(400, refused);
  const givenByKey = given.sourceBranchByKey && typeof given.sourceBranchByKey === 'object' ? given.sourceBranchByKey : {};
  const filled = sameNameAs([body.sourceBranch === given.sourceBranch ? null : body.sourceBranch,
    ...Object.entries(body.sourceBranchByKey && typeof body.sourceBranchByKey === 'object' ? body.sourceBranchByKey : {}).filter(([k, v]) => givenByKey[k] !== v).map(([, v]) => v)]);
  if (filled) return bad(filled);

  const sourceCheck = normalizeRunSource(body.source, { automation: !!origin.automation });
  if (sourceCheck && !sourceCheck.ok) return bad(sourceCheck.error);
  const source = sourceCheck ? sourceCheck.source : null;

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

  const attach = await resolveRunAttachments(body, { noProject, hasWorkspace, source },
    { flagEnabled, resolveProjectDir: normalizeProjectPath, projectKey, runSummary: deps.requirementsRunSummary, httpStatus: REQUIREMENTS_STATUS });
  if (attach.refusal) return answer(attach.refusal.status, attach.refusal.body);
  const attachedRequirements = attach.attached;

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

  const effectiveSource = source
    || (promptMarkdown && !prompt ? { type: 'markdown', promptText: promptMarkdown } : null);

  const mock = !!body.mock || ctx.serverMockMode();

  const workflowId = (typeof body.workflowId === 'string' && body.workflowId.trim()) || DEFAULT_WORKFLOW_ID;
  let workflowRow;
  try {
    workflowRow = await assertRunnableWorkflow(workflowId, workflowTest ? { use: workflowTest.use } : {});
  } catch (err) {
    return bad(errText(err));
  }

  if (capabilitiesOf(workflowId).needsWorkspace && !scanTarget) {
    return bad('the workspace scan starts from the Workspaces view');
  }
  if (!internal && body.mock !== true && !mockEnabled({}) && typeof body.model === 'string' && body.model.trim()
    && workflowNeedsModel(workflowRow)) {
    const refusal = await deps.brokerRefusalFor(() => sharedNameOf(origin.caller), [body.model.trim()]);
    if (refusal) return answer(409, { error: refusal, code: 'credential-missing' });
  }
  if (body.memoryScope != null && typeof body.memoryScope !== 'string') return bad('memoryScope must be "global" or "project"');
  const memoryScope = typeof body.memoryScope === 'string' && body.memoryScope.trim() ? body.memoryScope.trim() : null;
  const scopeReason = validateMemoryScope({ workflowId, memoryScope, isWorkspace: !!hasWorkspace });
  if (scopeReason) return bad(scopeReason);
  if (noProject && memoryScope === 'project') return bad(NO_PROJECT_ERRORS.memory);
  if (body.noMemory != null && typeof body.noMemory !== 'boolean') return bad('noMemory must be true or false');
  const noMemory = body.noMemory === true;
  if (noMemory && memoryScope) return bad('noMemory cannot be set on a Memory defragment run');
  const prBody = checkRunPrBody(body.pr);
  if (!prBody.ok) return bad(prBody.error);
  let startPair = null;
  if (memoryScope) {
    const shape = checkStartPair(body, null);
    if (shape.error) return bad(shape.error);
    startPair = shape.pair;
  }
  const bodyHumanInLoop = typeof body.humanInLoop === 'boolean' ? body.humanInLoop : null;
  if (body.nightMode !== undefined && typeof body.nightMode !== 'boolean') return bad('nightMode must be true or false');
  const nightMode = body.nightMode === true;
  const tagExempt = !!internal?.ticket || !!scanTarget || !!origin.resolveOf || !!origin.prWatchRunId || !!origin.workflowTest
    || origin.startedBy === 'pr-watch' || !!origin.automation || capabilitiesOf(body.workflowId).takesMemoryScope
    || origin.cardStart === true;
  if (body.tags !== undefined) {
    const t = normaliseTags(body.tags, tagExempt ? {} : { strict: true, keep: storedDefaultTags(body.projectDir) });
    if (t.errors.length) return bad(`tags: ${t.errors[0]}`);
    body.tags = t.tags;
  }
  let labels = [];
  if (body.labels !== undefined) {
    const n = normaliseLabels(tagExempt && Array.isArray(body.labels) ? body.labels.filter((l) => !normaliseLabels([l]).errors.length) : body.labels);
    if (n.errors.length) return bad(`labels: ${n.errors[0]}`);
    labels = n.labels;
    body.labels = labels;
  }

  if (body.guardrailsId != null && typeof body.guardrailsId !== 'string') {
    return bad('guardrailsId must be a string');
  }
  const { guardrailsId, guardrailsNote } = cardGuardrails({ askLink, cardStart: origin.cardStart === true, guardrailsId: body.guardrailsId, fallback: defaultGuardrailSetId });
  if (!(await checkGuardrailSet(guardrailsId)).ok) {
    return bad(`unknown guardrailsId "${guardrailsId}"`);
  }
  const optOut = ctx.parseMcpOptOut(body.mcpOptOut);
  if (optOut.error) return bad(optOut.error);

  const engineShape = runEngineOpts(body, hasWorkspace ? { workspace: true } : { projectDir: normalizeProjectPath(body.projectDir) });
  if (engineShape.error) return bad(engineShape.error);
  const runEngine = engineShape.opts;
  const cardRefusal = cardEngineRefusal(guardrailsNote, runEngine); if (cardRefusal) return answer(409, cardRefusal);
  if (!internal && !scanTarget && body.mock !== true && !mockEnabled({}) && (runEngine.engine || 'claude') === 'claude'
    && workflowNeedsModel(workflowRow)
    && await claudeRunSignedOut(hasWorkspace ? '' : (normalizeProjectPath(body.projectDir) || ''))) {
    return answer(409, { code: CLAUDE_SIGNED_OUT_CODE, error: CLAUDE_SIGNED_OUT_MESSAGE });
  }
  const execProjectDir = hasWorkspace || noProject ? null : normalizeProjectPath(body.projectDir);
  const execWorkMode = noProject ? 'none'
    : execProjectDir ? workModeForStart({ projectDir: execProjectDir }, { getProjectByPath, gitAvailable: (await gitState()).available }) : 'git';
  const execEnvShape = runExecEnvOpts(body, hasWorkspace ? { workspace: true } : { projectDir: execProjectDir, workMode: execWorkMode }, runEngine.engine || 'claude');
  if (execEnvShape.error) return bad(execEnvShape.error);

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

  const { budget, blocked } = checkBudget({ scheduling: !!sched });
  if (blocked) return answer(403, { error: 'total cost limit reached', budget });

  const runId = internal ? internal.ticket.id : (origin.runId || randomUUID());
  const planStart = await planAtStart(body, { internal, stored, sched, runId, workflow: workflowRow, target: { noProject, projectDir: execProjectDir, workspaceId: hasWorkspace ? body.workspaceId.trim() : null, projectKey: body.plan != null && execProjectDir ? (execWorkMode !== 'git' && getProjectByPath(execProjectDir)?.key) || projectKey(execProjectDir) : null } }); if (planStart.refusal) return bad(planStart.refusal);
  const title = (typeof body.title === 'string' && body.title.trim()) || planStart.plan?.title || fallbackRunTitle(effectivePrompt, source);

  const handed = Array.isArray(origin.extrasPaths) ? origin.extrasPaths.filter((x) => typeof x === 'string' && fs.existsSync(x)) : null;
  const extras = [...(internal
    ? (Array.isArray(stored.extrasPaths) ? stored.extrasPaths.filter((x) => typeof x === 'string' && fs.existsSync(x)) : [])
    : (sched ? [] : handed || await ctx.writeExtras(runId, body.extras, null, (planStart.plan?.extras ?? []).map((x) => path.basename(x))))), ...(planStart.plan?.extras ?? [])];

  const resolveOf = typeof objectOr(origin.resolveOf)?.runId === 'string' ? origin.resolveOf : null;
  const givenRound = typeof objectOr(origin.roundOf)?.pipelineId === 'string' ? origin.roundOf : null;
  const continues = execProjectDir && !givenRound && !resolveOf && !sched && !internal?.ticket?.resumePipelineId && typeof body.rerunOf !== 'string'
    && !origin.automation && !origin.prWatchRunId && startedBy !== 'pr-watch' && !workflowTest && !scanTarget && !memoryScope;
  const continued = continues ? await continuedRound(body, execProjectDir) : null;
  const roundOf = givenRound || continued;
  const reportTo = typeof objectOr(origin.reportTo)?.plugin === 'string' && typeof origin.reportTo.taskId === 'string' ? origin.reportTo : null;
  const sameAsSource = body.sameAsSource === true && !scanTarget && !memoryScope;
  const prExempt = workflowTest ? 'workflow-test' : origin.automation ? 'automation' : origin.prWatchRunId || origin.startedBy === 'pr-watch' ? 'pr-watch' : resolveOf ? 'resolve' : givenRound ? 'round' : scanTarget || memoryScope || capabilitiesOf(workflowId).runsAlone ? 'no-work' : sameAsSource ? 'same-as-source' : null;
  const smartNamingOn = flagEnabled('smartRunNaming');
  const titleLocked = (smartNamingOn && typeof body.title === 'string' && !!body.title.trim()) || !!planStart.plan;
  const branch = {
    source: typeof body.sourceBranch === 'string' && body.sourceBranch.trim()
      ? body.sourceBranch.trim() : null,
    feature: !sameAsSource && typeof body.featureBranch === 'string' && body.featureBranch.trim()
      ? body.featureBranch.trim() : null,
    ...(resolveOf ? { resolves: { runId: resolveOf.runId, member: resolveOf.member || null } } : {}),
    ...(roundOf ? { roundOf } : {}), ...(typeof origin.mergeIn?.ref === 'string' ? { mergeIn: { ref: origin.mergeIn.ref } } : {}),
    ...(sameAsSource ? { sameAsSource: true } : {}),
    ...(smartNamingOn && !sameAsSource && body.featureBranchSuggested === true ? { suggested: true } : {}),
    ...(smartNamingOn && !sameAsSource && body.featureBranchFallback === true ? { legacy: true } : {}),
  };
  const syncBody = {
    before: typeof body.syncBeforeStart === 'boolean' ? body.syncBeforeStart : null,
    policy: body.syncPolicy === 'origin' || body.syncPolicy === 'last-fetch' ? body.syncPolicy : null,
    onDiverged: body.syncOnDiverged === 'origin' || body.syncOnDiverged === 'fail' ? body.syncOnDiverged : null,
  };
  // Why: Sync fast-forwards a person's own branch, and a scan or a defragment must not touch it.
  const syncAllowed = !scanTarget && !memoryScope && !workflowTest;

  return {
    body, origin, internal, stored, scanTarget, workflowTest, noProject, hasWorkspace, startedBy, startedBySource, presetRow,
    presetOwner, askLink, sched, budget, runId, planStart, title, extras, effectivePrompt, effectiveSource, attachedRequirements, mock,
    workflowId, guardrailsId, guardrailsNote, runEngine, execEnv: execEnvShape.opts, runOverlay, mcpOptOutList: optOut.list, memoryScope,
    noMemory, startPair, bodyHumanInLoop, nightMode, tagExempt, labels, reportTo, branch, titleLocked, prBody, prExempt, syncBody,
    syncAllowed, continued,
  };
}

async function goLive(start, { orch, entry }) {
  const { internal, scanTarget, workflowTest, noProject, presetRow, askLink, runId, planStart, runEngine } = start;
  const refused = await earlyStartRefusal(orch, runEngine, presetRow);
  if (refused) return answer(409, refused);
  const staged = planStart.plan ? await planStart.plan.stage() : {}; if (staged.refusal) return bad(staged.refusal);

  if (internal) {
    entry.ticketId = internal.ticket.id;
    entry.scheduleId = internal.ticket.scheduleId || null;
    entry.scheduledFor = internal.ticket.runAt;
  }
  if (workflowTest) entry.isTest = true;
  ctx.runs.set(runId, entry);
  ctx.wireRun(entry);
  try { holdTryOrch(workflowTest, orch, runId); } catch (err) { ctx.runs.delete(runId); void planStart.plan?.drop(); ctx.syncKeepAwake(); throw err; }
  if (askLink) {
    // Why: Await nothing from this check to the flip: a second Start would launch a second run for the card.
    const still = askFindCard(askLink.threadId, askLink.cardId);
    const stillOwn = !!internal && !!still && cardOwnedByTicket(still.block, internal.ticket);
    if (!still || (still.block.state !== 'proposed' && !stillOwn)) {
      ctx.runs.delete(runId); void planStart.plan?.drop();
      ctx.syncKeepAwake();
      const lost = still && still.block.state === 'scheduled' ? cardStateRefusal(still.block) : `card is no longer proposed (${still ? still.block.state : 'gone'})`;
      return answer(409, { error: lost });
    }
    const series = !!internal && cardFollowsSeries(still.block, internal.ticket);
    try {
      askLinkRun(askLink.threadId, { runId, cardId: askLink.cardId, status: entry.status, origin: 'card' });
      if (!series) ctx.flipCard(askLink.threadId, askLink.cardId, { state: 'started', runId, starting: null, held: null });
      // Why: Its own catch: a throw here would skip attachAskFollower, and the chat never hears the run end.
      try {
        const pendingComments = peekPendingCardComments(askLink.cardId);
        if (pendingComments.length) {
          askUpdateRunLink(askLink.threadId, runId, { commentIds: pendingComments });
          // Why: Cleared last: the update above can throw, and ids cleared before it are lost.
          clearPendingCardComments(askLink.cardId);
        }
      } catch (e) { console.error('[diff-comments] pending-card handoff failed:', e && e.message ? e.message : e); }
      ctx.attachAskFollower(orch, { threadId: askLink.threadId, runId, cardId: askLink.cardId });
    } catch (err) {
      console.error(`[worca-ui] ask run link failed: ${err && err.message ? err.message : err}`);
    }
  }
  if (!entry.isTest) ctx.announceRun(entry);

  launchEntry(entry, () => orch.run());
  if (planStart.plan && !internal) dropStagedOnceCopied(runId, planStart.plan.drop);

  return answer(200, scanTarget
    ? { runId, workspaceId: entry.workspaceId, title: entry.title, projectDir: entry.projectDir, projectNames: entry.projectNames }
    : noProject ? { runId, pipelineId: entry.pipelineId } : { runId });
}

function launchEntry(entry, start, { onClaimLost = null } = {}) {
  let claimLost = false;
  entry.launch = Promise.resolve()
    .then(start)
    .catch((err) => {
      if (onClaimLost && err?.code === 'RESUME_CLAIM_LOST') { claimLost = true; return; }
      const event = { runId: entry.id, type: 'error', message: errText(err) };
      entry.status = 'error';
      entry.events.push(event);
      ctx.broadcastFor(entry, event);
      ctx.resolvePending(entry, { reason: 'error' });
      ctx.syncKeepAwake();
    })
    .finally(() => {
      entry.settled = true;
      if (claimLost) { onClaimLost(); return; }
      ctx.broadcast({ type: 'pipelines-changed', action: 'updated', settledRunId: entry.id });
      ctx.afterRunSettled(entry.orch);
    });
}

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

async function invokeStartRun(body, internal, { startedBy = null, startedBySource = null, runId = null, prWatchRunId = null, roundOf = null, extrasFiles = null, reportTo = null, automation = false, mergeIn = null, workflowTest = null, viewer = null } = {}) {
  const files = Array.isArray(extrasFiles) && extrasFiles.length ? extrasFiles : null;
  // Why: The run must get this id: under another one its staged files are deleted before it copies them.
  const id = files ? (runId || randomUUID()) : runId;
  const caller = resolveIdentity(viewer ? ctx.chatActorReq(viewer) : { headers: {} });
  const run = async (extrasPaths, staged = null) => {
    const out = await startRun(body, { caller, scheduled: internal, startedBy, startedBySource, runId: id, prWatchRunId, roundOf, extrasPaths, reportTo, automation, mergeIn, workflowTest });
    if (staged && out.status >= 200 && out.status <= 299) dropStagedOnceCopied(id, staged.drop);
    return out;
  };
  return files ? withStagedRunFiles(id, files, run) : run(null);
}

async function startRunAs(req, body, extra = {}) {
  const out = await startRun(body, originFrom(resolveIdentity(req), extra));
  const drop = extra._dropOnceCopied;
  if (typeof drop === 'function') { if (out.status === 200 && out.body?.runId) dropStagedOnceCopied(out.body.runId, drop); else void drop(); }
  return out;
}

return { startRun, launchEntry, invokeStartRun, startRunAs };
}
