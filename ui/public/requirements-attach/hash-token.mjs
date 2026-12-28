const WHITESPACE = /\s/;

export function findHashToken(text, caret) {
  if (typeof text !== 'string' || !Number.isInteger(caret)) return null;
  if (caret < 1 || caret > text.length) return null;
  for (let i = caret - 1; i >= 0; i--) {
    const ch = text[i];
    if (WHITESPACE.test(ch)) return null;
    if (ch === '#') {
      if (i !== 0 && !WHITESPACE.test(text[i - 1])) return null;
      return { start: i, end: caret, query: text.slice(i + 1, caret) };
    }
  }
  return null;
}

export function stripToken(text, tok) {
  return {
    text: text.slice(0, tok.start) + text.slice(tok.end),
    caret: tok.start,
  };
}
