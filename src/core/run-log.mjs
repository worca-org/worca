// src/core/run-log.mjs
import { join } from 'node:path';
import { firstLine } from '../shared/error-text.mjs';
import { appendRegularFile } from './regular-file.mjs';

/** Per-run live-log file (NDJSON) — dir-relative artifact, mirrors prompt.md. */
export const RUN_LOG_FILE = 'live-log.ndjson';
/** Artifact kind indexed in the `artifacts` table. */
export const RUN_LOG_KIND = 'live-log';

/**
 * Buffered, serialized NDJSON writer for a run's live `log` event stream.
 *
 * - Lines are buffered in memory and flushed on a timer (flushMs) or once the
 *   buffer reaches maxBuffer — NEVER one append per line.
 * - Appends are serialized through a single FIFO promise chain, so two flushes
 *   can never interleave or reorder bytes (race-safe).
 * - UNCAPPED: the full stream is persisted (no MAX_LOG_LINES equivalent).
 * - Best-effort: a failed append never rejects into the run (mirrors recordArtifact),
 *   but the first failure says so on the console, naming the file. It goes to the
 *   console and not to the run's own log: that log is the file that just failed.
 *
 * Lifecycle: push() from construction (pre-bind lines are retained in the buffer);
 * bind(dir) once the pipeline dir exists; close() at run end (flushes + stops timer).
 */
export function createRunLogWriter({ flushMs = 1000, maxBuffer = 256, fileName = RUN_LOG_FILE } = {}) {
  let buf = [];
  let file = null;
  let timer = null;
  // Why: Two appends at once could land out of order or mixed into each other in the run log.
  let chain = Promise.resolve(); // serializes the appends (FIFO)
  let closed = false;
  let warned = false;   // one console line per writer: a full disk would fail every flush after it

  function noteFailure(err) {
    if (warned) return;
    warned = true;
    try { console.warn(`[run-log] could not append to ${file}: ${firstLine(err, 200)}`); } catch { /* never into the run */ }
  }

  function flush() {
    if (!file || buf.length === 0) return chain; // pre-bind: keep buffering
    const batch = buf;
    buf = [];
    const text = batch.map((e) => JSON.stringify(e)).join('\n') + '\n';
    chain = chain.then(() => appendRegularFile(file, text)).catch(noteFailure);
    return chain;
  }

  return {
    /** Point the writer at <dir>/<fileName> (live-log.ndjson by default) and start the flush timer. Idempotent. */
    bind(dir) {
      if (file || !dir) return;
      file = join(dir, fileName);
      timer = setInterval(() => { flush(); }, flushMs);
      if (timer && typeof timer.unref === 'function') timer.unref(); // never hold the CLI open
    },
    /** Queue one log event. No-op after close. Eager-flushes at maxBuffer. */
    push(evt) {
      if (closed || !evt) return;
      buf.push(evt);
      if (buf.length >= maxBuffer) flush();
    },
    /** Stop the timer, flush everything still buffered, and await all queued appends. */
    async close() {
      if (closed) return;
      closed = true;
      if (timer) { clearInterval(timer); timer = null; }
      flush();
      await chain;
    },
    /** Has close() run? `push` is a no-op after it, so a caller that can still be
     *  reached once the run has settled (direct(), on a PAUSED run) needs to know
     *  its line will go nowhere and record it somewhere that still accepts one. */
    isClosed() { return closed; },
    /** @internal test hook */
    _pending() { return buf.length; },
  };
}

/** Append one event to <dir>/live-log.ndjson once the run's own writer is closed (the PR step runs after the run settled). Never rejects. */
export async function appendRunLog(dir, evt) {
  try { await appendRegularFile(join(dir, RUN_LOG_FILE), `${JSON.stringify(evt)}\n`); } catch { /* best effort */ }
}
