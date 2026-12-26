import { CREDENTIAL_MASK_SOURCE, MARK_TAG } from '../../shared/secret-redact.mjs';
import { TAGGED_MARK_RE, maskTagged, redactAskText } from './redact.mjs';
import { markTag } from './mark-tags.mjs';

const MARK_RE = new RegExp(`<redacted(?:-jwt)?(?:${MARK_TAG})?>|\\[redacted\\]|${CREDENTIAL_MASK_SOURCE}|\\*{3}${MARK_TAG}`, 'g');
const TAG_RE = new RegExp(`(${MARK_TAG})[>@]?$`);
const marksOf = (s) => (typeof s === 'string' ? s.match(MARK_RE) : null) || [];
const tagIn = (mark) => TAG_RE.exec(mark)?.[1].slice(1) ?? null;
const count = (s, m) => s.split(m).length - 1;

export const deepStrings = (v, fn) => (typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map((x) => deepStrings(x, fn))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepStrings(x, fn)])) : v);
const stringsIn = (v) => { const out = []; deepStrings(v, (s) => { out.push(s); return s; }); return out; };

export const holdsMark = (v) => stringsIn(v).some((s) => marksOf(s).length > 0);

function markReader(stored, redact) {
  const raw = stringsIn(stored);
  const shown = raw.map((s) => redact(s));
  const written = (m) => shown.some((s, i) => count(s, m) > count(raw[i], m));
  return { written, own: (m) => raw.some((s) => s.includes(m)) && !written(m) };
}

export function holdsForeignMark(next, stored, { redact = redactAskText } = {}) {
  if (!holdsMark(next)) return false;
  const { own } = markReader(stored, redact);
  return stringsIn(next).some((s) => marksOf(s).some((m) => !own(m)));
}

export function holdsHidingMark(next, stored, { redact = redactAskText } = {}) {
  if (!holdsMark(next)) return false;
  const { written, own } = markReader(stored, redact);
  return stringsIn(next).some((s) => marksOf(s).some((m) => (tagIn(m) ? !own(m) : written(m))));
}

const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const padAt = (s, at) => /^[ \t]*$/.exec(s.slice(at > 0 ? s.lastIndexOf('\n', at - 1) + 1 : 0, at))?.[0] ?? null;
const moved = (raw, from, to) => (from === null || to === null || from === to ? raw : raw.replace(/\n([^\r\n]+)/g, (all, l) => (l.startsWith(from) ? `\n${to}${l.slice(from.length)}` : all)));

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

export function restoreMarks(next, own, { known = own, all = known, stale = [], strict = false, tagOf = markTag } = {}) {
  if (!holdsMark(next)) return { ok: true, value: next };
  const values = valuesByTag(known, tagOf);
  const lookup = (texts) => { let by = null; return (tag) => { by ??= valuesByTag(texts, tagOf); return !!by.get(tag); }; };
  const changed = lookup(stale);
  const elsewhere = lookup(all);
  const { written: hides } = markReader(all, redactAskText);
  const idOf = (m) => tagIn(m) ?? m;
  const plain = new Map();
  for (const s of stringsIn(own)) for (const m of marksOf(s)) plain.set(idOf(m), (plain.get(idOf(m)) ?? 0) + 1);
  const isPlain = (m) => { const n = plain.get(idOf(m)) ?? 0; if (n) plain.set(idOf(m), n - 1); return n > 0; };
  let why = null;
  const refuse = (w) => { why ??= w; };

  const restore = (text) => {
    const tags = new Set(marksOf(text).map(tagIn).filter(Boolean));
    const forms = new Map();
    for (const t of tags) for (const shown of values.get(t)?.shown ?? []) forms.set(shown, values.get(t));
    const shape = [...forms.keys()].sort((a, b) => b.length - a.length).map((f) => escaped(f).replace(/\n/g, '\\r?\\n[ \\t]*'));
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
