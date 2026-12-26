// ui/public/artifacts/viewer.mjs — the artifact popup (Chat P5): a modal over the page with the file's preview
// (preview.mjs), its name and `<Step> · cycle N · size`, ←/→ through a list, Copy (a text preview), Download, Full
// screen and Close. A file
// with no preview — or one too large to preview — opens the full-window info view with its facts and Download. One
// viewer per document: opening another replaces it. Esc, the backdrop and Close dismiss it and focus goes back to
// what opened it. While it is open, Esc and ←/→ are its own: a WINDOW capture listener runs before the run pages'
// document capture handlers (which send a detail screen back to its list on Escape) and stops the event there.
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
/** What close() may hand the focus to when the opener is gone. */
const PAGE_STOPS = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
/** Dialogs that can stack over the popup (the confirm, the Stop warning, a native <dialog>): they own the keys and the focus. */
const STACKED = '#confirm-modal:not(.hidden), #stop-modal:not(.hidden), dialog[open]';
const OPEN = new WeakMap();                     // document -> the viewer open in it

/** A rendered markdown preview as HTML for the clipboard (null for any other preview, or markdown shown as text): the
 *  sanitized page the popup shows, without its code blocks' copy buttons or the highlight classes. */
function renderedHtml(stage) {
  const md = stage.querySelector('.artifact-markdown');
  if (!md) return null;
  const copy = md.cloneNode(true);
  for (const b of copy.querySelectorAll('.md-code-copy')) b.remove();
  for (const n of copy.querySelectorAll('[class]')) n.removeAttribute('class');
  return copy.innerHTML;
}

/** Close the popup open in `doc`, if any: an entry point that opens the chat beside the page (chat/chat-route.mjs openChat), where
 *  the route to Chat used to close it. */
export function closeOpenViewer(doc, opts) {
  const open = OPEN.get(doc);
  if (open) open.close(opts);
}

/** Where a popup is: the view (the first hash segment) and, on a run page, the run it belongs to (`#running/<id>…`,
 *  `#history/<key>/<id>…`, its Details suffix dropped). Any other page, Chat included, is its view. */
export function routeKeyOf(win) {
  const parts = String((win && win.location && win.location.hash) || '').replace(/^#/, '').split('/');
  const view = parts[0] || '';
  if (view === 'running') return `running|${parts[1] || ''}`;
  if (view === 'history') return `history|${parts.slice(1).join('/').replace(/\/details(?:\/[a-z]+)?$/, '')}`;
  return view;
}
let seq = 0;

/** HEAD a URL before framing or saving it (no body on the happy path: a 25 MB pdf is not pulled twice).
 *  → null when the bytes are servable, else {status} (0 = the request itself failed). */
export async function probeUrl(fetchFn, url) {
  const r = await headOf(fetchFn, url);
  return r.ok ? null : { status: r.status };
}

/** Save one file: probe the download URL (a 404 must never be saved AS the file), then click a detached same-origin
 *  <a download>; the server's Content-Disposition names it. → {ok:true} | {ok:false, error}. */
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

/**
 * Open the popup for one artifact.
 * @param {object} o
 * @param {Document} o.doc
 * @param {Window} [o.win]
 * @param {(url:string, opts?:object) => Promise<Response>} o.fetch
 * @param {{kind?:string, relPath?:string, path?:string, bytes?:number, nodeId?:string|null, cycle?:number|null, previewKind?:string}} o.artifact
 * @param {{text(rel:string):string, raw(rel:string):string, download(rel:string):string}} o.urls
 * @param {Array<object>} [o.list]   the files ←/→ step through (o.artifact among them)
 * @param {{step?:string, cycle?:number}} [o.meta]   the first file's step and cycle (CONTRACT §7)
 * @param {(a:object) => {step?:string|null, cycle?:number|null}} [o.metaFor]   per file; wins over `meta`
 * @param {{loadMarkdown?:Function, hljsLoader?:object}} [o.deps]
 * @param {(o:{artifact:object, stage:HTMLElement, body:HTMLElement, root:HTMLElement}) => (() => void)|void} [o.decorate]
 *   after a text preview renders (Pinpoint #669 adds its selection actions and tray); the returned function undoes it
 *   when the file changes or the popup closes
 * @returns {{close(opts?:{restore?:boolean}):void, ready:Promise<void>, el:HTMLElement}}
 */
export function openArtifactViewer({ doc, win = doc.defaultView, fetch: fetchFn, artifact, urls, list = null, meta = null, metaFor = null, deps = {}, decorate = null }) {
  const prior = OPEN.get(doc);
  const active = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
  // A viewer opened over another inherits ITS opener: focus must go back to the page, not into a removed dialog.
  const opener = prior ? prior.opener : active;
  const openerKey = prior ? prior.openerKey : ((active && active.dataset && active.dataset.focusKey) || '');
  // A live list repaints its rows without focus keys (a log pane, a run card): close() looks for the opener's twin in
  // the nearest ancestor still on the page, by tag, class and text.
  const ancestors = prior ? prior.ancestors : [];
  if (!prior) for (let n = active && active.parentElement; n && n !== doc.body; n = n.parentElement) ancestors.push(n);
  const twinOf = (n) => `${n.tagName}|${n.className}|${(n.textContent || '').trim()}`;
  const openerTwin = prior ? prior.openerTwin : (active ? twinOf(active) : '');
  const stopsIn = (home) => [...home.querySelectorAll(PAGE_STOPS)].filter((n) => !n.disabled && !n.closest('[hidden]'));
  // A log names one file once per cycle: which of the identical lines it was, counted in the few panes around it (the
  // page-level ancestors are skipped: walking every stop of the page on each open costs more than it can find).
  const twinRank = prior ? prior.twinRank : new Map();
  if (!prior && active) for (const n of ancestors.slice(0, 4)) twinRank.set(n, stopsIn(n).filter((x) => twinOf(x) === openerTwin).indexOf(active));
  if (prior) prior.close({ restore: false });

  const h = (tag, cls, text) => make(doc, tag, cls, text);
  const svg = (glyph) => strokeSvg(doc, glyph);
  const iconBtn = (cls, label, glyph) => button(doc, null, { variant: 'quiet', cls: `btn-icon apv-ib ${cls}`, icon: svg(glyph), title: label, label });

  const titleId = `apv-title-${++seq}`;
  // `viewer-modal` (never `.hidden` while open): every "a dialog is up, it owns Escape" check in the app — the mobile
  // nav, the top-bar search — yields to the popup. Body-level, so it sits above the Chat page.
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
  // Copy: the file's text, shown only once a text preview has rendered (a raw preview, the info view and a failed load
  // have no text to copy). The one copy button (copy-button.mjs) as a labelled action beside Download.
  const copyBtn = copyButton(doc, { name: 'Copy', action: true, cls: 'apv-copy' });
  copyBtn.classList.remove('btn-sm');         // Download's size, not a small button beside it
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
  body.tabIndex = 0;                      // a Tab stop: ↑/↓, PgUp/PgDn and Space scroll a long preview
  body.setAttribute('role', 'region');
  body.setAttribute('aria-labelledby', titleId);
  // Keys pressed inside a framed preview (a sandboxed deck, a pdf) never reach this document, so the Tab trap cannot see
  // them: Tab past the frame's last stop lands here and goes round to the first control instead of leaving the page.
  const wrap = h('span', 'apv-wrap');
  wrap.tabIndex = 0;
  card.append(head, note, body, wrap);
  root.appendChild(card);
  doc.body.appendChild(root);

  let items = Array.isArray(list) && list.length ? list : [artifact];
  let index = items.indexOf(artifact);
  if (index < 0) index = items.findIndex((x) => relOf(x) === relOf(artifact));
  if (index < 0) { items = [artifact]; index = 0; }
  const opened = items[index];                // the list's own entry for `artifact` (an equal copy is found by path)
  let token = 0;
  let closed = false;
  let undecorate = null;
  let copyText = null;                        // the shown file's text, once its text preview rendered
  let copyHtml = null;                        // a markdown preview's rendered page, copied beside the source
  // Why: If an undo throws, close() stops halfway and the popup can never be closed.
  const undo = () => { const u = undecorate; undecorate = null; if (typeof u === 'function') { try { u(); } catch { /* a decoration never blocks the viewer */ } } };
  const sizes = new Map();                    // rel -> bytes a HEAD found for a row that did not carry them
  const sizeOf = (a) => (a.bytes != null ? a.bytes : sizes.get(relOf(a)));
  const route = routeKeyOf(win);              // where it was opened (onHash)

  const metaOf = (a) => {
    const m = typeof metaFor === 'function' ? metaFor(a) : (a === opened ? meta : null);
    return m && typeof m === 'object' ? m : {};
  };
  const cycleOf = (a, m) => {
    const c = m.cycle != null ? m.cycle : a.cycle;
    return Number.isInteger(c) && c > 0 ? c : null;
  };

  /** The `<Step> · cycle N · size` line. */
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
    // A browser drops a control's focus to <body> the moment it is disabled (an end of the list): the other arrow keeps it.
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
    dl.setAttribute('aria-label', 'Download');      // ≤760 px hides its text (.apv-info-dl span): the name must stay
    dl.append(svg(GLYPH.download), h('span', null, 'Download'));
    dl.addEventListener('click', (e) => { if (!(e.detail > 1)) download(); });
    box.append(ic, h('p', 'apv-info-name', baseName(rel)), h('p', 'apv-info-note', reason), facts, dl);
    stage.replaceChildren(box);
  }

  /** Show items[i]. A fresh stage per call: a load still in flight for the previous file writes into a detached
   *  element, and `token` drops its result. */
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
      // A player the browser cannot feed (an HEVC .mp4, a damaged file) says so instead of sitting there dead.
      if (out.media) {
        const dead = () => { if (live()) info(stage, a, NO_PREVIEW); };
        out.media.addEventListener('error', dead, { once: true });
        if (out.media.error) dead();
      }
      // Copy: the shown file's text (UTF-16 decoded, too), and a rendered markdown page as HTML beside it.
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
    const my = token;                       // ←/→ while the probe runs: a failure must not land under the next file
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
    } catch { /* the CSS fill stands either way */ }
    const label = on ? 'Exit full screen' : 'Full screen';
    fullBtn.title = label;
    fullBtn.setAttribute('aria-label', label);
    fullBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    fullBtn.replaceChildren(svg(on ? GLYPH.exit : GLYPH.full));
  }

  /** The card's Tab stops: the wrap-around stop is not one of them, and open shadow roots count (the c4 viewer keeps its
   *  stage, View select, Zoom and Download JPEG in one). */
  const STOPS = { shadow: true, exclude: wrap };

  const onKey = (e) => {
    if (closed) return;
    // A dialog stacked over the popup (the confirm, the Stop warning, a native <dialog>) owns every key.
    if (doc.querySelector(STACKED)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && items.length > 1 && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      // Only from the dialog itself or its header: inside the preview the arrows belong to it (a wide code line
      // scrolls, a player seeks, a field moves its caret).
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
  // A rewrite of the address inside the place the popup was opened from (a chat getting its id on first send, a tab
  // hop, a Back to the run's glance) keeps the file open; leaving that view or its run (a Back to another run's page)
  // closes it.
  const onHash = () => { if (routeKeyOf(win) !== route) close({ restore: false }); };
  const onFs = () => {
    // Esc in browser full screen leaves it without a keydown reaching the page: follow the browser.
    if (!doc.fullscreenElement && root.classList.contains('is-full') && typeof card.requestFullscreen === 'function') setFull(false);
  };
  // Focus that wanders out of the popup comes back — unless a dialog stacked over it took it. Where the page put it (a
  // route change focuses its new screen's title) is kept for close().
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
      try { const p = doc.exitFullscreen(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch { /* already out */ }
    }
    body.replaceChildren();               // an <iframe>/<embed>/<audio>/<video> unloads with its node, not with display:none
    root.remove();
    if (OPEN.get(doc) === handle) OPEN.delete(doc);
    if (!restore) return;
    // A focus that does not take is no focus: an element in a screen a Back hid (the Details tab under `[hidden]`, a
    // back link the layout hides) leaves the browser's focus on <body>. Each candidate below is tried until one takes.
    const took = (n, o) => {
      if (!n || !n.isConnected || typeof n.focus !== 'function') return false;
      n.focus(o);
      return doc.activeElement === n;
    };
    if (took(opener)) return;
    // The opener was repainted away (a live list): the element now holding its focus key.
    const keyedIn = (r) => [...r.querySelectorAll('[data-focus-key]')].find((n) => n.dataset.focusKey === openerKey && !n.closest('[hidden]')) || null;
    const near = ancestors.find((n) => n.isConnected);
    if (openerKey && (took(near && keyedIn(near)) || took(keyedIn(doc)))) return;
    // Where the page put the focus while the popup held it (a Back to the run's glance focuses its title).
    if (took(pageWanted, { preventScroll: true })) return;
    // Repainted away with no focus key (a log line, a run card's chip): its twin in the nearest ancestor still on the
    // page, else that ancestor's first stop; an ancestor left with no stop at all (a log pane its filter emptied) hands
    // on to the next one up. Never <body>: Tab would start over at the top of the page.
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
  // The backdrop: the overlay itself, never the card; the second press of a double click (the first opened us) is not a dismissal.
  // The press must land on the overlay too (modal-guard.mjs's rule): a text selection dragged out of the preview ends
  // with a click on the overlay, and that is not one.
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
