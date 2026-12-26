import { randomBytes } from 'node:crypto';
import { sendError } from './send-util.mjs';

export function createFileRefs({ max = 2000, ttlMs = 60 * 60 * 1000, now = Date.now } = {}) {
  const map = new Map();
  return {
    put(entry) {
      const ref = randomBytes(18).toString('base64url');
      map.set(ref, { entry, at: now() });
      while (map.size > max) map.delete(map.keys().next().value);
      return ref;
    },
    get(ref) {
      const v = typeof ref === 'string' ? map.get(ref) : undefined;
      if (!v) return null;
      if (now() - v.at > ttlMs) { map.delete(ref); return null; }
      return v.entry;
    },
    get size() { return map.size; },
  };
}

export async function readCapped(res, cap) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > cap) { releaseBody(res); return { tooBig: true }; }
  const reader = res.body?.getReader?.();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > cap ? { tooBig: true } : { buf };
  }
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > cap) { await reader.cancel().catch(() => {}); return { tooBig: true }; }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return { buf: Buffer.concat(chunks, n) };
}

export function releaseBody(res) {
  // Why: cancel() rejects on a broken body, and an unhandled rejection ends the worker.
  try { res?.body?.cancel?.()?.catch?.(() => {}); } catch {}
}

export function tooBigError(cap) {
  return Object.assign(sendError('plugin', `file is over the ${cap}-byte limit`), { tooBig: true, permanent: true });
}
