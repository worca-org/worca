import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { appendRegularFile, openRegularFile, readRegularText } from './regular-file.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';
import { DIRECTION_MAX_CHARS } from '../shared/run-limits.mjs';

export { DIRECTION_MAX_CHARS };

export const DIRECTIONS_FILE = 'directions.ndjson';
export const DIRECTIONS_KIND = 'directions';

export const DIRECTIONS_CLOSED = ENDED_SET;

export function newDirectionId() {
  return 'd' + randomBytes(4).toString('hex');
}

export function isoTime(v) {
  if (typeof v !== 'string') return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

async function endsMidLine(file) {
  let fh;
  try { fh = await openRegularFile(file); } catch { return false; }
  try {
    const { size } = await fh.stat();
    if (!size) return false;
    const last = Buffer.alloc(1);
    await fh.read(last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } catch { return false; } finally { await fh.close().catch(() => {}); }
}

// Why: An agent appends to this file from its own process: rewriting the file would lose a line it adds meanwhile.
async function appendLine(pipelineDir, record) {
  const file = join(pipelineDir, DIRECTIONS_FILE);
  await appendRegularFile(file, `${await endsMidLine(file) ? '\n' : ''}${JSON.stringify(record)}\n`);
  return record;
}

export async function appendDirection(pipelineDir, { text, source = 'ui' }) {
  const clean = String(text || '').trim();
  if (!clean) throw Object.assign(new Error('direction text is required'), { code: 'EMPTY_DIRECTION' });
  return appendLine(pipelineDir, {
    id: newDirectionId(), ts: new Date().toISOString(), source: String(source), text: clean.slice(0, DIRECTION_MAX_CHARS),
  });
}

export async function appendConsumption(pipelineDir, { id, consumedBy }) {
  return appendLine(pipelineDir, { id: String(id), ts: new Date().toISOString(), consumedBy: String(consumedBy) });
}

export async function appendDelivery(pipelineDir, { id, deliveredTo }) {
  return appendLine(pipelineDir, { id: String(id), ts: new Date().toISOString(), deliveredTo: String(deliveredTo) });
}

// Why: Must not throw: settled() is awaited outside a try, so a failed write would fail the step.
export function deliveryStamp(pipelineDir, { pending, executionId, onRecord = () => {} }) {
  let records = null;
  const write = async () => {
    try {
      const have = (await readDirections(pipelineDir)).deliveries;
      for (const { id } of pending) {
        if (have.get(id)?.some((x) => x.to === executionId)) continue;
        await appendDelivery(pipelineDir, { id, deliveredTo: executionId });
        onRecord(id);
      }
    // Why: The finished step waits for these records: a throw here, on a full disk, would fail that step.
    } catch {}
  };
  return Object.assign(() => (records ??= write()), { settled: async () => { await records; } });
}

const fromMainModel = (e) => !!e && (e.parentId ?? null) === null
  && (e.type === 'tool' || e.type === 'thinking' || (e.type === 'text' && !e.delta && (e.from == null || e.from === 'assistant')));

export function deliveryWatch(delivered) {
  let told = typeof delivered !== 'function';
  const answered = () => {
    if (told) return;
    told = true;
    try { void Promise.resolve(delivered()).catch(() => {}); } catch {}
  };
  return { answered, see: (e) => { if (!told && fromMainModel(e)) answered(); } };
}

export async function readDirections(pipelineDir) {
  let text = '';
  try { text = await readRegularText(join(pipelineDir, DIRECTIONS_FILE)); } catch {}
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

export function directionStates(parsed, { now = Date.now() } = {}) {
  const deliveries = parsed.deliveries || new Map();
  const consumptions = parsed.consumptions || new Map();
  return parsed.directions.map((d) => {
    const dels = deliveries.get(d.id) || [];
    const cons = consumptions.get(d.id) || (parsed.consumed?.get(d.id) || []).map((by) => ({ by, at: null }));
    const sentMs = Date.parse(d.ts);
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
