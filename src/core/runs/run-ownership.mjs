import { hostname } from 'node:os';
import { getDb, tx } from '../db.mjs';
import { LIVE, PARKED, sqlStatuses } from '../../shared/run-status.mjs';
import { softWrite } from './run-rows.mjs';
import { rowToState } from './run-state.mjs';

export const INTERRUPTED_STATUS = 'interrupted';

const RECONCILE_NON_TERMINAL = LIVE;

const DEFAULT_STALE_RUN_MS = 30 * 60 * 1000;
function staleRunMs() {
  const n = Number(process.env.WORCA_STALE_RUN_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_STALE_RUN_MS;
}

export const HEARTBEAT_INTERVAL_MS = 30 * 1000;

// Why: Below two missed beats a busy but live run counts as dead, and a second process may resume it.
const DEFAULT_HEARTBEAT_STALE_MS = 90 * 1000;
function heartbeatStaleMs() {
  const n = Number(process.env.WORCA_HEARTBEAT_STALE_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_HEARTBEAT_STALE_MS;
}

function defaultPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  // Why: EPERM: the process is there but belongs to another OS user; read as dead, its live run would be ended.
  catch (e) { return !!e && e.code === 'EPERM'; }
}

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

// Why: One UPDATE, no read before it: two processes may claim the same run at the same moment.
export function claimPausedForStop(pipelineId) {
  if (!pipelineId) return false;
  const r = getDb().prepare(`
    UPDATE pipelines SET status = 'stopped', resume_point = NULL, updated_at = ?
    WHERE id = ? AND status = 'paused' AND archived_at IS NULL
  `).run(new Date().toISOString(), pipelineId);
  return r.changes === 1;
}

// Why: Keep the check inside the UPDATE: another process can stop, archive or resume this run at the same time.
export function claimForResume(pipelineId, { pid = process.pid, host = hostname(), now = Date.now() } = {}) {
  if (!pipelineId) return true;
  const ts = new Date(now).toISOString();
  const r = getDb().prepare(`
    UPDATE pipelines SET status = 'running', owner_pid = ?, owner_host = ?, heartbeat_at = ?, updated_at = ?
    WHERE id = ? AND status IN (${sqlStatuses(PARKED)}) AND archived_at IS NULL
  `).run(pid, host, ts, ts, pipelineId);
  return r.changes === 1 || !getDb().prepare('SELECT 1 FROM pipelines WHERE id = ?').get(pipelineId);
}

export function claimForArchive(pipelineId) {
  const at = new Date().toISOString();
  const r = getDb().prepare(`
    UPDATE pipelines SET archived_at = ?
    WHERE id = ? AND archived_at IS NULL AND lower(coalesce(status, '')) NOT IN (${LIVE.map(() => '?').join(', ')})
  `).run(at, pipelineId, ...LIVE);
  return r.changes === 1 ? at : null;
}

export function dropArchiveClaim(pipelineId, claim) {
  getDb().prepare('UPDATE pipelines SET archived_at = NULL WHERE id = ? AND archived_at = ?').run(pipelineId, claim);
}

export function touchHeartbeat(pipelineId, { now = Date.now() } = {}) {
  if (!pipelineId) return 0;
  try {
    return getDb().prepare(`
      UPDATE pipelines SET heartbeat_at = ?
      WHERE id = ? AND status IN ('running', 'pausing')
    `).run(new Date(now).toISOString(), pipelineId).changes;
  } catch { return 0; }
}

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

export function isDeadOwner(row, { host = hostname(), now = Date.now(), staleMs = staleRunMs(), hbStaleMs = heartbeatStaleMs(), pidAlive = defaultPidAlive } = {}) {
  const ownedHere = row.owner_host === host && row.owner_pid != null;

  if (ownedHere && !pidAlive(row.owner_pid)) return true;

  if (row.heartbeat_at != null) {
    const beat = Date.parse(row.heartbeat_at);
    return Number.isFinite(beat) && (now - beat) > hbStaleMs;
  }

  if (row.owner_pid == null) {
    const ts = Date.parse(row.updated_at || row.started_at || '');
    return Number.isFinite(ts) && ts < (now - staleMs);
  }

  return false;
}

export function reconcileStaleRunning({
  host = hostname(), staleMs = staleRunMs(), hbStaleMs = heartbeatStaleMs(),
  liveIds = [], now = Date.now(),
  pidAlive = defaultPidAlive,
} = {}) {
  const live = new Set(liveIds.filter(Boolean));
  const placeholders = RECONCILE_NON_TERMINAL.map(() => '?').join(', ');

  const rows = getDb().prepare(`
    SELECT id, status, updated_at, started_at, owner_pid, owner_host, heartbeat_at
    FROM pipelines
    WHERE status IN (${placeholders})
  `).all(...RECONCILE_NON_TERMINAL);

  const candidates = rows
    .filter((r) => !live.has(r.id) && isDeadOwner(r, { host, now, staleMs, hbStaleMs, pidAlive }))
    .map((r) => r.id);
  if (candidates.length === 0) return { reconciled: 0, ids: [] };

  // Why: Keep the status check: the run can end in its own process after the
  // read above, and would then read as interrupted.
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

export function listNetworkWaitRuns() {
  const rows = getDb().prepare(`SELECT id, status, resume_point FROM pipelines
    WHERE status IN (${sqlStatuses(PARKED)}) AND archived_at IS NULL AND is_test IS NULL   -- D22: the network watch never resumes a try
      AND json_extract(resume_point, '$.network.since') IS NOT NULL`).all();
  const out = [];
  for (const r of rows) {
    try { out.push({ id: r.id, status: r.status, resumePoint: JSON.parse(r.resume_point) }); } catch {}
  }
  return out;
}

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
