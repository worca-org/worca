// src/core/shape/feature-overview.mjs — what the feature page's Overview card reads from the server (slice 4, D10, D14,
// D17): the Goal (the stored goal, else the request's first sentence), the latest finished run's work branch, the branch
// the feature started from and Worca's stored reason for its Effort pick. Pure; never throws.

const GOAL_MAX = 240;
const REASON_MAX = 200;
const MARKER = /^(?:#+|[-*>])\s*/;

/** The first sentence of a request: front matter, code fences, blank lines and a leading `#`, `-`, `*` or `>` skipped;
 *  cut after the first `.`, `!` or `?` that ends a word (the whole first line when there is none); whitespace
 *  collapsed and capped at 240 characters with "…". '' for a non-string or an empty text. */
export function firstSentence(text) {
  if (typeof text !== 'string') return '';
  const lines = text.split(/\r?\n/);
  let i = 0;
  if (lines[0] && lines[0].trim() === '---') {
    const end = lines.findIndex((l, k) => k > 0 && l.trim() === '---');
    if (end > 0) i = end + 1;
  }
  let line = '';
  for (; i < lines.length; i += 1) {
    const l = lines[i].trim();
    if (!l) continue;
    if (l.startsWith('```')) {
      const close = lines.findIndex((x, k) => k > i && x.trim().startsWith('```'));
      if (close < 0) return '';
      i = close;
      continue;
    }
    line = l.replace(MARKER, '').trim();
    if (line) break;
  }
  if (!line) return '';
  const stop = /[.!?](?=\s|$)/.exec(line);
  const out = (stop ? line.slice(0, stop.index + 1) : line).replace(/\s+/g, ' ').trim();
  return out.length > GOAL_MAX ? `${out.slice(0, GOAL_MAX - 1)}…` : out;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** featureView's `overview` key (D17). `finished`: [{index, branch}] of the done runs in run order. `createdAt` and
 *  `shippedAt` give the time tile's span (`since`, `until`), each an ISO string or null. Frozen. */
export function featureOverviewOf({ why, prompt, finished, started, reason, createdAt, shippedAt } = {}) {
  const goal = str(why) || firstSentence(prompt);
  const names = Array.isArray(finished) ? finished.map((x) => str(x && x.branch)).filter(Boolean) : [];
  return Object.freeze({
    goal,
    branch: names.length ? names.at(-1) : null,
    started: str(started) || null,
    reason: typeof reason === 'string' ? reason.slice(0, REASON_MAX) : '',
    since: str(createdAt) || null,
    until: str(shippedAt) || null,
  });
}
