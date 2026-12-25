// The small text helpers many files need. One name, one meaning: `plural` always says the number, `pluralWord` never.

/** "1 file", "3 files", "2 retries". */
export const plural = (n, one, many = `${one}s`) => `${n} ${pluralWord(n, one, many)}`;

/** "file" or "files", for a sentence that says the number elsewhere. */
export const pluralWord = (n, one, many = `${one}s`) => (n === 1 ? one : many);

/** "it broke" as "It broke". */
export const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** At most `max` characters, the ellipsis included. */
export function clip(s, max) {
  const t = String(s ?? '');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** What closes a sentence that ends with `s`: a full stop, or nothing where `s` brings one, as a time does in some languages
 *  ("06:00 p.m."). */
export const stopAfter = (s) => (/[.!?]$/.test(s) ? '' : '.');

/** "a", "a and b", "a, b and c". */
export const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
