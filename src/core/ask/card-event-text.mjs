// src/core/ask/card-event-text.mjs — the text of a chat card's answer. When a person acts on a card, a new turn starts
// with one `[worca event] …` line the model reads, under a notice row the person reads. What the card holds came from a
// model, a repository or a person, so it is cut, kept on one line, and may never open or close one of Worca's own tags.
// Pure; no imports, so every proposal module can take it.

// eslint-disable-next-line no-control-regex
export const BREAKS_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;
/** One line of at most `n` characters. */
export const clip = (v, n) => String(v ?? '').replace(BREAKS_RE, ' ').slice(0, n);

const TAG_RE = /\[(\/?)worca\s+(context|event)\]/gi;
/** `[worca context]` and `[worca event]`, opening or closing, in plain brackets: the model trusts what stands in the first
 *  and acts on the second, so text from outside Worca must hold neither. */
export const plainTags = (s) => String(s).replace(TAG_RE, (_, slash, word) => `(${slash}worca ${word.toLowerCase()})`);
/** Text that goes between the double quotes of an event line. */
export const quotable = (s) => plainTags(String(s).replace(/"/g, "'"));
// Why: Cut first: a tag split by a control character is whole only once clip made that character a blank.
export const eventText = (s, n) => quotable(clip(s, n));

const CODE_MAX = 40;
const NOTICE_MAX = 200;
const asIs = (s) => s;

/**
 * `[worca event] <type> card <id> …`: the prompt of the turn that follows the person's answer to a card.
 * @param {string} type  what the line calls the card
 * @param {{cardId:string, state:string, card?:object, result?:object|null}} answer  any state but `declined` and `failed` reads as applied
 * @param {object} kind  how this kind of card is worded
 * @param {number} kind.summary  how much of the card's summary the model reads
 * @param {number} kind.error    … of an error
 * @param {number} [kind.detail]  … of the result's detail; absent: the kind never tells it
 * @param {boolean} [kind.code]   a failure names its code
 * @param {string} [kind.declined]  words after `declined`
 * @param {string} [kind.applied]   words after `applied`
 * @param {string} [kind.beforeDetail]  what stands between the summary and the detail
 * @param {string} [kind.afterDetail]   what ends the line
 * @param {(v:any, n:number)=>string} [kind.cut]  the kind's own `clip`
 * @param {(s:string)=>string} [kind.scrub]  takes secrets out of an error and a detail
 */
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

/**
 * The person's row above that turn.
 * @param {object} kind
 * @param {number} kind.summary  how much of the card's summary it shows
 * @param {string} [kind.verb]  `Could not <verb> (…)`
 * @param {string} [kind.done]  the word a card that was applied starts with
 * @param {(result:object|null)=>any} [kind.more]  what an applied card adds (the result's detail)
 */
export function cardNoticeText({ state, card = {}, result = null }, { summary, verb = 'apply', done = 'Applied', more = (r) => r?.detail,
  cut = clip, scrub = asIs }) {
  const s = cut(card.summary, summary);
  if (state === 'declined') return `Declined: ${s}`;
  if (state === 'failed') return `Could not ${verb} (${s}): ${cut(scrub(result?.error || 'unknown error'), NOTICE_MAX)}`;
  const extra = more(result);
  return `${done}: ${s}${extra ? ` · ${cut(scrub(extra), NOTICE_MAX)}` : ''}`;
}
