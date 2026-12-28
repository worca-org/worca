import { gapsBetween, isAfterBlock, isEmptyPair } from './gaps.mjs';
import { firstLineBreak, lineAt } from './text.mjs';

const POSITIONS = new Set(['start', 'end']);
const EXCERPT = 40;

function standsApart(gap) {
  if (!gap.previous) return false;
  if (gap.next.language !== 'js') return gap.spaces.some(Boolean);
  return firstLineBreak(gap.text) !== '' && !isEmptyPair(gap) && !isAfterBlock(gap);
}

function codeOf({ source, tokens, comments }) {
  const code = [];
  for (const gap of gapsBetween(source, tokens, comments)) {
    if (!gap.next) break;
    const isApart = standsApart(gap);
    const isRestOfWord = !isApart && gap.previous?.language === 'html' && gap.next.language === 'html';
    if (isRestOfWord) code.at(-1).text += gap.after;
    else code.push({ text: gap.after, isApart, start: gap.next.start });
  }
  return code;
}

function changedCode(before, after) {
  const left = codeOf(before);
  const right = codeOf(after);
  const changed = left.find(({ text, isApart }, index) => text !== right[index]?.text || isApart !== right[index].isApart);
  if (changed) return `line ${lineAt(before.source, changed.start)} would change at "${changed.text.slice(0, EXCERPT)}"`;
  return left.length === right.length ? null : 'code would be added at the end';
}

function isSame(left, right) {
  if (left === null || typeof left !== 'object') return left === right;
  if (right === null || typeof right !== 'object') return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every((key) => POSITIONS.has(key) || isSame(left[key], right[key]));
}

const verdictsOn = (comments) => comments.map(({ text, refusal }) => ({ text, refusal }));

export function whyNotTheSame(before, after) {
  const changed = changedCode(before, after);
  if (changed) return changed;
  if (!isSame(before.trees, after.trees)) return 'the syntax tree would change';
  const kept = before.comments.filter(({ refusal }) => !refusal);
  if (!isSame(verdictsOn(kept), verdictsOn(after.comments))) return 'a comment that stays would change';
  return null;
}
