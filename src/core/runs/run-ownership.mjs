// src/core/runs/run-ownership.mjs — which process drives a run: the claim, the heartbeat, the sweep of runs whose process died, and what a
// resume or a stop of a parked run reads.

import { hostname } from 'node:os';
import { getDb, tx } from '../db.mjs';
import { LIVE, PARKED, sqlStatuses } from '../../shared/run-status.mjs';
import { softWrite } from './run-rows.mjs';
import { rowToState } from './run-state.mjs';

/**
 * The status a stale (crashed/killed) run is reconciled to. Distinct from a user
 * 'stopped' and a real 'error': the owning process died before Orchestrator.run()'s
 * catch/finally could write a terminal status, so the row was frozen at 'running'.
 */
export const INTERRUPTED_STATUS = 'interrupted';

// The statuses a run can be frozen at by a crash are the live ones. 'pausing' is the
// graceful-shutdown window — a crash there is an interruption. 'paused' is NOT
// among them: it is intentional and indefinite, never swept.
const RECONCILE_NON_TERMINAL = LIVE;

/**
 * Staleness window (ms). A non-terminal row older than this AND not live is dead.
 * 30 min is deliberately generous: _persist() advances updated_at only on phase
 * boundaries and on an agent's terminal `result` event (_recordCost) — a single
 * long agent call can be silent for minutes.
 * A window shorter than that risks relabeling a genuinely-live run owned by a
 * CONCURRENT process (CLI+UI share one DB, db.mjs BUSY_TIMEOUT_MS). The user's stuck record is
 * hours/days old, so it is swept immediately regardless. Override via env for tests/ops.
 */
const DEFAULT_STALE_RUN_MS = 30 * 60 * 1000;
function staleRunMs() {
  const n = Number(process.env.WORCA_STALE_RUN_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_STALE_RUN_MS;
}

/** Heartbeat refresh interval (ms): the running process re-stamps heartbeat_at this often. */
export const HEARTBEAT_INTERVAL_MS = 30 * 1000;

/**
 * Heartbeat staleness window (ms). A running/pausing row whose heartbeat_at is older than
 * this is treated as dead regardless of host — the heartbeat arm is the authoritative liveness
 * signal and handles PID reuse (a reused pid reads "alive" from probe, but heartbeat went cold
 * when the original process died). 90s ≫ the 30s interval, so two missed beats are tolerated.
 */
const DEFAULT_HEARTBEAT_STALE_MS = 90 * 1000;
function heartbeatStaleMs() {
  const n = Number(process.env.WORCA_HEARTBEAT_STALE_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_HEARTBEAT_STALE_MS;
}

/**
 * Default pid liveness probe. kill(pid,0) sends no signal — probes existence/permission only.
 * EPERM => the pid exists but is owned by another user (alive). ESRCH / any other error => dead.
 * Non-int / <=0 => dead. CALLER MUST gate this on owner_host === thisHost.
 * @param {number} pid
 * @returns {boolean}
 */
function defaultPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return !!e && e.code === 'EPERM'; }
}

/**
 * Stamp ownership when a process starts driving a run: owner_pid/owner_host + initial heartbeat.
 * Status-guarded so it never resurrects a terminal row. Best-effort.
 * @param {string} pipelineId
 * @param {{ pid?:number, host?:string, now?:number }} [opts]
 */
export function claimPipelineOwnership(pipelineId, { pid = process.pid, host = hostname(), now = Date.now() } = {}) {
  if (!pipelineId) return;
  softWrite('ownership claim', pipelineId, () => {
    tx(() => {
      getDb().prepare(`
        UPDATE pipelines SET owner_pid = ?, owner_host = ?, heartbeat_at = ?
        WHERE id = ? AND status IN ('running', 'pausing')
      `).run(pid, host, new Date(now).toISOString(), pipelineId);
    });
  });
}

/**
 * Claim a PAUSED run for a stop (stop-paused.mjs): ONE atomic UPDATE flips it to
 * `stopped` and drops its resume point, so a racing resume (resumeRun re-reads the row
 * before it goes live) or a second stop loses — across processes too, SQLite serializes
 * the write. False when the row is anything else by now (resumed, stopped, interrupted,
 * archived, gone): the caller lost and must not touch it. An interrupted row never
 * passes — it stays resumable.
 * @param {string} pipelineId
 * @returns {boolean} true only for the caller that flipped it
 */
export function claimPausedForStop(pipelineId) {
  if (!pipelineId) return false;
  const r = getDb().prepare(`
    UPDATE pipelines SET status = 'stopped', resume_point = NULL, updated_at = ?
    WHERE id = ? AND status = 'paused' AND archived_at IS NULL
  `).run(new Date().toISOString(), pipelineId);
  return r.changes === 1;
}

/**
 * Take a parked run over for a resume — claimPausedForStop's twin: ONE atomic UPDATE flips the
 * row to `running` and stamps this process as its owner, but only for a parked row (paused or
 * interrupted) that is not archived: any other status (running, pausing, stopped, done, error), including a row another
 * resume already claimed, is refused untouched. A resume and a stop (or an archive) of one paused run, in this process or two,
 * can then never both win: whichever UPDATE lands first decides, and the other sees the row it left. True when
 * there is no row (the caller's snapshot is all there is), false when the caller lost.
 * @param {string} pipelineId
 * @returns {boolean}
 */
export function claimForResume(pipelineId, { pid = process.pid, host = hostname(), now = Date.now() } = {}) {
  if (!pipelineId) return true;
  const ts = new Date(now).toISOString();
  const r = getDb().prepare(`
    UPDATE pipelines SET status = 'running', owner_pid = ?, owner_host = ?, heartbeat_at = ?, updated_at = ?
    WHERE id = ? AND status IN (${sqlStatuses(PARKED)}) AND archived_at IS NULL
  `).run(pid, host, ts, ts, pipelineId);
  return r.changes === 1 || !getDb().prepare('SELECT 1 FROM pipelines WHERE id = ?').get(pipelineId);
}

/**
 * Take a run for its archive, in ONE atomic UPDATE like the two above: from the stamp on, no resume and no stop gets the row,
 * so none goes on in a folder the archive is removing. Null when the run is live, archived already or gone: the caller lost.
 * @param {string} pipelineId
 * @returns {string|null} the `archived_at` it wrote, which dropArchiveClaim takes back when the archive fails
 */
export function claimForArchive(pipelineId) {
  const at = new Date().toISOString();
  const r = getDb().prepare(`
    UPDATE pipelines SET archived_at = ?
    WHERE id = ? AND archived_at IS NULL AND lower(coalesce(status, '')) NOT IN (${LIVE.map(() => '?').join(', ')})
  `).run(at, pipelineId, ...LIVE);
  return r.changes === 1 ? at : null;
}

/** The archive failed half way: the run is back in the list, to archive again. */
export function dropArchiveClaim(pipelineId, claim) {
  getDb().prepare('UPDATE pipelines SET archived_at = NULL WHERE id = ? AND archived_at = ?').run(pipelineId, claim);
}

/**
 * Lightweight heartbeat tick: refresh heartbeat_at ONLY. Status-guarded so a beat that fires
 * after a terminal write is a no-op. Returns the number of rows updated (0 or 1).
 * @param {string} pipelineId
 * @param {{ now?:number }} [opts]
 * @returns {number}
 */
export function touchHeartbeat(pipelineId, { now = Date.now() } = {}) {
  if (!pipelineId) return 0;
  try {
    return getDb().prepare(`
      UPDATE pipelines SET heartbeat_at = ?
      WHERE id = ? AND status IN ('running', 'pausing')
    `).run(new Date(now).toISOString(), pipelineId).changes;
  } catch { return 0; }
}

/**
 * Drop ownership/heartbeat (NULL all three) when a run reaches any terminal/paused status.
 * Unconditional by status (the run is over); best-effort.
 * @param {string} pipelineId
 */
export function clearPipelineOwnership(pipelineId) {
  if (!pipelineId) return;
  softWrite('ownership release', pipelineId, () => {
    tx(() => {
      getDb().prepare(
        'UPDATE pipelines SET owner_pid = NULL, owner_host = NULL, heartbeat_at = NULL WHERE id = ?',
      ).run(pipelineId);
    });
  });
}

/**
 * Decide whether a non-terminal row is dead. Three arms (first match wins):
 *
 *   Arm 1 (PID, same-host dead detection):
 *     owner_host === thisHost && owner_pid set && pid NOT alive → dead immediately.
 *
 *   Arm 2 (Heartbeat — authoritative, handles PID reuse):
 *     heartbeat_at set && older than hbStaleMs → dead.
 *     Fires for ANY row (any host), including same-host rows where pid appears alive.
 *     A reused pid reads "alive" from probe but the original process's heartbeat went cold.
 *
 *   Arm 3 (Legacy time window, ownerless rows only):
 *     No heartbeat_at AND no owner_pid AND COALESCE(updated_at,started_at) < cutoff → dead.
 *     Preserves today's behavior for pre-v10 rows. NULL-timestamp ownerless rows return false.
 *
 * @param {object} row
 * @param {{ host?:string, now?:number, staleMs?:number, hbStaleMs?:number, pidAlive?:(pid:number)=>boolean }} [ctx]
 *        All defaulted (house values); the control CLI calls it with just a row.
 * @returns {boolean}
 */
export function isDeadOwner(row, { host = hostname(), now = Date.now(), staleMs = staleRunMs(), hbStaleMs = heartbeatStaleMs(), pidAlive = defaultPidAlive } = {}) {
  const ownedHere = row.owner_host === host && row.owner_pid != null;

  // Arm 1: dead pid on this host → dead immediately.
  if (ownedHere && !pidAlive(row.owner_pid)) return true;

  // Arm 2: heartbeat arm — authoritative, covers cross-host and same-host PID reuse.
  if (row.heartbeat_at != null) {
    const beat = Date.parse(row.heartbeat_at);
    return Number.isFinite(beat) && (now - beat) > hbStaleMs;
  }

  // Arm 3: legacy ownerless rows (both owner_pid and heartbeat_at are NULL).
  if (row.owner_pid == null) {
    const ts = Date.parse(row.updated_at || row.started_at || '');
    return Number.isFinite(ts) && ts < (now - staleMs);
  }

  // owner_pid set on another host, no heartbeat: leave for that host's sweep.
  return false;
}

/**
 * Flip stale/crashed non-terminal pipeline rows (created/starting/running/pausing) to
 * INTERRUPTED. Uses three-arm liveness detection (PID + heartbeat + legacy time). Rows in
 * `liveIds` (live in THIS process) are never touched. The status-guarded UPDATE also NULLs
 * the owner columns so a reclassified row is clean and idempotent.
 *
 * @param {{ host?:string, staleMs?:number, hbStaleMs?:number, liveIds?:string[], now?:number, pidAlive?:Function }} [opts]
 * @returns {{ reconciled:number, ids:string[] }}
 */
export function reconcileStaleRunning({
  host = hostname(), staleMs = staleRunMs(), hbStaleMs = heartbeatStaleMs(),
  liveIds = [], now = Date.now(),
  pidAlive = defaultPidAlive,
} = {}) {
  const live = new Set(liveIds.filter(Boolean));
  const placeholders = RECONCILE_NON_TERMINAL.map(() => '?').join(', ');

  // Read ALL non-terminal rows (no SQL time pre-filter: the PID arm must see fresh rows).
  // In normal operation non-terminal rows are near-zero, so this is cheap.
  const rows = getDb().prepare(`
    SELECT id, status, updated_at, started_at, owner_pid, owner_host, heartbeat_at
    FROM pipelines
    WHERE status IN (${placeholders})
  `).all(...RECONCILE_NON_TERMINAL);

  const candidates = rows
    .filter((r) => !live.has(r.id) && isDeadOwner(r, { host, now, staleMs, hbStaleMs, pidAlive }))
    .map((r) => r.id);
  if (candidates.length === 0) return { reconciled: 0, ids: [] };

  // Status-guarded UPDATE. Also NULLs the owner columns so reclassified rows are clean.
  // heartbeat_at STAYS: it is the last time the dead process was seen alive, and resume()
  // measures the interrupted run's parked time (and closes its step clocks) from it. Nothing
  // reads it on a non-running row otherwise; claimPipelineOwnership re-stamps it on resume.
  return tx(() => {
    const upd = getDb().prepare(
      `UPDATE pipelines SET status = ?, owner_pid = NULL, owner_host = NULL
       WHERE id = ? AND status IN (${placeholders})`);
    const flipped = [];
    for (const id of candidates) {
      const info = upd.run(INTERRUPTED_STATUS, id, ...RECONCILE_NON_TERMINAL);
      if (info.changes > 0) flipped.push(id);
    }
    return { reconciled: flipped.length, ids: flipped };
  });
}

/**
 * The ids of a workspace's active runs (created / starting / running / pausing) owned by ANOTHER
 * live process — the CLI, a second UI — that a server's own runs map cannot see. A row this
 * process owns, or one in `liveIds` (the server's in-process runs), is left out; so is an
 * unclaimed row (no owner yet). Call reconcileStaleRunning first: a crashed owner's row is then
 * 'interrupted' and never counts.
 * @param {string} workspaceKey
 * @param {{liveIds?:string[], pid?:number, host?:string}} [opts]
 * @returns {string[]}
 */
export function foreignActiveWorkspaceRuns(workspaceKey, { liveIds = [], pid = process.pid, host = hostname() } = {}) {
  const live = new Set(liveIds.filter(Boolean));
  const placeholders = RECONCILE_NON_TERMINAL.map(() => '?').join(', ');
  return getDb().prepare(`
    SELECT id, owner_pid, owner_host FROM pipelines
    WHERE workspace_key = ? AND archived_at IS NULL AND status IN (${placeholders}) AND owner_pid IS NOT NULL
  `).all(workspaceKey, ...RECONCILE_NON_TERMINAL)
    .filter((r) => !live.has(r.id) && !(r.owner_pid === pid && r.owner_host === host))
    .map((r) => r.id);
}

/**
 * Load everything resume (and a paused run's stop) needs for one pipeline: the raw
 * pipelines row, the parsed resume_point, the saved steps (camelCase via rowToState,
 * sessionId included) and the full rowToState snapshot (`state`).
 * Returns null when the id is unknown. Pure read — no status checks here (callers
 * guard on row.status).
 */
export function readPipelineForResume(pipelineId) {
  const row = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(pipelineId);
  if (!row) return null;
  let resumePoint = null;
  try {
    resumePoint = row.resume_point ? JSON.parse(row.resume_point) : null;
  } catch {
    resumePoint = null;
  }
  const state = rowToState(row);
  return { row, resumePoint, steps: state?.steps || [], state };
}

/** Paused / interrupted runs whose resume point carries a network outage (the server's network watch). */
export function listNetworkWaitRuns() {
  const rows = getDb().prepare(`SELECT id, status, resume_point FROM pipelines
    WHERE status IN (${sqlStatuses(PARKED)}) AND archived_at IS NULL AND is_test IS NULL   -- D22: the network watch never resumes a try
      AND json_extract(resume_point, '$.network.since') IS NOT NULL`).all();
  const out = [];
  for (const r of rows) {
    try { out.push({ id: r.id, status: r.status, resumePoint: JSON.parse(r.resume_point) }); } catch { /* a corrupt point is never resumed */ }
  }
  return out;
}

/** Runs paused on a provider's usage limit (the usage rings' pause override): `[{ engine, resetsAt, pausedAt }]` in ms.
 *  Only live, paused rows whose resume point says `usage_limit` with a known `limitEngine`; `resetsAt` is null when the
 *  point carries no reset time. */
export function listUsageLimitPauses() {
  const rows = getDb().prepare(`SELECT updated_at,
      json_extract(resume_point, '$.limitEngine') AS limit_engine,
      json_extract(resume_point, '$.limitResetAt') AS limit_reset_at
    FROM pipelines
    WHERE status = 'paused' AND archived_at IS NULL AND deleted_at IS NULL AND json_valid(resume_point)
      AND json_extract(resume_point, '$.pauseReason') = 'usage_limit'
      AND json_extract(resume_point, '$.limitEngine') IN ('claude', 'codex', 'gemini')`).all();
  const ms = (v) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
  return rows.map((r) => ({ engine: r.limit_engine, resetsAt: ms(r.limit_reset_at), pausedAt: ms(r.updated_at) }));
}
