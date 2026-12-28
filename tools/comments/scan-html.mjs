import { Parser } from 'htmlparser2';
import { scanCss } from './scan-css.mjs';
import { scanJs } from './scan-js.mjs';

const WORD = /[^ \t\n\r\f]+/g;
const JS_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript']);

function inlineScanner(tag, { type = '' }) {
  if (tag === 'style') return scanCss;
  if (tag === 'script' && JS_TYPES.has(type.toLowerCase())) return scanJs;
  return null;
}

function moved(ranges, offset) {
  return ranges.map((range) => ({ ...range, start: range.start + offset, end: range.end + offset }));
}

function scanInline({ scanner, start, end }, source) {
  const { tokens, comments, trees } = scanner(source.slice(start, end));
  return { start, end, tokens: moved(tokens, start), comments: moved(comments, start), trees };
}

function partsOf(source) {
  const parts = [];
  let inline = null;
  let openPres = 0;
  const parser = new Parser({
    onopentag(tag, attributes) {
      if (tag === 'pre') openPres += 1;
      const scanner = inlineScanner(tag, attributes);
      if (scanner) inline = { tag, scanner, start: parser.endIndex + 1 };
    },
    onclosetag(tag) {
      if (tag === 'pre') openPres -= 1;
      if (tag !== inline?.tag) return;
      parts.push(scanInline({ ...inline, end: parser.startIndex }, source));
      inline = null;
    },
    oncomment() {
      const comment = { start: parser.startIndex, end: parser.endIndex + 1, language: 'html', keepsSpace: openPres > 0 };
      const isComment = source.startsWith('<!--', comment.start);
      if (isComment) parts.push({ start: comment.start, end: comment.end, tokens: [], comments: [comment], trees: [] });
    },
  });
  parser.end(source);
  return parts;
}

function wordsBetween(source, start, end) {
  const words = source.slice(start, end).matchAll(WORD);
  return Array.from(words, ({ 0: word, index }) => ({ start: start + index, end: start + index + word.length, language: 'html' }));
}

export function scanHtml(source) {
  const parts = partsOf(source);
  const tokens = [];
  let position = 0;
  for (const part of parts) {
    tokens.push(...wordsBetween(source, position, part.start), ...part.tokens);
    position = part.end;
  }
  tokens.push(...wordsBetween(source, position, source.length));
  return { tokens, comments: parts.flatMap(({ comments }) => comments), trees: parts.flatMap(({ trees }) => trees) };
}
