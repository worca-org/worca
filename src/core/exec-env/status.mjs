import { execEnvLimit } from '../settings.mjs';
import { listExecBackends } from './registry.mjs';
import { slotWaiters } from './slots.mjs';
import { STATUS_REQUEST_TIMEOUT_MS } from './e2b-config.mjs';

export const STATUS_CACHE_MS = 5_000;
const STATUS_TIMEOUT_MS = STATUS_REQUEST_TIMEOUT_MS + 1_000;

export async function execEnvStatus(backend, { env = process.env, mock = false, timeoutMs = STATUS_TIMEOUT_MS } = {}) {
  let timer;
  let s;
  try {
    s = await Promise.race([backend.status({ env, mock }), new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error(`the status check timed out after ${timeoutMs} ms`)), timeoutMs);
    })]);
  } catch (err) {
    let server = backend.title;
    try { server = backend.serverIdentity?.(env)?.label || server; } catch {}
    s = { state: 'unreachable', server, error: String(err?.message || err) };
  } finally { clearTimeout(timer); }
  const one = { label: s.server, state: s.state, running: s.state === 'connected' && Number.isFinite(s.running) ? s.running : null,
    cap: execEnvLimit(backend, 'maxConcurrent'), waiting: slotWaiters(backend.name), ...(s.error ? { error: s.error } : {}) };
  return { name: backend.name, label: backend.label, title: backend.title, state: one.state, servers: [one] };
}

let cache = null;
export function _resetExecEnvStatusForTests() { cache = null; }

export function execEnvStatuses({ env = process.env, mock = false, now = Date.now } = {}) {
  const t = now();
  if (!cache || t - cache.at >= STATUS_CACHE_MS) {
    cache = { at: t, promise: Promise.all(listExecBackends().filter((b) => typeof b.status === 'function').map((b) => execEnvStatus(b, { env, mock }))) };
  }
  return cache.promise;
}
