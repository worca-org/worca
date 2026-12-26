import { classifyError } from './recoverable-error.mjs';
import { sleep } from './async-util.mjs';

export const RATE_LIMIT_BACKOFF_BASE_MS = 5_000;
export const NETWORK_BACKOFF_BASE_MS = 1_000;
export const MAX_RECOVERY_WAIT_MS = 40_000;
export const HELPER_RETRY_ATTEMPTS = 3;
export const RETRYABLE_CLASSES = Object.freeze(['rate_limit', 'network']);

export function backoffBaseMs(cls, env = process.env) {
  const n = Number(env?.WORCA_RECOVERY_BACKOFF_MS);
  if (env?.WORCA_RECOVERY_BACKOFF_MS != null && env.WORCA_RECOVERY_BACKOFF_MS !== '' && Number.isFinite(n) && n >= 0) return n;
  return cls === 'rate_limit' ? RATE_LIMIT_BACKOFF_BASE_MS : NETWORK_BACKOFF_BASE_MS;
}

export function retryAfterMs(err) {
  const msg = String((err && typeof err === 'object' ? err.message : err) ?? '');
  const m = /retry[- ]after[:=\s]*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)?/i.exec(msg);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 0) return null;
  return /^m/i.test(m[2] || '') ? Math.round(n) : Math.round(n * 1000);
}

export function recoveryDelayMs({ cls, attempt = 1, err = null, env = process.env } = {}) {
  const base = backoffBaseMs(cls, env);
  if (!base) return 0;
  const exp = base * Math.pow(2, Math.max(0, attempt - 1));
  const hint = retryAfterMs(err) ?? 0;
  return Math.min(MAX_RECOVERY_WAIT_MS, Math.max(exp, hint));
}

export { sleep as sleepAbortable };

export async function withRecoveryRetry(fn, { attempts = HELPER_RETRY_ATTEMPTS, classes = RETRYABLE_CLASSES, signal, env = process.env, onRetry } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const cls = classifyError(err);
      if (attempt > attempts || !classes.includes(cls) || signal?.aborted || err?.name === 'AbortError') throw err;
      const delayMs = recoveryDelayMs({ cls, attempt, err, env });
      try { onRetry?.({ attempt, cls, delayMs, err }); } catch {}
      await sleep(delayMs, signal);
      if (signal?.aborted) throw err;
    }
  }
}
