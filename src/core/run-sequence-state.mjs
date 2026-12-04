// src/core/run-sequence-state.mjs — a run sequence's states (plan 04 C3, README S16). No I/O: the store reads the
// rows and hands them in. States are derived, never stored.

const ACTIVE_RUN = new Set(['created', 'starting', 'running', 'pausing']);
const SETTLED = new Set(['done', 'skipped']);

const hasResumePoint = (row) => row.resume_point != null || row.resumePoint != null;
const gateState = (gate) => (gate && typeof gate === 'object' ? gate.state : gate) || null;
const byPosition = (members) => [...members].sort((a, b) => a.position - b.position);

/**
 * One member's state, first match wins (C3's table). `row` is the member's pipeline row (`{ id, status, resume_point }`),
 * `ticket` its current ticket, `live(id)` the live slice of a run (`asking`), `isLive(id)` true while a run still commits
 * its work (or, for a fired ticket with no row yet, while its run id is live). A ticket that fired and never got a row is
 * working only while its run is live or within `firedLiveMs` of its last change (the scheduler's FIRED_UNKNOWN_LIVE_MS):
 * past that it could not start (M5: the harness threw before createPipeline, or the server went down between the fire
 * and the first state), so the line stops instead of reading working forever. `gate` is used by stopOf only.
 * @returns {'skipped'|'canceled'|'working'|'done'|'failed'|'stopped'|'paused'|'needs-you'|'waiting'}
 */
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
    if (ACTIVE_RUN.has(s)) {
      const l = live(row.id);
      return l && l.asking ? 'needs-you' : 'working';
    }
    return 'working';   // an unknown status: keep the line as it is rather than guess a stop
  }
  if (!ticket) return 'failed';
  if (ticket.status === 'scheduled' || ticket.status === 'firing') return 'waiting';
  if (ticket.status === 'fired') {
    const since = Date.parse(ticket.updatedAt);
    return isLive(ticket.id) || !Number.isFinite(since) || now - since < firedLiveMs ? 'working' : 'failed';
  }
  return 'failed';   // failed, missed, skipped, or canceled while the sequence is not: it could not start
}

/**
 * The stop: the first member that is neither done nor skipped, when it failed, was stopped, or could not start (no run,
 * or waiting behind a run before it that is bad or gone). Members are `{ position, title, state, run, ticketId, gate }`.
 * @returns {{ position: number, title: string, reason: 'failed'|'stopped'|'not-started', ticketId: string|null }|null}
 */
export function stopOf(members) {
  const first = byPosition(members || []).find((m) => !SETTLED.has(m.state));
  if (!first) return null;
  const at = (reason) => ({ position: first.position, title: first.title, reason, ticketId: first.ticketId || null });
  if (first.state === 'stopped') return at('stopped');
  if (first.state === 'failed') return at(first.run ? 'failed' : 'not-started');
  if (first.state === 'waiting' && ['bad', 'gone'].includes(gateState(first.gate))) return at('not-started');
  return null;
}

/** The sequence's state (S6 words): canceled, stopped, done, needs-you, working, else waiting. */
export function sequenceStateOf(members, { canceledAt = null } = {}) {
  const ms = members || [];
  if (canceledAt) return 'canceled';
  if (stopOf(ms)) return 'stopped';
  if (ms.length && ms.every((m) => SETTLED.has(m.state))) return 'done';
  if (ms.some((m) => m.state === 'needs-you' || m.state === 'paused')) return 'needs-you';
  if (ms.some((m) => m.state === 'working')) return 'working';
  return 'waiting';
}

/** The positions Skip on `position` also skips: every later member that builds on it, directly or through another. */
export function skipClosure(members, position) {
  const gone = new Set([position]);
  const out = [];
  for (const m of byPosition(members || [])) {
    if (m.position <= position) continue;
    if ((Array.isArray(m.dependsOn) ? m.dependsOn : []).some((j) => gone.has(j))) { gone.add(m.position); out.push(m.position); }
  }
  return out;
}

/** The members after `position` that still wait their turn: neither skipped nor canceled. */
export function waitingAfter(members, position) {
  return byPosition(members || []).filter((m) => m.position > position && m.state !== 'skipped' && m.state !== 'canceled');
}
