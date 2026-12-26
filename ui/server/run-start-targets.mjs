// ui/server/run-start-targets.mjs — the run a start makes for its target: no project, a workspace or one project. Each target
// checks what only it can check, then either stores the request as a schedule or builds the orchestrator and its live entry.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { newPipelineId } from '../../src/core/runs/run-create.mjs';
import { foreignRunModel, listModels, readRunConfig } from '../../src/core/config.mjs';
import { createOrchestratorFor } from '../../src/core/engine-select.mjs';
import { gitState } from '../../src/core/git-available.mjs';
import { teamRunDiscover } from '../../src/core/git-free/team-repo.mjs';
import { isSafeBranchName, resolveSourceRef } from '../../src/core/git-sync.mjs';
import { checkStartPair } from '../../src/core/memory-defrag-model.mjs';
import { resolveRunPr } from '../../src/core/pr-auto.mjs';
import { effectiveWorkMode, workModeForStart } from '../../src/core/project-kind.mjs';
import { effectiveSyncSettings } from '../../src/core/project-sync.mjs';
import {
  enclosingRepoOf, getProjectByPath, normalizeProjectPath, worcaNestedRepoHint, worcaNestedRepoOf,
} from '../../src/core/projects.mjs';
import { resolveAfterRef } from '../../src/core/scheduler.mjs';
import { NO_PROJECT_KEY, noProjectWorkDir, projectKey } from '../../src/core/store.mjs';
import { runSyncOpts, syncPrecheck } from '../../src/core/sync-before-run.mjs';
import { TRY_NEEDS_GIT_TEXT, tryRunOptions } from '../../src/core/workflow-tests/start.mjs';
import { WORKSPACE_KEY_RE, isGitRepo, memberWorkMode, readWorkspace } from '../../src/core/workspaces.mjs';
import { isValidSourceRef, resolveDefaultBranch } from '../../src/core/worktree.mjs';
import { errText } from '../../src/shared/error-text.mjs';
import { NO_PROJECT_NAME } from '../../src/shared/no-project.mjs';
import { overriddenKeys } from '../../src/shared/run-presets.mjs';
import {
  answer, bad, buildWorkspaceMembers, earlyStartRefusal, firstInjectionSource, folderSizeProblem, nestedInRepoRefusal, promptFileProblem, tagRefusal,
  teamTotalGate,
} from './run-start-body.mjs';

/** The run's tags once its rules have filled them in: they are kept on the body, which a schedule stores. */
const tagsOf = ({ body }) => (Array.isArray(body.tags) ? body.tags : []);
/** What the team's total cap is asked: a person may go on past it, with a reason. */
const teamAsk = ({ body, startedBy }) => ({
  pastTeamCap: body.pastTeamCap === true, reason: typeof body.policyReason === 'string' ? body.policyReason : null, by: startedBy,
});
/** A defragment run's own model, as Claude's options. */
const pairOpts = (pair) => (pair ? { model: pair.model, ...(pair.effort ? { effort: pair.effort } : {}) } : {});

/**
 * Each function takes `start`, what readStart (run-start.mjs) read from the request, and gives the run to start,
 * `{ orch, entry }`, or the answer that ends the request: a refusal, or the schedule that was stored.
 */
export function createRunTargets(ctx) {
/** The orchestrator options every start has, the probe of a schedule included. `claude` adds what only a real run has. */
const baseOrchOpts = ({ effectivePrompt, title, workflowId, guardrailsId, runOverlay, mock, runEngine }, claude = {}) => ({
  prompt: effectivePrompt, title, agentsDir: ctx.AGENTS_DIR, workflowId, guardrailsId,
  ...(runOverlay ? { overlay: runOverlay } : {}),
  claude: { ...claude, mock, ...runEngine },
});

/** What a run that starts now has beside them, whatever its target. */
const nowOrchOpts = (start, { mcpOptOut, runSetup }) => {
  const { body, effectiveSource, extras, planStart, startedBy, startedBySource, nightMode, attachedRequirements } = start;
  return {
    ...(effectiveSource ? { source: effectiveSource } : {}),
    extras,
    ...(planStart.plan ? { planRef: planStart.plan.ref } : {}),
    ...(mcpOptOut.length ? { mcpOptOut } : {}),
    startedBy, startedBySource,
    ...(nightMode ? { nightMode: true } : {}),
    tags: tagsOf(start),
    ...(attachedRequirements.length ? { attachedRequirements } : {}),
    ...(runSetup ? { runSetup } : {}),
    ...(typeof body.rerunOf === 'string' ? { rerunOf: body.rerunOf } : {}),
  };
};

/** What only a run on a branch has: a project's or a workspace's. */
const branchOrchOpts = ({ origin, stored, guardrailsNote, reportTo, branch, titleLocked, execEnv, labels }, { prAuto, sync }) => ({
  prAuto,
  ...(guardrailsNote ? { guardrailsNote } : {}),
  ...(origin.prWatchRunId ? { prWatchRunId: origin.prWatchRunId } : {}),
  ...(reportTo ? { reportTo } : {}),   // the pipeline row names the ticket, so write-back reports to it
  branch,
  ...(titleLocked ? { titleLocked: true } : {}),
  sync,
  ...execEnv,
  // A CLI-made ticket may carry `--yes`: the explicit non-interactive choice survives the wait.
  ...(stored.auto ? { auto: true } : {}),
  labels,
});

const memoryOpts = ({ memoryScope, noMemory }) => ({ ...(memoryScope ? { memoryScope } : {}), ...(noMemory ? { noMemory: true } : {}) });

/** One live defragment run per memory scope (§7.3, B20: this server process only). The scope is held until startRun has
 *  answered (run-start.mjs lets go of it). @returns the refusal, or null */
const holdScope = (start, projectDir) => {
  const held = ctx.holdDefragScope(ctx.memoryScopeKey(start.memoryScope, projectDir), start.runId);   // 'global': never projectKey()
  if (held.liveId) return answer(409, { error: 'a defragment run for this memory scope is already live', runId: held.liveId });
  start.releaseScope = held.release;
  return null;
};

/** The live entry of a run that is built and not started. */
const newEntry = (start, orch, place) => ({
  id: start.runId, orch, ...place, title: start.title, status: 'starting', startedAt: new Date().toISOString(),
  startedBy: start.startedBy, tags: tagsOf(start), events: [], pendingQuestion: null,
});

/** Store the request as a schedule, once the early refusals of `probe` let it: 202 with what was made. */
async function storeSchedule(start, probe, target) {
  const { sched, title, askLink, budget, planStart, startedBy, startedBySource, presetRow, presetOwner, runEngine } = start;
  const refused = await earlyStartRefusal(probe, runEngine, presetRow);
  if (refused) return answer(409, refused);
  const made = await ctx.scheduleRequest({ ...target, sched, title, askLink, budget, plan: planStart.plan?.read ?? null, startedBy, startedBySource,
    preset: presetRow ? { id: presetRow.id, name: presetRow.name, owner: presetOwner, overrides: overriddenKeys(start.body, presetRow.setup) } : null });
  return made.refused ? answer(409, { error: made.refused }) : answer(202, made);
}

/** No project (P3, CONTRACT §3): the run works in <worcaHome>/runs/<pipelineId>/work. No git guard, no workModeForStart, no
 *  team total gate, no readRunConfig, no sync and no branch (S-N, P3-D4). */
async function withoutProject(start) {
  const {
    body, internal, scanTarget, workflowTest, startedBy, effectiveSource, workflowId, guardrailsId, runEngine, mcpOptOutList,
    memoryScope, bodyHumanInLoop, tagExempt,
  } = start;
  let { startPair } = start;
  const pipelineId = newPipelineId();
  const projectDir = noProjectWorkDir(pipelineId);
  const fileProblem = await promptFileProblem(effectiveSource, projectDir);
  if (fileProblem) return bad(fileProblem);
  // Memory defragment on global memory (P3-D12): the start pair against the user-level catalog, and one live
  // defragment per scope: the project arm's two gates.
  if (startPair && !internal) {
    const foreign = runEngine.engine && runEngine.engine !== 'claude' ? null : foreignRunModel(body.model, 'claude', null);
    if (foreign) return bad(foreign);
    const checked = checkStartPair(body, await listModels(''));
    if (checked.error) return bad(checked.error);
    startPair = checked.pair;
  }
  const busy = memoryScope ? holdScope(start, projectDir) : null;
  if (busy) return busy;
  const untagged = await tagRefusal(body, { startedBy, exempt: tagExempt });
  if (untagged) return untagged;
  const mcpOptOut = await ctx.knownMcpOptOut(mcpOptOutList, { kind: 'project', key: NO_PROJECT_KEY, name: NO_PROJECT_NAME, rank: 0 });
  const runSetup = scanTarget || memoryScope ? null : await ctx.runSetupOf({ ...body, workflowId, guardrailsId }, {});   // as the other arms: Rerun copies it
  const orch = await createOrchestratorFor({
    ...baseOrchOpts(start, { permissionMode: 'acceptEdits', ...pairOpts(startPair) }),
    ...nowOrchOpts(start, { mcpOptOut, runSetup }),
    projectDir, pipelineId, projectKey: NO_PROJECT_KEY, workMode: 'none',
    humanInLoop: bodyHumanInLoop ?? true,
    ...memoryOpts(start),
    ...tryRunOptions(workflowTest),   // a test try: the version under test, hidden, no memory, a fixed title
  });
  return { orch, entry: newEntry(start, orch, { projectDir, projectKey: NO_PROJECT_KEY, workMode: 'none', kind: 'run', pipelineId }) };
}

/** A workspace: one run over every member (§2.6). */
async function inWorkspace(start) {
  const {
    body, internal, stored, scanTarget, startedBy, sched, effectiveSource, workflowId, guardrailsId, execEnv, runOverlay, mcpOptOutList,
    memoryScope, bodyHumanInLoop, tagExempt, branch, prBody, prExempt, syncBody, syncAllowed,
  } = start;
  const workspaceId = body.workspaceId.trim();
  // A stale bookmark / crafted id reads as "not found", not "bad request".
  if (!WORKSPACE_KEY_RE.test(workspaceId)) {
    return answer(404, { error: 'workspace not found' });
  }
  const ws = scanTarget || await readWorkspace(workspaceId);
  if (!ws) return answer(404, { error: 'workspace not found' });

  // Team total cap (design §7): soft — `pastTeamCap` acknowledges it once per window per home.
  const { refusal: overCap } = await teamTotalGate({ workspaceId: ws.id }, teamAsk(start));
  if (overCap) return overCap;

  // Resolve member detail. Each member must be an existing git repo (D3:
  // per-project worktrees + checkpoints). A vanished member is a hard 400 —
  // skip-missing is NOT allowed; a workspace run is defined over its full set.
  // A member that exists but is no longer a git repo (its .git removed since
  // creation, where createWorkspace enforced isGitRepo) is rejected the same
  // way, so the client gets a clean 400 instead of a mid-run worktree error.
  const projects = [];
  // Why: Asks again after a stale "git is missing", or Git members would run as folder copies.
  await gitState();                                   // U4: a stale "missing" re-probes before this returns (a stale "available" is served, then refreshed); memberWorkMode reads it
  for (const dir of ws.projectPaths) {
    if (!fs.existsSync(dir)) {
      return bad('workspace member path is missing');
    }
    // P5 (U8): each member's mode is decided once, here (R5: resume / stop read it back from workspace_meta.projects)
    const workMode = memberWorkMode(dir);
    if (workMode === 'git' && !isGitRepo(dir)) {
      return bad(`workspace member is not a git repository: ${dir}`);
    }
    if (workMode === 'git') {
      const enc = enclosingRepoOf(dir);                        // #693: never git-init a nested member
      if (enc) return nestedInRepoRefusal(dir, enc, 'workspace member ');
    }
    if (workMode === 'folder') {
      const big = await folderSizeProblem(dir);                // R6 / S9: before a row, a run root or a ticket
      if (big) return answer(413, big);
    }
    projects.push({ projectDir: dir, projectKey: projectKey(dir), projectName: path.basename(dir), ...(workMode === 'folder' ? { workMode } : {}) });
  }
  // P1's project arm refuses the same at start: with no Git member there is no branch to start from (a mixed workspace's
  // Folder member copies its folder as it is when the chained run fires).
  if (sched?.sourceFromPrevious && projects.every((p) => p.workMode === 'folder')) return bad("a Folder project run cannot start from the previous run's branch");
  // Sort by projectKey (the canonical member order used everywhere);
  // projects[0] is the primary (lowest projectKey).
  projects.sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0));

  // D2: sourceBranch/featureBranch are per-project DEFAULTS; do NOT
  // pre-validate against any one repo (the orchestrator resolves each
  // project's default via resolveDefaultBranch). This is the single
  // intentional divergence from the single-project isValidSourceRef guard.
  // Still reject option-injection (a leading dash) on sourceBranch.
  if (branch.source && branch.source.startsWith('-')) {
    return bad(`unknown or invalid sourceBranch: ${branch.source}`);
  }
  // Per-project source overrides { [projectKey]: branch }. Same injection guard.
  const sourceByKey =
    body.sourceBranchByKey && typeof body.sourceBranchByKey === 'object' && !Array.isArray(body.sourceBranchByKey)
      ? body.sourceBranchByKey
      : {};
  const badOverride = firstInjectionSource(sourceByKey);
  if (badOverride) {
    return bad(`unknown or invalid sourceBranch: ${badOverride}`);
  }

  const wsFileProblem = await promptFileProblem(effectiveSource, projects[0].projectDir);
  if (wsFileProblem) return bad(wsFileProblem);

  if (sched && sched.after) {
    const r = resolveAfterRef(sched.after, { workspaceId: ws.id, policy: sched.afterPolicy, isLive: ctx.liveProbe });
    if (!r.ok) return bad(r.error);
    sched.afterRef = r.after;
  }
  const untagged = await tagRefusal(body, { workspaceId: ws.id, startedBy, after: sched?.afterRef || null, exempt: tagExempt });
  if (untagged) return untagged;
  if (sched) {
    // The engine gate's early refusals answer when the run is scheduled (whatever the default harness).
    const probe = await createOrchestratorFor({
      ...baseOrchOpts(start), ...execEnv,
      workspace: { id: ws.id, key: ws.id, name: ws.name, description: ws.description, projects: buildWorkspaceMembers(projects, branch, sourceByKey) },
      mcpOptOut: await ctx.knownMcpOptOut(mcpOptOutList, ctx.mcpWorkspaceTarget(ws)),
    });
    return storeSchedule(start, probe, { body: runOverlay ? { ...body, overlay: runOverlay } : body, workspaceId: ws.id, projectDir: projects[0].projectDir });
  }
  const mcpOptOut = await ctx.knownMcpOptOut(mcpOptOutList, ctx.mcpWorkspaceTarget(ws));
  // Run presets slice 2 (#712): the run's setup, kept on the row for Save setup as preset. The RAW body
  // overlay (D4): the checked runOverlay carries effort '' for model-only picks, which a New run save drops.
  const runSetup = scanTarget || memoryScope ? null
    : await ctx.runSetupOf({ ...body, workflowId, guardrailsId }, { workspaceId: ws.id });

  const wsBuilt = buildWorkspaceMembers(projects, branch, sourceByKey);
  const wsMembers = [];
  // A Folder member never syncs (no resolveDefaultBranch): runSyncOpts gives an absent member nothing.
  if (syncAllowed) for (const m of wsBuilt) if (m.workMode !== 'folder') wsMembers.push({ ...m, source: m.branch.source || await resolveDefaultBranch(m.projectDir) });
  const sync = runSyncOpts(wsMembers, { allowed: syncAllowed, before: syncBody.before, policy: syncBody.policy,
    scheduled: !!internal, onDiverged: syncBody.onDiverged });
  if (sync.enabled && !internal && !syncBody.policy) {
    const blocked = await syncPrecheck(wsMembers, sync);
    if (blocked) return answer(blocked.status, blocked.body);
  }

  const prAuto = await resolveRunPr({ pr: prBody.pr, workspaceId: ws.id, exempt: prExempt });
  const orch = await createOrchestratorFor({
    ...baseOrchOpts(start, { permissionMode: stored.permissionMode || 'acceptEdits', ...(stored.model ? { model: stored.model } : {}) }),
    ...nowOrchOpts(start, { mcpOptOut, runSetup }),
    ...branchOrchOpts(start, { prAuto, sync }),
    workspace: {
      id: ws.id,
      key: ws.id, // ws.id === workspaceKey(ws); routes artifacts to its store
      name: ws.name,
      description: ws.description,
      projects: wsBuilt,
    },
    ...(scanTarget && scanTarget.models ? { scanModels: scanTarget.models } : {}),
    // Human in the loop is per run on a workspace (D-W1): the body wins, else on.
    humanInLoop: bodyHumanInLoop ?? true,
  });
  return {
    orch,
    entry: newEntry(start, orch, {
      projectDir: projects[0].projectDir, // primary, for back-compat readers
      workspaceId: ws.id,
      kind: 'workspace-run',
      projectNames: projects.map((p) => p.projectName),
    }),
  };
}

/** One project. */
async function inProject(start) {
  const {
    body, internal, stored, scanTarget, workflowTest, startedBy, sched, effectiveSource, workflowId, guardrailsId, runEngine, execEnv,
    runOverlay, mcpOptOutList, memoryScope, bodyHumanInLoop, tagExempt, branch, prBody, prExempt, syncBody, syncAllowed,
  } = start;
  let { startPair } = start;
  const projectDir = normalizeProjectPath(body.projectDir);
  if (!projectDir) return bad('projectDir is required');

  // A-m5: a registered project whose effective mode is Folder and whose folder is gone is refused, never recreated
  // empty (with git installed a Git project keeps today's mkdir + git init). The stored row (S7), read once.
  const projectRow = getProjectByPath(projectDir); let gitOn = (await gitState()).available;
  if (projectRow && !fs.existsSync(projectDir) && effectiveWorkMode(projectRow.vcs, gitOn) === 'folder') return bad(`The folder is missing: ${projectDir}`);
  // P1 (CONTRACT §2, U3, L4, S3): a registered Folder project — or any project while git is missing — runs on a
  // copy; an unregistered dir keeps git mode while git is installed. Replaces P0's start guard for projects.
  // gitOn and projectRow were read before the mkdir (A-m5): the stored row (S7), never projectKey(dir)
  if (workflowTest && !gitOn) gitOn = (await gitState({ fresh: true })).available;   // F3: a stored "no git" can be a minute old
  const workMode = workModeForStart({ projectDir }, { getProjectByPath: () => projectRow, gitAvailable: gitOn });
  if (workflowTest && workMode !== 'git') return bad(TRY_NEEDS_GIT_TEXT);
  // #693: a git run in a folder inside a repository it is not the top of would `git init` there (or act on the
  // parent). Refused before the mkdir, a row or a ticket; a missing path counts by its nearest existing ancestor.
  if (workMode === 'git') {
    const enc = enclosingRepoOf(projectDir, { gitOn });
    if (enc) return nestedInRepoRefusal(projectDir, enc);
  }
  if (!fs.existsSync(projectDir)) {
    try {
      await fsp.mkdir(projectDir, { recursive: true });
    } catch (err) {
      return bad(`cannot create projectDir: ${err.message}`);
    }
  }
  if (workMode === 'folder') {
    if (sched?.sourceFromPrevious) return bad("a Folder project run cannot start from the previous run's branch");
    const big = await folderSizeProblem(projectDir);          // R6 / S9 / S69: before a row, a run root or a ticket
    if (big) return answer(413, big);
  }
  const folderKey = projectRow && workMode !== 'git' ? { projectKey: projectRow.key } : {};   // S52 / S68: git runs keep projectKey(dir)
  const mcpTarget = { kind: 'project', key: folderKey.projectKey ?? projectKey(projectDir), name: path.basename(projectDir), rank: 0 };

  // M1: never hand an unvalidated sourceBranch to `git worktree add`. Reject a
  // leading-dash (option injection) or unknown ref here so the client gets a
  // clean 400 instead of a mid-run error event. featureBranch is sanitized
  // downstream by sanitizeBranchName, so it needs no ref check.
  let known;
  let r = { ok: false };
  try {
    known = workMode !== 'git' || !branch.source || await isValidSourceRef(projectDir, branch.source);
    if (!known && isSafeBranchName(branch.source)) r = await resolveSourceRef(projectDir, branch.source, { remote: effectiveSyncSettings(projectKey(projectDir)).remote });
  } catch (err) { return answer(500, { error: errText(err) }); }   // git gave no answer: a scheduled run tries again on a 5xx (503 is a shutdown)
  if (!known) {
    if (!r.ok || !r.remoteOnly) {
      // 'stale' = the remote could not be reached: do not claim the branch is missing.
      const why = !isSafeBranchName(branch.source) ? ''
        : r.kind === 'stale' ? ' (not a local branch, and the remote could not be reached to check)'
        : ' (not a local branch and not on the remote)';
      const made = worcaNestedRepoOf(projectDir);
      return bad(`unknown or invalid sourceBranch: ${branch.source}${why}${made ? ` ${worcaNestedRepoHint(projectDir, made)}` : ''}`);
    }
    // remote-only: the harness creates the local tracking branch (_ensureLocalSource).
  }

  const fileProblem = await promptFileProblem(effectiveSource, projectDir);
  if (fileProblem) return bad(fileProblem);
  // The pair against THIS project's catalog (a schedule is checked here too, before it is
  // stored). A ticket firing takes its already-checked pair verbatim, like a CLI --model.
  if (startPair && !internal) {
    // Why: Another engine drops a Claude model and runs its default: checking its engine here refuses that run.
    const foreign = runEngine.engine && runEngine.engine !== 'claude' ? null : foreignRunModel(body.model, 'claude', projectDir);
    if (foreign) return bad(foreign);
    const checked = checkStartPair(body, await listModels(projectDir));
    if (checked.error) return bad(checked.error);
    startPair = checked.pair;
  }
  const busy = memoryScope && !sched ? holdScope(start, projectDir) : null;   // a schedule is checked when it fires
  if (busy) return busy;

  // Team total cap (design §7): soft — `pastTeamCap` acknowledges it once per window per home.
  const { refusal: overCap } = await teamTotalGate({ projectDir }, { ...teamAsk(start), discover: teamRunDiscover(workMode, projectDir) });
  if (overCap) return overCap;
  const humanInLoop = bodyHumanInLoop ?? ((await readRunConfig(projectDir)).humanInLoop !== false);

  if (sched && sched.after) {
    const r = resolveAfterRef(sched.after, { projectDir, policy: sched.afterPolicy, isLive: ctx.liveProbe });
    if (!r.ok) return bad(r.error);
    sched.afterRef = r.after;
  }
  // Why: Fill the tags before the copies below, or a schedule with agent picks is stored without them.
  const untagged = await tagRefusal(body, { projectDir, startedBy, after: sched?.afterRef || null, exempt: tagExempt });
  if (untagged) return untagged;
  // A schedule stores the pair as checked (the catalog's casing, trimmed): its ticket takes it verbatim.
  const pairBody = startPair ? { ...body, model: startPair.model, effort: startPair.effort || undefined } : body;
  // …and the overlay as checked (the catalog's casing, each model with its effort): the ticket fires it verbatim.
  const storedBody = runOverlay ? { ...pairBody, overlay: runOverlay } : pairBody;
  if (sched) {
    // The engine gate's early refusals answer when the run is scheduled (whatever the default harness).
    const probe = await createOrchestratorFor({
      ...baseOrchOpts(start), ...execEnv,
      projectDir, workMode, ...folderKey,
      mcpOptOut: await ctx.knownMcpOptOut(mcpOptOutList, mcpTarget),
      ...(memoryScope ? { memoryScope } : {}),
    });
    return storeSchedule(start, probe, { body: storedBody, projectDir });
  }
  const mcpOptOut = await ctx.knownMcpOptOut(mcpOptOutList, mcpTarget);
  // Run presets slice 2 (#712): the run's setup, kept on the row for Save setup as preset. The RAW body
  // overlay (D4): the checked runOverlay carries effort '' for model-only picks, which a New run save drops.
  const runSetup = scanTarget || memoryScope || workflowTest ? null
    : await ctx.runSetupOf({ ...body, workflowId, guardrailsId }, { projectDir });

  // Scans and defrag never sync: skip the default-branch lookup and settings reads entirely.
  const members1 = syncAllowed && workMode === 'git' ? [{ projectDir, projectKey: projectKey(projectDir), projectName: path.basename(projectDir),
    source: branch.source || await resolveDefaultBranch(projectDir) }] : [];
  const sync = runSyncOpts(members1, { allowed: syncAllowed, before: syncBody.before, policy: syncBody.policy,
    scheduled: !!internal, onDiverged: syncBody.onDiverged });
  if (sync.enabled && !internal && !syncBody.policy) {
    const blocked = await syncPrecheck(members1, sync);
    if (blocked) return answer(blocked.status, blocked.body);
  }

  const prAuto = await resolveRunPr({ pr: prBody.pr, projectDir, exempt: prExempt });
  const orch = await createOrchestratorFor({
    ...baseOrchOpts(start, { permissionMode: stored.permissionMode || 'acceptEdits', ...(startPair ? pairOpts(startPair) : stored.model ? { model: stored.model } : {}) }),
    ...nowOrchOpts(start, { mcpOptOut, runSetup }),
    ...branchOrchOpts(start, { prAuto, sync }),
    projectDir, workMode, ...folderKey,
    humanInLoop,
    ...memoryOpts(start),
    ...tryRunOptions(workflowTest, { project: true }),   // 3a: a project try also keeps its checkout and runs its setup
  });
  return { orch, entry: newEntry(start, orch, { projectDir, kind: 'run' }) };
}

return { withoutProject, inWorkspace, inProject };
}
