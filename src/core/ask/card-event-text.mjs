export const BREAKS_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;
export const clip = (v, n) => String(v ?? '').replace(BREAKS_RE, ' ').slice(0, n);

const TAG_RE = /\[(\/?)worca\s+(context|event)\]/gi;
export const plainTags = (s) => String(s).replace(TAG_RE, (_, slash, word) => `(${slash}worca ${word.toLowerCase()})`);
export const quotable = (s) => plainTags(String(s).replace(/"/g, "'"));
// Why: Cut first: a tag split by a control character is whole only once clip made that character a blank.
export const eventText = (s, n) => quotable(clip(s, n));

const CODE_MAX = 40;
const NOTICE_MAX = 200;
const asIs = (s) => s;

export function cardEventPrompt(type, { cardId, state, card = {}, result = null }, { summary, error, detail = 0, code = false,
  declined = '', applied = '', beforeDetail = '', afterDetail = '', cut = clip, scrub = asIs }) {
  const text = (v, n) => quotable(cut(v, n));
  const line = (what) => `[worca event] ${type} card ${cardId} ${what}; "${text(card.summary, summary)}"`;
  if (state === 'declined') return line(`declined${declined}`);
  if (state === 'failed') {
    return line(`failed${code && result?.code ? ` (${text(result.code, CODE_MAX)})` : ''}: ${text(scrub(result?.error || 'unknown error'), error)}`);
  }
  return `${line(`applied${applied}`)}${beforeDetail}${detail && result?.detail ? `; ${text(scrub(result.detail), detail)}` : ''}${afterDetail}`;
}

export function cardNoticeText({ state, card = {}, result = null }, { summary, verb = 'apply', done = 'Applied', more = (r) => r?.detail,
  cut = clip, scrub = asIs }) {
  const s = cut(card.summary, summary);
  if (state === 'declined') return `Declined: ${s}`;
  if (state === 'failed') return `Could not ${verb} (${s}): ${cut(scrub(result?.error || 'unknown error'), NOTICE_MAX)}`;
  const extra = more(result);
  return `${done}: ${s}${extra ? ` · ${cut(scrub(extra), NOTICE_MAX)}` : ''}`;
}
