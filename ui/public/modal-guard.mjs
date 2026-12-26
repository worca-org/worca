import { h } from './dom.mjs';
import { controlValues } from './feedback.mjs';
import { layoutDialog } from './dialog-layout.mjs';

export const DISCARD_MESSAGE = 'Your changes in this dialog will be lost.';

const routers = new WeakMap();

function isShown(m) {
  if (!m.isConnected || m.hidden || m.classList.contains('hidden')) return false;
  return m.tagName !== 'DIALOG' || m.hasAttribute('open');
}

const CHOICES = 'button[aria-pressed], button[aria-checked], input[type="file"]';
const choiceOf = (n) => (n.type === 'file' ? [...n.files].map((f) => f.name) : n.getAttribute('aria-pressed') ?? n.getAttribute('aria-checked'));
function snapshot(m) {
  return new Map([...controlValues(m), ...[...m.querySelectorAll(CHOICES)].map((n) => [n, `choice=${choiceOf(n)}`])]);
}
const differ = (a, b) => JSON.stringify([...a.values()]) !== JSON.stringify([...b.values()]);

function topOf(r) {
  r.stack = r.stack.filter((x) => isShown(x.modal));
  return r.stack.length ? r.stack[r.stack.length - 1] : null;
}

async function dismiss(entry, how) {
  const o = entry.opts;
  if (!o || o.busy()) return;
  if (o.kind === 'form') {
    if (how === 'outside') return;
    if (!o.stops() && o.isDirty()) {
      if (!(await askDiscard(entry.modal.ownerDocument, o.discardMessage))) return;
      // Why: A request can start while the question is up: closing now would drop its answer.
      if (!isShown(entry.modal) || o.busy()) return;
    }
  }
  o.close();
}

function routerFor(doc) {
  let r = routers.get(doc);
  if (r) return r;
  r = { stack: [], down: null };
  routers.set(doc, r);
  const touch = (target) => { for (const x of r.stack) if (x.modal.contains(target)) x.touched = true; };
  const edited = (e) => touch(e.target);
  doc.addEventListener('input', edited, true);
  doc.addEventListener('change', edited, true);
  doc.addEventListener('mousedown', (e) => { r.down = e.target; }, true);
  doc.addEventListener('click', (e) => {
    const button = e.target.closest?.('button');
    if (button) touch(button);
    const down = r.down;
    r.down = null;
    const top = topOf(r);
    if (top && e.target === top.modal && down === top.modal) void dismiss(top, 'outside');
  }, true);
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    const top = topOf(r);
    if (!top) return;
    // Why: Else the browser acts on the same Escape too and closes the question this has just opened.
    e.preventDefault();
    void dismiss(top, 'escape');
  });
  doc.addEventListener('cancel', (e) => {
    const entry = r.stack.find((x) => x.modal === e.target);
    if (!entry) return;
    e.preventDefault();
    if (entry === topOf(r)) void dismiss(entry, 'escape');
  }, true);
  return r;
}

export function guardModal(modal, base = {}) {
  const r = routerFor(modal.ownerDocument);
  const entry = {
    modal, opts: null, touched: false, baseline: new Map(),
    rules(more = {}) {
      entry.opts = {
        kind: 'form',
        close: () => {},
        isDirty: () => entry.changed(),
        busy: () => !!modal.querySelector('[data-fb-state="busy"]'),
        stops: () => false,
        discardMessage: DISCARD_MESSAGE,
        ...base,
        ...more,
      };
    },
    opened(more = {}) {
      entry.rules(more);
      entry.markClean();
      r.stack = r.stack.filter((x) => x.modal !== modal);
      r.stack.push(entry);
      return entry;
    },
    cancel() { if (entry.opts && !entry.opts.busy()) entry.opts.close(); },
    markClean() { entry.touched = false; entry.baseline = snapshot(modal); },
    fill(fn) {
      if (!entry.changed()) { fn(); entry.baseline = snapshot(modal); return; }
      const start = [...entry.baseline.values()];
      const held = [...snapshot(modal)];
      const mine = new Map();
      held.forEach(([field, value], i) => { if (value !== start[i]) mine.set(field, start[i]); });
      fn();
      const now = snapshot(modal);
      // Why: With a row added or removed, starts no longer match fields: a guess would hide a change.
      if (held.length !== start.length || [...mine.keys()].some((field) => !now.has(field) && !field.closest('[data-dirty-ignore]'))) return;
      entry.baseline = new Map([...now].map(([field, value]) => [field, mine.has(field) ? mine.get(field) : value]));
    },
    changed() { return entry.touched && differ(snapshot(modal), entry.baseline); },
    isTop() { return topOf(r) === entry; },
    release() { r.stack = r.stack.filter((x) => x !== entry); },
  };
  return entry;
}

export function typedSince(doc) {
  const r = routerFor(doc);
  topOf(r);
  const known = new Map(r.stack.map((x) => [x, x.baseline]));
  return () => { topOf(r); return r.stack.some((x) => known.get(x) !== x.baseline && x.opts.isDirty()); };
}

export function askDiscard(doc, message = DISCARD_MESSAGE) {
  return new Promise((resolve) => {
    const make = (tag, cls, text) => h(doc, tag, cls, text);
    const dlg = make('dialog', 'viewer-modal confirm-modal discard-modal');
    dlg.setAttribute('role', 'alertdialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'discard-title');
    dlg.setAttribute('aria-describedby', 'discard-message');
    const title = make('h2', 'danger', 'Discard changes?');
    title.id = 'discard-title';
    const head = make('div', 'card-head');
    head.append(title);
    const msg = make('p', 'confirm-message', message);
    msg.id = 'discard-message';
    const keep = make('button', 'btn discard-keep', 'Keep editing');
    keep.type = 'button';
    const go = make('button', 'btn btn-danger discard-go', 'Discard');
    go.type = 'button';
    const actions = make('div', 'confirm-actions');
    actions.append(keep, go);
    const card = make('div', 'card');
    card.append(head, msg, actions);
    layoutDialog(card, { head: [head], foot: [actions] });
    dlg.append(card);
    const back = doc.activeElement;
    let settled = false;
    const finish = (discard) => {
      if (settled) return;
      settled = true;
      doc.defaultView.removeEventListener('hashchange', left);
      try { dlg.close?.(); } catch {}
      dlg.remove();
      if (!discard && back && back.isConnected && typeof back.focus === 'function') back.focus();
      resolve(discard);
    };
    const left = () => finish(false);
    doc.defaultView.addEventListener('hashchange', left);
    keep.addEventListener('click', left);
    go.addEventListener('click', () => finish(true));
    doc.body.append(dlg);
    // Why: Without showModal() this sits hidden under an open native <dialog>, and nobody can answer it.
    if (typeof dlg.showModal === 'function') {
      try { dlg.showModal(); } catch { dlg.setAttribute('open', ''); }
    } else dlg.setAttribute('open', '');
    guardModal(dlg, { kind: 'decision', close: () => finish(false) }).opened();
    keep.focus();
  });
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), '
  + 'iframe, embed, audio[controls], video[controls], [tabindex]';
const EMBEDDED = new Set(['IFRAME', 'EMBED', 'AUDIO', 'VIDEO']);
const HIDDEN = '[hidden], .hidden';

const sameGroup = (a, b) => b?.type === 'radio' && !!b.name && a.type === 'radio' && a.name === b.name && a.form === b.form;

export function focusables(root, { radioGroups = false, shadow = false, exclude = null } = {}) {
  const walk = (r) => [...r.querySelectorAll(shadow ? '*' : FOCUSABLE)].flatMap((n) => [
    ...(n.matches(FOCUSABLE) ? [n] : []),
    ...(shadow && n.shadowRoot && !n.closest(HIDDEN) ? walk(n.shadowRoot) : []),
  ]);
  const list = walk(root).filter((n) => n !== exclude
    && (n.tabIndex >= 0 || (EMBEDDED.has(n.tagName) && !n.hasAttribute('tabindex')))
    && !n.closest(HIDDEN) && n.checkVisibility?.() !== false);
  if (!radioGroups) return list;
  return list.filter((n) => {
    const group = list.filter((x) => sameGroup(x, n));
    return !group.length || n === (group.find((x) => x.checked) || group[0]);
  });
}

function focused(doc, shadow) {
  let a = doc.activeElement;
  while (shadow && a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
}

function holds(panel, node) {
  for (let n = node; n; n = n.getRootNode().host) if (panel.contains(n)) return true;
  return false;
}

export function trapTabKey(panel, e, { wrapFrom = null, yields = null, ...what } = {}) {
  if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
  const active = focused(panel.ownerDocument, !!what.shadow);
  if (active && yields?.(active)) return false;
  const list = focusables(panel, what);
  if (!list.length) { e.preventDefault(); panel.focus(); return true; }
  const first = list[0];
  const last = list[list.length - 1];
  const on = (stop) => active === stop || (!!what.radioGroups && sameGroup(active, stop));
  let to = null;
  if (active === panel || !holds(panel, active)) to = e.shiftKey ? last : first;
  else if (e.shiftKey) to = on(first) || wrapFrom?.(active) ? last : null;
  else if (on(last)) to = first;
  if (!to) return false;
  e.preventDefault();
  to.focus();
  return true;
}

export function trapTab(panel, opts = {}) {
  panel.addEventListener('keydown', (e) => { trapTabKey(panel, e, opts); });
}

export function openModal(doc, { kind = 'form', modal, card = modal, close = null, opener = null, fallback = null, first = null, busy = null, isDirty = null }) {
  let open = true;
  const done = () => {
    if (!open) return;
    open = false;
    doc.removeEventListener('keydown', onTab);
    guard.release();
    modal.remove();
    const back = opener?.isConnected ? opener : fallback?.();
    back?.focus?.();
  };
  const guard = guardModal(modal, { kind, close: close || done, ...(busy && { busy }), ...(isDirty && { isDirty }) });
  const onTab = (e) => { if (guard.isTop()) trapTabKey(card, e, { radioGroups: true }); };
  if (!modal.isConnected) doc.body.append(modal);
  guard.opened();
  doc.addEventListener('keydown', onTab);
  (first || focusables(card, { radioGroups: true })[0] || card).focus();
  return { guard, done };
}

export function dialogOpen(doc = globalThis.document) {
  return !!doc.querySelector('.viewer-modal:not(.hidden), dialog[open]');
}
