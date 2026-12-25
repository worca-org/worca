import { gapsBetween, isAfterBlock, isEmptyPair } from './gaps.mjs';
import { firstLineBreak, LINE_BREAK } from './text.mjs';

const PLACE_OF_COMMENT = '#';
const HEADING = /^(?:\/\/|\/\*+)\s*[-=─═━#~]{2,}/;
const OPENING = new Set(['{', '(', '[', '${']);
const CLOSING = new Set(['}', ')', ']']);
const STANDS_CLOSE = new Set([')', ']', ',', ';']);

const isBlank = (line) => line.trim() === '';
const indentOf = (line) => /^\s*/.exec(line)[0];

function deservesBlankLine({ before, after, comments }, lines) {
  if (OPENING.has(before) || CLOSING.has(after)) return false;
  return lines.slice(1, -1).some(isBlank) || comments.some(({ text }) => HEADING.test(text));
}

function newLine(gap, lines) {
  const lineBreak = firstLineBreak(gap.text);
  return lineBreak + (deservesBlankLine(gap, lines) ? lineBreak : '') + indentOf(lines.at(-1));
}

function spaceInJsLine({ before, after, spaces }) {
  if (STANDS_CLOSE.has(after)) return '';
  if (OPENING.has(before)) return spaces[0];
  return spaces[0] || spaces.at(-1) || ' ';
}

function spaceBetweenJs(gap, lines) {
  if (isEmptyPair(gap)) return '';
  if (isAfterBlock(gap)) return ' ';
  return firstLineBreak(gap.text) ? newLine(gap, lines) : spaceInJsLine(gap);
}

function spaceBetweenMarkup(gap, lines) {
  return lines.length > 1 ? newLine(gap, lines) : gap.spaces[0] || gap.spaces.at(-1);
}

function spaceWithoutComments(gap) {
  const { previous, next, comments: [comment], spaces } = gap;
  if (!spaces.every(isBlank)) throw new Error(`cannot read what stands beside the comment "${comment.text}"`);
  if (comment.keepsSpace) return spaces.join('');

  const lines = spaces.join(PLACE_OF_COMMENT).split(LINE_BREAK);
  if (!previous) return next ? indentOf(lines.at(-1)) : '';
  if (!next) return firstLineBreak(spaces.at(-1));
  return comment.language === 'js' ? spaceBetweenJs(gap, lines) : spaceBetweenMarkup(gap, lines);
}

export function strip({ source, tokens, comments }) {
  const refused = comments.filter(({ refusal }) => refusal);
  const kept = comments.filter(({ refusal }) => !refusal);
  const anchors = [...tokens, ...kept].sort((left, right) => left.start - right.start);
  let stripped = '';
  for (const gap of gapsBetween(source, anchors, refused)) {
    stripped += (gap.comments.length ? spaceWithoutComments(gap) : gap.text) + gap.after;
  }
  return stripped;
}
