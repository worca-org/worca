import { LIMIT_RESUME_MARGIN_MS, untilText } from '../../src/shared/limit-text.mjs';

const OPENROUTER_RE = /^OpenRouter's free-model requests/;

export function limitNoun(detail) {
  const s = String(detail || '');
  return /weekly limit/i.test(s) ? 'weekly limit' : /session limit/i.test(s) ? 'session limit' : 'usage limit';
}

export function resumeTicketOf(tickets, pipelineId) {
  return (tickets || []).find((t) => t && t.resumePipelineId === pipelineId && !t.scheduleId
    && (t.status === 'scheduled' || t.status === 'firing' || t.status === 'missed')) || null;
}

export function limitNotice({ pauseDetail = null, whose = '', limitResetAt = null, ticket = null, now = Date.now() }) {
  const openRouter = OPENROUTER_RE.test(pauseDetail || '');
  const lead = openRouter ? `Paused: ${pauseDetail}.` : `Paused: ${whose}${limitNoun(pauseDetail)}.`;
  const none = { timeAt: null, sentence: '', countdownTo: null, repaintAt: null, action: null };
  if (ticket) {
    const at = Date.parse(ticket.runAt);
    if (ticket.status === 'firing' || (ticket.status === 'scheduled' && Number.isFinite(at) && at <= now)) {
      return { ...none, state: 'D', lead: 'Paused: resuming…' };
    }
    const cancel = { kind: 'cancel', ticketId: ticket.id };
    if (ticket.status === 'missed') {
      return { ...none, state: 'C2', lead, timeAt: at, sentence: 'The scheduled resume at {t} was missed', action: cancel };
    }
    return { ...none, state: 'C', lead, timeAt: at, sentence: 'Resumes automatically at {t}', countdownTo: at, repaintAt: at, action: cancel };
  }
  const reset = Date.parse(limitResetAt ?? '');
  if (!Number.isFinite(reset)) return { ...none, state: 'A', lead: null };
  const at = reset + LIMIT_RESUME_MARGIN_MS;
  if (at <= now) return { ...none, state: 'B2', lead, timeAt: reset, sentence: 'It reset at {t}. Resume to continue' };
  const action = { kind: 'schedule', at };
  if (openRouter) return { ...none, state: 'B', lead, repaintAt: at, action };
  if (reset <= now) return { ...none, state: 'B', lead, timeAt: reset, sentence: 'It reset at {t}', repaintAt: at, action };
  return { ...none, state: 'B', lead, timeAt: reset, sentence: 'It resets at {t}', countdownTo: reset, repaintAt: reset, action };
}

export function countdownText(to, now = Date.now()) { return `in ${untilText(to - now)}`; }
