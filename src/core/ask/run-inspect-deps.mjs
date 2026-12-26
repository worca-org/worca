// src/core/ask/run-inspect-deps.mjs
// The dep bundle of the run inspection tools (run-inspect-tools.mjs): get_run_logs, get_step_transcript, get_run_timeline.
// One source for all three: the run's <runDir>/live-log.ndjson (the Logs tab's file). It exists for live and
// finished runs, for every engine and execution environment, and holds no tool OUTPUT, which is where file
// contents and credentials would appear. This module only reads.
import { listRunSteps } from '../runs/run-state.mjs';
import { runDirForRow } from '../runs/run-rows.mjs';
import { scanRunLog } from '../runs/run-log-read.mjs';
import { isoTime } from '../directions.mjs';
import { stripAnsi } from '../terminal/markers.mjs';
import { ENDED_SET, LIVE_SET } from '../../shared/run-status.mjs';
import { sliceBytes } from './tools.mjs';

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
    // Why: Redact whole records: redacting the cut page shows both halves of a token at a page border.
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

const LAST_ACTIVITY_CHARS = 200;

/** A step's status for the chat: a step that started and has not ended is `running` in a live run, else `unfinished`. */
export const stepStatusOf = (row, step) => (step.status === 'start' ? (LIVE_SET.has(row.status) ? 'running' : 'unfinished') : (step.status ?? 'unknown'));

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
  const shown = steps.length > maxSteps ? steps.slice(steps.length - maxSteps) : steps;
  const built = shown.map((s) => {
    const executionId = s.executionId ?? null;
    const status = stepStatusOf(row, s);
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
    endedAt: ENDED_SET.has(row.status) ? (row.updated_at ?? null) : null,
    heartbeatAt: row.heartbeat_at ?? null,
    lastActivityAt: lastAt(runLast),
    steps: out,
    totalSteps: steps.length,
    truncated: steps.length > out.length,
    logAvailable: found,
  };
}

/** The bundle, for every chat. `logPage` filters by `step`; `transcriptPage` takes one execution and its agent's own rows. */
export function defaultRunInspectDeps() {
  return { runInspect: {
    steps: (row) => listRunSteps(row.id),
    stepStatus: stepStatusOf,
    logPage: (row, { step, ...page }) => readRunLogPage(row, { ...page, match: step ? stepMatcher(step) : () => true, render: renderLogRecord }),
    transcriptPage: (row, { executionId, agentKey, ...page }) => readRunLogPage(row, { ...page, match: transcriptMatcher(executionId, agentKey), render: renderTranscriptRecord }),
    timeline: readRunTimeline,
  } };
}
