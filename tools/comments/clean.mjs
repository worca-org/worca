import { languageOf } from './files.mjs';
import { whyNotTheSame } from './proof.mjs';
import { labelOf, refusalOf, wordsOf } from './rule.mjs';
import { scan } from './scan.mjs';
import { strip } from './strip.mjs';
import { lineAt } from './text.mjs';

const BYTE_ORDER_MARK = '\uFEFF';

function judge(source, file) {
  const scanned = scan(source, languageOf(file));
  const comments = scanned.comments.map((comment) => ({ ...comment, refusal: refusalOf(comment.text, source) }));
  return { ...scanned, comments };
}

export function review(source, file) {
  return judge(source, file).comments.map(({ start, text, refusal }) => ({
    line: lineAt(source, start),
    text: wordsOf(text),
    label: labelOf(text),
    refusal,
  }));
}

export function clean(source, file) {
  const mark = source.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : '';
  const before = judge(source.slice(mark.length), file);
  if (!before.comments.some(({ refusal }) => refusal)) return source;
  const stripped = strip(before);
  const problem = whyNotTheSame(before, judge(stripped, file));
  if (problem) throw new Error(problem);
  return mark + stripped;
}
