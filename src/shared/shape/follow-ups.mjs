// src/shared/shape/follow-ups.mjs — Shaper small runs, slice 17 (flag shaperSmallRuns): a feature's follow-ups, the
// Verifier notes a person answered Later. Which they are, how their text goes into a pull request body as inert plain
// text, the "Follow-ups:" block with its size limit, and the warning when a body could not list them. Pure, no DOM.
import { noteAnswerOf } from './note-answers.mjs';
import { inertClosingRefs } from '../closing-refs.mjs';

export const FOLLOW_UPS_HEAD = 'Follow-ups:';
export const FOLLOW_UPS_MAX_CHARS = 8000;
export const WITHHELD_FOLLOW_UP = "A follow-up is withheld here: it may hold a secret. It is on the feature's Ship card.";
export const FOLLOW_UPS_NOT_LISTED = 'follow-ups not listed in its pull request';

const checksOf = (verify) => (verify && Array.isArray(verify.checks) ? verify.checks : []);

/** The texts of every note answered Later, across the checks in check order then note order, each distinct text once
 *  (first occurrence wins). Never throws: a malformed check or note is skipped. */
export function followUpsOf(verify) {
  const out = [];
  const seen = new Set();
  for (const c of checksOf(verify)) {
    const findings = c && typeof c === 'object' && c.result && Array.isArray(c.result.findings) ? c.result.findings : [];
    for (const f of findings) {
      if (!f || typeof f !== 'object' || typeof f.text !== 'string' || !f.text) continue;
      if (noteAnswerOf(c, f.id) !== 'later' || seen.has(f.text)) continue;
      seen.add(f.text);
      out.push(f.text);
    }
  }
  return out;
}

// A closing keyword right before an issue or pull URL: GitHub closes that issue on merge. The URL is one run of
// non-space characters, tested on its own, so the match never backtracks.
const CLOSING_URL = /\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)(:?\s+)(https?:\/\/\S+)/gi;
const ISSUE_URL = /\/(?:issues|pull)\/\d/;
const PUNCTUATION = /[!-/:-@[-`{-~]/g;

/** `text` as inert plain text for a pull request body: one line, closing references made plain words, every ASCII
 *  punctuation character backslash-escaped, and a word joiner after each `@` so it mentions no one. */
export function prPlainText(text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  const inert = inertClosingRefs(line)
    .replace(CLOSING_URL, (m, keyword, gap, url) => (ISSUE_URL.test(url) ? `${keyword}${gap}issue at ${url}` : m));
  return inert.replace(PUNCTUATION, '\\$&').replaceAll('\\@', '\\@\u2060');
}

const moreLine = (n) => `- and ${n} more on the feature's Ship card`;

/** The "Follow-ups:" block, one `- ` line per follow-up in plain text, '' for none. Past `maxChars` the trailing items
 *  give way to one line saying how many more are on the Ship card, and the block stays within `maxChars`. */
export function followUpsBlock(texts, { maxChars = FOLLOW_UPS_MAX_CHARS } = {}) {
  if (!Array.isArray(texts) || !texts.length) return '';
  const items = texts.map((t) => `- ${prPlainText(t)}`);
  const whole = [FOLLOW_UPS_HEAD, ...items].join('\n');
  if (whole.length <= maxChars) return whole;
  const kept = [];
  let size = FOLLOW_UPS_HEAD.length;
  for (let i = 0; i < items.length; i++) {
    const tail = `\n${moreLine(items.length - i - 1)}`;
    if (size + 1 + items[i].length + (i < items.length - 1 ? tail.length : 0) > maxChars) break;
    kept.push(items[i]);
    size += 1 + items[i].length;
  }
  return [FOLLOW_UPS_HEAD, ...kept, moreLine(items.length - kept.length)].join('\n');
}

/** The ship warning when the body at `where` could not list the follow-ups, naming each in its plain text. */
export function followUpsNotListed(where, texts) {
  return `${where}: ${FOLLOW_UPS_NOT_LISTED}: ${(Array.isArray(texts) ? texts : []).join('; ')}`;
}
