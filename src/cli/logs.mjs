import { constants as fsc } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { getDb } from '../core/db.mjs';
import { runDirForRow } from '../core/runs/run-rows.mjs';
import { readRegularText } from '../core/regular-file.mjs';
import { RUN_LOG_FILE } from '../core/run-log.mjs';
import { resolveRunRef } from './runs.mjs';

const READ_LOG = fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0);

export const LOGS_HELP = `worca logs: read a run's live log

Usage:
  worca logs <id>                 Last 50 lines (any unique id prefix)
  worca logs <id> --tail 200      More history
  worca logs <id> -f              Follow: new lines as they land, Ctrl-C
                                  detaches and the run keeps going
  worca logs <id> --component <s> Only one log source (repeatable)
  worca logs <id> --level <l>     Minimum level: debug | info | warn | error
                                  (that level and above)
  worca logs <id> --json          Raw NDJSON lines, untouched

Reads come straight from the run's log file; no Worca server needs to be up.
`;

const LEVELS = ['debug', 'info', 'warn', 'error'];
const LEVEL_COLOR = { info: 'reset', debug: 'gray', warn: 'yellow', error: 'red' };
const SETTLED = ['done', 'error', 'stopped', 'interrupted'];

function parseOptions(rest, fail) {
  const opts = { tail: 50, follow: false, json: false, sources: [], level: null };
  const refs = [];
  const take = (name, inline) => {
    if (inline !== undefined) return inline;
    const v = rest[++i];
    if (v === undefined || v.startsWith('-')) fail(`--${name} needs a value (see: worca logs help)`);
    return v;
  };
  let i = -1;
  while (++i < rest.length) {
    const a = rest[i];
    if (a === '--tail' || a.startsWith('--tail=')) {
      const n = Number(take('tail', a.startsWith('--tail=') ? a.slice(7) : undefined));
      if (!Number.isInteger(n) || n < 1 || n > 100_000) fail(`--tail must be a positive integer, got: ${n}`);
      opts.tail = n;
    } else if (a === '-f' || a === '--follow') {
      opts.follow = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--component' || a.startsWith('--component=')) {
      const v = take('component', a.startsWith('--component=') ? a.slice(12) : undefined);
      if (v) opts.sources.push(String(v).toLowerCase());
    } else if (a === '--level' || a.startsWith('--level=')) {
      const v = take('level', a.startsWith('--level=') ? a.slice(8) : undefined);
      if (!LEVELS.includes(String(v).toLowerCase())) fail(`--level must be one of ${LEVELS.join(', ')}, got: ${v}`);
      opts.level = String(v).toLowerCase();
    } else if (a.startsWith('-')) {
      fail(`unknown option: ${a}; see: worca logs help`);
    } else {
      refs.push(a);
    }
  }
  if (!refs.length) fail('a run id is required (see: worca runs list)');
  if (refs.length > 1) fail('one run at a time (see: worca logs help)');
  opts.ref = refs[0];
  return opts;
}

function passes(line, opts) {
  if (!opts.sources.length && opts.level == null) return true;
  let evt = null;
  try { evt = JSON.parse(line); } catch { return false; }
  if (!evt || typeof evt !== 'object') return false;
  if (opts.sources.length && !opts.sources.includes(String(evt.source || '').toLowerCase())) return false;
  if (opts.level != null && LEVELS.indexOf(String(evt.level || 'info').toLowerCase()) < LEVELS.indexOf(opts.level)) return false;
  return true;
}

function renderLine(line, { out, c }) {
  let evt = null;
  try { evt = JSON.parse(line); } catch { evt = null; }
  if (!evt || typeof evt !== 'object' || evt.text == null) {
    out(c('gray', `  ${line}`));
    return;
  }
  const clock = typeof evt.ts === 'string' && Number.isFinite(Date.parse(evt.ts))
    ? `${new Date(evt.ts).toTimeString().slice(0, 8)} `
    : '';
  const level = String(evt.level || 'info').toLowerCase();
  const color = LEVEL_COLOR[level] || 'reset';
  const text = String(evt.text).replace(/\n/g, '\n    ');
  out(`  ${c('gray', clock)}${c(color, level.padStart(5))} ${c('gray', `[${evt.source ?? '?'}] `)}${text}`);
}

function emitTail(text, opts, ctx) {
  const lines = text.split('\n').filter(Boolean);
  const hits = lines.filter((l) => passes(l, opts));
  for (const line of hits.slice(-opts.tail)) {
    if (opts.json) ctx.out(line);
    else renderLine(line, ctx);
  }
  return hits.length;
}

async function follow(row, path, opts, startOffset, { out, c }) {
  const ms = Math.min(5000, Math.max(100, Number(process.env.WORCA_LOGS_FOLLOW_MS) || 1000));
  const print = (line) => {
    if (!passes(line, opts)) return;
    if (opts.json) out(line);
    else renderLine(line, { out, c });
  };
  const status = () => {
    try { return (getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(row.id) || {}).status; }
    // Why: A store that another process keeps locked must not end the follow.
    catch { return null; }
  };
  const onInt = () => {
    out('');
    out(c('gray', `detached; the run keeps going (check: worca runs ${row.id})`));
    process.exit(0);
  };
  process.on('SIGINT', onInt);
  try {
    let offset = startOffset;
    let pending = '';
    // Why: A read can end inside a character: decoding each read alone garbles it.
    let decoder = new StringDecoder('utf8');
    const drain = async () => {
      let fh = null;
      try { fh = await open(path, READ_LOG); } catch {
        try { path = join(await runDirForRow(row), RUN_LOG_FILE); } catch {}
        return;
      }
      try {
        const s = await fh.stat();
        if (!s.isFile()) return;
        if (s.size < offset) { offset = 0; pending = ''; decoder = new StringDecoder('utf8'); }
        if (s.size <= offset) return;
        const buf = Buffer.alloc(s.size - offset);
        const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
        offset += bytesRead;
        const parts = (pending + decoder.write(buf.subarray(0, bytesRead))).split('\n');
        pending = parts.pop();
        for (const line of parts) if (line) print(line);
      } finally { await fh.close(); }
    };
    for (;;) {
      await new Promise((r) => setTimeout(r, ms));
      await drain();
      const st = status();
      if (st && SETTLED.includes(st)) {
        // Why: The writer flushes on a timer: the last lines can land just after the status flips.
        await new Promise((r) => setTimeout(r, ms));
        await drain();
        if (pending) print(pending);
        out(c('gray', `run ${row.id} ${st}.`));
        return 0;
      }
    }
  } finally {
    process.removeListener('SIGINT', onInt);
  }
}

export async function cmdLogs(rest, { out, c, fail }) {
  const verb = rest[0];
  if (verb === 'help' || verb === '--help' || verb === '-h') { process.stdout.write(LOGS_HELP); return 0; }

  const opts = parseOptions(rest, fail);
  const id = resolveRunRef(opts.ref, fail);
  const row = getDb().prepare('SELECT id, status, target, project_key, workspace_key FROM pipelines WHERE id = ?').get(id);
  if (!row) fail(`no run matches "${opts.ref}" (see: worca runs list)`);

  const dir = await runDirForRow(row);
  const path = join(dir, RUN_LOG_FILE);
  let text = null;
  try { text = await readRegularText(path); } catch { text = null; }

  if (opts.follow) {
    if (text == null) {
      out(c('gray', `No log yet for run ${id}; waiting for the first lines (Ctrl-C detaches).`));
      return follow(row, path, opts, 0, { out, c });
    }
    const complete = text.slice(0, text.lastIndexOf('\n') + 1);
    emitTail(complete, opts, { out, c });
    return follow(row, path, opts, Buffer.byteLength(complete, 'utf8'), { out, c });
  }

  if (text == null) {
    out(`No log yet for run ${id}; the run may not have started (check: worca runs ${id}).`);
    return 0;
  }
  const hits = emitTail(text, opts, { out, c });
  if (!hits && (opts.sources.length || opts.level != null)) {
    out('No log lines match the given filters (see: worca logs help).');
  }
  return 0;
}
