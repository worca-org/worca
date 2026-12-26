// ui/public/modal-guard.mjs
// One rule for how every pop-up closes, so a stray click never throws away what someone typed.
//
//   kind 'form'     holds input or unsaved state (Add project, Ship it, a prompt, the schedule sheet).
//                   A backdrop click never closes it, changed or not. Escape closes it while untouched
//                   and asks "Discard changes?" (Keep editing / Discard) once it changed. Its Cancel
//                   (`cancel()`) closes at once and never asks: a deliberate choice. The exception is a
//                   form whose answers span steps or views (the setup assistant, the marketplace manage
//                   sheet's hand-offs): its Cancel asks too once changed, with askDiscard() before cancel().
//   kind 'decision' buttons only, nothing typed (Stop?, Remove?, a confirm, the sync chooser). A
//                   backdrop click or Escape is the safe "No": its `close`.
//   kind 'viewer'   read-only (artifact viewer, workflow preview, Claude setup status). A backdrop click
//                   or Escape closes it. 'decision' and 'viewer' behave alike; the kind records why.
//
// An outside click counts only when the press AND the release land on the backdrop itself: a text
// selection dragged out of a field (or a drag that pans a graph) ends with a `click` on the overlay,
// and that is not one. Only the pop-up on top answers — the one shown last that is still on screen —
// so Escape over a confirm, the folder browser or the "Discard changes?" question never reaches the
// dialog underneath. While `busy()` (a short submit is out: the Stop dialog's rule) Escape, a backdrop
// click and `cancel()` all do nothing; the dialog shows the answer, then closes or offers a retry.
// While `stops()` (work is out that closing the dialog stops: a check before a start, a list of writes sent one
// after another) Escape is the form's Cancel: a "Discard changes?" question would let the work go on behind it.
//
// Tab stays inside a dialog through the one trap here (trapTab, or trapTabKey for a dialog with a key
// handler of its own). `openModal()` is the whole of it for a dialog built in code: guard, trap, focus.
//
// Every listener sits on the document, installed once per document — guarding a static dialog again on
// each open stacks nothing — and the state is per document: like feedback.mjs, this module stays cached
// while the app.js jsdom suites boot a fresh document per test.
import { h } from './dom.mjs';
import { controlValues } from './feedback.mjs';
import { layoutDialog } from './dialog-layout.mjs';

export const DISCARD_MESSAGE = 'Your changes in this dialog will be lost.';

const routers = new WeakMap();   // Document -> { stack: entries (oldest first), down: the last press target }

function isShown(m) {
  if (!m.isConnected || m.hidden || m.classList.contains('hidden')) return false;
  return m.tagName !== 'DIALOG' || m.hasAttribute('open');
}

// What "changed" compares: every control's value, plus what holds a choice without one: a toggle button's aria-pressed (time
// presets, weekdays, the export format), a pick-one button's aria-checked (good or not good enough) and the files picked.
const CHOICES = 'button[aria-pressed], button[aria-checked], input[type="file"]';
const choiceOf = (n) => (n.type === 'file' ? [...n.files].map((f) => f.name) : n.getAttribute('aria-pressed') ?? n.getAttribute('aria-checked'));
function snapshot(m) {
  return new Map([...controlValues(m), ...[...m.querySelectorAll(CHOICES)].map((n) => [n, `choice=${choiceOf(n)}`])]);
}
const differ = (a, b) => JSON.stringify([...a.values()]) !== JSON.stringify([...b.values()]);

function topOf(r) {
  r.stack = r.stack.filter((x) => isShown(x.modal));   // hidden or removed by code: off the stack
  return r.stack.length ? r.stack[r.stack.length - 1] : null;
}

async function dismiss(entry, how) {
  const o = entry.opts;
  if (!o || o.busy()) return;
  if (o.kind === 'form') {
    if (how === 'outside') return;                             // never on a backdrop click
    if (!o.stops() && o.isDirty()) {
      if (!(await askDiscard(entry.modal.ownerDocument, o.discardMessage))) return;   // Keep editing
      // Why: A request can start while the question is up: closing now would drop its answer.
      if (!isShown(entry.modal) || o.busy()) return;          // closed, or submitting, meanwhile
    }
  }
  o.close();
}

function routerFor(doc) {
  let r = routers.get(doc);
  if (r) return r;
  r = { stack: [], down: null };
  routers.set(doc, r);
  // Only a dialog the user touched can be dirty: values code fills in after it opened (a list that
  // loads, selects filled from a fetch) are never "changes". A touch is typing or picking (`input`,
  // `change`) or pressing one of its buttons (a toggle, "add a row", "Generate"), whose effect no
  // input event reports. A click on the backdrop, on the card's text or on a select that picks
  // nothing is not one.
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
  // Bubble phase: a field or widget that used Escape itself (preventDefault) keeps it, and the page's
  // capture-phase Escape arms have already stood down (dialogOpen) by the time this runs.
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    const top = topOf(r);
    if (!top) return;
    // Why: Else the browser acts on the same Escape too and closes the question this has just opened.
    e.preventDefault();                                        // a native <dialog> does not close itself too
    void dismiss(top, 'escape');
  });
  // A native <dialog>'s other close requests (a back gesture): same rules, never the browser's own close.
  doc.addEventListener('cancel', (e) => {
    const entry = r.stack.find((x) => x.modal === e.target);
    if (!entry) return;
    e.preventDefault();
    if (entry === topOf(r)) void dismiss(entry, 'escape');
  }, true);
  return r;
}

/**
 * Put `modal` (the overlay element itself, or a native <dialog>) under the rules; returns its handle.
 *   opened(more)  call every time it is shown, AFTER the open filled it in: it goes on top, and its
 *                 "unchanged" baseline is taken now. `more` overrides `base` for this open only.
 *   rules(more)   other options for a pop-up that is on screen: what the person changed so far still counts
 *   cancel()      its own Cancel / Close / Hide: closes at once, never asks — unless busy()
 *   markClean()   the current state becomes the baseline (after a save, or a fresh load of its content)
 *   fill(fn)      `fn` draws what a load or a setting brought, at once: no change of the person's. A field they had changed
 *                 by then keeps the start it had, so it still asks, and not once they put it back. What a button they pressed
 *                 brings later (a description they asked for) is a change once it is there: until then a close only stops it
 *   changed()     touched since opened()/markClean() AND a control, a pressed or picked button or a picked file differs
 *   touched       read-only: the user typed, picked or pressed a button in it since opened()/markClean()
 *   isTop()       it is the pop-up on top: a key handler of its own on the document or the window acts only then
 *   release()     off the stack while still on screen (an unbind)
 * Options: kind ('form' | 'decision' | 'viewer', default 'form'); close() — hides or tears it down
 * (required); isDirty() — default changed(); busy() — default "a withButton() inside is busy";
 * stops() — work is out that close() stops, so Escape closes a changed form unasked (default: never);
 * discardMessage — the question's sentence.
 */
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
      if (!entry.changed()) { fn(); entry.baseline = snapshot(modal); return; }   // still `touched`: a press can be at work
      const start = [...entry.baseline.values()];
      const held = [...snapshot(modal)];
      const mine = new Map();                                  // each field the person changed -> its start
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

/** For an action that reads something before it shows its pop-up. Call it at the click; what it gives answers whether a
 *  pop-up shown since then holds changes not saved. Then the late one stays away: it would take them along. */
export function typedSince(doc) {
  const r = routerFor(doc);
  topOf(r);
  const known = new Map(r.stack.map((x) => [x, x.baseline]));   // the same element can be shown anew with another content
  return () => { topOf(r); return r.stack.some((x) => known.get(x) !== x.baseline && x.opts.isDirty()); };
}

/** "Discard changes?" — Keep editing (focused; also Escape, a backdrop click or a page change, which may have closed the
 *  dialog it asks about) or Discard. Resolves true to discard. A native <dialog> shown with showModal(), so it sits in the top layer above every
 *  pop-up, the composer's own <dialog> included; jsdom has no showModal and gets the `open` attribute. */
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
      try { dlg.close?.(); } catch { /* not open */ }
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
// Tab stops on these though their tabIndex reads -1: only a tabindex written on them takes them out.
const EMBEDDED = new Set(['IFRAME', 'EMBED', 'AUDIO', 'VIDEO']);
const HIDDEN = '[hidden], .hidden';

const sameGroup = (a, b) => b?.type === 'radio' && !!b.name && a.type === 'radio' && a.name === b.name && a.form === b.form;

/**
 * What Tab stops on inside `root`, in order. radioGroups: a radio group is one stop, its picked radio or else
 * its first, as in the browser. shadow: also inside open shadow roots. exclude: an element that is no stop of
 * the dialog's content (the viewer's own wrap-around stop).
 */
export function focusables(root, { radioGroups = false, shadow = false, exclude = null } = {}) {
  const walk = (r) => [...r.querySelectorAll(shadow ? '*' : FOCUSABLE)].flatMap((n) => [
    ...(n.matches(FOCUSABLE) ? [n] : []),
    ...(shadow && n.shadowRoot && !n.closest(HIDDEN) ? walk(n.shadowRoot) : []),
  ]);
  const list = walk(root).filter((n) => n !== exclude
    && (n.tabIndex >= 0 || (EMBEDDED.has(n.tagName) && !n.hasAttribute('tabindex')))
    && !n.closest(HIDDEN) && n.checkVisibility?.() !== false);        // checkVisibility: hidden by CSS (jsdom has none)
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

/**
 * One Tab or Shift+Tab for `panel`: it wraps between the first and the last stop, brings focus that is outside
 * back in, and leaves a move between two stops to the browser. Returns true when it took the key. A Tab with
 * Ctrl, Cmd or Alt, or one a widget used itself, is not its business. Options: those of focusables(), and two
 * tests of the focused element: wrapFrom — Shift+Tab from it goes to the last stop (a focused title, before
 * the first one); yields — it keeps its own Tab (a menu opened over the dialog).
 */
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

/** Keep Tab inside `panel` for the keys pressed in it. Options: those of trapTabKey(). */
export function trapTab(panel, opts = {}) {
  panel.addEventListener('keydown', (e) => { trapTabKey(panel, e, opts); });
}

/**
 * Open a dialog built in code: `modal` (the overlay) goes on the page and under the rules, `first` (else the
 * first stop in `card`) takes the focus, and Tab stays in `card` — on the document, because a click on the
 * backdrop leaves the focus on <body>. Call it once the fields are filled: it takes the "unchanged" baseline.
 * `kind`, `busy` and `isDirty` are guardModal's. `close` is what Escape and the backdrop do; without one, done().
 * Returns the guard's handle and done(): off the page, off the rules, focus back to `opener`, or to what
 * `fallback()` finds when the opener is gone. done() works once.
 */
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

/** A pop-up is on screen (an open .viewer-modal or <dialog>): the page's own Escape arms stand down. */
export function dialogOpen(doc = globalThis.document) {
  return !!doc.querySelector('.viewer-modal:not(.hidden), dialog[open]');
}
