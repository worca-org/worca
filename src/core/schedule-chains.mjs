import { SEQUENCE_TICKET_REFUSAL, readRunSequence, sequenceOfTicket } from './run-sequences.mjs';
import { cancelTicket, getTicket, runChains, updateTicket } from './scheduler.mjs';

const GONE = 'That row of runs is gone. Reload the page.';
const NOTHING_MISSED = 'Nothing in this row is waiting to start.';
const WAITING = new Set(['scheduled', 'missed']);
const STARTING = new Set(['fired', 'firing', 'scheduled']);
const SEQUENCE_FINISHED = new Set(['done', 'canceled']);

function findChain(chainId, isLive) {
  const id = String(chainId);
  return runChains({ isLive, keepDone: true }).find((c) => c.id === id)
    || runChains({ isLive, stoppedOnly: true }).find((c) => c.id === id)
    || null;
}

function memberRows(chain) {
  return chain.members.map((m) => ({ m, t: m.ticketId ? getTicket(m.ticketId) : null }));
}

const inSequence = (t) => !!t && ((t.after && t.after.policy === 'hold') || !!sequenceOfTicket(t.id));

function sequenceOwned(rows, isLive) {
  const seqLive = (id) => !!(isLive && isLive({ id, pipelineId: id }));
  const states = new Map();
  return rows.some(({ t }) => {
    if (!t) return false;
    const seq = sequenceOfTicket(t.id);
    if (!seq) return !!(t.after && t.after.policy === 'hold' && (WAITING.has(t.status) || t.status === 'firing'));
    if (!states.has(seq.id)) { const v = readRunSequence(seq.id, { isLive: seqLive }); states.set(seq.id, v ? v.state : null); }
    return !SEQUENCE_FINISHED.has(states.get(seq.id));
  });
}

function changedCount(now, named) {
  return `This row changed: ${now} ${now === 1 ? 'run waits' : 'runs wait'} now, not ${named}. Nothing was canceled.`;
}

export function cancelWaitingMembers(chainId, { by, now = Date.now(), isLive = null, expect = null } = {}) {
  const chain = findChain(chainId, isLive);
  if (!chain) return { status: 404, error: GONE };
  const rows = memberRows(chain);
  if (sequenceOwned(rows, isLive)) return { status: 409, error: SEQUENCE_TICKET_REFUSAL };
  const waiting = rows.map(({ t }) => t).filter((t) => t && WAITING.has(t.status) && !inSequence(t));
  if (expect != null && waiting.length !== expect) return { status: 409, error: changedCount(waiting.length, expect) };
  const tickets = [];
  for (const t of waiting) {
    const c = cancelTicket(t.id, { by, now });
    if (c) tickets.push(c);
  }
  return { canceled: tickets.length, tickets };
}

function successorsOf(members, n, through) {
  const out = new Set([n]);
  for (let i = n + 1; i < members.length; i++) {
    const p = members[i].after;
    if (p && out.has(p - 1) && through(i)) out.add(i);
  }
  out.delete(n);
  return out;
}

export async function startChainAnyway(chainId, { by, now = Date.now(), isLive = null, runNow } = {}) {
  const chain = findChain(chainId, isLive);
  if (!chain) return { status: 404, body: { error: GONE } };
  const rows = memberRows(chain);
  if (sequenceOwned(rows, isLive)) return { status: 409, body: { error: SEQUENCE_TICKET_REFUSAL } };
  const missed = (t) => !!t && t.status === 'missed' && !inSequence(t);
  const n = rows.findIndex(({ t }) => missed(t));
  if (n < 0) return { status: 409, body: { error: NOTHING_MISSED } };
  const r = await runNow(rows[n].t.id);
  if (!r || r.status !== 200 || !(r.body && STARTING.has(r.body.status))) return r;
  const through = (i) => missed(rows[i].t && getTicket(rows[i].t.id));
  for (const i of successorsOf(chain.members, n, through)) {
    // Why: Read each ticket again: someone may have given it a new time while runNow was awaited.
    const t = rows[i].t && getTicket(rows[i].t.id);
    if (!t || t.status !== 'missed' || !t.after) continue;
    updateTicket(t.id, { after: { kind: t.after.kind, id: t.after.id }, afterPolicy: t.after.policy }, { now, by });
  }
  return r;
}
