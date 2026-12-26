import { statfs } from 'node:fs/promises';
import { prepare, getDb } from './db.mjs';
import { AFTER_RUN_AT } from './scheduler.mjs';
import { ENDED, LIVE_SET, sqlStatuses } from '../shared/run-status.mjs';

export const HEARTBEAT_INTERVAL_MS = 60_000;
export const FIRST_BEAT_DELAY_MS = 5_000;
export const POST_TIMEOUT_MS = 10_000;
export const MIN_FREE_DISK_RATIO = 0.05;

export const PIPELINE_KEYS = Object.freeze(['running', 'waiting', 'done', 'failed', 'stopped']);
const TODAY_KEYS = Object.freeze(['done', 'failed', 'stopped']);

const NOT_PIPELINES = new Set(['agentgen', 'scriptbench', 'action']);
const STOP_PAUSES = new Set(['drain', 'user']);

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function heartbeatConfig(env = process.env) {
  const url = String(env.WORCA_HEARTBEAT_URL || '').trim();
  const token = String(env.WORCA_HEARTBEAT_TOKEN || '').trim();
  if (!url || !token) return null;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname))) return { url: u.href, token };
  } catch {}
  return { error: 'WORCA_HEARTBEAT_URL must be an https URL (http only for localhost): no heartbeat is sent' };
}

export function classifyLiveRun(r) {
  if (!r || NOT_PIPELINES.has(r.kind)) return null;
  const s = String(r.status || '').toLowerCase();
  if (LIVE_SET.has(s)) return r.pendingQuestion ? 'waiting' : 'running';
  if (s === 'paused') {
    if (r.pendingQuestion) return 'waiting';
    return r.pauseReason && !STOP_PAUSES.has(r.pauseReason) ? 'waiting' : 'stopped';
  }
  return null;
}

function dbBucket(status) {
  switch (status) {
    case 'done': return 'done';
    case 'error': return 'failed';
    case 'stopped': case 'paused': case 'interrupted': return 'stopped';
    default: return LIVE_SET.has(status) ? 'stopped' : null;
  }
}

export function dbPipelineCounts({ excludeIds = [] } = {}) {
  const ex = [...new Set(excludeIds.filter(Boolean).map(String))];
  const ph = ex.map(() => '?').join(',');
  const rows = prepare(`SELECT status, COUNT(*) AS n FROM pipelines WHERE archived_at IS NULL
    ${ex.length ? `AND id NOT IN (${ph})` : ''} GROUP BY status`).all(...ex);
  const out = Object.fromEntries(PIPELINE_KEYS.map((k) => [k, 0]));
  for (const { status, n } of rows) {
    const b = dbBucket(status);
    if (b) out[b] += Number(n) || 0;
  }
  return out;
}

export function todayCounts({ now = Date.now() } = {}) {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
  const rows = prepare(`SELECT status, COUNT(*) AS n FROM pipelines
    WHERE status IN (${sqlStatuses(ENDED)}) AND COALESCE(updated_at, started_at) >= ? GROUP BY status`).all(start);
  const out = { done: 0, failed: 0, stopped: 0 };
  for (const { status, n } of rows) out[status === 'error' ? 'failed' : status] += Number(n) || 0;
  return out;
}

export function nextScheduledAt() {
  const row = prepare(`SELECT MIN(run_at) AS at FROM scheduled_runs WHERE status = 'scheduled' AND run_at < ?`).get(AFTER_RUN_AT);
  const ms = row?.at ? Date.parse(row.at) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function dbWritable(db = getDb()) {
  try {
    // Why: A plain BEGIN takes no write lock in SQLite, so a read-only database would count as writable.
    db.exec('BEGIN IMMEDIATE');
    db.exec('ROLLBACK');
    return true;
  } catch {
    // Why: When BEGIN failed, ROLLBACK throws too: uncaught, a broken database would never be reported.
    try { db.exec('ROLLBACK'); } catch {}
    return false;
  }
}

export async function diskNearlyFull(dir, statfsImpl = statfs) {
  try {
    const s = await statfsImpl(dir);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    return total > 0 && free / total < MIN_FREE_DISK_RATIO;
  } catch {
    return false;
  }
}

export function buildHeartbeatBody({ liveRuns = [], dbCounts = null, version, nextScheduledAt: next = null, signals = {}, busy = {}, today = null }) {
  const pipelines = Object.fromEntries(PIPELINE_KEYS.map((k) => [k, Number(dbCounts?.[k]) || 0]));
  let active = false;
  for (const r of liveRuns) {
    const b = classifyLiveRun(r);
    if (b) pipelines[b] += 1;
    if (LIVE_SET.has(String(r?.status || '').toLowerCase())) active = true;
  }
  const health = Object.values(signals).some(Boolean) ? 'degraded' : 'ok';
  const suspendable = !active && !Object.values(busy).some((v) => (typeof v === 'number' ? v > 0 : !!v));
  return {
    health,
    version: String(version || 'unknown').slice(0, 64),
    pipelines,
    nextScheduledAt: Number.isInteger(next) && next >= 0 ? next : null,
    suspendable,
    today: Object.fromEntries(TODAY_KEYS.map((k) => [k, Number(today?.[k]) || 0])),
  };
}

export function startPlatformHeartbeat({ env = process.env, collect, fetchImpl = fetch, log = console.warn,
  intervalMs = HEARTBEAT_INTERVAL_MS, firstDelayMs = FIRST_BEAT_DELAY_MS, timeoutMs = POST_TIMEOUT_MS } = {}) {
  const cfg = heartbeatConfig(env);
  if (!cfg) return null;
  if (cfg.error) { log(`[worca-ui] heartbeat: ${cfg.error}`); return null; }
  let failing = false;
  let inflight = null;

  async function send() {
    let body;
    try { body = await collect(); } catch (err) {
      if (!failing) log(`[worca-ui] heartbeat: could not collect the state: ${err?.message || err}`);
      failing = true;
      return false;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetchImpl(cfg.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      try { await res.body?.cancel?.(); } catch {}
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (failing) log('[worca-ui] heartbeat: delivered again');
      failing = false;
      return true;
    } catch (err) {
      if (!failing) log(`[worca-ui] heartbeat: not delivered (${err?.name === 'AbortError' ? 'timed out' : err?.message || err}); retrying every ${Math.round(intervalMs / 1000)} s`);
      failing = true;
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  const beat = () => (inflight ||= send().finally(() => { inflight = null; }));

  const first = setTimeout(beat, firstDelayMs);
  const every = setInterval(beat, intervalMs);
  first.unref?.();
  every.unref?.();
  return {
    beat,
    stop() { clearTimeout(first); clearInterval(every); },
  };
}
