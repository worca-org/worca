// src/shared/run-steps.mjs — the rules every reader of a run's steps shares, with one home here: the execution rows of
// the ledger (state.steps[]), a step's status from its rows, which history lines of a session are worth showing, and how
// a clock time reads. The run page, the Runs list, a run's card, the chat widgets, the server and the CLI all call these,
// so they never disagree. A reader with a rule of its own on top (only rows that name a step, only rows in flight)
// filters the answer itself.
import { BOOKEND_EXECUTION_IDS } from './graph/constants.mjs';

/** Run statuses that mean "nothing is running any more". */
export const TERMINAL_RUN = new Set(['done', 'stopped', 'error', 'paused']);
/** Row statuses that mean "this execution is over". */
export const TERMINAL_ROW = new Set(['done', 'error', 'stopped', 'paused']);
/** The run's bookends (`x:preflight:1` / `x:done:1`): rows of their own, never executions, never progress. */
const BOOKEND_EXECS = new Set(BOOKEND_EXECUTION_IDS);

/** Ledger rows in arrival order, bookends dropped. An EXECUTION row ALWAYS
 *  carries `executionId` (=== key; graph/orchestrator `_execStep`). The
 *  harness's framework bookends are `_recordStep('preflight'|'done', 0, …)`
 *  rows — `{ key:'preflight'|'done', phase, cycle:0 }`, NO nodeId, NO
 *  executionId — so the executionId guard drops them; bookends that carry an
 *  execution id (`x:preflight:1` / `x:done:1`) are dropped by the id set. */
export function ledgerRows(st) {
  const out = [];
  for (const s of Array.isArray(st && st.steps) ? st.steps : []) {
    if (!s || !s.executionId) continue;
    if (BOOKEND_EXECS.has(s.executionId)) continue;
    out.push(s);
  }
  return out;
}

/**
 * The status precedence. Membership in `state.active` wins FIRST, before the
 * error rule, so a node whose OLDER execution errored and whose newer one
 * is in flight reads `active` (the error stays visible in that node's
 * footer rows). `rows` are THIS node's ledger
 * rows in arrival order; `ctx.active` is the Set of node ids in state.active
 * (already filtered: an entry whose own row is terminal is dropped by the
 * caller); `ctx.runStatus` is the run's status, lower-cased; `ctx.resolved`
 * means nothing runs any more.
 * @returns {'active'|'pending'|'skipped'|'paused'|'stopped'|'error'|'done'}
 */
export function statusOf(node, rows, ctx) {
  const list = Array.isArray(rows) ? rows : [];
  // 1. in flight. `state.active` is the scheduler's own word and can precede the
  //    node's first row (the parent exec `start` lands before `_execStep`).
  if (ctx.active.has(node.id)) return 'active';
  // 2. never fired. A DONE run means the scheduler drained without ever reaching
  //    this node — including End when endReached === false (quiescence). A
  //    stopped/error run stopped early, so its unreached nodes stay `pending`.
  if (!list.length) return ctx.runStatus === 'done' ? 'skipped' : 'pending';
  const last = list[list.length - 1];
  // 3. only the ledger knows a pause/stop: a paused execution completes as `done`
  //    on the wire, so the exec status alone would read it as finished.
  if (last.status === 'paused' || last.status === 'stopped') return last.status;
  // 4. any error in the node's history sticks.
  if (list.some((r) => r.status === 'error')) return 'error';
  // 5. finished cleanly.
  if (last.status === 'done') return 'done';
  // 6. started, not in flight, no terminal transition.
  return ctx.resolved ? 'stopped' : 'active';
}

/** A session that ran as separate sessions from the start: it never had a host, so nothing of it was resumed. */
export function sessionNeverHosted(s) {
  return s.mode === 'separate' && s.hostSessionId == null && !(s.turns > 0);
}

/**
 * Whether a session's history entry says something its card or report does not already say. Two do not: the degrade of a
 * session that took no turn, when it only repeats the reason the head line gives; and the resume or restart every
 * restore of a run writes, for a session that never had a host.
 * @param {{mode?:string, modeReason?:string|null, hostSessionId?:string|null, turns?:number}} s the session's summary
 * @param {{kind:string, reason?:string|null}} h one entry of its history
 * @returns {boolean}
 */
export function sessionHistoryShown(s, h) {
  const repeats = s.mode === 'separate' && !(s.turns > 0) && h.kind === 'degrade' && (h.reason ?? null) === (s.modeReason ?? null);
  return !repeats && !(sessionNeverHosted(s) && (h.kind === 'resume' || h.kind === 'restart'));
}

/**
 * A clock time in words: "21:00" on the day of `now`, "Mon 03:00" on another day; '' for no time.
 * @param {number} ms the time, epoch ms
 * @param {{now?:number, timeZone?:string}} [opts] `timeZone`: the caller's local zone by default
 * @returns {string}
 */
export function clockAt(ms, { now = Date.now(), timeZone } = {}) {
  if (!Number.isFinite(ms)) return '';
  const day = (t) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);
  return day(ms) === day(now) ? hm : `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(ms)} ${hm}`;
}
