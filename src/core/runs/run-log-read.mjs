// src/core/runs/run-log-read.mjs — a run's saved live log: all of it, its last lines, or record by record.

import { open as openFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lstatSync, constants as fsConstants } from 'node:fs';
import { createInterface } from 'node:readline';
import { isObj } from '../../shared/is.mjs';
import { projectStorePath, workspaceStorePath } from '../store.mjs';
import { readRegularText } from '../regular-file.mjs';
import { RUN_LOG_FILE } from '../run-log.mjs';
import { runDirIndex, lookupPipelineRow } from './run-rows.mjs';
import { openArtifactUnder } from './artifact-index.mjs';

/**
 * Read a run's persisted live-log NDJSON as text, by store key + id. Resolves the
 * on-disk run dir via runDirIndex (a Map<id, absolute run dir>), the same readdir
 * index listPipelines/listAllPipelines use. Workspace runs pass key
 * "workspaces/<workspaceKey>". Returns null when the run or file is unknown (so the
 * API maps it to a 404). Best-effort: any FS error -> null.
 * @param {string} key  project store key, or "workspaces/<workspaceKey>"
 * @param {string} id
 * @returns {Promise<string|null>}
 */
export async function readRunLogText(key, id) {
  const file = await runLogPath(key, id);
  if (!file) return null;
  try {
    return await readRegularText(file);
  } catch {
    return null; // no log file (older run / never bound)
  }
}

/** Where a run's saved log lives, by store key + id; null for an unknown run. */
async function runLogPath(key, id) {
  const row = lookupPipelineRow(key, id);
  if (!row) return null;
  const isWs = typeof key === 'string' && key.startsWith('workspaces/');
  const storeRoot = isWs ? workspaceStorePath(key.slice('workspaces/'.length)) : projectStorePath(key);
  const pipelinesDir = join(storeRoot, 'pipelines');
  const dirById = await runDirIndex(pipelinesDir);
  const runDir = dirById.get(row.id) || join(pipelinesDir, row.id);
  return join(runDir, RUN_LOG_FILE);
}

/** The most lines a saved-log request may ask for with `?tail=`. */
export const LOG_TAIL_MAX = 100_000;
export const LOG_TAIL_ERROR = `tail must be a whole number from 1 to ${LOG_TAIL_MAX}`;
/** `?tail=` of a saved-log request: undefined when absent, the line count when it is a whole number from 1 to
 *  LOG_TAIL_MAX, else null (the route answers 400). A repeated key arrives as an array, a bad one. */
export function logTailParam(raw) {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,5}$/.test(raw)) return null;
  const n = Number(raw);
  return n <= LOG_TAIL_MAX ? n : null;
}

/**
 * A run's saved log, by store key + id (resolved as readRunLogText does). The file is opened once, never through a
 * link at its own name and never blocking on a FIFO (an agent can plant either in its pipeline folder under hosted
 * isolation), and everything is read from that handle.
 * - `tail` (a line count): `{ size, truncated, text }`, the last `tail` whole lines read from the file end. An
 *   unfinished last line (a run still writing) is left out; `truncated` says earlier lines were.
 * - no `tail`: `{ size, stream }`, the whole file as a stream that closes the handle when it ends or is destroyed.
 * null when the run, its log, or a regular file at that name is missing.
 */
export async function readRunLog(key, id, { tail } = {}) {
  const file = await runLogPath(key, id);
  if (!file) return null;
  let fh;
  try {
    // Why: Windows has no O_NOFOLLOW: without this check a link at the log's name leads to any file.
    if (fsConstants.O_NOFOLLOW === undefined && !lstatSync(file).isFile()) return null;   // win32 has no O_NOFOLLOW
    fh = await openFile(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
  } catch {
    return null;   // no log file (older run / never bound), or a link at its name
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return null;
    if (tail == null) {
      const stream = fh.createReadStream();
      fh = null;   // the stream owns the handle now
      return { size: st.size, stream };
    }
    return { size: st.size, ...(await readLogTail(fh, st.size, tail)) };
  } finally {
    if (fh) await fh.close();
  }
}

const LOG_TAIL_CHUNK = 64 * 1024;
/** The last `n` whole lines of the first `size` bytes of `fh`, read backwards in chunks. Lines are cut at newline
 *  bytes and decoded only after the cut: a newline byte never sits inside a UTF-8 character, a chunk edge can. */
async function readLogTail(fh, size, n) {
  const chunks = [];
  let pos = size;
  let end = null;   // just past the last newline: an unfinished last line is left out
  let start = 0;    // where the first returned line begins
  let seen = 0;     // newlines found before `end`, counting back from it
  scan: while (pos > 0) {
    const len = Math.min(LOG_TAIL_CHUNK, pos);
    pos -= len;
    const buf = Buffer.alloc(len);
    for (let got = 0; got < len;) {
      const { bytesRead } = await fh.read(buf, got, len - got, pos + got);
      if (!bytesRead) throw Object.assign(new Error('the log shrank while it was read'), { code: 'EIO' });
      got += bytesRead;
    }
    chunks.unshift(buf);
    for (let i = len - 1; i >= 0; i--) {
      if (buf[i] !== 0x0a) continue;
      if (end === null) { end = pos + i + 1; continue; }
      if (++seen === n) { start = pos + i + 1; break scan; }
    }
  }
  if (end === null) return { truncated: false, text: '' };
  const all = Buffer.concat(chunks);
  return { truncated: start > 0, text: all.toString('utf8', start - pos, end - pos) };
}

/**
 * Stream the saved log of the run in `runDir` line by line (never the whole file in memory), calling `visit(record)` for
 * every line that parses to an object. A line that does not parse (a torn last line while the run writes) is skipped and
 * counted. The file is opened through openArtifactUnder, which refuses links and FIFOs; a missing or refused file is
 * `found: false`.
 * @param {string|null} runDir
 * @param {(rec: object) => void} visit
 * @returns {Promise<{ found: boolean, malformed: number }>}
 */
export async function scanRunLog(runDir, visit) {
  const fh = runDir ? await openArtifactUnder(runDir, RUN_LOG_FILE) : null;
  if (!fh) return { found: false, malformed: 0 };
  let malformed = 0;
  try {
    const rl = createInterface({ input: fh.createReadStream({ encoding: 'utf8', autoClose: false }), crlfDelay: Infinity });
    for await (const line of rl) {
      const t = line.trim();
      if (!t) continue;
      let rec;
      try { rec = JSON.parse(t); } catch { malformed++; continue; }
      if (!isObj(rec)) { malformed++; continue; }
      visit(rec);
    }
  } finally { await fh.close().catch(() => {}); }
  return { found: true, malformed };
}
