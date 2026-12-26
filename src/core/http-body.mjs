const asBuffer = (c) => (Buffer.isBuffer(c) ? c
  : ArrayBuffer.isView(c) ? Buffer.from(c.buffer, c.byteOffset, c.byteLength)
    : c instanceof ArrayBuffer ? Buffer.from(c) : Buffer.from(typeof c === 'string' ? c : String(c ?? '')));

function source(body) {
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    return { next: () => reader.read(), cancel: () => reader.cancel() };
  }
  const it = body[Symbol.asyncIterator]();
  const cancel = () => (typeof body.destroy === 'function' ? void body.destroy() : it.return?.());
  return { next: () => it.next(), cancel };
}

function release(src) {
  try { return Promise.resolve(src.cancel()).catch(() => {}); } catch { return Promise.resolve(); }
}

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
    release(src);
    throw err;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  return { buf: Buffer.concat(parts, n), tooBig: false, truncated: false };
}
