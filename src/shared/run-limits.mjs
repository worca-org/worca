// src/shared/run-limits.mjs
// Limits of a run that the server enforces and the page names.

/** The longest direction a run takes, in characters. */
export const DIRECTION_MAX_CHARS = 4000;
/** The fix runs Watch PR starts for one pull request before it stops and leaves the rest to a person. */
export const MAX_FIX_RUNS = 3;
