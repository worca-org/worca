import { relOf, baseName, displayPath, formatBytes } from './common.mjs';
import { loadPreview, headOf, errorText, NO_PREVIEW } from './stage.mjs';

export { errorText } from './stage.mjs';
import { copyButton, copyFromButton } from '../copy-button.mjs';
import { button, h as make } from '../dom.mjs';
import { strokeSvg } from '../icons.mjs';
import { focusables, trapTabKey } from '../modal-guard.mjs';

const GLYPH = {
  prev: 'M15 6l-6 6 6 6',
  next: 'M9 6l6 6-6 6',
  download: 'M12 4v11M7 10l5 5 5-5M5 19h14',
  full: 'expand',
  exit: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  close: 'M6 6l12 12M18 6L6 18',
  file: ['M7 3.5h7l4 4v13H7z', 'M14 3.5v4h4'],
};
const PAGE_STOPS = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
const STACKED = '#confirm-modal:not(.hidden), #stop-modal:not(.hidden), dialog[open]';
const OPEN = new WeakMap();

function renderedHtml(stage) {
  const md = stage.querySelector('.artifact-markdown');
  if (!md) return null;
  const copy = md.cloneNode(true);
  for (const b of copy.querySelectorAll('.md-code-copy')) b.remove();
  for (const n of copy.querySelectorAll('[class]')) n.removeAttribute('class');
  return copy.innerHTML;
}

export function closeOpenViewer(doc, opts) {
  const open = OPEN.get(doc);
  if (open) open.close(opts);
}

export function routeKeyOf(win) {
  const parts = String((win && win.location && win.location.hash) || '').replace(/^#/, '').split('/');
  const view = parts[0] || '';
  if (view === 'running') return `running|${parts[1] || ''}`;
  if (view === 'history') return `history|${parts.slice(1).join('/').replace(/\/details(?:\/[a-z]+)?$/, '')}`;
  return view;
}
let seq = 0;

export async function probeUrl(fetchFn, url) {
  const r = await headOf(fetchFn, url);
  return r.ok ? null : { status: r.status };
}

export async function downloadArtifact({ doc, fetch: fetchFn, url, name = '' }) {
  const err = await probeUrl(fetchFn, url);
  if (err) return { ok: false, error: errorText(err) };
  const a = doc.createElement('a');
  a.href = url;
  a.setAttribute('download', name);
  a.rel = 'noopener';
  a.hidden = true;
  doc.body.appendChild(a);
  a.click();
  a.remove();
  return { ok: true };
}

export function openArtifactViewer({ doc, win = doc.defaultView, fetch: fetchFn, artifact, urls, list = null, meta = null, metaFor = null, deps = {}, decorate = null }) {
  const prior = OPEN.get(doc);
  const active = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
  const opener = prior ? prior.opener : active;
  const openerKey = prior ? prior.openerKey : ((active && active.dataset && active.dataset.focusKey) || '');
  const ancestors = prior ? prior.ancestors : [];
  if (!prior) for (let n = active && active.parentElement; n && n !== doc.body; n = n.parentElement) ancestors.push(n);
  const twinOf = (n) => `${n.tagName}|${n.className}|${(n.textContent || '').trim()}`;
  const openerTwin = prior ? prior.openerTwin : (active ? twinOf(active) : '');
  const stopsIn = (home) => [...home.querySelectorAll(PAGE_STOPS)].filter((n) => !n.disabled && !n.closest('[hidden]'));
  const twinRank = prior ? prior.twinRank : new Map();
  if (!prior && active) for (const n of ancestors.slice(0, 4)) twinRank.set(n, stopsIn(n).filter((x) => twinOf(x) === openerTwin).indexOf(active));
  if (prior) prior.close({ restore: false });

  const h = (tag, cls, text) => make(doc, tag, cls, text);
  const svg = (glyph) => strokeSvg(doc, glyph);
  const iconBtn = (cls, label, glyph) => button(doc, null, { variant: 'quiet', cls: `btn-icon apv-ib ${cls}`, icon: svg(glyph), title: label, label });

  const titleId = `apv-title-${++seq}`;
  const root = h('div', 'viewer-modal apv');
  root.dataset.artifactViewer = '';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', titleId);
  const card = h('div', 'apv-card');
  card.tabIndex = -1;
  const head = h('header', 'apv-head');
  const titles = h('div', 'apv-titles');
  const title = h('h2', 'apv-title');
  title.id = titleId;
  const sub = h('p', 'apv-meta');
  titles.append(title, sub);
  const actions = h('div', 'apv-actions');
  const prevBtn = iconBtn('apv-prev', 'Previous file', GLYPH.prev);
  const pos = h('span', 'apv-pos mono');
  const nextBtn = iconBtn('apv-next', 'Next file', GLYPH.next);
  const dlBtn = button(doc, null, { cls: 'btn apv-dl', icon: svg(GLYPH.download), label: 'Download' });
  dlBtn.append(h('span', null, 'Download'));
  const copyBtn = copyButton(doc, { name: 'Copy', action: true, cls: 'apv-copy' });
  copyBtn.classList.remove('btn-sm');
  copyBtn.hidden = true;
  const fullBtn = iconBtn('apv-full', 'Full screen', GLYPH.full);
  fullBtn.setAttribute('aria-pressed', 'false');
  const closeBtn = iconBtn('apv-close', 'Close', GLYPH.close);
  actions.append(prevBtn, pos, nextBtn, copyBtn, dlBtn, fullBtn, closeBtn);
  head.append(titles, actions);
  const note = h('p', 'apv-note');
  note.setAttribute('role', 'alert');
  note.hidden = true;
  const body = h('div', 'apv-body');
  body.tabIndex = 0;
  body.setAttribute('role', 'region');
  body.setAttribute('aria-labelledby', titleId);
  const wrap = h('span', 'apv-wrap');
  wrap.tabIndex = 0;
  card.append(head, note, body, wrap);
  root.appendChild(card);
  doc.body.appendChild(root);

  let items = Array.isArray(list) && list.length ? list : [artifact];
  let index = items.indexOf(artifact);
  if (index < 0) index = items.findIndex((x) => relOf(x) === relOf(artifact));
  if (index < 0) { items = [artifact]; index = 0; }
  const opened = items[index];
  let token = 0;
  let closed = false;
  let undecorate = null;
  let copyText = null;
  let copyHtml = null;
  // Why: If an undo throws, close() stops halfway and the popup can never be closed.
  const undo = () => { const u = undecorate; undecorate = null; if (typeof u === 'function') { try { u(); } catch {} } };
  const sizes = new Map();
  const sizeOf = (a) => (a.bytes != null ? a.bytes : sizes.get(relOf(a)));
  const route = routeKeyOf(win);

  const metaOf = (a) => {
    const m = typeof metaFor === 'function' ? metaFor(a) : (a === opened ? meta : null);
    return m && typeof m === 'object' ? m : {};
  };
  const cycleOf = (a, m) => {
    const c = m.cycle != null ? m.cycle : a.cycle;
    return Number.isInteger(c) && c > 0 ? c : null;
  };

  function metaLine(a) {
    const m = metaOf(a);
    const cycle = cycleOf(a, m);
    const size = sizeOf(a);
    sub.textContent = [m.step || '', cycle ? `cycle ${cycle}` : '', size != null ? formatBytes(size) : ''].filter(Boolean).join(' · ');
    sub.hidden = !sub.textContent;
  }

  function header(a) {
    const rel = relOf(a);
    title.textContent = baseName(rel) || a.kind || 'artifact';
    title.title = displayPath(rel);
    metaLine(a);
    const many = items.length > 1;
    prevBtn.hidden = !many;
    nextBtn.hidden = !many;
    pos.hidden = !many;
    const arrow = doc.activeElement === prevBtn || doc.activeElement === nextBtn ? doc.activeElement : null;
    prevBtn.disabled = index <= 0;
    nextBtn.disabled = index >= items.length - 1;
    if (arrow && arrow.disabled) (arrow === nextBtn ? prevBtn : nextBtn).focus();
    pos.textContent = many ? `${index + 1} / ${items.length}` : '';
    note.hidden = true;
    note.textContent = '';
  }

  function fail(stage, message) {
    const p = h('p', 'apv-error', message);
    p.setAttribute('role', 'alert');
    stage.replaceChildren(p);
  }

  function info(stage, a, reason) {
    root.classList.add('is-info');
    stage.classList.add('kind-info');
    const rel = relOf(a);
    const m = metaOf(a);
    const box = h('div', 'apv-info');
    const ic = h('span', 'apv-info-ic');
    ic.appendChild(svg(GLYPH.file));
    const facts = h('dl', 'apv-facts');
    const fact = (k, v) => { if (v == null || v === '') return; facts.append(h('dt', null, k), h('dd', 'mono', String(v))); };
    fact('Kind', a.kind || '');
    fact('Size', sizeOf(a) != null ? formatBytes(sizeOf(a)) : '');
    fact('Step', m.step || '');
    fact('Cycle', cycleOf(a, m) || '');
    fact('Path', displayPath(rel));
    const dl = h('button', 'btn btn-primary apv-info-dl');
    dl.type = 'button';
    dl.setAttribute('aria-label', 'Download');
    dl.append(svg(GLYPH.download), h('span', null, 'Download'));
    dl.addEventListener('click', (e) => { if (!(e.detail > 1)) download(); });
    box.append(ic, h('p', 'apv-info-name', baseName(rel)), h('p', 'apv-info-note', reason), facts, dl);
    stage.replaceChildren(box);
  }

  async function show(i) {
    index = i;
    const a = items[index];
    const my = ++token;
    undo();
    copyText = null;
    copyHtml = null;
    copyBtn.hidden = true;
    header(a);
    root.classList.remove('is-info');
    // Why: A slow preview can end after the next file opened: its own stage and live() keep it out of there.
    const stage = h('div', 'apv-stage artifact-view');
    stage.appendChild(h('p', 'apv-loading', 'Loading…'));
    body.replaceChildren(stage);
    const live = () => my === token && !closed;
    const rel = relOf(a);
    try {
      const out = await loadPreview({ artifact: a, stage, urls, fetch: fetchFn, deps, live,
        size: sizeOf(a), onSize: (n) => { sizes.set(rel, n); metaLine(a); } });
      if (out.state === 'stale' || !live()) return;
      if (out.state === 'info') { info(stage, a, out.reason); return; }
      if (out.state === 'error') { fail(stage, out.message); return; }
      if (out.media) {
        const dead = () => { if (live()) info(stage, a, NO_PREVIEW); };
        out.media.addEventListener('error', dead, { once: true });
        if (out.media.error) dead();
      }
      const copy = typeof out.text === 'string' ? out.text : typeof out.copyText === 'string' ? out.copyText : null;
      if (copy != null) { copyText = copy; copyHtml = typeof out.text === 'string' ? renderedHtml(stage) : null; copyBtn.hidden = false; }
      if (typeof out.text === 'string' && typeof decorate === 'function') {
        try { undecorate = decorate({ artifact: a, stage, body, root }) || null; } catch { undecorate = null; }
      }
    } catch {
      if (live()) fail(stage, 'Could not load');
    }
  }

  async function download() {
    const a = items[index];
    const rel = relOf(a);
    const my = token;
    const r = await downloadArtifact({ doc, fetch: fetchFn, url: urls.download(rel), name: baseName(rel) });
    if (closed || r.ok || my !== token) return;
    note.textContent = `Download failed: ${r.error}`;
    note.hidden = false;
  }

  function setFull(on) {
    const fsEl = doc.fullscreenElement;
    root.classList.toggle('is-full', on);
    try {
      if (on && typeof card.requestFullscreen === 'function' && !fsEl) {
        const p = card.requestFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } else if (!on && fsEl === card && typeof doc.exitFullscreen === 'function') {
        const p = doc.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch {}
    const label = on ? 'Exit full screen' : 'Full screen';
    fullBtn.title = label;
    fullBtn.setAttribute('aria-label', label);
    fullBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    fullBtn.replaceChildren(svg(on ? GLYPH.exit : GLYPH.full));
  }

  const STOPS = { shadow: true, exclude: wrap };

  const onKey = (e) => {
    if (closed) return;
    if (doc.querySelector(STACKED)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && items.length > 1 && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const t = e.target;
      if (!(t === card || t === root || (t && head.contains(t)))) return;
      e.preventDefault();
      e.stopPropagation();
      const to = index + (e.key === 'ArrowRight' ? 1 : -1);
      if (to >= 0 && to < items.length) show(to);
      return;
    }
    trapTabKey(card, e, STOPS);
  };
  const onHash = () => { if (routeKeyOf(win) !== route) close({ restore: false }); };
  const onFs = () => {
    if (!doc.fullscreenElement && root.classList.contains('is-full') && typeof card.requestFullscreen === 'function') setFull(false);
  };
  let pageWanted = null;
  const onFocusIn = (e) => {
    if (closed || !e.target || root.contains(e.target) || doc.querySelector(STACKED)) return;
    pageWanted = e.target;
    card.focus({ preventScroll: true });
  };

  function close({ restore = true } = {}) {
    if (closed) return;
    closed = true;
    token += 1;
    undo();
    win.removeEventListener('keydown', onKey, true);
    win.removeEventListener('hashchange', onHash);
    doc.removeEventListener('fullscreenchange', onFs);
    doc.removeEventListener('focusin', onFocusIn);
    if (doc.fullscreenElement === card && typeof doc.exitFullscreen === 'function') {
      try { const p = doc.exitFullscreen(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch {}
    }
    body.replaceChildren();
    root.remove();
    if (OPEN.get(doc) === handle) OPEN.delete(doc);
    if (!restore) return;
    const took = (n, o) => {
      if (!n || !n.isConnected || typeof n.focus !== 'function') return false;
      n.focus(o);
      return doc.activeElement === n;
    };
    if (took(opener)) return;
    const keyedIn = (r) => [...r.querySelectorAll('[data-focus-key]')].find((n) => n.dataset.focusKey === openerKey && !n.closest('[hidden]')) || null;
    const near = ancestors.find((n) => n.isConnected);
    if (openerKey && (took(near && keyedIn(near)) || took(keyedIn(doc)))) return;
    if (took(pageWanted, { preventScroll: true })) return;
    for (const home of ancestors) {
      if (!home.isConnected) continue;
      const found = stopsIn(home);
      const twins = openerTwin ? found.filter((n) => twinOf(n) === openerTwin) : [];
      if (twins.length && took(twins[Math.min(Math.max(twinRank.get(home) ?? 0, 0), twins.length - 1)])) return;
      for (const n of found) if (took(n, { preventScroll: true })) return;
    }
  }

  prevBtn.addEventListener('click', () => { if (index > 0) show(index - 1); });
  nextBtn.addEventListener('click', () => { if (index < items.length - 1) show(index + 1); });
  copyBtn.addEventListener('click', () => { void copyFromButton(copyBtn, copyText || '', { html: copyHtml }); });
  dlBtn.addEventListener('click', (e) => { if (!(e.detail > 1)) download(); });
  fullBtn.addEventListener('click', () => setFull(!root.classList.contains('is-full')));
  closeBtn.addEventListener('click', () => close());
  wrap.addEventListener('focus', () => { (focusables(card, STOPS)[0] || card).focus(); });
  let pressedRoot = false;
  root.addEventListener('mousedown', (e) => { pressedRoot = e.target === root; });
  root.addEventListener('click', (e) => {
    const pressed = pressedRoot;
    pressedRoot = false;
    if (e.target === root && pressed && !(e.detail > 1)) close();
  });
  win.addEventListener('keydown', onKey, true);
  win.addEventListener('hashchange', onHash);
  doc.addEventListener('fullscreenchange', onFs);
  doc.addEventListener('focusin', onFocusIn);

  const handle = { close: (o) => close(o), ready: null, el: root, opener, openerKey, ancestors, openerTwin, twinRank };
  OPEN.set(doc, handle);
  card.focus({ preventScroll: true });
  handle.ready = show(index);
  return handle;
}
