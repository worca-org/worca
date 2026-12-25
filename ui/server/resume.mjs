// ui/server/resume.mjs — resumeRun: the checks a paused or failed run passes before it goes on, and its new live entry.
// Called by POST /api/resume, by the chats and by the scheduler.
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
/** B4: the signed-in person whose own Away switch a request reads and writes, or null (per-person
 *  Away mode off, or no per-person sign-in: the instance-wide switch applies, as before). */
function awayPersonOf(req) {
  if (!awayPerPerson()) return null;
  const who = resolveIdentity(req);
  return isSharedIdentity(who.source) ? who.name : null;
}

// ---------------------------------------------------------------------------
// resumeRun(pipelineId, opts) — the resume guard chain + rehydration, callable
// in-process. Chat used to reuse it by POSTing http://127.0.0.1:PORT/api/resume
// over loopback, which breaks under WORCA_HOST (the server may not be bound on
// 127.0.0.1 at all) and, worse, can land on a DIFFERENT worca instance that
// happens to own the port. Both callers now share this one function; the route
// is a thin mapper from ResumeError (src/core/run-resume.mjs) -> (status, body).
// ---------------------------------------------------------------------------

/** A workspace scan run, as the harness's _isWorkspaceScan() sees it once restored from the resume point. */
function isWorkspaceScanResume(saved) {
  return saved.row.target === 'workspace' && capabilitiesOf(saved.resumePoint?.workflowId).readOnlyBranches;
}

/** Per member: does the recorded source still exist, and how far did <remote>/<source> move since
 *  baseSha? Reads + a TTL fetch only; never throws (a read error never blocks a resume). */
async function resumeBaseCheck(row, { workspace, projectDir }) {
  try {
    const branches = workspace
      ? (JSON.parse(row.workspace_meta || '{}').branches || {})
      : { [row.project_key]: row.branch ? JSON.parse(row.branch) : null };
    const dirOf = (key) => (workspace ? (workspace.projects.find((p) => p.projectKey === key) || {}).projectDir : projectDir);
    // Members in parallel: an offline workspace must not wait N × 8 s.
    const rows = await mapWithCap(Object.entries(branches), fanoutCap(), async ([key, b]) => {
      const dir = dirOf(key);
      if (!dir || !b || !isSafeBranchName(b.source)) return null;
      // The remote the run used (its sync record), else today's setting.
      const remote = isSafeRemoteName(b.sync?.remote) ? b.sync.remote : effectiveSyncSettings(key).remote;
      const f = await fetchRemote(dir, { remote, maxAgeMs: INTERACTIVE_TTL_MS });
      if (!f.ok && (f.kind === 'no-remote' || f.kind === 'bad-remote')) return null;
      // A source of `origin/dev` is measured as `dev` on origin (prBaseBranch).
      const base = await prBaseBranch(dir, b.source, [remote]);
      const st = await syncStatus(dir, { base, remote });
      if (!st.ok) return null;
      if (!st.hasLocal && !st.hasRemote) {
        // Not a branch at all (a tag, or another remote's 'upstream/dev', both accepted by isValidSourceRef):
        // nothing to measure. Only a source that resolves nowhere is "missing", not one git said nothing about.
        if (await isValidSourceRef(dir, b.source).catch(() => true)) return null;
        return { projectKey: key, base: b.source, remote, exists: false, onRemote: false, movedBy: null, stale: !f.ok };
      }
      // Measure from the remote tip recorded at start when there is one: with sync off or a failed
      // fetch, baseSha is a local tip that may already have been behind, and baseSha..remote would
      // count commits that landed BEFORE the run as "since this run started".
      const from = b.sync?.remoteSha || b.baseSha;
      const movedBy = from && st.hasRemote ? await commitsBetween(dir, from, `refs/remotes/${remote}/${base}`) : null;
      return { projectKey: key, base, remote, exists: true, onRemote: st.hasRemote, movedBy, stale: !f.ok };
    });
    return rows.filter(Boolean);
  } catch { return []; /* never block a resume on a read error */ }
}

/**
 * A resume's engine fields: `engine` continues the run on that engine instead of its saved
 * one (the CLI's `worca resume --engine`), `allowUnguardedEngine` the consent that lifts the
 * gate's rule refusals. Unlike runEngineOpts, a named Claude is passed on: without it the
 * harness falls back to the SAVED engine, and "Resume on Claude" of a Codex run would stay
 * on Codex. Nothing named keeps the saved engine and its saved consent.
 * @returns {{ engine?: string, allowUnguardedEngine?: true }}
 */
/** A resume's model override, validated: {} without one; else {model, effort?, modelForAll:true}. @throws {ResumeError} */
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

/** Resume a parked run. A defragment's memory scope is held from its check until the run is registered, or refused. */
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
  if (saved.row.is_test) throw new ResumeError(409, { error: TEST_TRY_RESUME_TEXT });   // D22: nothing resumes a try (a new entry would lack isTest)
  if (workModeOfRow(saved.row) === 'git' && !(await gitState()).available) throw new ResumeError(409, { error: GIT_MISSING.message, code: GIT_MISSING.code });
  // Resume with another model (a usage limit spent on one provider): every remaining step runs on it. It must be a
  // catalog model the run's harness — the one it resumes on — can run (src/shared/connections.mjs).
  const modelOpts = resumeModelOpts(model, effort, engineOpts.engine || saved.resumePoint?.claude?.engine || 'claude');
  if (saved.row.status !== 'paused' && saved.row.status !== 'interrupted') {
    // A paused entry this server still holds for a run settled elsewhere (`worca stop` from a
    // terminal) offers a Resume the row refuses: settle it for its tabs (settleStaleParked). Not
    // while this server's own stop of it is in flight: that stop sends its tabs the frames itself.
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
  // No graph re-validation on RESUME, on purpose: _restoreFromResumePoint never
  // reads the workflow row (beyond the agent nodes' time limits) — the frozen manifest supplies topology and port
  // identity (resolvedFromManifest: snapshot wins), so a template that drifted
  // while the run sat paused cannot strand it. A vanished agent KEY is the one
  // resume-time hazard, and _preflightAgentKeys already refuses it (§9.4).
  const budget = budgetStatus();
  if (budget.blocked) {
    throw new ResumeError(403, { error: 'total cost limit reached', budget });
  }
  // The override (F7) is written once, right before the run is registered (below), after every
  // refusal: a refused resume must not leave cost_cap_override armed. deferOverride (a base
  // check that can still be cancelled) only decides whether that check runs.
  const deferOverride = baseCheck === true && baseAck !== true;
  const pipeCap = budget.pipelineLimitUsd;
  const spentSoFar = Number(saved.row.total_cost_usd || 0);
  if (pipeCap != null && spentSoFar >= pipeCap && ignoreCostCap !== true && !readCostCapOverride(pipelineId)) {
    throw new ResumeError(403, {
      error: 'pipeline cost limit reached', budget, needsOverride: true,
    });
  }

  // Double-resume guard: any live entry already driving this pipeline id.
  const assertNotLive = () => {
    for (const e of ctx.runs.values()) {
      if (e.pipelineId === pipelineId && !['done', 'stopped', 'error', 'paused', 'interrupted'].includes(String(e.status || ''))) {
        throw new ResumeError(400, { error: 'pipeline is already live' });
      }
    }
  };
  assertNotLive();

  // Worktree(s) must still exist (single-project; workspace members are checked
  // inside orchestrator.resume(), which fails fast with the same message).
  const branch = saved.row.branch ? JSON.parse(saved.row.branch) : null;
  if (branch?.worktreeDir && !fs.existsSync(branch.worktreeDir)) {
    throw new ResumeError(400, { error: `worktree missing: ${branch.worktreeDir}` });
  }
  if (branch?.workMode === 'folder' && branch.copyDir && !fs.existsSync(branch.copyDir)) throw new ResumeError(400, { error: `copy missing: ${branch.copyDir}` });

  const { projectDir, workspace } = await resumeTargetDirs(saved);

  // Base check (opt-in, plan D7) BEFORE the team gates, which save acknowledgements and audit
  // lines a cancelled "base moved" confirmation must not leave behind. A memory-defrag run keeps
  // no branch to merge and a workspace scan is read-only (C10): neither is checked or fetched.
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
    // The check can wait on a fetch (up to 8 s): a second Resume may have gone live meanwhile.
    assertNotLive();
  }

  // Team policy gates (design §7): the total cap once per window per home, the pipeline cap once
  // per run. Both soft — `pastTeamCap` (with an optional / required reason) records the choice
  // and lets the resume through; the local gates above stay never-bypassable.
  const teamTarget = workspace ? { workspaceId: workspace.id } : { projectDir };
  const totalGate = await teamTotalGate(teamTarget, { pastTeamCap, reason: policyReason, by, discover: teamRunDiscover(workModeOfRow(saved.row), projectDir) });
  if (totalGate.refusal) throw new ResumeError(totalGate.refusal.status, totalGate.refusal.body);
  const pipeGate = checkTeamPipelineGate(totalGate.caps, { pipelineId, spentSoFar, pastTeamCap, reason: policyReason, by });
  if (pipeGate.blocked) {
    throw new ResumeError(pipeGate.code === 'reason_required' ? 400 : 403, { error: pipeGate.error, code: pipeGate.code, policy: pipeGate.policy, needsPolicyOverride: pipeGate.code === 'team_pipeline' });
  }
  // Who continued past a team cap, and why (the audit timeline; policy_state keeps it too).
  const why = (r) => (r ? ` (reason: ${proseHead(String(r).replace(/[\r\n]+/g, ' '), 300)})` : '');
  if (totalGate.ack) appendAuditById(pipelineId, `Continued past the team total cap${byActor(by)}${why(totalGate.ack.reason)}.`, { actor: by });
  if (pipeGate.fresh) appendAuditById(pipelineId, `Continued past the team cost cap${byActor(by)}${why(pipeGate.reason)}.`, { actor: by });

  const effMock = mock || ctx.serverMockMode();
  const runId = randomUUID();
  // A paused defragment run is not live; another one on the same scope may have started since, or be starting now.
  // Resuming the first would sync its stale mount over the second's work (spec §5 concurrency).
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
    // The network watch keeps a --yes run --yes across its resume (a manual resume does not).
    ...(auto === true ? { auto: true } : {}),
    ...(resumeCause ? { resumeCause } : {}),
    ...(autoLimitResume ? { autoLimitResume: true } : {}),
  });
  // The engine gate's refusals answer here, before the resume is committed, like POST
  // /api/run's: the run stays paused, and the UI can show why and offer the consent when
  // it lifts the refusal. resume() checks them all again.
  const refusal = await orch.engineResumeRefusal();   // every resume: a frozen step may be pinned to another harness
  if (refusal) throw new ResumeError(409, { error: refusal.error, code: 'engine-refused', overridable: refusal.overridable, engine: orch.claude.engine, engines: refusal.engines });
  // The e2b preflight, also before the resume is committed (the kind comes back from the resume point;
  // a local run answers null).
  const execRefusal = orch.execEnvStartRefusal();
  if (execRefusal) throw new ResumeError(409, { error: execRefusal, code: 'exec-env-refused' });

  // A concurrent resume may have registered while the gates above awaited: refuse again, with
  // nothing awaited between this check and runs.set below.
  assertNotLive();

  // A scheduled resume for this run is moot the moment any resume is committed.
  ctx.cancelScheduledResumes(pipelineId, { by, reason: `the run was resumed${byActor(by || 'local')}` });
  if (modelOpts.model) appendAuditById(pipelineId, `Resumed with model ${modelOpts.model} for every remaining step${byActor(by || 'local')}.`, { actor: by });
  // A stop or an archive may have claimed the row while the gates above awaited (claimPausedForStop flips
  // it to stopped atomically, claimForArchive stamps it). Re-read it with NOTHING awaited between here and runs.set, so
  // either the stop sees this entry (stopPausedPipeline's beforeStop, and refuses) or this
  // resume sees the stopped row (and refuses).
  const fresh = readPipelineForResume(pipelineId);
  if (fresh?.row.archived_at) throw new ResumeError(409, { error: 'pipeline is archived' });
  if (!fresh || (fresh.row.status !== 'paused' && fresh.row.status !== 'interrupted')) {
    throw new ResumeError(409, { error: `pipeline is "${fresh ? fresh.row.status : 'gone'}", not resumable` });
  }
  // The last step before the run is registered, after every check made here. orch.resume() can
  // still refuse after it (engine rehydrate and gate, and its claim on the row, which a
  // concurrent resume can win).
  if (ignoreCostCap === true) {
    setCostCapOverride(pipelineId);            // persistent per-pipeline override (F7)
    appendAuditById(pipelineId, `Pipeline cost limit override set${byActor(by)}.`, { actor: by });
  }
  const entry = {
    id: runId,
    orch,
    projectDir,
    // The run keeps its starter across a resume; the resume itself is the last action.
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
  ctx.markResumedRescan(entry);   // before the paused lineage is evicted below
  ctx.wireRun(entry);
  ctx.announceRun(entry);

  // A card-linked run keeps reporting to its chat across the resume: the link
  // row moves to the new runId and a fresh follower takes over (the old one
  // detached on done{paused}). Best-effort per row — chat bookkeeping must never
  // block a resume.
  for (const link of askFindRunLinksByPipeline(pipelineId)) {
    try {
      if (!askUpdateRunLink(link.threadId, link.runId, { runId, status: 'running' })) continue;
      // The card this run started moves with it, so a failure of the resumed run still fails it (cardFailsWithRun).
      const own = link.cardId ? askFindCard(link.threadId, link.cardId) : null;
      if (own && own.block.state === 'started' && own.block.runId === link.runId) ctx.flipCard(link.threadId, link.cardId, { runId });
      // A PR fix-run card follows quietly: it shows the resumed run itself — no "Run resumed" row.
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

  // Evict the superseded paused/interrupted lineage for this pipeline. The old
  // entry is inert (paused), but summarizeRuns() broadcasts EVERY Map entry on
  // each hello — leaving it resurfaces the now-resumed (and possibly already
  // completed) pipeline as a phantom 'Paused' card in Running on reload/reconnect.
  for (const [id, e] of ctx.runs) {
    if (id !== runId && e.pipelineId === pipelineId &&
        (e.status === 'paused' || e.status === 'interrupted')) {
      ctx.runs.delete(id);
    }
  }

  ctx.launchEntry(entry, () => orch.resume(), {
    // Another resume or a stop took the row first: this entry never ran. Drop it quietly (by its
    // own runId, never by pipelineId: the winner shares that), with no error frame.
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
