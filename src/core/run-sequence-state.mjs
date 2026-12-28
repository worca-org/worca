import { reviewReasonText } from '../shared/reviewer-stop-words.mjs';
import { LIVE_SET } from '../shared/run-status.mjs';

const SETTLED = new Set(['done', 'skipped']);
const GROW_STOPS = new Set(['held', 'failed']);

const settledOk = (m) => SETTLED.has(m.state) && !(m.state === 'done' && m.nothingChanged);
const hasResumePoint = (row) => row.resume_point != null || row.resumePoint != null;
const gateState = (gate) => (gate && typeof gate === 'object' ? gate.state : gate) || null;
const byPosition = (members) => [...members].sort((a, b) => a.position - b.position);

export function memberStateOf({ skippedAt = null, canceledAt = null, ticket = null, row = null, live = () => null, isLive = () => false,
  now = Date.now(), firedLiveMs = 3 * 60_000 } = {}) {
  if (skippedAt) return 'skipped';
  if (!row && canceledAt) return 'canceled';
  if (row) {
    const s = String(row.status || '');
    if (s === 'done') return isLive(row.id) ? 'working' : 'done';
    if (s === 'error' || (s === 'interrupted' && !hasResumePoint(row))) return 'failed';
    if (s === 'stopped') return 'stopped';
    if (s === 'paused' || s === 'interrupted') return 'paused';
    if (LIVE_SET.has(s)) {
      const l = live(row.id);
      return l && l.asking ? 'needs-you' : 'working';
    }
    return 'working';
  }
  if (!ticket) return 'failed';
  if (ticket.status === 'scheduled' || ticket.status === 'firing') return 'waiting';
  if (ticket.status === 'fired') {
    const since = Date.parse(ticket.updatedAt);
    // Why: A ticket that fired but never got a run would otherwise read as working forever.
    return isLive(ticket.id) || !Number.isFinite(since) || now - since < firedLiveMs ? 'working' : 'failed';
  }
  return 'failed';
}

export function stopOf(members, { grow = null } = {}) {
  const sorted = byPosition(members || []);
  const first = sorted.find((m) => !settledOk(m));
  if (!first) {
    if (!grow || !GROW_STOPS.has(grow.state) || !sorted.length) return null;
    return { position: sorted[0].position, title: sorted[0].title, reason: grow.reason || 'refused', ticketId: sorted[0].ticketId || null };
  }
  const at = (reason) => ({ position: first.position, title: first.title, reason, ticketId: first.ticketId || null });
  if (first.state === 'stopped') {
    return reviewReasonText(first.reviewReason)
      ? { ...at('stopped'), by: 'reviewer', reviewReason: first.reviewReason } : at('stopped');
  }
  if (first.state === 'done') return at('no-changes');
  if (first.state === 'failed') return at(first.run ? 'failed' : 'not-started');
  if (first.state === 'waiting' && ['bad', 'gone'].includes(gateState(first.gate))) return at('not-started');
  return null;
}

export function sequenceStateOf(members, { canceledAt = null, grow = null } = {}) {
  const ms = members || [];
  if (canceledAt) return 'canceled';
  if (stopOf(ms, { grow })) return 'stopped';
  if (ms.length && ms.every(settledOk)) return grow && grow.state === 'pending' ? 'working' : 'done';
  if (ms.some((m) => m.state === 'needs-you' || m.state === 'paused')) return 'needs-you';
  if (ms.some((m) => m.state === 'working')) return 'working';
  return 'waiting';
}

export function sequenceSettled(members, grow = null) {
  const ms = members || [];
  return ms.length > 0 && ms.every(settledOk) && (!grow || grow.state === 'done');
}

export function skipClosure(members, position) {
  const gone = new Set([position]);
  const out = [];
  for (const m of byPosition(members || [])) {
    if (m.position <= position) continue;
    if ((Array.isArray(m.dependsOn) ? m.dependsOn : []).some((j) => gone.has(j))) { gone.add(m.position); out.push(m.position); }
  }
  return out;
}

export function waitingAfter(members, position) {
  return byPosition(members || []).filter((m) => m.position > position && m.state !== 'skipped' && m.state !== 'canceled');
}
