import { hostname } from 'node:os';

const DEFAULT_STALE_RUN_MS = 30 * 60 * 1000;
export function staleRunMs() {
  const n = Number(process.env.WORCA_STALE_RUN_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_STALE_RUN_MS;
}

const DEFAULT_HEARTBEAT_STALE_MS = 90 * 1000;
export function heartbeatStaleMs() {
  const n = Number(process.env.WORCA_HEARTBEAT_STALE_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_HEARTBEAT_STALE_MS;
}

export function defaultPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return !!e && e.code === 'EPERM'; }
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
