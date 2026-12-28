const UNQUOTED_URL = /(?<![\w-])url\((?![ \t\n\r\f]*["'])(?:\\[^]|[^\\)])*\)/;

const PIECES = {
  space: /[ \t\n\r\f]+/,
  comment: /\/\*[^]*?\*\//,
  string: /"(?:\\[^]|[^"\\\n\r\f])*"|'(?:\\[^]|[^'\\\n\r\f])*'/,
  url: UNQUOTED_URL,
  mark: /[{};,]/,
  word: new RegExp(`(?:\\\\[^]|(?!/\\*|${UNQUOTED_URL.source})[^ \\t\\n\\r\\f"'{};,\\\\])+`),
};

const PIECE = new RegExp(Object.entries(PIECES).map(([name, { source }]) => `(?<${name}>${source})`).join('|'), 'iy');

function* piecesOf(source) {
  PIECE.lastIndex = 0;
  while (PIECE.lastIndex < source.length) {
    const start = PIECE.lastIndex;
    const match = PIECE.exec(source);
    if (!match) throw new Error(`cannot read the stylesheet at "${source.slice(start, start + 30)}"`);
    yield { start, end: PIECE.lastIndex, groups: match.groups };
  }
}

export function scanCss(source) {
  const tokens = [];
  const comments = [];
  for (const { start, end, groups } of piecesOf(source)) {
    if (groups.space) continue;
    const list = groups.comment ? comments : tokens;
    list.push({ start, end, language: 'css' });
  }
  return { tokens, comments, trees: [] };
}
