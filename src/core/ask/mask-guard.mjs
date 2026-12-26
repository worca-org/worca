// src/core/ask/mask-guard.mjs
// The chat's read tools show stored text redacted (redact.mjs). A write tool that takes such text back must not store
// the redactor's mark over the credential it hides. A mark is known by its shape and never by where it came back: a
// renamed action or a note saved under a new name has no stored value of its own to compare with, and would lose the
// credential the moment the old one goes. What may go back in carries a tag (mark-tags.mjs), and the tag alone says
// which value it stands for, never the lines around it.
import { CREDENTIAL_MASK_RE, MARK_TAG } from '../../shared/secret-redact.mjs';
import { TAGGED_MARK_RE, maskTagged, redactAskText } from './redact.mjs';
import { markTag } from './mark-tags.mjs';

/** Both mark families an Ask redaction leaves, tagged or not, and the broker's `wbt_[redacted]`. A bare `***` is no mark. */
const MARK_RE = new RegExp(`<redacted(?:-jwt)?(?:${MARK_TAG})?>|\\[redacted\\]|${CREDENTIAL_MASK_RE.source}|\\*{3}${MARK_TAG}`, 'g');
const TAG_RE = new RegExp(`(${MARK_TAG})[>@]?$`);
const marksOf = (s) => (typeof s === 'string' ? s.match(MARK_RE) : null) || [];
/** The tag in one mark, null when it has none. */
const tagIn = (mark) => TAG_RE.exec(mark)?.[1].slice(1) ?? null;
const count = (s, m) => s.split(m).length - 1;

/** `v` with `fn` applied to every string in it (object keys stay). */
export const deepStrings = (v, fn) => (typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map((x) => deepStrings(x, fn))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepStrings(x, fn)])) : v);
const stringsIn = (v) => { const out = []; deepStrings(v, (s) => { out.push(s); return s; }); return out; };

/** True when any string in `v` holds a redaction mark. Cheap: ask it before reading what is stored. */
export const holdsMark = (v) => stringsIn(v).some((s) => marksOf(s).length > 0);

/** For one mark: whether the stored text holds it by itself (`own`), and whether redacting the stored text writes it. */
function markReader(stored, redact) {
  const raw = stringsIn(stored);
  const shown = raw.map((s) => redact(s));
  const written = (m) => shown.some((s, i) => count(s, m) > count(raw[i], m));
  return { written, own: (m) => raw.some((s) => s.includes(m)) && !written(m) };
}

/** Whether `next` holds a mark that is not the stored text's own. For values where a mark never means anything (a
 *  command, an environment value): refuse it, stored credential or not. */
export function holdsForeignMark(next, stored, { redact = redactAskText } = {}) {
  if (!holdsMark(next)) return false;
  const { own } = markReader(stored, redact);
  return stringsIn(next).some((s) => marksOf(s).some((m) => !own(m)));
}

/** Whether `next` holds a mark that hides something: in `stored`, or, by its tag, in what another tool showed. Storing it
 *  would keep the mark and lose the credential. For free text whose stored form may not go back to the chat, so it is
 *  refused and never filled in. */
export function holdsHidingMark(next, stored, { redact = redactAskText } = {}) {
  if (!holdsMark(next)) return false;
  const { written, own } = markReader(stored, redact);
  return stringsIn(next).some((s) => marksOf(s).some((m) => (tagIn(m) ? !own(m) : written(m))));
}

const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The spaces the line at `at` starts with; null when a word stands before `at` on it. */
const padAt = (s, at) => /^[ \t]*$/.exec(s.slice(at > 0 ? s.lastIndexOf('\n', at - 1) + 1 : 0, at))?.[0] ?? null;
/** A value on several lines (a private key) that moved from under the indent `from` to `to`: every line of it moves along. */
const moved = (raw, from, to) => (from === null || to === null || from === to ? raw : raw.replace(/\n([^\r\n]+)/g, (all, l) => (l.startsWith(from) ? `\n${to}${l.slice(from.length)}` : all)));

/** What the marks in `texts` stand for: tag → `{ raw, shown, pad }`, `shown` every way it was shown, `pad` the indent a value on
 *  several lines stands under. Null: two values have it. */
function valuesByTag(texts, tagOf) {
  const out = new Map();
  for (const s of new Set(stringsIn(texts))) {
    for (const { tag, shown, raw, at } of maskTagged(s, tagOf).hidden) {
      const known = out.get(tag);
      if (known === undefined) out.set(tag, { raw, shown: new Set([shown]), pad: raw.includes('\n') ? padAt(s, at) : null });
      else if (known?.raw === raw) known.shown.add(shown);
      // Why: Two values can share a tag: taking the first would write a wrong credential into the text.
      else out.set(tag, null);
    }
  }
  return out;
}

/**
 * `next` with every hidden value put back. A tagged mark gets the value its tag stands for in one of the `known` texts,
 * wherever the chat moved it; nothing else is ever put back. A mark that would replace a credential is refused: a tag no
 * known text has, a mark the chat took the tag out of. The marks `own` itself holds as plain text stay, as many as it
 * holds, and with `strict` they are the only ones that may; without it a mark that hides nothing stored passes, because a
 * person may write about marks.
 * @param {any} next  a string, or an object or list of them
 * @param {any} own  the text this write replaces, or null
 * @param {{ known?: any, all?: any, strict?: boolean, tagOf?: (raw: string) => string }} [o]  `known`: the texts a value may
 *   come from (default: `own`); `all`: every text the chat may have been shown, for the reason of a refusal (default: `known`);
 *   `stale`: what the stored texts held before somebody else changed them, for that reason too
 * @returns {{ ok: boolean, value: any, why?: 'untagged'|'broken'|'changed'|'elsewhere'|'unknown'|'foreign' }}  `ok: false`, storing it
 *   would lose a credential. `untagged`: a mark without its tag; `broken`: what stood right before the mark (`ghp_`, a
 *   private key's first line) is gone; `changed`: a value of `stale`; `elsewhere`: a value of `all` that `next` may not take; `unknown`: a tag that stands
 *   for nothing stored; `foreign` (strict): a mark that hides nothing here
 */
export function restoreMarks(next, own, { known = own, all = known, stale = [], strict = false, tagOf = markTag } = {}) {
  if (!holdsMark(next)) return { ok: true, value: next };
  const values = valuesByTag(known, tagOf);
  const lookup = (texts) => { let by = null; return (tag) => { by ??= valuesByTag(texts, tagOf); return !!by.get(tag); }; };
  const changed = lookup(stale);
  const elsewhere = lookup(all);
  const { written: hides } = markReader(all, redactAskText);
  const idOf = (m) => tagIn(m) ?? m;
  const plain = new Map();   // mark → how many more of it `own` holds itself
  for (const s of stringsIn(own)) for (const m of marksOf(s)) plain.set(idOf(m), (plain.get(idOf(m)) ?? 0) + 1);
  const isPlain = (m) => { const n = plain.get(idOf(m)) ?? 0; if (n) plain.set(idOf(m), n - 1); return n > 0; };
  let why = null;
  const refuse = (w) => { why ??= w; };

  const restore = (text) => {
    const tags = new Set(marksOf(text).map(tagIn).filter(Boolean));
    const forms = new Map();   // how a mark is shown, any line end and any indent in it → its value
    for (const t of tags) for (const shown of values.get(t)?.shown ?? []) forms.set(shown, values.get(t));
    const shape = [...forms.keys()].sort((a, b) => b.length - a.length).map((f) => escaped(f).replace(/\n/g, '\\r?\\n[ \\t]*'));
    // One value can read as two marks, the tag on the first (`Bearer <redacted#1f3a9c20><redacted>`): only a mark outside
    // the forms put back below stands on its own.
    for (const m of marksOf(shape.length ? text.replace(new RegExp(shape.join('|'), 'g'), '\n') : text)) {
      if (tagIn(m) || isPlain(m)) continue;
      if (hides(m)) refuse('untagged'); else if (strict) refuse('foreign');
    }
    if (!tags.size) return text;
    const eol = text.includes('\r\n') ? '\r\n' : text.includes('\n') ? '\n' : null;
    const bare = (s) => s.replace(/\r?\n[ \t]*/g, '\n');
    return text.replace(new RegExp([...shape, TAGGED_MARK_RE.source].join('|'), 'g'), (m, ...args) => {
      const found = forms.get(bare(m));
      if (found) {
        const raw = found.pad === null ? found.raw : moved(found.raw, found.pad, padAt(text, args.at(-2)));
        return eol ? raw.replace(/\r?\n/g, eol) : raw;
      }
      const tag = tagIn(m);
      if (!isPlain(m)) refuse(values.get(tag) ? 'broken' : changed(tag) ? 'changed' : elsewhere(tag) ? 'elsewhere' : 'unknown');
      return m;
    });
  };
  const value = deepStrings(next, restore);
  return why ? { ok: false, value: next, why } : { ok: true, value };
}
