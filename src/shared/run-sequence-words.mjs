// src/shared/run-sequence-words.mjs — the words of a stopped run sequence's one message (plan 04 C8, README S17), shared
// by the server (the notice, the chat's context line, the channel text) and the browser (the stop card). Pure, no imports.

/** “{title}” failed · “{title}” was stopped · “{title}” could not start. */
export function sequenceStopHead({ title, reason } = {}) {
  const t = `“${title ?? ''}”`;
  if (reason === 'stopped') return `${t} was stopped`;
  if (reason === 'not-started') return `${t} could not start`;
  return `${t} failed`;
}

/** How many runs wait after the stopped one. */
export function sequenceStopLine(waiting) {
  const n = Number.isInteger(waiting) && waiting > 0 ? waiting : 0;
  if (n === 0) return 'It was the last run.';
  if (n === 1) return '1 run after it is waiting.';
  return `${n} runs after it are waiting.`;
}

/** What Skip would also leave out, or '' when it leaves out nothing else. */
export function sequenceStopAlso(alsoSkips) {
  const titles = Array.isArray(alsoSkips) ? alsoSkips.filter((t) => typeof t === 'string' && t) : [];
  return titles.length ? `Skip also leaves out: ${titles.join(', ')}.` : '';
}

/** The answered card's word, before the member's title. `none`: the sequence was no longer stopped. */
export const SEQUENCE_VERB_DONE = Object.freeze({ retry: 'Retried', skip: 'Skipped', cancel: 'Canceled the rest', none: 'No longer stopped' });
