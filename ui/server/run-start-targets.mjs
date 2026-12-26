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

const tagsOf = ({ body }) => (Array.isArray(body.tags) ? body.tags : []);
const teamAsk = ({ body, startedBy }) => ({
  pastTeamCap: body.pastTeamCap === true, reason: typeof body.policyReason === 'string' ? body.policyReason : null, by: startedBy,
});
const pairOpts = (pair) => (pair ? { model: pair.model, ...(pair.effort ? { effort: pair.effort } : {}) } : {});

export function createRunTargets(ctx) {
const baseOrchOpts = ({ effectivePrompt, title, workflowId, guardrailsId, runOverlay, mock, runEngine }, claude = {}) => ({
  prompt: effectivePrompt, title, agentsDir: ctx.AGENTS_DIR, workflowId, guardrailsId,
  ...(runOverlay ? { overlay: runOverlay } : {}),
  claude: { ...claude, mock, ...runEngine },
});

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

const branchOrchOpts = ({ origin, stored, guardrailsNote, reportTo, branch, titleLocked, execEnv, labels }, { prAuto, sync }) => ({
  prAuto,
  ...(guardrailsNote ? { guardrailsNote } : {}),
  ...(origin.prWatchRunId ? { prWatchRunId: origin.prWatchRunId } : {}),
  ...(reportTo ? { reportTo } : {}),
  branch,
  ...(titleLocked ? { titleLocked: true } : {}),
  sync,
  ...execEnv,
  ...(stored.auto ? { auto: true } : {}),
  labels,
});

const memoryOpts = ({ memoryScope, noMemory }) => ({ ...(memoryScope ? { memoryScope } : {}), ...(noMemory ? { noMemory: true } : {}) });

const holdScope = (start, projectDir) => {
  const held = ctx.holdDefragScope(ctx.memoryScopeKey(start.memoryScope, projectDir), start.runId);
  if (held.liveId) return answer(409, { error: 'a defragment run for this memory scope is already live', runId: held.liveId });
  start.releaseScope = held.release;
  return null;
};

const newEntry = (start, orch, place) => ({
  id: start.runId, orch, ...place, title: start.title, status: 'starting', startedAt: new Date().toISOString(),
  startedBy: start.startedBy, tags: tagsOf(start), events: [], pendingQuestion: null,
});

async function storeSchedule(start, probe, target) {
  const { sched, title, askLink, budget, planStart, startedBy, startedBySource, presetRow, presetOwner, runEngine } = start;
  const refused = await earlyStartRefusal(probe, runEngine, presetRow);
  if (refused) return answer(409, refused);
  const made = await ctx.scheduleRequest({ ...target, sched, title, askLink, budget, plan: planStart.plan?.read ?? null, startedBy, startedBySource,
    preset: presetRow ? { id: presetRow.id, name: presetRow.name, owner: presetOwner, overrides: overriddenKeys(start.body, presetRow.setup) } : null });
  return made.refused ? answer(409, { error: made.refused }) : answer(202, made);
}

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
  const runSetup = scanTarget || memoryScope ? null : await ctx.runSetupOf({ ...body, workflowId, guardrailsId }, {});
  const orch = await createOrchestratorFor({
    ...baseOrchOpts(start, { permissionMode: 'acceptEdits', ...pairOpts(startPair) }),
    ...nowOrchOpts(start, { mcpOptOut, runSetup }),
    projectDir, pipelineId, projectKey: NO_PROJECT_KEY, workMode: 'none',
    humanInLoop: bodyHumanInLoop ?? true,
    ...memoryOpts(start),
    ...tryRunOptions(workflowTest),
  });
  return { orch, entry: newEntry(start, orch, { projectDir, projectKey: NO_PROJECT_KEY, workMode: 'none', kind: 'run', pipelineId }) };
}

async function inWorkspace(start) {
  const {
    body, internal, stored, scanTarget, startedBy, sched, effectiveSource, workflowId, guardrailsId, execEnv, runOverlay, mcpOptOutList,
    memoryScope, bodyHumanInLoop, tagExempt, branch, prBody, prExempt, syncBody, syncAllowed,
  } = start;
  const workspaceId = body.workspaceId.trim();
  if (!WORKSPACE_KEY_RE.test(workspaceId)) {
    return answer(404, { error: 'workspace not found' });
  }
  const ws = scanTarget || await readWorkspace(workspaceId);
  if (!ws) return answer(404, { error: 'workspace not found' });

  const { refusal: overCap } = await teamTotalGate({ workspaceId: ws.id }, teamAsk(start));
  if (overCap) return overCap;

  const projects = [];
  // Why: Asks again after a stale "git is missing", or Git members would run as folder copies.
  await gitState();
  for (const dir of ws.projectPaths) {
    if (!fs.existsSync(dir)) {
      return bad('workspace member path is missing');
    }
    const workMode = memberWorkMode(dir);
    if (workMode === 'git' && !isGitRepo(dir)) {
      return bad(`workspace member is not a git repository: ${dir}`);
    }
    if (workMode === 'git') {
      const enc = enclosingRepoOf(dir);
      if (enc) return nestedInRepoRefusal(dir, enc, 'workspace member ');
    }
    if (workMode === 'folder') {
      const big = await folderSizeProblem(dir);
      if (big) return answer(413, big);
    }
    projects.push({ projectDir: dir, projectKey: projectKey(dir), projectName: path.basename(dir), ...(workMode === 'folder' ? { workMode } : {}) });
  }
  if (sched?.sourceFromPrevious && projects.every((p) => p.workMode === 'folder')) return bad("a Folder project run cannot start from the previous run's branch");
  projects.sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0));

  if (branch.source && branch.source.startsWith('-')) {
    return bad(`unknown or invalid sourceBranch: ${branch.source}`);
  }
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
    const probe = await createOrchestratorFor({
      ...baseOrchOpts(start), ...execEnv,
      workspace: { id: ws.id, key: ws.id, name: ws.name, description: ws.description, projects: buildWorkspaceMembers(projects, branch, sourceByKey) },
      mcpOptOut: await ctx.knownMcpOptOut(mcpOptOutList, ctx.mcpWorkspaceTarget(ws)),
    });
    return storeSchedule(start, probe, { body: runOverlay ? { ...body, overlay: runOverlay } : body, workspaceId: ws.id, projectDir: projects[0].projectDir });
  }
  const mcpOptOut = await ctx.knownMcpOptOut(mcpOptOutList, ctx.mcpWorkspaceTarget(ws));
  const runSetup = scanTarget || memoryScope ? null
    : await ctx.runSetupOf({ ...body, workflowId, guardrailsId }, { workspaceId: ws.id });

  const wsBuilt = buildWorkspaceMembers(projects, branch, sourceByKey);
  const wsMembers = [];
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
      key: ws.id,
      name: ws.name,
      description: ws.description,
      projects: wsBuilt,
    },
    ...(scanTarget && scanTarget.models ? { scanModels: scanTarget.models } : {}),
    humanInLoop: bodyHumanInLoop ?? true,
  });
  return {
    orch,
    entry: newEntry(start, orch, {
      projectDir: projects[0].projectDir,
      workspaceId: ws.id,
      kind: 'workspace-run',
      projectNames: projects.map((p) => p.projectName),
    }),
  };
}

async function inProject(start) {
  const {
    body, internal, stored, scanTarget, workflowTest, startedBy, sched, effectiveSource, workflowId, guardrailsId, runEngine, execEnv,
    runOverlay, mcpOptOutList, memoryScope, bodyHumanInLoop, tagExempt, branch, prBody, prExempt, syncBody, syncAllowed,
  } = start;
  let { startPair } = start;
  const projectDir = normalizeProjectPath(body.projectDir);
  if (!projectDir) return bad('projectDir is required');

  const projectRow = getProjectByPath(projectDir); let gitOn = (await gitState()).available;
  if (projectRow && !fs.existsSync(projectDir) && effectiveWorkMode(projectRow.vcs, gitOn) === 'folder') return bad(`The folder is missing: ${projectDir}`);
  if (workflowTest && !gitOn) gitOn = (await gitState({ fresh: true })).available;
  const workMode = workModeForStart({ projectDir }, { getProjectByPath: () => projectRow, gitAvailable: gitOn });
  if (workflowTest && workMode !== 'git') return bad(TRY_NEEDS_GIT_TEXT);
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
    const big = await folderSizeProblem(projectDir);
    if (big) return answer(413, big);
  }
  const folderKey = projectRow && workMode !== 'git' ? { projectKey: projectRow.key } : {};
  const mcpTarget = { kind: 'project', key: folderKey.projectKey ?? projectKey(projectDir), name: path.basename(projectDir), rank: 0 };

  let known;
  let r = { ok: false };
  try {
    known = workMode !== 'git' || !branch.source || await isValidSourceRef(projectDir, branch.source);
    if (!known && isSafeBranchName(branch.source)) r = await resolveSourceRef(projectDir, branch.source, { remote: effectiveSyncSettings(projectKey(projectDir)).remote });
  } catch (err) { return answer(500, { error: errText(err) }); }
  if (!known) {
    if (!r.ok || !r.remoteOnly) {
      const why = !isSafeBranchName(branch.source) ? ''
        : r.kind === 'stale' ? ' (not a local branch, and the remote could not be reached to check)'
        : ' (not a local branch and not on the remote)';
      const made = worcaNestedRepoOf(projectDir);
      return bad(`unknown or invalid sourceBranch: ${branch.source}${why}${made ? ` ${worcaNestedRepoHint(projectDir, made)}` : ''}`);
    }
  }

  const fileProblem = await promptFileProblem(effectiveSource, projectDir);
  if (fileProblem) return bad(fileProblem);
  if (startPair && !internal) {
    // Why: Another engine drops a Claude model and runs its default: checking its engine here refuses that run.
    const foreign = runEngine.engine && runEngine.engine !== 'claude' ? null : foreignRunModel(body.model, 'claude', projectDir);
    if (foreign) return bad(foreign);
    const checked = checkStartPair(body, await listModels(projectDir));
    if (checked.error) return bad(checked.error);
    startPair = checked.pair;
  }
  const busy = memoryScope && !sched ? holdScope(start, projectDir) : null;
  if (busy) return busy;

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
  const pairBody = startPair ? { ...body, model: startPair.model, effort: startPair.effort || undefined } : body;
  const storedBody = runOverlay ? { ...pairBody, overlay: runOverlay } : pairBody;
  if (sched) {
    const probe = await createOrchestratorFor({
      ...baseOrchOpts(start), ...execEnv,
      projectDir, workMode, ...folderKey,
      mcpOptOut: await ctx.knownMcpOptOut(mcpOptOutList, mcpTarget),
      ...(memoryScope ? { memoryScope } : {}),
    });
    return storeSchedule(start, probe, { body: storedBody, projectDir });
  }
  const mcpOptOut = await ctx.knownMcpOptOut(mcpOptOutList, mcpTarget);
  const runSetup = scanTarget || memoryScope || workflowTest ? null
    : await ctx.runSetupOf({ ...body, workflowId, guardrailsId }, { projectDir });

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
    ...tryRunOptions(workflowTest, { project: true }),
  });
  return { orch, entry: newEntry(start, orch, { projectDir, kind: 'run' }) };
}

return { withoutProject, inWorkspace, inProject };
}
