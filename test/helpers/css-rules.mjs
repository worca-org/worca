// test/helpers/css-rules.mjs — every style rule of a stylesheet as { sel, body, line, media }. Comments are blanked
// with their newlines kept, so `line` is the real line; @media/@container wrappers are walked through (their heads,
// joined, are `media`), @keyframes are skipped. A test checks CSS with styleRules(): reading a stylesheet itself puts it
// on the suite guard's "sourceText" list (tools/suite-guard.mjs), which takes no new file.
import { readStyleCss } from '../../src/core/read-style-css.mjs';

export function cssRules(text) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const out = []; const stack = []; let start = 0; let line = 1;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '\n') line += 1;
    else if (ch === '{') { stack.push({ head: src.slice(start, i).trim(), at: i + 1, line }); start = i + 1; }
    else if (ch === '}') {
      const open = stack.pop();
      const inKeyframes = stack.some((s) => /^@(-webkit-)?keyframes/.test(s.head));
      if (open && !open.head.startsWith('@') && !inKeyframes) {
        out.push({ sel: open.head.replace(/\s+/g, ' '), body: src.slice(open.at, i), line: open.line, media: stack.map((s) => s.head).join(' ') });
      }
      start = i + 1;
    } else if (ch === ';' && (!stack.length || stack.at(-1).head.startsWith('@'))) start = i + 1;
  }
  return out;
}

/** The rules of the assembled stylesheet (ui/public/parts.json, in order); `line` counts through the whole sheet. */
export const styleRules = () => cssRules(readStyleCss());

/**
 * The body of the FIRST rule in `css` written exactly as `selector {…}`, or null. The selector may also be the end of
 * a longer one (`.wrap .d` answers for `.d`), so ask for the text the sheet really has. `collapse` turns every run of
 * blanks into one space. Comments are not taken out: a sheet with a comment inside a rule body needs them stripped first.
 */
export function ruleBody(css, selector, { collapse = false } = {}) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|[\\s,}])${escaped}\\s*\\{([^}]*)\\}`));
  if (!m) return null;
  return collapse ? m[1].replace(/\s+/g, ' ') : m[1];
}
