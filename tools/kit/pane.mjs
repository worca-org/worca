export const PSEUDO = Object.freeze([
  { name: 'hover', class: 'kit-hover' },
  { name: 'focus', class: 'kit-focus' },
  { name: 'active', class: 'kit-active' },
].map((p) => Object.freeze(p)));

const CLASS_OF = { hover: 'kit-hover', focus: 'kit-focus', 'focus-visible': 'kit-focus', active: 'kit-active' };
const STATE = ':(hover|focus-visible|focus|active)(?![-\\w(])';

function splitTop(sel) {
  const out = []; let depth = 0; let at = 0;
  for (let i = 0; i < sel.length; i += 1) {
    const ch = sel[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (ch === ',' && !depth) { out.push(sel.slice(at, i)); at = i + 1; }
  }
  out.push(sel.slice(at));
  return out.map((s) => s.trim()).filter(Boolean);
}

export function mirrorSelector(selectorText) {
  const parts = splitTop(String(selectorText)).filter((p) => new RegExp(STATE).test(p));
  if (!parts.length) return null;
  return parts.map((p) => p.replace(new RegExp(STATE, 'g'), (_, name) => `.${CLASS_OF[name]}`)).join(', ');
}

export function mirrorRules(group) {
  const list = group.cssRules;
  let count = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const rule = list[i];
    if (rule.selectorText !== undefined) {
      const mirror = mirrorSelector(rule.selectorText);
      if (!mirror) continue;
      try { group.insertRule(`${mirror}{${rule.style.cssText}}`, i + 1); count += 1; } catch {}
    } else if (rule.cssRules?.length) count += mirrorRules(rule);
  }
  return count;
}

export function startPane(doc = document) {
  let count = 0;
  for (const sheet of doc.styleSheets) {
    try { count += mirrorRules(sheet); } catch {}
  }
  doc.documentElement.dataset.kitMirrored = String(count);
  return count;
}

if (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-kit-pane')) {
  if (document.readyState === 'complete') startPane(document);
  else window.addEventListener('load', () => startPane(document));
}
