export const plural = (n, one, many = `${one}s`) => `${n} ${pluralWord(n, one, many)}`;

export const pluralWord = (n, one, many = `${one}s`) => (n === 1 ? one : many);

export const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function clip(s, max) {
  const t = String(s ?? '');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export const stopAfter = (s) => (/[.!?]$/.test(s) ? '' : '.');

export const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
