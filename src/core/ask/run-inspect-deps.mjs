// src/core/ask/run-inspect-deps.mjs
// The readers behind get_run_logs, get_step_transcript and get_run_timeline.
// One source for all three: the run's <runDir>/live-log.ndjson (the Logs tab's file). It exists for live and
// finished runs, for every engine and execution environment, and holds no tool OUTPUT, which is where file
// contents and credentials would appear. This module only reads. tools.mjs stays import-free; tool-deps.mjs
// wires these in (tool-deps may use only readFile/access, pinned by ask-tools.test.mjs).
import { createInterface } from 'node:readline';
import { openArtifactUnder, runDirForRow, listRunSteps } from '../artifacts.mjs';
import { isoTime } from '../directions.mjs';
import { RUN_LOG_FILE } from '../run-log.mjs';
import { stripAnsi } from '../terminal/markers.mjs';
import { sliceBytes } from './tools.mjs';

/**
 * Stream the run log line by line (never the whole file in memory), calling `visit(record)` for every line that
 * parses to an object. A line that does not parse (a torn last line while the run writes) is skipped and counted.
 * The file is opened through openArtifactUnder, which refuses links and FIFOs; a missing or refused file is
 * `found: false`.
 * @param {string} runDir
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
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) { malformed++; continue; }
      visit(rec);
    }
  } finally { await fh.close().catch(() => {}); }
  return { found: true, malformed };
}

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const tsOf = (rec) => isoTime(rec.ts) ?? '-';
const timeMs = (rec) => (typeof rec.ts === 'string' ? Date.parse(rec.ts) : NaN);
const lastAt = (hit) => (hit ? isoTime(hit.rec.ts) : null);

/** ANSI out, then redaction (so a token split by an escape code is whole when the pattern runs), then every
 *  continuation line indented by two spaces: a message can never fake a line of the log. */
function cleanBody(text, redact) {
  const body = redact(stripAnsi(String(text ?? ''))).replace(/\r\n?/g, '\n').trimEnd();
  return body.split('\n').map((l, i) => (i ? `  ${l}` : l)).join('\n');
}

/** One Logs-tab line as a block ending in a newline: `<ts> [<source>] <LEVEL if warn/error> <text>`. */
export function renderLogRecord(rec, redact) {
  const level = rec.level === 'warn' || rec.level === 'error' ? ` ${String(rec.level).toUpperCase()}` : '';
  const thinking = rec.kind === 'thinking' ? ' (thinking)' : '';
  const desc = typeof rec.desc === 'string' && rec.desc ? ` (${cleanBody(rec.desc, redact).replace(/\s+/g, ' ')})` : '';
  const source = oneLine(redact(stripAnsi(String(rec.source ?? ''))));
  return `${tsOf(rec)} [${source}]${level}${thinking} ${cleanBody(rec.text, redact)}${desc}\n`;
}

const helperLabel = (source) => {
  const i = String(source ?? '').indexOf('▸');
  return i < 0 ? '' : oneLine(String(source).slice(i + 1));
};

/** One row of a step's own transcript, or null for a row that is not part of it. */
export function renderTranscriptRecord(rec, redact) {
  const text = String(rec.text ?? '');
  const who = rec.sub ? `helper "${oneLine(redact(stripAnsi(helperLabel(rec.source))))}"` : 'agent';
  const ts = tsOf(rec);
  if (rec.kind === 'thinking') return `${ts} ${who} (thinking): ${cleanBody(text, redact)}\n`;
  // a tool call row is a debug record: an info message that only starts with the arrow is the agent talking
  if (rec.level === 'debug' && (text.startsWith('→ ') || text.startsWith('← '))) return `${ts} ${who} ${cleanBody(text, redact)}\n`;
  if (rec.level === 'warn' || rec.level === 'error') return `${ts} ${who} note: ${cleanBody(text, redact)}\n`;
  if (rec.level === 'info') return `${ts} ${who}: ${cleanBody(text, redact)}\n`;
  return null;
}

/** `step` matches an execution id, its parallel slices (`<id>:` prefix) or a node id (every cycle of that node).
 *  `x:n_a:1` never matches `x:n_a:10`: the prefix includes the colon. */
export function stepMatcher(step) {
  return (rec) => {
    const ex = typeof rec.executionId === 'string' ? rec.executionId : null;
    return (ex != null && (ex === step || ex.startsWith(`${step}:`))) || rec.nodeId === step;
  };
}

/** Rows of ONE execution whose source is the step's agent (`agentKey`, or `agentKey ▸ …` for its helpers). */
export function transcriptMatcher(executionId, agentKey) {
  return (rec) => {
    if (rec.executionId !== executionId) return false;
    const src = String(rec.source ?? '');
    return src === agentKey || src.startsWith(`${agentKey} ▸`);
  };
}

const identity = (s) => String(s ?? '');

/**
 * One page of rendered log text. Offsets are byte offsets into the rendered text of the matching records, which is
 * a function of an append-only file: an offset stays valid while a live log grows, and a torn last line is read on
 * the next call. Only the requested window (or the last `tail` blocks) is kept in memory; each page rescans the
 * file so redaction always sees whole records.
 * @returns {Promise<{ found: boolean, text: string, offset: number, nextOffset: number, truncated: boolean, totalBytes: number, matched: number }>}
 */
export async function readRunLogPage(row, { match, render, tail = null, offset = 0, maxBytes = 20_000, redact = identity } = {}) {
  let dir = null;
  try { dir = await runDirForRow(row); } catch { dir = null; }
  let pos = 0;
  let matched = 0;
  const want = Math.max(0, Math.trunc(Number(offset) || 0));
  const limit = Math.max(1, Math.trunc(Number(maxBytes) || 1));
  const windowEnd = want + limit + 4;     // 4 bytes more: a character cut at the end still decodes whole
  const chunks = [];
  const ring = [];
  const tailN = tail ? Math.max(1, Math.trunc(Number(tail))) : 0;
  const { found } = await scanRunLog(dir, (rec) => {
    if (!match(rec)) return;
    const block = render(rec, redact);
    if (block == null) return;
    matched++;
    const len = Buffer.byteLength(block, 'utf8');
    if (tailN) {
      ring.push({ pos, block, len });
      if (ring.length > tailN) ring.shift();
    } else if (pos + len > want && pos < windowEnd) {
      const buf = Buffer.from(block, 'utf8');
      chunks.push(buf.subarray(Math.max(0, want - pos), Math.min(len, windowEnd - pos)));
    }
    pos += len;
  });
  const done = (o) => ({ found, matched, totalBytes: pos, ...o });
  if (!found) return done({ text: '', offset: 0, nextOffset: 0, truncated: false });

  if (tailN) {
    let kept = ring;
    let bytes = kept.reduce((n, b) => n + b.len, 0);
    while (kept.length > 1 && bytes > limit) { bytes -= kept[0].len; kept = kept.slice(1); }
    const start = kept.length ? kept[0].pos : pos;
    const joined = kept.map((b) => b.block).join('');
    if (bytes <= limit) return done({ text: joined, offset: start, nextOffset: pos, truncated: false });
    const cut = sliceBytes(joined, 0, limit);       // one record wider than a page: its head, then page on
    return done({ text: cut.text, offset: start, nextOffset: start + cut.nextOffset, truncated: start + cut.nextOffset < pos });
  }

  const start = Math.min(want, pos);
  let win = Buffer.concat(chunks);
  let skip = 0;
  while (skip < win.length && (win[skip] & 0xc0) === 0x80) skip++;     // an offset inside a character starts at the next one
  if (skip) win = win.subarray(skip);
  const cut = sliceBytes(win.toString('utf8'), 0, limit);
  const nextOffset = start + skip + cut.nextOffset;
  return done({ text: cut.text, offset: start + skip, nextOffset, truncated: nextOffset < pos });
}

const TERMINAL = new Set(['done', 'error', 'stopped']);
const LAST_ACTIVITY_CHARS = 200;

/**
 * The run's steps with their times and the newest log activity of each, for "is it stuck?". `lastActivityAt` is
 * the newest valid log time of that execution (helpers included); the run's own is the newest of all records.
 * The host clock (`asOf`) is returned so the reader can work out how long a step has been quiet. The steps are cut
 * by count (`maxSteps`) and by their serialized size (`maxBytes`), keeping the newest; null fields are left out.
 */
export async function readRunTimeline(row, { redact = identity, now = Date.now(), maxSteps = 200, maxBytes = 30_000 } = {}) {
  const steps = listRunSteps(row.id);
  let dir = null;
  try { dir = await runDirForRow(row); } catch { dir = null; }
  const last = new Map();                 // executionId -> newest record
  let runLast = null;
  const { found } = await scanRunLog(dir, (rec) => {
    const ms = timeMs(rec);
    if (!Number.isFinite(ms)) return;
    if (!runLast || ms >= runLast.ms) runLast = { ms, rec };
    const ex = typeof rec.executionId === 'string' ? rec.executionId : null;
    if (ex == null) return;
    const prev = last.get(ex);
    if (!prev || ms >= prev.ms) last.set(ex, { ms, rec });
  });
  const live = row.status === 'running' || row.status === 'pausing';
  const shown = steps.length > maxSteps ? steps.slice(steps.length - maxSteps) : steps;
  const built = shown.map((s) => {
    const executionId = s.executionId ?? null;
    const status = s.status === 'start' ? (live ? 'running' : 'unfinished') : (s.status ?? 'unknown');
    const hit = executionId ? last.get(executionId) : null;
    const entry = {
      executionId,
      nodeId: s.nodeId || s.key || null,
      agent: s.agentKey ?? null,
      kind: s.kind ?? null,
      cycle: s.ordinal ?? s.cycle ?? null,
      title: s.title == null ? null : oneLine(redact(String(s.title))).slice(0, LAST_ACTIVITY_CHARS),
      parentExecutionId: s.parentExecutionId ?? null,
      status,
      startedAt: s.startedAt ?? null,
      endedAt: s.endedAt ?? null,
      activeMs: (s.activeMs || 0) + (status === 'running' && Number.isFinite(s.runningSince) ? Math.max(0, now - s.runningSince) : 0),
      lastActivityAt: lastAt(hit),
    };
    if (status === 'running' && hit) {
      entry.lastActivity = {
        source: oneLine(redact(stripAnsi(String(hit.rec.source ?? '')))),
        text: oneLine(redact(stripAnsi(String(hit.rec.text ?? '')))).slice(0, LAST_ACTIVITY_CHARS),
      };
    }
    return Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== null));
  });
  // the newest steps whose JSON fits maxBytes (at least one, so a single wide step is still answered)
  let from = built.length;
  let bytes = 2;
  while (from > 0) {
    const n = Buffer.byteLength(JSON.stringify(built[from - 1]), 'utf8') + 1;
    if (bytes + n > maxBytes && from < built.length) break;
    bytes += n;
    from--;
  }
  const out = built.slice(from);
  return {
    runId: row.id,
    status: row.status ?? 'unknown',
    asOf: new Date(now).toISOString(),
    startedAt: row.started_at ?? null,
    endedAt: TERMINAL.has(row.status) ? (row.updated_at ?? null) : null,
    heartbeatAt: row.heartbeat_at ?? null,
    lastActivityAt: lastAt(runLast),
    steps: out,
    totalSteps: steps.length,
    truncated: steps.length > out.length,
    logAvailable: found,
  };
}
