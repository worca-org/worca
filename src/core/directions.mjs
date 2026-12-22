// src/core/directions.mjs
// The direction inbox: <pipelineDir>/directions.ndjson, append-only, one JSON
// object per line, three record shapes:
//   {"id":"d3","ts":"…","source":"ui","text":"cut the roadmap section"}
//   {"id":"d3","ts":"…","consumedBy":"x:n_build:2"}
//   {"id":"d3","ts":"…","deliveredTo":"x:n_build:2"}
// The host writes deliveries (the model answered in an execution whose prompt held
// the direction); the agent writes consumptions; the ingress writes directions.
// Append-only NDJSON is crash-safe and needs no lock for single-line POSIX
// appends (run-log.mjs precedent). Three writers exist — the HTTP/chat ingress, the host's
// delivery records and the agent's own consumption records — so every write is ONE appendFile of ONE
// line; never read-modify-write. Readers tolerate a torn final line.
import { appendFile, open, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const DIRECTIONS_FILE = 'directions.ndjson';
/** Artifact kind indexed in the `artifacts` table (mirrors RUN_LOG_KIND). */
export const DIRECTIONS_KIND = 'directions';
export const DIRECTION_MAX_CHARS = 4000;

/** Run statuses whose inbox no step will ever read again, so a direction posted
 *  now would be written and silently never applied. A PAUSED run is deliberately
 *  NOT one of them: resume replays directions.ndjson, which is the whole point of
 *  accepting a direction for a run that is not currently live.
 *
 *  Lives HERE because both surfaces that accept a direction must agree on it —
 *  the HTTP route (postDirection in ui/server.mjs) and the chat `/direct` command
 *  (command-router.mjs). They disagreed: chat resolved against a live-only set
 *  that excluded `paused`, so the one state the inbox exists for was refused on
 *  the one surface built for it. */
export const DIRECTIONS_CLOSED = Object.freeze(new Set(['done', 'error', 'stopped']));

export function newDirectionId() {
  return 'd' + randomBytes(4).toString('hex');
}

/** A time read from the ledger as `toISOString()`, or null. The ledger is a file agents append to, so a time field
 *  holds whatever was written: free text (Date.parse accepts words in parentheses), an object or a huge string.
 *  Only a canonical string leaves this module. */
export function isoTime(v) {
  if (typeof v !== 'string') return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// The leading newline rides in the SAME appendFile as the record (one write, still one append): an agent's own line
// can lack its trailing newline, and a record glued to it would be one unreadable line that loses both. The reader
// skips the blank line this leaves on a well-formed file.
async function appendLine(pipelineDir, record) {
  const file = join(pipelineDir, DIRECTIONS_FILE);
  let lead = '';
  try {
    const fh = await open(file, 'r');
    try {
      const { size } = await fh.stat();
      if (size > 0) {
        const b = Buffer.alloc(1);
        await fh.read(b, 0, 1, size - 1);
        if (b[0] !== 0x0a) lead = '\n';
      }
    } finally { await fh.close(); }
  } catch { /* no inbox yet */ }
  await appendFile(file, lead + JSON.stringify(record) + '\n', 'utf8');
  return record;
}

/** Append a user direction. `source` is 'ui' | 'cli' | 'chat:<platform>'. */
export async function appendDirection(pipelineDir, { text, source = 'ui' }) {
  const clean = String(text || '').trim();
  if (!clean) throw Object.assign(new Error('direction text is required'), { code: 'EMPTY_DIRECTION' });
  return appendLine(pipelineDir, {
    id: newDirectionId(), ts: new Date().toISOString(), source: String(source), text: clean.slice(0, DIRECTION_MAX_CHARS),
  });
}

/** Append a consumption record: `consumedBy` is the executionId (x:<node>:<n>). */
export async function appendConsumption(pipelineDir, { id, consumedBy }) {
  return appendLine(pipelineDir, { id: String(id), ts: new Date().toISOString(), consumedBy: String(consumedBy) });
}

/** Append a delivery record: `deliveredTo` is the executionId whose prompt held the
 *  direction and whose model answered. Written by the host, never by the agent. */
export async function appendDelivery(pipelineDir, { id, deliveredTo }) {
  return appendLine(pipelineDir, { id: String(id), ts: new Date().toISOString(), deliveredTo: String(deliveredTo) });
}

/** Tolerant reader: { directions: [...in file order], consumed: Map<id, string[]>,
 *  consumptions: Map<id, {by, at}[]>, deliveries: Map<id, {to, at}[]>, malformed: n }. */
export async function readDirections(pipelineDir) {
  let text = '';
  try { text = await readFile(join(pipelineDir, DIRECTIONS_FILE), 'utf8'); } catch { /* no inbox yet */ }
  const directions = [];
  const consumed = new Map();
  const consumptions = new Map();
  const deliveries = new Map();
  let malformed = 0;
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    if (!t) continue;
    let rec;
    try { rec = JSON.parse(t); } catch { malformed++; continue; }
    if (!rec || typeof rec.id !== 'string') { malformed++; continue; }
    if (typeof rec.consumedBy === 'string') {
      if (!consumed.has(rec.id)) consumed.set(rec.id, []);
      consumed.get(rec.id).push(rec.consumedBy);
      if (!consumptions.has(rec.id)) consumptions.set(rec.id, []);
      consumptions.get(rec.id).push({ by: rec.consumedBy, at: typeof rec.ts === 'string' ? rec.ts : null });
    } else if (typeof rec.deliveredTo === 'string') {
      if (!deliveries.has(rec.id)) deliveries.set(rec.id, []);
      deliveries.get(rec.id).push({ to: rec.deliveredTo, at: typeof rec.ts === 'string' ? rec.ts : null });
    } else if (typeof rec.text === 'string') {
      directions.push({ id: rec.id, ts: typeof rec.ts === 'string' && rec.ts ? rec.ts : null, source: typeof rec.source === 'string' && rec.source ? rec.source : 'unknown', text: rec.text });
    } else malformed++;
  }
  return { directions, consumed, consumptions, deliveries, malformed };
}

export function pendingDirections(parsed) {
  return parsed.directions.filter((d) => !parsed.consumed.has(d.id));
}

const CONSUMED_FUTURE_SLACK_MS = 60_000;

/** Pure: one row per direction, in file order, with the furthest state it reached.
 *  `consumed` is the agent's own report, so a time that cannot be true (unparseable,
 *  before the direction was sent, or more than a minute ahead of `now`) is null; a valid one is
 *  returned as `toISOString()`, never as the agent's own string (Date.parse accepts free text in parentheses). */
export function directionStates(parsed, { now = Date.now() } = {}) {
  const deliveries = parsed.deliveries || new Map();
  const consumptions = parsed.consumptions || new Map();
  return parsed.directions.map((d) => {
    const dels = deliveries.get(d.id) || [];
    const cons = consumptions.get(d.id) || (parsed.consumed?.get(d.id) || []).map((by) => ({ by, at: null }));
    const sentMs = Date.parse(d.ts);   // NaN for a non-string
    let consumedAt = null;
    if (cons.length) {
      const ms = Date.parse(cons[0].at);
      if (Number.isFinite(ms) && !(Number.isFinite(sentMs) && ms < sentMs) && ms <= now + CONSUMED_FUTURE_SLACK_MS) consumedAt = new Date(ms).toISOString();
    }
    return {
      id: d.id,
      source: d.source,
      text: d.text,
      state: cons.length ? 'consumed' : dels.length ? 'delivered' : 'sent',
      sentAt: isoTime(d.ts),
      deliveredAt: dels.length ? isoTime(dels[0].at) : null,
      deliveredTo: dels.length ? dels[0].to : null,
      deliveries: dels.length,
      consumedAt,
      consumedBy: cons.length ? cons[0].by : null,
    };
  });
}

/** The prompt block phases.runOpts appends. '' when nothing is pending, so the
 *  byte-equality prompt snapshots (test/graph-prompt-parity) are untouched.
 *
 *  `pipelineDir` is interpolated into the instruction as an ABSOLUTE path. The
 *  agent's cwd is the project worktree, not the run folder, so "append to
 *  directions.ndjson in the pipeline directory" gets the file created in the
 *  user's repo — after which _reconcileDirections finds no consumption record
 *  and reports every honored direction as never applied. */
export function renderDirectionsBlock(pending, executionId, pipelineDir) {
  if (!Array.isArray(pending) || pending.length === 0) return '';
  const lines = pending.map((d) => `- **${d.id}** (${d.source}, ${d.ts}): ${d.text.replace(/\s+/g, ' ')}`);
  const dir = String(pipelineDir || '').replace(/[\\/]+$/, '');
  const target = dir ? `\`${dir}/${DIRECTIONS_FILE}\`` : `\`${DIRECTIONS_FILE}\` in the pipeline directory`;
  return (
    '\n\n## New directions since the last step\n\n' +
    'The user posted these while the run was in progress. Honor every one that falls within your job; ' +
    'leave the ones that plainly belong to another step alone. If a direction contradicts your typed input, ' +
    'the direction wins — say so in your output. For each direction you act on, append ONE line to ' +
    `${target} (this exact path — your working directory is NOT the run folder):\n` +
    `\`{"id":"<id>","ts":"<iso8601>","consumedBy":"${executionId}"}\`\n\n` +
    lines.join('\n') + '\n'
  );
}
