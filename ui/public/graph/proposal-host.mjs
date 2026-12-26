import { createGraphView } from './view.mjs';
import { NAV_BTNS, NAV_INSET, fitInto } from './run-hosts.mjs';
import { autoLayout } from '../../../src/shared/graph/layout.mjs';
import { ZOOM_STEP } from '../../../src/shared/graph/geometry.mjs';

export const WELL_MIN_H = 220, WELL_MAX_H = 480, WELL_PAD = 24;
export const WELL_ZOOM_MIN = 0.3, WELL_ZOOM_MAX = 1;
export const EXPAND_LABEL = 'Open full screen in Workflows';
const EXPAND_GLYPH = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"></path></svg>';
const KEYED = new Set(['agent', 'script']);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const isNode = (n) => Boolean(n) && typeof n === 'object' && !Array.isArray(n) && typeof n.id === 'string';

export function wellTemplate(template, portsFn, { restack = false, band = false } = {}) {
  if (!restack) return template;
  const pos = autoLayout(template, portsFn, { describe: true, band });
  return { ...template, nodes: (template.nodes || []).map((n) => (isNode(n) && pos[n.id] ? { ...n, x: pos[n.id].x, y: pos[n.id].y } : n)) };
}

export function readingOrder(template) {
  return ((template && template.nodes) || []).filter(isNode)
    .map((n) => ({ id: n.id, x: Number(n.x) || 0, y: Number(n.y) || 0 }))
    .sort((a, b) => a.x - b.x || a.y - b.y)
    .map((n) => n.id);
}

function withDescriptions(agents, tpl, of) {
  const out = { ...(agents || {}) };
  if (typeof of !== 'function') return out;
  for (const n of tpl.nodes || []) {
    if (!isNode(n) || !KEYED.has(n.kind) || !n.key) continue;
    const text = String(of(n.key) || '');
    if (text) out[n.key] = { ...(out[n.key] || {}), description: text };
  }
  return out;
}

export function mountProposalGraph(hostEl, template, {
  doc = hostEl.ownerDocument, raf = null, viewport = null, portsFn, agents = {}, band = null,
  restack = false, descriptionOf = null, onExpand = null,
} = {}) {
  const win = doc.defaultView || globalThis;
  const hasBand = typeof band === 'function';
  const tpl = wellTemplate(template, portsFn, { restack, band: hasBand });
  let meta = withDescriptions(agents, tpl, descriptionOf);
  const view = createGraphView(hostEl, { doc, mode: 'monitor', layout: 'auto', scale: 1, describe: true, portsFn,
    agents: meta, band: hasBand ? band : null, raf, viewport, zoomMin: WELL_ZOOM_MIN, zoomMax: WELL_ZOOM_MAX });
  hostEl.classList.add('gv-well');
  view.render(tpl, {});
  for (const n of [view.stage, ...hostEl.querySelectorAll('.node[tabindex]')]) n.setAttribute('tabindex', '-1');

  const listeners = [];
  const on = (target, type, fn, o) => { target.addEventListener(type, fn, o); listeners.push([target, type, fn, o]); };
  let wellH = WELL_MIN_H, sized = false, last = null, lastW = 0, nav = null, ro = null, expanding = false, dead = false;

  function sizeWell(z) {
    const b = view.bounds(WELL_PAD);
    wellH = b ? clamp(Math.ceil(b.h * z), WELL_MIN_H, WELL_MAX_H) : WELL_MIN_H;
    hostEl.style.height = `${wellH}px`;
  }
  function spanX() {
    const w = view.readRect().width || 0;
    return w > 0 ? Math.max(1, w - NAV_INSET) : 0;
  }
  const axis = (v, span, lo, size, z) => {
    const s = size * z;
    return s <= span ? (span - s) / 2 - lo * z : clamp(v, span - (lo * z + s), -lo * z);
  };
  function clampWell(t) {
    const b = view.bounds(WELL_PAD);
    if (!b) return t;
    const sx = spanX();
    return { x: sx ? axis(t.x, sx, b.x, b.w, t.z) : t.x, y: axis(t.y, wellH, b.y, b.h, t.z), z: t.z };
  }
  function place() {
    const b = view.bounds(WELL_PAD);
    if (!b) return;
    const sx = spanX();
    if (sx && !sized) { sized = true; sizeWell(fitInto(b, sx, WELL_MAX_H, { zoomMin: WELL_ZOOM_MIN }).z); }
    let t = { x: -b.x, y: axis(-b.y, wellH, b.y, b.h, 1), z: 1 };
    if (sx) {
      t = clampWell(fitInto(b, sx, wellH, { zoomMin: WELL_ZOOM_MIN }));
      if (b.w * t.z > sx) t = { ...t, x: -b.x * t.z };
    }
    view.setTransform(t);
    last = view.getTransform();
    lastW = sx;
    paintNav();
  }
  function untouched() {
    if (!last) return true;
    const t = view.getTransform();
    return Math.abs(t.x - last.x) < 0.5 && Math.abs(t.y - last.y) < 0.5 && Math.abs(t.z - last.z) < 1e-6;
  }
  function relayout() {
    if (dead) return;
    const sx = spanX();
    if (!sx) return;
    if (untouched()) { if (sx !== lastW) place(); return; }
    view.setTransform(clampWell(view.getTransform()));
  }
  function paintNav() {
    if (!nav) return;
    const z = view.getTransform().z;
    nav.querySelector('[data-nav="in"]').disabled = z >= WELL_ZOOM_MAX - 1e-9;
    nav.querySelector('[data-nav="out"]').disabled = z <= view.zoomFloor() + 1e-9;
  }
  function zoomStep(mult) {
    const sx = spanX() || (view.readRect().width || 0);
    view.zoomAbout(view.getTransform().z * mult, sx / 2, wellH / 2);
    view.setTransform(clampWell(view.getTransform()));
    paintNav();
  }
  function expand(btn) {
    if (expanding) return;
    expanding = true;
    btn.setAttribute('aria-disabled', 'true');
    let pending = null;
    try { pending = onExpand(); } catch { pending = null; }
    Promise.resolve(pending).catch(() => {}).finally(() => { expanding = false; btn.removeAttribute('aria-disabled'); });
  }
  function buildNav() {
    nav = doc.createElement('div');
    nav.className = 'gv-nav';
    const buttons = typeof onExpand === 'function' ? [...NAV_BTNS, ['expand', EXPAND_LABEL, EXPAND_GLYPH]] : NAV_BTNS;
    for (const [key, label, glyph] of buttons) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-icon gv-nav-btn';
      b.dataset.nav = key;
      b.setAttribute('aria-label', label);
      b.title = label;
      b.innerHTML = glyph;
      nav.appendChild(b);
    }
    hostEl.appendChild(nav);
    on(nav, 'click', (e) => {
      const btn = e.target.closest && e.target.closest('.gv-nav-btn');
      if (!btn || btn.disabled) return;
      if (btn.dataset.nav === 'in') zoomStep(ZOOM_STEP);
      else if (btn.dataset.nav === 'out') zoomStep(1 / ZOOM_STEP);
      else if (btn.dataset.nav === 'center') place();
      else if (btn.dataset.nav === 'expand') expand(btn);
    });
  }

  sizeWell(1);
  buildNav();
  view.createNav({ onTransform: (t) => {
    const c = clampWell(t);
    if (c.x !== t.x || c.y !== t.y) view.setTransform(c);
    paintNav();
  } });
  on(hostEl, 'wheel', (e) => {
    if (e.ctrlKey || e.metaKey) return;
    const dx = e.shiftKey ? (e.deltaX || e.deltaY) : (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0);
    if (!dx) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (view.readRect().width || 400) : 1;
    const t = view.getTransform();
    view.setTransform(clampWell({ x: t.x - dx * unit, y: t.y, z: t.z }));
  }, { passive: false });
  place();
  if (typeof win.ResizeObserver === 'function') {
    ro = new win.ResizeObserver(() => relayout());
    ro.observe(hostEl);
  }

  function setDescriptions(of) {
    if (dead) return false;
    const next = withDescriptions(meta, tpl, of);
    const changed = Object.keys(next).some((k) => ((next[k] || {}).description || '') !== ((meta[k] || {}).description || ''));
    if (!changed) return false;
    meta = next;
    view.repaintMeta(meta);
    return true;
  }
  function destroy() {
    if (dead) return;
    dead = true;
    for (const [t, type, fn, o] of listeners.splice(0)) t.removeEventListener(type, fn, o);
    if (ro) { try { ro.disconnect(); } catch {} ro = null; }
    if (nav) { nav.remove(); nav = null; }
    view.destroy();
    hostEl.classList.remove('gv-well');
    hostEl.style.removeProperty('height');
  }

  return { view, order: readingOrder(tpl), template: () => tpl, height: () => wellH, relayout, fit: () => place(), setDescriptions, destroy };
}
