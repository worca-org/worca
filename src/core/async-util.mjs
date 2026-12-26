export function abortError(message = 'aborted', { code } = {}) {
  const err = new Error(message);
  err.name = 'AbortError';
  if (code !== undefined) err.code = code;
  return err;
}

export function isAbort(err) {
  return !!err && err.name === 'AbortError';
}

export function sleep(ms, signal) {
  if (!ms || ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    // Why: Not unref'd: a command that only waits here would exit in the middle of its work.
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener?.('abort', done); resolve(); }
    signal?.addEventListener?.('abort', done, { once: true });
  });
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const lane = async () => { while (next < items.length) { const i = next; next += 1; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit || 1, items.length)) }, lane));
  return out;
}
