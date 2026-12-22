// src/core/async-util.mjs
// The promise helpers every core module needs: the error a stop rejects with, a wait a stop can end, and a bounded
// Promise.all. No imports, so any module can load it.

/** What a stopped operation rejects with. Every check for one goes by its name (isAbort), so the message is free. */
export function abortError(message = 'aborted', { code } = {}) {
  const err = new Error(message);
  err.name = 'AbortError';
  if (code !== undefined) err.code = code;
  return err;
}

/** Whether `err` is a stop. By its NAME only: a command that failed can well say "aborted" or "stopped" in its message, and
 *  read as a stop it would lose its error line and its retries. */
export function isAbort(err) {
  return !!err && err.name === 'AbortError';
}

/** Waits `ms`; ends early, and never rejects, when `signal` aborts. No wait at all is over at once. */
export function sleep(ms, signal) {
  if (!ms || ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    // Not unref'd: what a wait stands in front of is real work, and an unref'd timer would let a command line process
    // exit in the middle of it.
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener?.('abort', done); resolve(); }
    signal?.addEventListener?.('abort', done, { once: true });
  });
}

/** `items` through `fn(item, index)`, at most `limit` at a time (at least one); the answers in the order of the items. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const lane = async () => { while (next < items.length) { const i = next; next += 1; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit || 1, items.length)) }, lane));
  return out;
}
