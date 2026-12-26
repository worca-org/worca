// ui/server/run-control.mjs — what a person does to a run that is going: answer its question, stop it, pause it, send it a
// direction, read its diff so far. A paused run with no live entry is stopped here too.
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
// ---------------------------------------------------------------------------
// Run control actions — ONE implementation shared by the HTTP routes and the
// chat command router (chat-connectivity-design.md §4.6), so answering a gate
// from Discord clears the question card in every browser tab exactly like the
// UI button does (resolvePending is part of the action, not the route).
// ---------------------------------------------------------------------------
/**
 * Resolve a pending question. ONE implementation behind the HTTP route and the
 * chat command router (`chatActions.answer`), so answering from Discord clears the
 * card in every browser tab exactly like the UI button does.
 *
 * Ask forms, gate 3 (ruling X2): `orch.answer` THROWS `Error('invalid answer')`
 * with `code: 'INVALID_ANSWER'` and `errors: [{ path, code, message }]` when the
 * values are refused. That throw is RETHROWN unchanged and must never be caught
 * here — `resolvePending` below must not run, or the question would be cleared in
 * every tab while the run is still waiting on it. Callers (`POST /api/answer` →
 * 422, and P4's CLI + chat) branch on `err.code === 'INVALID_ANSWER'`.
 *
 * Returns whether the answer was taken. The harness returns false for a stale id or an answer
 * its validator refuses; then `resolvePending` does NOT run and the question stays in every tab.
 */
/** `by` = who answered (identity.mjs actorOf / chatActor); the harness stores and audits it. */
function answerRun(runId, id, payload, by = 'local') {
  const entry = ctx.runs.get(runId);
  if (!entry) throw new Error('unknown runId');
  if (!entry.orch.answer(id, payload, by || 'local')) return false;
  ctx.resolvePending(entry, { id, reason: 'answered', by: by || 'local', payload });
  return true;
}
/** `by` = who asked (identity.mjs actorOf / chatActor); recorded on the entry and the run state.
 *  An ENDED entry is left as it is: stopped answers ok (idempotent), done or error is refused (ENDED).
 *  A PAUSED entry has no run loop to abort — orch.stop() would flip its status in memory only
 *  (no done, no persist, no teardown) — so it settles from its saved row (stopPausedPipeline).
 *  An interrupted one is never stopped: it stays resumable. */
async function stopRun(runId, by = 'local') {
  const entry = ctx.runs.get(runId);
  if (!entry) throw new Error('unknown runId');
  // An ended run is final (#1659): a Stop confirmed after the run ended, from a second tab or from chat, writes nothing.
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

/** In-process stops in flight, by pipeline id. A second click, tab or chat command for the same
 *  run joins the stop that is already running: it would otherwise lose the claim (NOT_PAUSED) and
 *  settleStaleParked would tell the tabs "stopped" while the first stop is still tearing down. */
const STOPS_IN_FLIGHT = new Map();

/**
 * Stop a PAUSED run (stop-paused.mjs) — behind POST /api/stop, a paused entry's Stop
 * (stopRun) and chat `/stop *<ref>`. Awaited to the end, so callers report what happened.
 * A run this server paused in this boot keeps its runId: the stopping orchestrator is wired
 * to that entry, so every tab holding it gets state(stopped) + done(stopped) and settles it
 * like a live stop. Otherwise (a restart since, or the CLI paused it) chat and Ask cards are
 * told directly, and the tabs learn from `pipelines-changed`. A second click, tab or chat
 * command for the same run joins the stop already in flight (STOPS_IN_FLIGHT).
 * @returns {Promise<{ok:true, pipelineId:string, runId:string|null, status:'stopped'}>}
 * @throws {StopPausedError}
 */
async function stopPausedPipeline(pipelineId, by = 'local') {
  const running = STOPS_IN_FLIGHT.get(pipelineId);
  if (running) return running;
  const p = stopPausedPipelineOnce(pipelineId, by);
  STOPS_IN_FLIGHT.set(pipelineId, p);
  try { return await p; } finally { STOPS_IN_FLIGHT.delete(pipelineId); }
}

/** An ended status outranks a paused notice (#1659): close the "is paused" problems of runs that have since ended
 *  (a stop here, `worca stop`, chat, a resumed run that finished). Never throws. */
function settleEndedPauseNotices() {
  try {
    if (!resolveEndedPauses()) return;
    ctx.emitChanged('notifications-changed');
    ctx.emitChanged('schedules-changed', 'outcome');
  } catch (err) { console.error(`[worca-ui] ended pause notices: ${err && err.message ? err.message : err}`); }
}

/** One stop of a paused run. Called only through stopPausedPipeline, which joins concurrent stops. */
async function stopPausedPipelineOnce(pipelineId, by = 'local') {
  const parked = () => [...ctx.runs.values()].find((e) => e.pipelineId === pipelineId && e.status === 'paused') || null;
  // A pause still unwinding: its state(paused) frame is out, so the entry reads paused, but its
  // harness is still finishing the pause (the persist, the audit, a forced pause's diff and task-source
  // write-back, then done(paused) and its finally). Let it finish first: two harnesses must never work
  // one run, and its late done(paused) would turn the stopped entry back to paused.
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
        // Synchronous with the claim (stopPausedRun's contract), and resumeRun re-reads the row
        // right before its runs.set: either a resume that went live meanwhile is seen here and
        // wins, or the resume sees the stopped row and refuses.
        for (const e of ctx.runs.values()) {
          if (e.pipelineId === pipelineId && !ctx.SETTLED_RUN.has(String(e.status || ''))) {
            throw new StopPausedError('LIVE', 'pipeline is live: stop its run instead');
          }
        }
        // Read before the entry is re-pointed: nothing that can throw runs after the swap below.
        const links = askFindRunLinksByPipeline(pipelineId);
        entry = parked();
        if (entry) {
          prev = { orch: entry.orch, lastAction: entry.lastAction };   // restored unless the stop lands
          entry.orch = orch;
          entry.lastAction = { kind: 'stop', by: by || 'local', at: new Date().toISOString() };
          // The pause latched it (its done frame): re-arm it so wireRun records the stop on a scheduled run's
          // ticket feed. A waiting run chain opens below, once the stop has committed the work.
          entry._outcomeRecorded = false;
          ctx.wireRun(entry);                     // tab frames + chat notifier, on the same runId
        } else if (!isTestPipeline(pipelineId)) {   // D21: no chat notifier for a test try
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
    // The claim lost (NOT_PAUSED) or never ran (a throw before it, e.g. the database locked past its
    // busy timeout): put the paused orchestrator back on the entry, which a reload snapshots. The
    // stop's own was never rehydrated. A stop whose claim landed has settled it as stopped, and keeps it.
    if (entry && prev && entry.orch?.state?.status !== 'stopped') { entry.orch = prev.orch; entry.lastAction = prev.lastAction; }
    if (['NOT_PAUSED', 'NOT_FOUND'].includes(err?.code)) settleStaleParked(pipelineId);
    throw err;
  }
  ctx.cancelScheduledResumes(pipelineId, { by, reason: `the run was stopped${byActor(by || 'local')}` });
  settleEndedPauseNotices();
  ctx.emitChanged('pipelines-changed', 'stopped');
  // Run chains: a run waiting on this one decides now, not at the next 30 s tick. Not on the stop's done frame: the
  // teardown commits the work after it, and liveProbe holds the chain while the stop is in flight.
  try { if (dependentsOfRun({ pipelineId }).length) setTimeout(() => { void ctx.schedulerTick(); }, 0); }
  catch (err) { console.error(`[worca-ui] chain nudge failed: ${err && err.message ? err.message : err}`); }
  return { ...out, runId: entry ? entry.id : null };
}

/** A paused entry this server still holds for a run that was settled ELSEWHERE (`worca stop`
 *  from a terminal, another server, an archive): its row is no longer parked, so tell the tabs —
 *  state + done on the entry's own runId, the frames a live stop sends — and drop it from
 *  "Needs you", instead of offering a Stop and a Resume the row refuses forever. */
function settleStaleParked(pipelineId) {
  const row = findPipelineRowById(pipelineId);
  const status = row ? row.status : 'stopped';
  // Why: A run resumed by another process has not ended: settled here, its tabs would be told it did.
  if (!ENDED_SET.has(status)) return;   // still parked, or live elsewhere: not ours to settle
  for (const e of ctx.runs.values()) {
    if (e.pipelineId !== pipelineId || e.status !== 'paused') continue;
    e.status = status;
    e.pauseReason = null;
    e.pauseDetail = null;
    // A later subscribe snapshots the entry's orchestrator (sendStateSnapshot): it must read the same.
    if (e.orch && e.orch.state) e.orch.state.status = status;
    ctx.broadcastFor(e, ctx.bufferEvent(e, { type: 'state', status, id: pipelineId }));   // a test try settles, sends nothing (D21)
    ctx.broadcastFor(e, ctx.bufferEvent(e, { type: 'done', status, pipelineDir: null }));
  }
  ctx.syncKeepAwake();
}

/** The paused entries this server holds whose rows another process settled meanwhile (`worca stop`
 *  from a terminal): settle them for the tabs (settleStaleParked). Run before each new tab's hello
 *  and on each scheduler tick, so neither a reload nor an open tab keeps offering a Stop and a
 *  Resume the row refuses. This server's own stop in flight is left alone: its row reads stopped
 *  from the claim on, and its own state + done frames settle the entry. Never throws. */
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

/** Plan 08 (Δ69): what a live run's entry says to the sequence and group readers (run-sequence-state.mjs): { asking }, a
 *  pending question that is not a plan ask; null with no entry, or a settled one other than `paused`. */
function liveAskOf(id) {
  const e = id ? ctx.liveRunEntry(id) : null, status = String(e?.status || ''), pq = e?.pendingQuestion;
  return !e || !e.orch || (ctx.SETTLED_RUN.has(status) && status !== 'paused') ? null : { asking: !!pq && pq.kind !== PLAN_ASK_KIND };
}

// DIRECTIONS_CLOSED (and the reasoning about why `paused` is not in it) lives in
// src/core/directions.mjs, because chat's /direct resolves against the same set.
// It was stated in both places and they drifted: this route accepted a paused run
// while /direct refused it.
/** Append a direction for a run by PIPELINE id (a run that is merely paused
 *  included — a live run's own direct() logs + indexes; otherwise append + index
 *  directly). Throws RUN_FINISHED when nothing will ever read it; returns null
 *  when the run, or its reclaimed run folder, is gone. */
async function postDirection(pipelineId, text, source) {
  const row = findPipelineRowById(pipelineId);
  if (!row) return null;
  // BEFORE the live branch. A finished run stays parked in the runs Map — that is
  // the very reason resolveTarget takes `wantLive` — so liveRunEntry still hands
  // back an orchestrator for a run whose status is done, and its direct() would
  // append and answer 201 for a direction no step will ever read. Putting this
  // check after the live branch made it dead code for every run still in the Map,
  // which is every run anyone would plausibly post to.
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
    // Leave a record, the way RunHarness.direct does. There is no live orchestrator
    // here — no log writer, no emit — so without this a direction posted to a paused
    // run that has left the runs Map (any server restart) shows up in History as
    // `direction:applied` after the resume with nothing saying it was ever posted.
    // That is the same gap the live branch falls back to appendAudit to close.
    await appendAudit(dir, `Direction **${rec.id}** posted (${rec.source}): ${rec.text}`);
    return rec;
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;   // run folder reclaimed → 404, not 500
    throw err;
  }
}

// The run a retained-work route's query names (recovery-patch GET, discard POST), with the store key its files are read
// by. Returns null after writing the error response itself. Archive and restore need no store key: they read the same
// query with parseRunScope alone.
function resolveRunScope(req, res) {
  const { ok, status, error, scope } = parseRunScope(req.query);
  if (!ok) { res.status(status).json({ error }); return null; }
  const key = scope.workspaceId ? `workspaces/${scope.workspaceId}` : (scope.projectKey || projectKey(scope.projectDir));
  return { ...scope, key };
}

// GET /api/runs/:id/live-diff -> { results, patch, untrackedCapped, at } for a run that is
// still in flight: its worktree(s) against the pre-run checkpoint, computed on demand by the
// harness (run-harness.mjs#liveDiff, read-only). `:id` is the runs-Map UUID or the pipeline
// id (liveRunEntry). 404 once the entry is gone (a finished run reads its persisted
// diff through /api/history/:key/:id/diff) or before setup made a worktree. A short
// per-entry cache keeps a polling client from spawning git on every tick.
const LIVE_DIFF_TTL_MS = 3000;
/** A live run entry's diff so far (cached per entry for LIVE_DIFF_TTL_MS), or null when
 *  it has no worktree yet. Shared by the endpoint and Ask's get_run_diff (relay mode). */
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
