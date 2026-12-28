import { envOptIn } from './model-env.mjs';
import { LIVE_SET } from '../shared/run-status.mjs';

export const DRAIN_TIMEOUT_DEFAULT_MS = 20_000;
const DRAIN_TIMEOUT_MAX_MS = 600_000;

// Why: Docker and Railway kill the container 10 to 30 s after SIGTERM: a longer drain loses the pauses.
export function drainTimeoutMs(env = process.env) {
  return boundedMs(env.WORCA_DRAIN_TIMEOUT_MS);
}

export function sigtermGraceMs(env = process.env) {
  return boundedMs(env.WORCA_SIGTERM_GRACE_MS);
}

function boundedMs(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return DRAIN_TIMEOUT_DEFAULT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), DRAIN_TIMEOUT_MAX_MS) : DRAIN_TIMEOUT_DEFAULT_MS;
}

export function autoResumeMode(env = process.env) {
  const v = String(env.WORCA_AUTO_RESUME ?? '').trim();
  if (!v) return 'drain';
  return envOptIn('WORCA_AUTO_RESUME', env) ? 'all' : 'off';
}

export const DRAIN_ACTIVE_STATUSES = LIVE_SET;

export function autoResumeCandidates(rows, { interruptedNow = new Set(), hasResumeTicket = () => false, includeInterrupted = true } = {}) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r.id !== 'string' || r.archived_at) continue;
    const rp = r.resumePoint;
    if (!rp || typeof rp !== 'object' || rp.version !== 2) continue;
    let why = null;
    if (r.status === 'paused' && rp.pauseReason === 'drain') why = 'drain';
    else if (includeInterrupted && r.status === 'interrupted' && interruptedNow.has(r.id)) why = 'interrupted';
    if (!why || hasResumeTicket(r.id)) continue;
    const by = (why === 'drain' && typeof rp.resumeAs === 'string' && rp.resumeAs) || r.started_by || 'local';
    out.push({ pipelineId: r.id, by, why });
  }
  return out;
}
