// src/shared/run-status.mjs — the run statuses that mean "still going" and "over", once for the server, the CLI and the
// browser. A new status is added here, not in the file that asks. `paused` is in none of them: a parked run neither works
// nor has ended, so a reader that counts it says so (`[...LIVE, 'paused']`). Pure: no imports.

/** Statuses of a run that is on its way or working. */
export const LIVE = Object.freeze(['created', 'starting', 'running', 'pausing']);
export const LIVE_SET = Object.freeze(new Set(LIVE));

/** Statuses the server gives a run that has ended. `interrupted` is not one: such a run can be resumed. */
export const ENDED = Object.freeze(['done', 'error', 'stopped']);
export const ENDED_SET = Object.freeze(new Set(ENDED));

/** Every word the browser takes for "over": the ended ones, an interrupted run, and synonyms no current server sends. */
export const TERMINAL = Object.freeze([...ENDED, 'aborted', 'failed', 'complete', 'completed', 'interrupted']);
export const TERMINAL_SET = Object.freeze(new Set(TERMINAL));
