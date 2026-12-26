import { COMPONENTS, CONTROL_EXCEPTIONS } from './kit/registry.mjs';

const component = (id) => COMPONENTS.find((c) => c.id === id);
const button = component('button');
const badge = component('badge');
const classesOf = (group) => group.map((e) => e.class).filter(Boolean);
const byClass = (group, key) => Object.fromEntries(group.filter((e) => e[key] !== undefined).map((e) => [e.class, e[key]]));
const auditSelectors = (kind, verdict) => [...COMPONENTS.flatMap((c) => c.audit[kind]), ...CONTROL_EXCEPTIONS.filter((e) => e[verdict]).map((e) => e.selector)];

export const BUTTON_SPEC = Object.freeze({
  sizes: classesOf(button.sizes),
  variants: classesOf(button.variants),
  heights: byClass(button.sizes, 'height'),
  fontSizes: byClass(button.sizes, 'fontSize'),
  corners: ['6px', '0px'],
  shapes: Object.fromEntries(button.shapes.filter((e) => e.height !== undefined).map(({ class: c, height, corner, fontSize }) => [c, { height, corner, fontSize }])),
  tones: Object.fromEntries(button.tones.filter((e) => e.weight !== undefined).map(({ class: c, weight }) => [c, { weight }])),
  states: Object.fromEntries((button.states ?? []).filter((e) => e.weight !== undefined && e.class).map(({ class: c, weight }) => [c, { weight }])),
  mediumIn: ['.rd-bar-end', '.chat-tool-icons'],
  controls: auditSelectors('controls', 'control'),
  weightExempt: [],
  longLabelIn: ['.chat-widget-btns', '.chat-widgets-chip', '.chat-run-acts'],
  plusDebt: [],
});

// Why: The page runs each audit from its source text: a name from this module's scope fails there.
export function auditButtons(root, spec, env) {
  const win = root.ownerDocument.defaultView;
  const style = (env && env.style) || ((el) => win.getComputedStyle(el));
  const rect = (env && env.rect) || ((el) => el.getBoundingClientRect());
  const coarse = !!(env && env.coarse);
  const sig = (el) => el.tagName.toLowerCase() + [...el.classList].sort().map((c) => `.${c}`).join('');
  const visible = (el) => { const r = rect(el); return r.width > 0 && r.height > 0; };
  const controls = spec.controls.join(',');
  const out = [];
  for (const el of root.querySelectorAll('button, input[type="button"], input[type="submit"], a.btn, [role="button"].btn')) {
    if (!visible(el) || el.closest(controls)) continue;
    const label = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40);
    const bad = (rule, got) => out.push({ sig: sig(el), rule, got: String(got), text: label });
    const cl = el.classList;
    if (!cl.contains('btn')) { bad('not-the-component', [...cl].join(' ') || '(no class)'); continue; }
    const sizes = spec.sizes.filter((c) => cl.contains(c));
    const shape = spec.shapes[Object.keys(spec.shapes).find((c) => cl.contains(c))];
    const tone = spec.tones[Object.keys(spec.tones).find((c) => cl.contains(c))];
    const variants = spec.variants.filter((c) => cl.contains(c));
    if (sizes.length > 1) bad('two-sizes', sizes.join(' '));
    if (variants.length > 1) bad('two-variants', variants.join(' '));
    const size = el.closest(spec.mediumIn.join(',')) ? '' : (sizes[0] || '');
    const cs = style(el);
    const h = Math.round(rect(el).height);
    if (coarse ? h < 40 : h !== (shape ? shape.height : spec.heights[size])) bad('height', `${h}px`);
    for (const k of ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius']) {
      if (!(shape ? [shape.corner] : spec.corners).includes(cs[k])) bad('corner', `${k} ${cs[k]}`);
    }
    if (cs.backgroundImage && cs.backgroundImage !== 'none') bad('gradient', cs.backgroundImage);
    if (cs.boxShadow && cs.boxShadow !== 'none') bad('shadow-at-rest', cs.boxShadow);
    if (cs.fontSize !== (shape ? shape.fontSize : spec.fontSizes[size])) bad('font-size', cs.fontSize);
    const state = Object.entries(spec.states ?? {}).find(([c]) => el.classList.contains(c))?.[1];
    const weight = state ? state.weight : tone ? tone.weight : variants[0] === 'btn-primary' ? '600' : '500';
    if (String(cs.fontWeight) !== weight && !spec.weightExempt.some((x) => el.matches(x))) bad('font-weight', cs.fontWeight);
    const shown = (el.textContent || '').replace(/[…]/g, '').trim();
    const words = shown.split(/\s+/).filter((w) => /\w/.test(w));
    if (words.length > 3 && !el.closest(spec.longLabelIn.join(',')) && !/^(?:Approve with \d+ open issues?|Browse these \d+ plugins|\d+ notes? from the manifest|Enter an id instead|Default for new runs|Override a helper job|Cancel the \d+ that waits?|Back to all days|Add a run after this one|Start the next anyway|Sign in with GitHub|Share as team setup|Switch and sign in|Sign out and sign in again)$/.test(shown)) bad('long-label', shown.slice(0, 40));
    if (/^\+ ?[A-Z][a-z]/.test(shown) && !spec.plusDebt.includes(shown)) bad('typed-plus', shown.slice(0, 40));
  }
  const isPrimary = (c) => visible(c) && (c.classList.contains('btn-primary')
    || (c.classList.contains('btn-split') && !!c.querySelector(':scope > .btn-primary')));
  const groups = new Set();
  for (const el of root.querySelectorAll('.btn.btn-primary')) {
    if (!visible(el) || !el.parentElement) continue;
    const p = el.parentElement.classList.contains('btn-split') ? el.parentElement.parentElement : el.parentElement;
    if (p) groups.add(p);
  }
  for (const p of groups) {
    const n = [...p.children].filter(isPrimary).length;
    if (n > 1) out.push({ sig: sig(p), rule: 'two-primaries', got: String(n), text: '' });
  }
  return out;
}

export const SURFACE_SPEC = Object.freeze({
  heights: Object.values(byClass(button.sizes, 'height')).sort((a, b) => a - b),
  infoMin: 28,
  controls: ['.tab', '.seg', '.wfl-folder', '.chat-home-preset', '.chat-feat-tab', '.filter-chip'],
  cards: ['.ask-card', '.chat-rc', '.rd-sheet', '.card', '.rov-card'],
  fields: '.file, .ta-hl-back',
  floating: '[role="menu"], [role="dialog"], [role="listbox"], [role="tooltip"], .confirm-modal, .info-bubble, .tsearch-list',
  bars: ['.run-prog-fill', '.run-prog > i'],
  blue: ['rgb(91, 166, 204)'],
});

export function auditSurface(root, spec, env) {
  const win = root.ownerDocument.defaultView;
  const style = (env && env.style) || ((el) => win.getComputedStyle(el));
  const rect = (env && env.rect) || ((el) => el.getBoundingClientRect());
  const out = [];
  const sig = (el) => el.tagName.toLowerCase() + [...el.classList].sort().map((c) => `.${c}`).join('');
  const visible = (el) => { const r = rect(el); return r.width > 0 && r.height > 0; };
  const bad = (el, rule, got) => out.push({ sig: sig(el), rule, got: String(got), text: (el.textContent || '').trim().slice(0, 40) });
  const bordered = (cs) => ['Top', 'Right', 'Bottom', 'Left'].filter((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none').length >= 3;
  const h = (el) => Math.round(rect(el).height);
  for (const el of root.querySelectorAll(spec.controls.join(','))) {
    if (visible(el) && !spec.heights.includes(h(el))) bad(el, 'control-height', `${h(el)}px`);
  }
  const size = (env && env.size) || ((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  for (const el of root.querySelectorAll('[class*="badge"]')) {
    if (!visible(el) || el.classList.contains('auto-badge')) continue;
    const s = size(el);
    if (s.client > 0 && s.scroll > s.client + 1) bad(el, 'badge-truncated', `${s.scroll}px in ${s.client}px`);
  }
  for (const el of root.querySelectorAll('.info-tip')) if (visible(el) && h(el) < spec.infoMin) bad(el, 'control-height', `${h(el)}px`);
  for (const el of root.querySelectorAll('*')) {
    if (!visible(el) || el.closest(spec.floating)) continue;
    const cs = style(el);
    const pos = cs.position;
    if (pos === 'fixed' || pos === 'absolute' || pos === 'sticky') continue;
    if (cs.boxShadow && cs.boxShadow !== 'none' && !/inset/.test(cs.boxShadow)
      && !/\b0px 0px 0px [\d.]+px\b/.test(cs.boxShadow)) bad(el, 'shadow-at-rest', cs.boxShadow);
  }
  for (const el of root.querySelectorAll('[role="tab"], .tab')) {
    if (!visible(el)) continue;
    const cs = style(el);
    if (bordered(cs) || (cs.backgroundColor && !/^(?:transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor))) bad(el, 'boxed-tab', cs.backgroundColor);
  }
  for (const card of root.querySelectorAll(spec.cards.join(','))) {
    if (!visible(card) || !bordered(style(card))) continue;
    for (const el of card.querySelectorAll('div, section, article, li, fieldset')) {
      if (visible(el) && !el.matches(spec.fields) && bordered(style(el))) bad(el, 'nested-border', sig(card));
    }
  }
  for (const el of root.querySelectorAll(spec.bars.join(','))) {
    if (visible(el) && spec.blue.includes(style(el).backgroundColor)) bad(el, 'blue-bar', style(el).backgroundColor);
  }
  for (const c of root.querySelectorAll('.flag-chip')) {
    const p = c.parentElement;
    if (p && p.matches('[role="tablist"], .tabs, .seg')) bad(c, 'chip-outside-label', p.className);
  }
  return out;
}

export const SIZE_SPEC = Object.freeze({
  fields: 'input[type="text"]:not(.tag-dim-key-small),input[type="number"],select,.input:not(.tag-dim-key-small),.select',
  fieldHeights: [28, 32],
  fieldCorner: '6px',
  seg: '.seg button',
  segHeight: 28,
  chips: [...badge.base.filter((b) => b !== 'chip'), ...badge.guests.filter((g) => /^a chip of /.test(g.why)).map((g) => g.class)]
    .map((c) => `.${c}`).concat('.team-chip .kind').join(','),
  chipHeight: 18,
  debt: [],
});

export function auditSizes(root, spec, env) {
  const win = root.ownerDocument.defaultView;
  const style = (env && env.style) || ((el) => win.getComputedStyle(el));
  const rect = (env && env.rect) || ((el) => el.getBoundingClientRect());
  const sig = (el) => el.tagName.toLowerCase() + [...el.classList].sort().map((c) => `.${c}`).join('');
  const visible = (el) => { const r = rect(el); return r.width > 0 && r.height > 0; };
  const h = (el) => Math.round(rect(el).height);
  const out = [];
  const bad = (el, rule, got) => out.push({ sig: sig(el), rule, got: String(got), text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40) });
  const excused = (el) => spec.debt.some((s) => { try { return el.matches(s); } catch { return false; } });
  for (const el of root.querySelectorAll(spec.fields)) {
    if (!visible(el) || excused(el)) continue;
    if (!spec.fieldHeights.includes(h(el))) bad(el, 'field-height', `${h(el)}px`);
    if (style(el).borderTopLeftRadius !== spec.fieldCorner) bad(el, 'field-corner', style(el).borderTopLeftRadius);
  }
  for (const el of root.querySelectorAll(spec.seg)) if (visible(el) && h(el) !== spec.segHeight) bad(el, 'seg-height', `${h(el)}px`);
  const over = (env && env.over) || ((el) => el.scrollWidth > el.clientWidth);
  for (const el of root.querySelectorAll(spec.chips)) {
    if (!visible(el)) continue;
    if (h(el) !== spec.chipHeight) bad(el, 'chip-height', `${h(el)}px`);
    if (over(el)) bad(el, 'chip-truncated', `${el.scrollWidth}>${el.clientWidth}`);
  }
  return out;
}

export const TYPE_SPEC = Object.freeze({
  sizes: [11, 12, 13, 15, 18, 22, 26, 28, 32],
  skip: 'svg, .run-flow, .gv-world, .xterm',
});

export function auditType(root, spec, env) {
  const win = root.ownerDocument.defaultView;
  const style = (env && env.style) || ((el) => win.getComputedStyle(el));
  const rect = (env && env.rect) || ((el) => el.getBoundingClientRect());
  const out = [];
  const seen = new Set();
  for (const el of root.querySelectorAll('*')) {
    if (el.closest(spec.skip)) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const r = rect(el);
    if (!(r.width > 0 && r.height > 0)) continue;
    const px = parseFloat(style(el).fontSize);
    if (spec.sizes.some((s) => Math.abs(s - px) < 0.1)) continue;
    const sig = el.tagName.toLowerCase() + [...el.classList].sort().map((c) => `.${c}`).join('');
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ sig, rule: 'type-scale', got: `${px}px`, text: el.textContent.trim().slice(0, 40) });
  }
  return out;
}

export const STRAY_SPEC = Object.freeze({
  allow: auditSelectors('stray', 'stray'),
  skip: '#wfv-canvas',
});
export function auditStray(root, spec, env) {
  const rect = (env && env.rect) || ((el) => el.getBoundingClientRect());
  const visible = (el) => { const r = rect(el); return r.width > 0 && r.height > 0; };
  const allow = spec.allow.join(',');
  const out = [];
  if (!root) return out;
  for (const el of root.querySelectorAll('button, input[type="button"], input[type="submit"], [role="button"]')) {
    if (!visible(el) || el.classList.contains('btn') || el.matches(allow) || el.closest(spec.skip)) continue;
    out.push({ sig: el.tagName.toLowerCase() + [...el.classList].sort().map((c) => `.${c}`).join(''), rule: 'outside-btn',
      text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40) });
  }
  return out;
}
