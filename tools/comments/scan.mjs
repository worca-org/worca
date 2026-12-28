import { scanCss } from './scan-css.mjs';
import { scanHtml } from './scan-html.mjs';
import { scanJs } from './scan-js.mjs';
import { LINE_BREAK } from './text.mjs';

const SCANNERS = { js: scanJs, css: scanCss, html: scanHtml };

const BLANKS_THEN_SLASHES = new RegExp(`^(?:${LINE_BREAK.source})[ \\t]*$`);
const STARTS_A_NOTE = /^\/\/ (?:Why|Usage): /;

const columnOf = (source, index) => index - source.lastIndexOf('\n', index - 1);

function continues(source, run, comment) {
  const text = source.slice(comment.start, comment.end);
  return source.startsWith('//', run.start)
    && text.startsWith('//')
    && !STARTS_A_NOTE.test(text)
    && BLANKS_THEN_SLASHES.test(source.slice(run.end, comment.start))
    && columnOf(source, run.start) === columnOf(source, comment.start);
}

function joinLineComments(source, comments) {
  const runs = [];
  for (const comment of comments) {
    const run = runs.at(-1);
    if (run && continues(source, run, comment)) run.end = comment.end;
    else runs.push({ ...comment });
  }
  return runs.map((run) => ({ ...run, text: source.slice(run.start, run.end) }));
}

export function scan(source, language) {
  const { tokens, comments, trees } = SCANNERS[language](source);
  return { source, tokens, comments: joinLineComments(source, comments), trees };
}
