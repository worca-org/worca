// src/core/http-body.mjs — read a response body up to a byte cap, and stop there.
//
// The readers that download for worca (a voice sample, an issue's pictures, a chat file, a design picture, a web page)
// each kept their own loop, and one read the whole body before it looked at the size, so its cap did not cap. This one
// reads chunk by chunk, stops as soon as the cap is passed and lets the connection go at once instead of at GC: a web
// stream is cancelled, a Node stream destroyed, any other async iterable returned.

/** One chunk as a Buffer, without a copy where it can: chunks come as Buffer, Uint8Array, ArrayBuffer or string. */
const asBuffer = (c) => (Buffer.isBuffer(c) ? c
  : ArrayBuffer.isView(c) ? Buffer.from(c.buffer, c.byteOffset, c.byteLength)
    : c instanceof ArrayBuffer ? Buffer.from(c) : Buffer.from(typeof c === 'string' ? c : String(c ?? '')));

/** `next()` and `cancel()` over either kind of body. */
function source(body) {
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    return { next: () => reader.read(), cancel: () => reader.cancel() };
  }
  const it = body[Symbol.asyncIterator]();
  // A Node stream's iterator runs its `return` only after the read that waits, so a stalled one is destroyed itself.
  const cancel = () => (typeof body.destroy === 'function' ? void body.destroy() : it.return?.());
  return { next: () => it.next(), cancel };
}

/** Let the body go; a body that is already gone or errored never throws here. */
function release(src) {
  try { return Promise.resolve(src.cancel()).catch(() => {}); } catch { return Promise.resolve(); }
}

/**
 * `body` (a web stream, an async iterable, or null for none) read up to `cap` bytes.
 * Without `truncate`: a `declaredLength` over the cap, or a body that passes it, answers `tooBig` (buf null) and the body
 * is cancelled. A declared length is never trusted as a promise of less. With `truncate`: no length check, exactly `cap`
 * bytes are kept and `truncated` says more was there. An aborted `signal` cancels the body and throws its reason.
 * @returns {Promise<{ buf: Buffer|null, tooBig: boolean, truncated: boolean }>}
 */
export async function readBodyCapped(body, cap, { declaredLength, signal, truncate = false } = {}) {
  if (body == null) return { buf: Buffer.alloc(0), tooBig: false, truncated: false };
  const src = source(body);
  if (signal?.aborted) { release(src); throw signal.reason; }
  if (!truncate && Number.isFinite(declaredLength) && declaredLength > cap) {
    await release(src);
    return { buf: null, tooBig: true, truncated: false };
  }
  // Why: An injected body ignores the caller's signal: without this race a stop waits for the next chunk.
  let onAbort = null;
  const stopped = signal ? new Promise((_, reject) => { onAbort = () => reject(signal.reason); }) : null;
  stopped?.catch(() => {});
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const parts = [];
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await (stopped ? Promise.race([src.next(), stopped]) : src.next());
      if (done) break;
      const b = asBuffer(value);
      if (n + b.length > cap) {
        if (!truncate) { await release(src); return { buf: null, tooBig: true, truncated: false }; }
        parts.push(b.subarray(0, cap - n));
        n = cap;
        await release(src);
        return { buf: Buffer.concat(parts, n), tooBig: false, truncated: true };
      }
      parts.push(b);
      n += b.length;
    }
  } catch (err) {
    // Why: Not awaited: a generator still waiting in its read never answers the cancel, so a stop would hang.
    release(src);   // not awaited: after a stop the read it raced may never settle
    throw err;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  return { buf: Buffer.concat(parts, n), tooBig: false, truncated: false };
}
