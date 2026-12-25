// src/shared/run-status.mjs — the run statuses that mean "still going" and "over", once for the server, the CLI and the
// browser. A new status is added here, not in the file that asks. `paused` is neither: a parked run does not work and has
// not ended, so a reader that counts it says so (`[...LIVE, 'paused']`). What an ended status outranks is decided here
// too: a leftover question, and a tab's parked copy of the run. Pure: no imports.

/** Statuses of a run that is on its way or working. */
export const LIVE = Object.freeze(['created', 'starting', 'running', 'pausing']);
export const LIVE_SET = Object.freeze(new Set(LIVE));

/** Statuses the server gives a run that has ended. `interrupted` is not one: such a run can be resumed. */
export const ENDED = Object.freeze(['done', 'error', 'stopped']);
export const ENDED_SET = Object.freeze(new Set(ENDED));

/** Every word the browser takes for "over": the ended ones, an interrupted run, and synonyms no current server sends. */
export const TERMINAL = Object.freeze([...ENDED, 'aborted', 'failed', 'complete', 'completed', 'interrupted']);
export const TERMINAL_SET = Object.freeze(new Set(TERMINAL));

/** Statuses of a run that was put down and can be taken up again. */
export const PARKED = Object.freeze(['paused', 'interrupted']);
export const PARKED_SET = Object.freeze(new Set(PARKED));

/** One of the lists above as the inside of an SQL `status IN (…)`, so that no query carries a copy of its own. For these
 *  fixed words only: a value from outside is bound, never written into the text. */
export const sqlStatuses = (list) => list.map((s) => `'${s}'`).join(', ');

/**
 * The question a run still asks, or null. An ended status is final (#1659): the server refuses an answer to a run that is
 * done, stopped or in error, so a question left on one is not read. Every view asks this, never `run.pendingQuestion`.
 * @param {{status?:string, pendingQuestion?:any}|null|undefined} run
 */
export const openQuestion = (run) => (run && !ENDED_SET.has(String(run.status || '').toLowerCase()) && run.pendingQuestion) || null;

/**
 * The end a saved row puts on a tab's parked copy of its run: 'done' | 'stopped' | 'error', or '' for none (#1659). A
 * parked copy only ends, and a stop from another tab, the CLI or after a server restart reaches only the row. A
 * `pausing` or running copy is live on the server: its own frames come.
 */
export function endedByRow(tabStatus, savedStatus) {
  const saved = String(savedStatus || '').toLowerCase();
  return PARKED_SET.has(String(tabStatus || '').toLowerCase()) && ENDED_SET.has(saved) ? saved : '';
}
