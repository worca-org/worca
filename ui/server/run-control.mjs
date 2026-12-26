import { stopPausedRun, StopPausedError } from '../../src/core/stop-paused.mjs';
import { isTestPipeline, findPipelineRowById, runDirForRow } from '../../src/core/runs/run-rows.mjs';
import { resolveEndedPauses } from '../../src/core/notifications.mjs';
import { recordArtifact } from '../../src/core/runs/artifact-index.mjs';
import { appendAudit } from '../../src/core/runs/run-record.mjs';
import { appendDirection, DIRECTIONS_KIND, DIRECTIONS_FILE, DIRECTIONS_CLOSED } from '../../src/core/directions.mjs';
import { projectDirForKey } from '../../src/core/run-resume.mjs';
import { findRunLinksByPipeline as askFindRunLinksByPipeline } from '../../src/core/ask/store.mjs';
import { byActor } from '../../src/core/identity.mjs';
import { TEST_TRY_PAUSE_TEXT } from '../../src/core/workflow-tests/start.mjs';
import { PLAN_ASK_KIND } from '../../src/shared/ask-kinds.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { dependentsOfRun } from '../../src/core/scheduler.mjs';
import { ENDED_SET } from '../../src/shared/run-status.mjs';
import { parseRunScope } from '../routes/http.mjs';

export function createRunControl(ctx) {
function answerRun(runId, id, payload, by = 'local') {
  const entry = ctx.runs.get(runId);
  if (!entry) throw new Error('unknown runId');
  if (!entry.orch.answer(id, payload, by || 'local')) return false;
  ctx.resolvePending(entry, { id, reason: 'answered', by: by || 'local', payload });
  return true;
}
async function stopRun(runId, by = 'local') {
  const entry = ctx.runs.get(runId);
  if (!entry) throw new Error('unknown runId');
  if (entry.status === 'stopped') return { ok: true };
  if (ENDED_SET.has(entry.status)) throw new StopPausedError('ENDED', 'the run has already finished');
  if (entry.status === 'paused' && entry.pipelineId) return stopPausedPipeline(entry.pipelineId, by);
  if (entry.status === 'interrupted') {
    throw new StopPausedError('INTERRUPTED', 'pipeline is interrupted. It stays resumable, and only a paused run can be stopped');
  }
  entry.lastAction = { kind: 'stop', by: by || 'local', at: new Date().toISOString() };
  entry.orch.stop(entry.lastAction.by);
  entry.status = 'stopped';
  if (entry.pipelineId) ctx.cancelScheduledResumes(entry.pipelineId, { by, reason: `the run was stopped${byActor(by || 'local')}` });
  ctx.resolvePending(entry, { reason: 'stopped' });
  ctx.syncKeepAwake();
  return { ok: true };
}
function pauseRun(runId, by = 'local') {
  const entry = ctx.runs.get(runId);
  if (!entry) throw new Error('unknown runId');
  if (entry.isTest) throw Object.assign(new Error(TEST_TRY_PAUSE_TEXT), { code: 'TEST_TRY' });
  const ok = typeof entry.orch?.pause === 'function' && entry.orch.pause(by || 'local');
  if (!ok) throw Object.assign(new Error('cannot pause in the current state'), { code: 'CANNOT_PAUSE' });
  entry.lastAction = { kind: 'pause', by: by || 'local', at: new Date().toISOString() };
  entry.status = 'pausing';
  ctx.resolvePending(entry, { reason: 'paused' });
  ctx.syncKeepAwake();
}

const STOPS_IN_FLIGHT = new Map();

async function stopPausedPipeline(pipelineId, by = 'local') {
  const running = STOPS_IN_FLIGHT.get(pipelineId);
  if (running) return running;
  const p = stopPausedPipelineOnce(pipelineId, by);
  STOPS_IN_FLIGHT.set(pipelineId, p);
  try { return await p; } finally { STOPS_IN_FLIGHT.delete(pipelineId); }
}

function settleEndedPauseNotices() {
  try {
    if (!resolveEndedPauses()) return;
    ctx.emitChanged('notifications-changed');
    ctx.emitChanged('schedules-changed', 'outcome');
  } catch (err) { console.error(`[worca-ui] ended pause notices: ${err && err.message ? err.message : err}`); }
}

async function stopPausedPipelineOnce(pipelineId, by = 'local') {
  const parked = () => [...ctx.runs.values()].find((e) => e.pipelineId === pipelineId && e.status === 'paused') || null;
  const unwinding = parked();
  if (unwinding && !unwinding.settled && unwinding.launch) await unwinding.launch.catch(() => {});
  let entry = null;
  let prev = null;
  let out;
  try {
    out = await stopPausedRun(pipelineId, {
      by: by || 'local',
      agentsDir: ctx.AGENTS_DIR,
      // Why: A mock run on a real server must stop as one too: a real stop sends team metrics.
      claude: { mock: ctx.serverMockMode() || !!parked()?.orch?.claude?.mock },
      projectDirFor: projectDirForKey,
      beforeStop: (orch) => {
        for (const e of ctx.runs.values()) {
          if (e.pipelineId === pipelineId && !ctx.SETTLED_RUN.has(String(e.status || ''))) {
            throw new StopPausedError('LIVE', 'pipeline is live: stop its run instead');
          }
        }
        const links = askFindRunLinksByPipeline(pipelineId);
        entry = parked();
        if (entry) {
          prev = { orch: entry.orch, lastAction: entry.lastAction };
          entry.orch = orch;
          entry.lastAction = { kind: 'stop', by: by || 'local', at: new Date().toISOString() };
          entry._outcomeRecorded = false;
          ctx.wireRun(entry);
        } else if (!isTestPipeline(pipelineId)) {
          try { ctx.chatNotifier.attach(orch, { runId: pipelineId }); }
          catch (err) { console.error(`[worca-ui] chat notifier attach failed: ${err && err.message ? err.message : err}`); }
        }
        for (const link of links) {
          try { ctx.attachAskFollower(orch, { threadId: link.threadId, runId: link.runId, cardId: link.cardId }); }
          catch (err) { console.error(`[worca-ui] ask follower attach failed: ${err && err.message ? err.message : err}`); }
        }
      },
    });
  } catch (err) {
    if (entry && prev && entry.orch?.state?.status !== 'stopped') { entry.orch = prev.orch; entry.lastAction = prev.lastAction; }
    if (['NOT_PAUSED', 'NOT_FOUND'].includes(err?.code)) settleStaleParked(pipelineId);
    throw err;
  }
  ctx.cancelScheduledResumes(pipelineId, { by, reason: `the run was stopped${byActor(by || 'local')}` });
  settleEndedPauseNotices();
  ctx.emitChanged('pipelines-changed', 'stopped');
  try { if (dependentsOfRun({ pipelineId }).length) setTimeout(() => { void ctx.schedulerTick(); }, 0); }
  catch (err) { console.error(`[worca-ui] chain nudge failed: ${err && err.message ? err.message : err}`); }
  return { ...out, runId: entry ? entry.id : null };
}

function settleStaleParked(pipelineId) {
  const row = findPipelineRowById(pipelineId);
  const status = row ? row.status : 'stopped';
  // Why: A run resumed by another process has not ended: settled here, its tabs would be told it did.
  if (!ENDED_SET.has(status)) return;
  for (const e of ctx.runs.values()) {
    if (e.pipelineId !== pipelineId || e.status !== 'paused') continue;
    e.status = status;
    e.pauseReason = null;
    e.pauseDetail = null;
    if (e.orch && e.orch.state) e.orch.state.status = status;
    ctx.broadcastFor(e, ctx.bufferEvent(e, { type: 'state', status, id: pipelineId }));
    ctx.broadcastFor(e, ctx.bufferEvent(e, { type: 'done', status, pipelineDir: null }));
  }
  ctx.syncKeepAwake();
}

function settleStaleParkedEntries() {
  try {
    const ids = new Set();
    for (const e of ctx.runs.values()) {
      if (e.status === 'paused' && e.pipelineId && !STOPS_IN_FLIGHT.has(e.pipelineId)) ids.add(e.pipelineId);
    }
    for (const id of ids) {
      const row = findPipelineRowById(id);
      if (row && ENDED_SET.has(row.status)) settleStaleParked(id);
    }
  } catch (err) { console.error(`[worca-ui] stale paused entries: ${err && err.message ? err.message : err}`); }
}

function liveAskOf(id) {
  const e = id ? ctx.liveRunEntry(id) : null, status = String(e?.status || ''), pq = e?.pendingQuestion;
  return !e || !e.orch || (ctx.SETTLED_RUN.has(status) && status !== 'paused') ? null : { asking: !!pq && pq.kind !== PLAN_ASK_KIND };
}

async function postDirection(pipelineId, text, source) {
  const row = findPipelineRowById(pipelineId);
  if (!row) return null;
  if (row.archived_at || DIRECTIONS_CLOSED.has(String(row.status || ''))) {
    const err = new Error('run is finished; a direction would never be read');
    err.code = 'RUN_FINISHED';
    throw err;
  }
  const live = ctx.liveRunEntry(row.id);
  if (live?.orch && typeof live.orch.direct === 'function') return live.orch.direct(text, source);
  try {
    const dir = await runDirForRow(row);
    const rec = await appendDirection(dir, { text, source });
    recordArtifact(row.id, DIRECTIONS_KIND, DIRECTIONS_FILE);
    await appendAudit(dir, `Direction **${rec.id}** posted (${rec.source}): ${rec.text}`);
    return rec;
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function resolveRunScope(req, res) {
  const { ok, status, error, scope } = parseRunScope(req.query);
  if (!ok) { res.status(status).json({ error }); return null; }
  const key = scope.workspaceId ? `workspaces/${scope.workspaceId}` : (scope.projectKey || projectKey(scope.projectDir));
  return { ...scope, key };
}

const LIVE_DIFF_TTL_MS = 3000;
async function liveDiffOf(entry) {
  const now = Date.now();
  const cached = entry._liveDiff;
  if (cached && now - cached.at < LIVE_DIFF_TTL_MS) return cached;
  const out = await entry.orch.liveDiff();
  if (!out) return null;
  entry._liveDiff = { ...out, at: now };
  return entry._liveDiff;
}

return {
  answerRun, stopRun, pauseRun, STOPS_IN_FLIGHT, stopPausedPipeline, settleEndedPauseNotices, settleStaleParked, settleStaleParkedEntries, liveAskOf, postDirection,
  resolveRunScope, liveDiffOf,
};
}
