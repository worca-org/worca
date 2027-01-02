import { getDb, tx } from './db.mjs';
import { cancelTicket, createTicket, updateTicket } from './scheduler.mjs';
import { emitSequenceEvent, removeSequenceFiles, sequenceFacts, sequenceViewOf } from './run-sequences.mjs';
import { sequenceSettled, skipClosure, stopOf } from './run-sequence-state.mjs';
import { isGrowStop, memberRunNumber } from '../shared/run-sequence-words.mjs';
import { earlierPlanningBlock } from './plan-again.mjs';
import { readPlanIndex } from './plan-index.mjs';
import { growSequence, growWorkflowRefusal, planningWorkflowRefusal } from './run-sequence-grow.mjs';

const iso = (ms) => new Date(ms).toISOString();
const OPEN_TICKET = new Set(['scheduled', 'missed']);
const SETTLED = new Set(['done', 'skipped']);

export const SEQUENCE_REFUSALS = Object.freeze({
  canceled: 'This run sequence was canceled.',
  done: 'This run sequence is done.',
  notStopped: 'This run sequence is not stopped.',
  archivedBefore: (k) => `Run ${k} was archived, and its branch with it. Retry and Skip build on that branch, so cancel the rest instead.`,
  nothingToBuild: 'Nothing to build without its plans. Plan again or cancel the rest.',
  notOpenPlans: 'This run sequence is not waiting on open plans.',
});
const unknown = (id) => `No run sequence ${id}.`;

function openSequenceIds() {
  return getDb().prepare('SELECT id FROM run_sequences WHERE canceled_at IS NULL AND ended_at IS NULL ORDER BY created_at, id').all().map((r) => r.id);
}

export function stoppedSequences({ now = Date.now(), isLive = () => false } = {}) {
  const out = [];
  for (const id of openSequenceIds()) {
    const f = sequenceFacts(id, { isLive, now });
    const stop = f && stopOf(f.members, { grow: f.grow });
    if (stop) out.push({ id, position: stop.position, reason: stop.reason });
  }
  return out;
}

export async function noteSequenceStates({ now = Date.now(), isLive = () => false, tell = null } = {}) {
  const db = getDb();
  let stopped = 0;
  let ended = 0;
  for (const id of openSequenceIds()) {
    const f = sequenceFacts(id, { isLive, now });
    if (!f) continue;
    const view = sequenceViewOf(f);
    const stop = stopOf(f.members, { grow: f.grow });
    if (stop) {
      const key = isGrowStop(stop) ? `grow:${stop.reason}:${stop.ticketId}` : `${stop.position}:${stop.ticketId}`;
      const claimed = db.prepare('UPDATE run_sequences SET stop_key = ?, updated_at = ? WHERE id = ? AND (stop_key IS NULL OR stop_key <> ?)')
        .run(key, iso(now), id, key).changes;
      if (!claimed) continue;
      stopped++;
      const member = f.members.find((m) => m.position === stop.position);
      const told = { ...stop, run: (member && member.run) || null, projectDir: f.seq.project_dir,
        waiting: view.stop ? view.stop.waiting : 0, alsoSkips: view.stop ? view.stop.alsoSkips : [] };
      let cardId = null;
      if (typeof tell === 'function') {
        try { cardId = (await tell(view, told)) || null; } catch (err) {
          console.error(`[worca] run sequence ${id}: telling its stop failed: ${err && err.message ? err.message : err}`);
        }
      }
      emitSequenceEvent({ type: 'stopped', id, position: stop.position, reason: stop.reason, threadId: view.askThreadId, cardId });
    } else if (view.state === 'done') {
      const changed = db.prepare('UPDATE run_sequences SET ended_at = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL AND canceled_at IS NULL')
        .run(iso(now), iso(now), id).changes;
      if (!changed) continue;
      ended++;
      removeSequenceFiles(id);
      emitSequenceEvent({ type: 'ended', id, threadId: view.askThreadId });
    }
  }
  return { stopped, ended };
}

function verbFacts(id, { now = Date.now(), isLive = () => false } = {}) {
  const f = sequenceFacts(id, { now, isLive });
  if (!f) return { error: unknown(id) };
  if (f.seq.canceled_at) return { error: SEQUENCE_REFUSALS.canceled };
  if (f.seq.ended_at || sequenceSettled(f.members, f.grow)) return { error: SEQUENCE_REFUSALS.done };
  return { f };
}

const answer = (id) => ({ ok: true, view: sequenceViewOf(sequenceFacts(id)) });
export const requestOf = (id, position) => {
  const r = getDb().prepare('SELECT request FROM run_sequence_members WHERE sequence_id = ? AND position = ?').get(id, position);
  try { return JSON.parse((r && r.request) || '{}'); } catch { return {}; }
};
const runBefore = (members, k) => [...members].filter((m) => m.position < k && m.state === 'done' && !m.plans)
  .sort((a, b) => b.position - a.position)[0] || null;
const cancelOpen = (m, { now, actor }) => { if (m.ticket && OPEN_TICKET.has(m.ticket.status)) cancelTicket(m.ticket.id, { now, by: actor }); };

function reticket(f, m, { now, actor, brief = '' }) {
  cancelOpen(m, { now, actor });
  const request = requestOf(f.seq.id, m.position);
  if (brief) request.prompt = `${request.prompt || ''}${brief}`;
  const before = runBefore(f.members, m.position);
  if (before) delete request.sourceBranch; else request.sourceBranch = f.seq.source_branch;
  const t = createTicket({ title: m.title, projectDir: f.seq.project_dir, request, createdBy: actor, now,
    ...(before ? { after: { kind: 'pipeline', id: before.run }, afterPolicy: 'hold', sourceFromPrevious: true } : { runAtMs: now }) });
  const attempts = m.run ? [...m.attempts, m.run] : m.attempts;
  getDb().prepare('UPDATE run_sequence_members SET ticket_id = ?, pipeline_id = NULL, attempts = ? WHERE sequence_id = ? AND position = ?')
    .run(t.id, JSON.stringify(attempts), f.seq.id, m.position);
  return t.id;
}

const plansAgain = (f, stop) => Boolean(f.grow) && f.members.some((m) => m.position === stop.position && m.plans);

async function earlierPlanning(member, deps) {
  const runs = [...new Set([...member.attempts, member.run].filter(Boolean))];
  const read = deps?.readPlanIndex || readPlanIndex;
  let last = null;
  for (const run of [...runs].reverse()) {
    last = await read(run).catch(() => null);
    if (last?.ok) break;
  }
  return earlierPlanningBlock(runs, last);
}

export async function planAgainRefusal(id, grow, deps) {
  return (await growWorkflowRefusal(grow && grow.workflowId, deps)) || planningWorkflowRefusal(requestOf(id, 1).workflowId, deps);
}

function relink(members, from, ticketOf, { now, actor }) {
  let prev = ticketOf.get(from);
  for (const m of [...members].sort((a, b) => a.position - b.position)) {
    if (m.position <= from || !ticketOf.has(m.position)) continue;
    const own = ticketOf.get(m.position);
    if (m.ticket && OPEN_TICKET.has(m.ticket.status) && !(m.ticket.after && m.ticket.after.kind === 'ticket' && m.ticket.after.id === prev)) {
      updateTicket(own, { after: { kind: 'ticket', id: prev } }, { now, by: actor });
    }
    prev = own;
  }
}

export async function retryMember(id, { actor = null, now = Date.now(), resume, isLive = () => false, deps = null } = {}) {
  let { f, error } = verbFacts(id, { now, isLive });
  if (error) return { ok: false, error };
  const first = [...f.members].sort((a, b) => a.position - b.position).find((m) => !SETTLED.has(m.state));
  if (first && first.state === 'paused' && first.run) {
    await resume(first.run);
    return answer(id);
  }
  let stop = stopOf(f.members, { grow: f.grow });
  if (!stop) return { ok: false, error: SEQUENCE_REFUSALS.notStopped };
  let brief = '';
  if (plansAgain(f, stop)) {
    const why = await planAgainRefusal(id, f.grow, deps);
    if (why) return { ok: false, error: why };
    brief = await earlierPlanning(f.members.find((m) => m.position === stop.position), deps);
    ({ f, error } = verbFacts(id, { now, isLive }));
    if (error) return { ok: false, error };
    stop = stopOf(f.members, { grow: f.grow });
    if (!stop) return { ok: false, error: SEQUENCE_REFUSALS.notStopped };
  }
  const gone = runBefore(f.members, stop.position);
  if (gone && gone.archived) return { ok: false, error: SEQUENCE_REFUSALS.archivedBefore(memberRunNumber(f, gone) ?? gone.position) };
  tx(() => {
    const m = f.members.find((x) => x.position === stop.position);
    const ticketOf = new Map(f.members.filter((x) => x.position > m.position && !['skipped', 'canceled'].includes(x.state))
      .map((x) => [x.position, x.ticketId]));
    ticketOf.set(m.position, reticket(f, m, { now, actor, brief }));
    relink(f.members, m.position, ticketOf, { now, actor });
    if (isGrowStop(stop)) {
      const pending = { ...f.grow, state: 'pending' };
      for (const key of ['reason', 'text', 'plans', 'open', 'at']) delete pending[key];
      getDb().prepare('UPDATE run_sequences SET grow = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(pending), iso(now), id);
    }
  });
  return answer(id);
}

export function skipMember(id, { actor = null, now = Date.now(), isLive = () => false } = {}) {
  const { f, error } = verbFacts(id, { now, isLive });
  if (error) return { ok: false, error };
  const stop = stopOf(f.members, { grow: f.grow });
  if (!stop) return { ok: false, error: SEQUENCE_REFUSALS.notStopped };
  if (f.grow && stop.position === 1) return { ok: false, error: SEQUENCE_REFUSALS.nothingToBuild };
  const skipped = new Set([stop.position, ...skipClosure(f.members, stop.position)]);
  const nextLeft = [...f.members].sort((a, b) => a.position - b.position)
    .find((m) => m.position > stop.position && !skipped.has(m.position) && !SETTLED.has(m.state) && m.state !== 'canceled');
  const gone = nextLeft ? runBefore(f.members, nextLeft.position) : null;
  if (gone && gone.archived) return { ok: false, error: SEQUENCE_REFUSALS.archivedBefore(memberRunNumber(f, gone) ?? gone.position) };
  tx(() => {
    const mark = getDb().prepare('UPDATE run_sequence_members SET skipped_at = ? WHERE sequence_id = ? AND position = ?');
    for (const m of f.members) {
      if (!skipped.has(m.position)) continue;
      mark.run(iso(now), id, m.position);
      cancelOpen(m, { now, actor });
      m.state = 'skipped';
    }
    const left = [...f.members].sort((a, b) => a.position - b.position)
      .filter((m) => m.position > stop.position && !SETTLED.has(m.state) && m.state !== 'canceled');
    const next = left[0];
    if (!next) return;
    const ticketOf = new Map(left.map((m) => [m.position, m.ticketId]));
    const before = runBefore(f.members, next.position);
    if (before && next.ticket && OPEN_TICKET.has(next.ticket.status)) {
      updateTicket(next.ticketId, { after: { kind: 'pipeline', id: before.run }, afterPolicy: 'hold', sourceFromPrevious: true }, { now, by: actor });
    } else if (!before) {
      ticketOf.set(next.position, reticket(f, next, { now, actor }));
    }
    relink(f.members, next.position, ticketOf, { now, actor });
  });
  return answer(id);
}

export function cancelRest(id, { actor = null, now = Date.now() } = {}) {
  const { f, error } = verbFacts(id);
  if (error) return { ok: false, error };
  const canceled = [];
  tx(() => {
    for (const m of f.members) {
      if (m.state === 'skipped' || !m.ticket || !OPEN_TICKET.has(m.ticket.status)) continue;
      if (cancelTicket(m.ticket.id, { now, by: actor })) canceled.push(m.position);
    }
    getDb().prepare('UPDATE run_sequences SET canceled_at = ?, updated_at = ? WHERE id = ? AND canceled_at IS NULL').run(iso(now), iso(now), id);
  });
  if (canceled.length) removeSequenceFiles(id, canceled);
  return answer(id);
}

export async function buildAnyway(id, { now = Date.now(), isLive = () => false, deps } = {}) {
  const { f, error } = verbFacts(id, { now, isLive });
  if (error) return { ok: false, error };
  const stop = stopOf(f.members, { grow: f.grow });
  if (!stop || stop.reason !== 'open-plans') return { ok: false, error: SEQUENCE_REFUSALS.notOpenPlans };
  return growSequence(id, { force: true, now, isLive, deps });
}

export function sweepCanceledSequenceFiles() {
  const rows = getDb().prepare(`SELECT s.id FROM run_sequences s WHERE s.canceled_at IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM run_sequence_members m JOIN scheduled_runs t ON t.id = m.ticket_id
      WHERE m.sequence_id = s.id AND m.pipeline_id IS NULL AND t.status IN ('firing', 'fired'))`).all();
  for (const r of rows) removeSequenceFiles(r.id);
  return rows.length;
}
