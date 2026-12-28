import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const JSZip = createRequire(import.meta.url)('jszip');
const DIR = new URL('../fixtures/office/', import.meta.url);

export function fixture(name) {
  return new Uint8Array(readFileSync(new URL(name, DIR)));
}

export function respond(bytes, { contentLength = true, stream = true, status = 200, chunk = 64 * 1024 } = {}) {
  const stats = { reads: 0, cancelled: false, arrayBuffer: 0 };
  const len = contentLength === true ? String(bytes.length) : typeof contentLength === 'number' ? String(contentLength) : null;
  let at = 0;
  const body = stream ? {
    getReader: () => ({
      read: async () => {
        stats.reads += 1;
        if (at >= bytes.length) return { done: true, value: undefined };
        const value = bytes.subarray(at, Math.min(at + chunk, bytes.length));
        at += value.length;
        return { done: false, value };
      },
      cancel: async () => { stats.cancelled = true; },
      releaseLock() {},
    }),
  } : null;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? len : null) },
    body,
    arrayBuffer: async () => { stats.arrayBuffer += 1; return bytes.slice().buffer; },
    json: async () => ({}),
    stats,
  };
}
