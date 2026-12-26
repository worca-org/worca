import { join } from 'node:path';
import { firstLine } from '../shared/error-text.mjs';
import { appendRegularFile } from './regular-file.mjs';

export const RUN_LOG_FILE = 'live-log.ndjson';
export const RUN_LOG_KIND = 'live-log';

export function createRunLogWriter({ flushMs = 1000, maxBuffer = 256, fileName = RUN_LOG_FILE } = {}) {
  let buf = [];
  let file = null;
  let timer = null;
  // Why: Two appends at once could land out of order or mixed into each other in the run log.
  let chain = Promise.resolve();
  let closed = false;
  let warned = false;

  function noteFailure(err) {
    if (warned) return;
    warned = true;
    try { console.warn(`[run-log] could not append to ${file}: ${firstLine(err, 200)}`); } catch {}
  }

  function flush() {
    if (!file || buf.length === 0) return chain;
    const batch = buf;
    buf = [];
    const text = batch.map((e) => JSON.stringify(e)).join('\n') + '\n';
    chain = chain.then(() => appendRegularFile(file, text)).catch(noteFailure);
    return chain;
  }

  return {
    bind(dir) {
      if (file || !dir) return;
      file = join(dir, fileName);
      timer = setInterval(() => { flush(); }, flushMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    },
    push(evt) {
      if (closed || !evt) return;
      buf.push(evt);
      if (buf.length >= maxBuffer) flush();
    },
    async close() {
      if (closed) return;
      closed = true;
      if (timer) { clearInterval(timer); timer = null; }
      flush();
      await chain;
    },
    isClosed() { return closed; },
    _pending() { return buf.length; },
  };
}

export async function appendRunLog(dir, evt) {
  try { await appendRegularFile(join(dir, RUN_LOG_FILE), `${JSON.stringify(evt)}\n`); } catch {}
}
