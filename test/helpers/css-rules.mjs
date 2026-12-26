import { readStyleCss } from '../../src/core/read-style-css.mjs';
import { cssRules } from '../../tools/kit/css-rules.mjs';

export { cssRules };

export const styleRules = () => cssRules(readStyleCss());

export const keyframeNames = () => new Set([...readStyleCss().replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));

export function ruleBody(css, selector, { collapse = false } = {}) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|[\\s,}])${escaped}\\s*\\{([^}]*)\\}`));
  if (!m) return null;
  return collapse ? m[1].replace(/\s+/g, ' ') : m[1];
}

let sheetLayers = null;
const layersOfSheet = () => {
  sheetLayers ??= Object.fromEntries([...styleRules().find((r) => r.sel === ':root').body.matchAll(/(--z-[\w-]+)\s*:\s*(\d+)\s*;/g)]
    .map((m) => [m[1], Number(m[2])]));
  return sheetLayers;
};

export function zIndexOf(value, layers = null) {
  const own = [...String(value ?? '').matchAll(/(?:^|[;{\s])z-index\s*:\s*([^;}]+)/g)].at(-1)?.[1] ?? String(value ?? '');
  const text = own.replace(/!important/, '').trim();
  const token = (name) => {
    const known = layers ?? layersOfSheet();
    if (!Object.hasOwn(known, name)) throw new Error(`z-index: no layer token ${name}`);
    return known[name];
  };
  if (/^-?\d+$/.test(text)) return Number(text);
  const m = /^(?:var\(\s*(--[\w-]+)\s*\)|calc\(\s*var\(\s*(--[\w-]+)\s*\)\s+([+-])\s+(\d+)\s*\))$/.exec(text);
  if (!m) throw new Error(`z-index: cannot read "${text}"`);
  return m[1] ? token(m[1]) : token(m[2]) + (m[3] === '-' ? -1 : 1) * Number(m[4]);
}
