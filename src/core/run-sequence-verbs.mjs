// src/core/run-sequence-verbs.mjs — a run sequence's one message and its three answers (plan 04 C8, README S17), 04-3a.
// A stop is a state that is found, not an event that is caught: noteSequenceStates reads every open sequence, and a stop
// whose key ("<position>:<ticketId>") differs from the sequence's stop_key is told once (stop_key is written first, D6).
// Retry, Skip and Cancel the rest do their database writes in one tx, then their side effects. Re-exported by
// run-sequences.mjs. Nothing here knows which workflow wrote a plan.
import { getDb, tx } from './db.mjs';
import { cancelTicket, createTicket, updateTicket } from './scheduler.mjs';
import { emitSequenceEvent, removeSequenceFiles, sequenceFacts, sequenceViewOf } from './run-sequences.mjs';
import { skipClosure, stopOf } from './run-sequence-state.mjs';

const iso = (ms) => new Date(ms).toISOString();
const OPEN_TICKET = new Set(['scheduled', 'missed']);
const SETTLED = new Set(['done', 'skipped']);

export const SEQUENCE_REFUSALS = Object.freeze({
  canceled: 'This run sequence was canceled.',
  done: 'This run sequence is done.',
  notStopped: 'This run sequence is not stopped.',
  /** M7: the run a new ticket would wait for (and build on) was archived, so its branch is gone: a retry would stop
   *  again at once, and a skip would skip the whole line. */
  archivedBefore: (k) => `Run ${k} was archived, and its branch with it. Retry and Skip build on that branch, so cancel the rest instead.`,
});
const unknown = (id) => `No run sequence ${id}.`;

function openSequenceIds() {
  return getDb().prepare('SELECT id FROM run_sequences WHERE canceled_at IS NULL AND ended_at IS NULL ORDER BY created_at, id').all().map((r) => r.id);
}

/** Every open sequence that is stopped, with the member that stopped it. */
export function stoppedSequences({ now = Date.now(), isLive = () => false } = {}) {
  const out = [];
  for (const id of openSequenceIds()) {
    const f = sequenceFacts(id, { isLive, now });
    const stop = f && stopOf(f.members);
    if (stop) out.push({ id, position: stop.position, reason: stop.reason });
  }
  return out;
}

/**
 * Read every open sequence once. A stop not yet told is told once: stop_key is claimed, then `tell(view, stop)` adds
 * the notice and the card and answers the card's id (or null), then `stopped` is emitted. A sequence whose every member
 * is done or skipped ends once: ended_at, its staged files removed, `ended` emitted.
 * @returns {Promise<{ stopped: number, ended: number }>}
 */
export async function noteSequenceStates({ now = Date.now(), isLive = () => false, tell = null } = {}) {
  const db = getDb();
  let stopped = 0;
  let ended = 0;
  for (const id of openSequenceIds()) {
    const f = sequenceFacts(id, { isLive, now });
    if (!f) continue;
    const view = sequenceViewOf(f);
    const stop = stopOf(f.members);
    if (stop) {
      const key = `${stop.position}:${stop.ticketId}`;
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
          // Told once all the same (D6): the row still reads stopped and the group page's buttons work.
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

/** The refusal every verb shares, or the facts to act on. */
function verbFacts(id, { now = Date.now(), isLive = () => false } = {}) {
  const f = sequenceFacts(id, { now, isLive });
  if (!f) return { error: unknown(id) };
  if (f.seq.canceled_at) return { error: SEQUENCE_REFUSALS.canceled };
  if (f.seq.ended_at || (f.members.length && f.members.every((m) => SETTLED.has(m.state)))) return { error: SEQUENCE_REFUSALS.done };
  return { f };
}

const answer = (id) => ({ ok: true, view: sequenceViewOf(sequenceFacts(id)) });
const requestOf = (id, position) => {
  const r = getDb().prepare('SELECT request FROM run_sequence_members WHERE sequence_id = ? AND position = ?').get(id, position);
  try { return JSON.parse((r && r.request) || '{}'); } catch { return {}; }
};
/** The run before member k: the highest position below k whose state is done. */
const runBefore = (members, k) => [...members].filter((m) => m.position < k && m.state === 'done').sort((a, b) => b.position - a.position)[0] || null;
const cancelOpen = (m, { now, actor }) => { if (m.ticket && OPEN_TICKET.has(m.ticket.status)) cancelTicket(m.ticket.id, { now, by: actor }); };

/**
 * A new ticket for member `m` from its stored request: after the run before it (hold, from its branch), or, with no
 * run before it, due now from the sequence's source branch. The member's row takes the ticket; its old run joins
 * `attempts`. Inside the caller's tx.
 */
function reticket(f, m, { now, actor }) {
  cancelOpen(m, { now, actor });
  const request = requestOf(f.seq.id, m.position);
  const before = runBefore(f.members, m.position);
  if (before) delete request.sourceBranch; else request.sourceBranch = f.seq.source_branch;
  const t = createTicket({ title: m.title, projectDir: f.seq.project_dir, request, createdBy: actor, now,
    ...(before ? { after: { kind: 'pipeline', id: before.run }, afterPolicy: 'hold', sourceFromPrevious: true } : { runAtMs: now }) });
  const attempts = m.run ? [...m.attempts, m.run] : m.attempts;
  getDb().prepare('UPDATE run_sequence_members SET ticket_id = ?, pipeline_id = NULL, attempts = ? WHERE sequence_id = ? AND position = ?')
    .run(t.id, JSON.stringify(attempts), f.seq.id, m.position);
  return t.id;
}

/** Every waiting member after `from` waits for the ticket of the nearest member left before it (strict order). */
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

/**
 * Retry. The first open member paused, or interrupted with a resume point: `await resume(pipelineId)` (a ResumeError
 * reaches the caller). The stopped member failed, stopped or never started: a new ticket from its stored request (C8).
 * @returns {Promise<{ ok: true, view } | { ok: false, error }>}
 */
export async function retryMember(id, { actor = null, now = Date.now(), resume, isLive = () => false } = {}) {
  const { f, error } = verbFacts(id, { now, isLive });
  if (error) return { ok: false, error };
  const first = [...f.members].sort((a, b) => a.position - b.position).find((m) => !SETTLED.has(m.state));
  if (first && first.state === 'paused' && first.run) {
    await resume(first.run);
    return answer(id);
  }
  const stop = stopOf(f.members);
  if (!stop) return { ok: false, error: SEQUENCE_REFUSALS.notStopped };
  const gone = runBefore(f.members, stop.position);
  if (gone && gone.archived) return { ok: false, error: SEQUENCE_REFUSALS.archivedBefore(gone.position) };
  tx(() => {
    const m = f.members.find((x) => x.position === stop.position);
    const ticketOf = new Map(f.members.filter((x) => x.position > m.position && !['skipped', 'canceled'].includes(x.state))
      .map((x) => [x.position, x.ticketId]));
    ticketOf.set(m.position, reticket(f, m, { now, actor }));
    relink(f.members, m.position, ticketOf, { now, actor });
  });
  return answer(id);
}

/**
 * Skip. The stopped member and every later one that builds on it are skipped and their open tickets canceled. The next
 * member left waits after the run before it, or, with none, gets a new ticket due now from the source branch; every
 * later member then waits for the one left before it.
 * @returns {{ ok: true, view } | { ok: false, error }}
 */
export function skipMember(id, { actor = null, now = Date.now(), isLive = () => false } = {}) {
  const { f, error } = verbFacts(id, { now, isLive });
  if (error) return { ok: false, error };
  const stop = stopOf(f.members);
  if (!stop) return { ok: false, error: SEQUENCE_REFUSALS.notStopped };
  const skipped = new Set([stop.position, ...skipClosure(f.members, stop.position)]);
  const nextLeft = [...f.members].sort((a, b) => a.position - b.position)
    .find((m) => m.position > stop.position && !skipped.has(m.position) && !SETTLED.has(m.state) && m.state !== 'canceled');
  const gone = nextLeft ? runBefore(f.members, nextLeft.position) : null;
  if (gone && gone.archived) return { ok: false, error: SEQUENCE_REFUSALS.archivedBefore(gone.position) };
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

/**
 * Cancel the rest: every member whose ticket is scheduled or missed is canceled, and canceled_at is set. A working
 * member, or one whose ticket is firing or fired with no run yet, finishes. The canceled members' folders go; a starting
 * member keeps its folder until its run is known (noteMemberPipeline).
 * @returns {{ ok: true, view } | { ok: false, error }}
 */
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

/** D16's sweep, once after a start: the folder of every canceled sequence that has no starting member goes. */
export function sweepCanceledSequenceFiles() {
  const rows = getDb().prepare(`SELECT s.id FROM run_sequences s WHERE s.canceled_at IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM run_sequence_members m JOIN scheduled_runs t ON t.id = m.ticket_id
      WHERE m.sequence_id = s.id AND m.pipeline_id IS NULL AND t.status IN ('firing', 'fired'))`).all();
  for (const r of rows) removeSequenceFiles(r.id);
  return rows.length;
}
