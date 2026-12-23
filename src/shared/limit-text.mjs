// src/shared/limit-text.mjs
// A usage limit's wait: how it reads, and how long after the reset a run resumes. The server schedules the resume and
// writes the pause text; the page counts down to the same moment.

/** The resume runs this long after the limit resets (clocks differ; limits reset on the minute). */
export const LIMIT_RESUME_MARGIN_MS = 5 * 60_000;

/** "3h 12m" / "12m" / "under a minute". Pure. */
export function untilText(ms) {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return 'under a minute';
  const h = Math.floor(min / 60);
  return h ? `${h}h ${min % 60}m` : `${min}m`;
}
