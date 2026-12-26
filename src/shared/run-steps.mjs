import { BOOKEND_EXECUTION_IDS } from './graph/constants.mjs';
import { clockTime } from './format.mjs';

export const TERMINAL_RUN = new Set(['done', 'stopped', 'error', 'paused']);
export const TERMINAL_ROW = new Set(['done', 'error', 'stopped', 'paused']);
const BOOKEND_EXECS = new Set(BOOKEND_EXECUTION_IDS);

export function ledgerRows(st) {
  const out = [];
  for (const s of Array.isArray(st && st.steps) ? st.steps : []) {
    if (!s || !s.executionId) continue;
    if (BOOKEND_EXECS.has(s.executionId)) continue;
    out.push(s);
  }
  return out;
}

export function statusOf(node, rows, ctx) {
  const list = Array.isArray(rows) ? rows : [];
  if (ctx.active.has(node.id)) return 'active';
  if (!list.length) return ctx.runStatus === 'done' ? 'skipped' : 'pending';
  const last = list[list.length - 1];
  if (last.status === 'paused' || last.status === 'stopped') return last.status;
  if (list.some((r) => r.status === 'error')) return 'error';
  if (last.status === 'done') return 'done';
  return ctx.resolved ? 'stopped' : 'active';
}

export function sessionNeverHosted(s) {
  return s.mode === 'separate' && s.hostSessionId == null && !(s.turns > 0);
}

export function sessionHistoryShown(s, h) {
  const repeats = s.mode === 'separate' && !(s.turns > 0) && h.kind === 'degrade' && (h.reason ?? null) === (s.modeReason ?? null);
  return !repeats && !(sessionNeverHosted(s) && (h.kind === 'resume' || h.kind === 'restart'));
}

export function clockAt(ms, { now = Date.now(), timeZone } = {}) {
  return clockTime(ms, { now, timeZone, locale: 'en-GB' });
}
