import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createOrchestratorFor } from '../../src/core/engine-select.mjs';
import { selectRunEngine } from '../../src/core/engines/index.mjs';
import { readPipelineForResume } from '../../src/core/runs/run-ownership.mjs';
import { appendAuditById } from '../../src/core/runs/run-record.mjs';
import { ResumeError, resumeTargetDirs } from '../../src/core/run-resume.mjs';
import { workModeOfRow } from '../../src/core/project-kind.mjs';
import { gitState, GIT_MISSING } from '../../src/core/git-available.mjs';
import { teamRunDiscover } from '../../src/core/git-free/team-repo.mjs';
import { awayPerPerson } from '../../src/core/settings.mjs';
import {
  appendMessage as askAppendMessage, findCard as askFindCard, updateRunLink as askUpdateRunLink, findRunLinksByPipeline as askFindRunLinksByPipeline,
} from '../../src/core/ask/store.mjs';
import { proseHead } from '../../src/core/ask/redact.mjs';
import { budgetStatus, readCostCapOverride, setCostCapOverride } from '../../src/core/cost-budget.mjs';
import { checkTeamPipelineGate } from '../../src/core/policy/gate.mjs';
import { resolveIdentity, isSharedIdentity, byActor } from '../../src/core/identity.mjs';
import { catalogHasModel, enginesOfModel, modelRunsOn } from '../../src/core/config.mjs';
import { engineLabel } from '../../src/shared/engine-switch.mjs';
import { V1_RUN_RETIRED } from '../../src/core/db.mjs';
import { TEST_TRY_RESUME_TEXT } from '../../src/core/workflow-tests/start.mjs';
import { isValidSourceRef } from '../../src/core/worktree.mjs';
import { fetchRemote, syncStatus, commitsBetween, isSafeBranchName, isSafeRemoteName, INTERACTIVE_TTL_MS } from '../../src/core/git-sync.mjs';
import { effectiveSyncSettings } from '../../src/core/project-sync.mjs';
import { mapWithCap, fanoutCap } from '../../src/core/fanout.mjs';
import { prBaseBranch } from '../../src/core/git-info.mjs';
import { capabilitiesOf } from '../../src/core/graph/builtin-workflows.mjs';
import { readRunTags } from '../../src/core/run-tags-store.mjs';
import { teamTotalGate } from './run-start-body.mjs';

export function createResume(ctx) {
function awayPersonOf(req) {
  if (!awayPerPerson()) return null;
  const who = resolveIdentity(req);
  return isSharedIdentity(who.source) ? who.name : null;
}

function isWorkspaceScanResume(saved) {
  return saved.row.target === 'workspace' && capabilitiesOf(saved.resumePoint?.workflowId).readOnlyBranches;
}

async function resumeBaseCheck(row, { workspace, projectDir }) {
  try {
    const branches = workspace
      ? (JSON.parse(row.workspace_meta || '{}').branches || {})
      : { [row.project_key]: row.branch ? JSON.parse(row.branch) : null };
    const dirOf = (key) => (workspace ? (workspace.projects.find((p) => p.projectKey === key) || {}).projectDir : projectDir);
    const rows = await mapWithCap(Object.entries(branches), fanoutCap(), async ([key, b]) => {
      const dir = dirOf(key);
      if (!dir || !b || !isSafeBranchName(b.source)) return null;
      const remote = isSafeRemoteName(b.sync?.remote) ? b.sync.remote : effectiveSyncSettings(key).remote;
      const f = await fetchRemote(dir, { remote, maxAgeMs: INTERACTIVE_TTL_MS });
      if (!f.ok && (f.kind === 'no-remote' || f.kind === 'bad-remote')) return null;
      const base = await prBaseBranch(dir, b.source, [remote]);
      const st = await syncStatus(dir, { base, remote });
      if (!st.ok) return null;
      if (!st.hasLocal && !st.hasRemote) {
        if (await isValidSourceRef(dir, b.source).catch(() => true)) return null;
        return { projectKey: key, base: b.source, remote, exists: false, onRemote: false, movedBy: null, stale: !f.ok };
      }
      const from = b.sync?.remoteSha || b.baseSha;
      const movedBy = from && st.hasRemote ? await commitsBetween(dir, from, `refs/remotes/${remote}/${base}`) : null;
      return { projectKey: key, base, remote, exists: true, onRemote: st.hasRemote, movedBy, stale: !f.ok };
    });
    return rows.filter(Boolean);
  // Why: A base that cannot be read must not stop the resume: this check only warns.
  } catch { return []; }
}

function resumeModelOpts(model, effort, engine) {
  if (model == null || model === '') return {};
  if (typeof model !== 'string' || model.length > 200) throw new ResumeError(400, { error: 'model must be a model id' });
  if (effort != null && effort !== '' && typeof effort !== 'string') throw new ResumeError(400, { error: 'effort must be a string' });
  const id = model.trim();
  if (!catalogHasModel(id)) throw new ResumeError(400, { error: `unknown model "${id}". Add it to the catalog first` });
  if (modelRunsOn(id, engine) === false) {
    throw new ResumeError(400, { error: `model "${id}" runs on ${(enginesOfModel(id) || []).map(engineLabel).join(' or ')}, not on ${engineLabel(engine)}` });
  }
  return { model: id, ...(typeof effort === 'string' && effort ? { effort } : {}), modelForAll: true };
}

function resumeEngineOpts(engine, allowUnguardedEngine) {
  if (allowUnguardedEngine !== undefined && typeof allowUnguardedEngine !== 'boolean') {
    throw new ResumeError(400, { error: 'allowUnguardedEngine must be true or false' });
  }
  if (engine != null && engine !== '' && typeof engine !== 'string') throw new ResumeError(400, { error: 'engine must be a string' });
  const opts = allowUnguardedEngine === true ? { allowUnguardedEngine: true } : {};
  if (typeof engine !== 'string' || !engine) return opts;
  try { return { engine: selectRunEngine(engine), ...opts }; } catch (err) { throw new ResumeError(400, { error: err.message }); }
}

async function resumeRun(pipelineId, opts = {}) {
  const held = {};
  try { return await resumeParked(pipelineId, opts, held); } finally { held.release?.(); }
}

async function resumeParked(pipelineId, opts, held) { const { ignoreCostCap = false, mock = false, pastTeamCap = false, policyReason = null, by = 'local', baseCheck = false, baseAck = false, engine = null, allowUnguardedEngine = undefined, model = null, effort = null, autoLimitResume = false, auto = false, resumeCause = null, confirmModel = null } = opts;
  if (!pipelineId || typeof pipelineId !== 'string') throw new ResumeError(400, { error: 'pipelineId is required' });
  if (ctx.DRAIN.on) throw new ResumeError(503, ctx.DRAIN_REFUSAL);
  const engineOpts = resumeEngineOpts(engine, allowUnguardedEngine);
  const saved = readPipelineForResume(pipelineId);
  if (!saved) throw new ResumeError(404, { error: 'pipeline not found' });
  if (saved.row.is_test) throw new ResumeError(409, { error: TEST_TRY_RESUME_TEXT });
  if (workModeOfRow(saved.row) === 'git' && !(await gitState()).available) throw new ResumeError(409, { error: GIT_MISSING.message, code: GIT_MISSING.code });
  const modelOpts = resumeModelOpts(model, effort, engineOpts.engine || saved.resumePoint?.claude?.engine || 'claude');
  if (saved.row.status !== 'paused' && saved.row.status !== 'interrupted') {
    if (!ctx.STOPS_IN_FLIGHT.has(pipelineId)) ctx.settleStaleParked(pipelineId);
    throw new ResumeError(400, { error: `pipeline is "${saved.row.status}", not resumable` });
  }
  if (!saved.resumePoint) throw new ResumeError(400, { error: 'pipeline has no resume point' });
  if (saved.resumePoint.version !== 2) {
    throw new ResumeError(409, { code: 'ENGINE_RETIRED', error: V1_RUN_RETIRED });
  }

  if (saved.row.archived_at) {
    throw new ResumeError(409, { error: 'pipeline is archived' });
  }
  // Why: No workflow check here: it would strand a paused run whose workflow was changed or deleted since.
  const budget = budgetStatus();
  if (budget.blocked) {
    throw new ResumeError(403, { error: 'total cost limit reached', budget });
  }
  const deferOverride = baseCheck === true && baseAck !== true;
  const pipeCap = budget.pipelineLimitUsd;
  const spentSoFar = Number(saved.row.total_cost_usd || 0);
  if (pipeCap != null && spentSoFar >= pipeCap && ignoreCostCap !== true && !readCostCapOverride(pipelineId)) {
    throw new ResumeError(403, {
      error: 'pipeline cost limit reached', budget, needsOverride: true,
    });
  }

  const assertNotLive = () => {
    for (const e of ctx.runs.values()) {
      if (e.pipelineId === pipelineId && !['done', 'stopped', 'error', 'paused', 'interrupted'].includes(String(e.status || ''))) {
        throw new ResumeError(400, { error: 'pipeline is already live' });
      }
    }
  };
  assertNotLive();

  const branch = saved.row.branch ? JSON.parse(saved.row.branch) : null;
  if (branch?.worktreeDir && !fs.existsSync(branch.worktreeDir)) {
    throw new ResumeError(400, { error: `worktree missing: ${branch.worktreeDir}` });
  }
  if (branch?.workMode === 'folder' && branch.copyDir && !fs.existsSync(branch.copyDir)) throw new ResumeError(400, { error: `copy missing: ${branch.copyDir}` });

  const { projectDir, workspace } = await resumeTargetDirs(saved);

  // Why: Before the team gates: they save a cap acknowledgement that a cancelled base check must not leave.
  const skipBase = !!saved.resumePoint?.memoryScope || isWorkspaceScanResume(saved);
  if (deferOverride && !skipBase) {
    const moved = await resumeBaseCheck(saved.row, { workspace, projectDir });
    const bad = moved.filter((m) => !m.exists || (m.movedBy || 0) > 0);
    if (bad.length) {
      const first = bad[0];
      throw new ResumeError(409, { code: first.exists ? 'base-moved' : 'base-missing', members: bad,
        error: first.exists ? `${first.base} moved ${first.movedBy} commit(s) on ${first.remote} since this run started`
                            : `${first.base} no longer exists locally or on ${first.remote}` });
    }
    assertNotLive();
  }

  const teamTarget = workspace ? { workspaceId: workspace.id } : { projectDir };
  const totalGate = await teamTotalGate(teamTarget, { pastTeamCap, reason: policyReason, by, discover: teamRunDiscover(workModeOfRow(saved.row), projectDir) });
  if (totalGate.refusal) throw new ResumeError(totalGate.refusal.status, totalGate.refusal.body);
  const pipeGate = checkTeamPipelineGate(totalGate.caps, { pipelineId, spentSoFar, pastTeamCap, reason: policyReason, by });
  if (pipeGate.blocked) {
    throw new ResumeError(pipeGate.code === 'reason_required' ? 400 : 403, { error: pipeGate.error, code: pipeGate.code, policy: pipeGate.policy, needsPolicyOverride: pipeGate.code === 'team_pipeline' });
  }
  const why = (r) => (r ? ` (reason: ${proseHead(String(r).replace(/[\r\n]+/g, ' '), 300)})` : '');
  if (totalGate.ack) appendAuditById(pipelineId, `Continued past the team total cap${byActor(by)}${why(totalGate.ack.reason)}.`, { actor: by });
  if (pipeGate.fresh) appendAuditById(pipelineId, `Continued past the team cost cap${byActor(by)}${why(pipeGate.reason)}.`, { actor: by });

  const effMock = mock || ctx.serverMockMode();
  const runId = randomUUID();
  const rpScope = saved.resumePoint?.memoryScope || null;
  if (rpScope && !workspace) {
    Object.assign(held, ctx.holdDefragScope(ctx.memoryScopeKey(rpScope, projectDir), runId));
    if (held.liveId) throw new ResumeError(409, { error: 'a defragment run for this memory scope is already live', runId: held.liveId });
  }

  const orch = await createOrchestratorFor({
    projectDir,
    ...(workspace ? { workspace } : {}),
    agentsDir: ctx.AGENTS_DIR,
    claude: { permissionMode: 'acceptEdits', mock: effMock, ...engineOpts, ...modelOpts },
    resume: saved,
    resumedBy: by || 'local', ...(typeof confirmModel === 'string' && confirmModel.trim() ? { confirmModel: confirmModel.trim() } : {}),
    ...(auto === true ? { auto: true } : {}),
    ...(resumeCause ? { resumeCause } : {}),
    ...(autoLimitResume ? { autoLimitResume: true } : {}),
  });
  const refusal = await orch.engineResumeRefusal();
  if (refusal) throw new ResumeError(409, { error: refusal.error, code: 'engine-refused', overridable: refusal.overridable, engine: orch.claude.engine, engines: refusal.engines });
  const execRefusal = orch.execEnvStartRefusal();
  if (execRefusal) throw new ResumeError(409, { error: execRefusal, code: 'exec-env-refused' });

  // Why: No await from here to runs.set: another resume, a stop or an archive could take the run unseen.
  assertNotLive();

  ctx.cancelScheduledResumes(pipelineId, { by, reason: `the run was resumed${byActor(by || 'local')}` });
  if (modelOpts.model) appendAuditById(pipelineId, `Resumed with model ${modelOpts.model} for every remaining step${byActor(by || 'local')}.`, { actor: by });
  const fresh = readPipelineForResume(pipelineId);
  if (fresh?.row.archived_at) throw new ResumeError(409, { error: 'pipeline is archived' });
  if (!fresh || (fresh.row.status !== 'paused' && fresh.row.status !== 'interrupted')) {
    throw new ResumeError(409, { error: `pipeline is "${fresh ? fresh.row.status : 'gone'}", not resumable` });
  }
  if (ignoreCostCap === true) {
    setCostCapOverride(pipelineId);
    appendAuditById(pipelineId, `Pipeline cost limit override set${byActor(by)}.`, { actor: by });
  }
  const entry = {
    id: runId,
    orch,
    projectDir,
    startedBy: saved.row.started_by || null,
    tags: readRunTags(saved.row.id),
    lastAction: { kind: 'resume', by: by || 'local', at: new Date().toISOString() },
    ...(workspace
      ? {
          workspaceId: workspace.id,
          kind: 'workspace-run',
          projectNames: workspace.projects.map((p) => p.projectName || path.basename(p.projectDir || '')),
        }
      : { kind: 'run' }),
    title: saved.row.title,
    status: 'starting',
    startedAt: new Date().toISOString(),
    events: [],
    pendingQuestion: null,
    pipelineId,
  };
  ctx.runs.set(runId, entry);
  // Why: Before the paused entry is deleted below: its automatic re-scan mark is read from it.
  ctx.markResumedRescan(entry);
  ctx.wireRun(entry);
  ctx.announceRun(entry);

  // Why: The run is registered but not launched yet: a throw here would leave it live and never started.
  for (const link of askFindRunLinksByPipeline(pipelineId)) {
    try {
      if (!askUpdateRunLink(link.threadId, link.runId, { runId, status: 'running' })) continue;
      const own = link.cardId ? askFindCard(link.threadId, link.cardId) : null;
      if (own && own.block.state === 'started' && own.block.runId === link.runId) ctx.flipCard(link.threadId, link.cardId, { runId });
      const quiet = ctx.askLinkIsPrFix(link);
      if (!quiet) {
        const text = `Run resumed: "${saved.row.title || 'run'}"`;
        const m = askAppendMessage(link.threadId, { role: 'system', text, blocks: [{ kind: 'notice', text, href: `#running/${runId}` }] });
        ctx.broadcast({ type: 'ask-message', threadId: link.threadId, message: m });
      }
      ctx.attachAskFollower(orch, { threadId: link.threadId, runId, cardId: link.cardId, quiet });
    } catch (err) {
      console.error(`[worca-ui] ask follower re-attach failed: ${err && err.message ? err.message : err}`);
    }
  }

  for (const [id, e] of ctx.runs) {
    if (id !== runId && e.pipelineId === pipelineId &&
        (e.status === 'paused' || e.status === 'interrupted')) {
      ctx.runs.delete(id);
    }
  }

  ctx.launchEntry(entry, () => orch.resume(), {
    onClaimLost: () => {
      if (ctx.runs.get(runId) === entry) ctx.runs.delete(runId);
      ctx.syncKeepAwake();
      ctx.broadcast({ type: 'pipelines-changed', action: 'updated', withdrawnRunIds: [runId] });
    },
  });

  return { ok: true, runId, pipelineId };
}

return { awayPersonOf, resumeEngineOpts, resumeRun };
}
