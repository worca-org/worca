import { readStyleParts } from '../../src/core/read-style-css.mjs';

const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const parts = new Map();
let css = '';
for (const [file, text] of readStyleParts()) {
  const rules = `\n${withoutComments(text)}`;
  parts.set(file, { text: rules, start: css.length, end: css.length + rules.length });
  css += rules;
}

export function stylePart(file) {
  const part = parts.get(file);
  if (!part) throw new Error(`ui/public/parts.json lists no stylesheet ${file}`);
  if (!part.text.includes('{')) throw new Error(`ui/public/${file} holds no rule`);
  return { css, ...part };
}
