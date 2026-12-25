// ui/public/shell/jump-to.mjs — how a link, an address or a search pick lands on one place of a page: a Settings card, a
// Jobs block, a provider row. Parts of a page load after the jump and push the place away, so it is held where the jump
// brought it until the person takes over.
import { dialogOpen } from '../modal-guard.mjs';

/** What the person does that ends a hold: from then on the page is theirs. */
const TAKES_OVER = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
/** Pressed alone they do nothing to the page: the start of Cmd+Tab or Alt+Tab, say. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);
/** Scroll offsets are fractions and the box's sizes are whole pixels: a place this near is there. */
const SLACK = 2;
/** So many frames without a move, and a scroll is over. */
const STILL = 10;

const holds = new WeakMap();        // Document -> ends the hold of its last jump
const foundTimers = new WeakMap();

/** Runs `fn` for everything the person does that takes the page over, until `signal`. */
function onTakeover(doc, signal, fn) {
  for (const type of TAKES_OVER) doc.addEventListener(type, (e) => { if (!MODIFIERS.has(e.key)) fn(); }, { capture: true, passive: true, signal });
}

/** For a link whose place is there only after a read. Called with the link; its answer, asked once the place is there, says
 *  whether the person went on by then: they scrolled the page, or they typed, clicked or tabbed into another control. A jump
 *  would take them back. */
export function wentOn(doc) {
  const life = new doc.defaultView.AbortController();
  const from = doc.activeElement;
  let acted = false;
  let scrolled = false;
  onTakeover(doc, life.signal, () => { acted = true; });
  // The page itself, not a list beside it. While it is too short to scroll a wheel moves nothing, and the link still lands.
  doc.addEventListener('scroll', (e) => { if (acted && e.target.contains(doc.querySelector('.view:not(.hidden)'))) scrolled = true; },
    { capture: true, passive: true, signal: life.signal });
  return () => {
    life.abort();
    return scrolled || (acted && doc.activeElement !== doc.body && doc.activeElement !== from);
  };
}

/** The box that scrolls `el` up and down, null while the page is too short for one. A box made to scroll sideways reads
 *  `auto` this way too, and has nothing to scroll. */
function scrollBoxOf(el) {
  const win = el.ownerDocument.defaultView;
  let n = el.parentElement;
  while (n && !(n.scrollHeight - n.clientHeight > SLACK && /auto|scroll/.test(win.getComputedStyle(n).overflowY))) n = n.parentElement;
  return n;
}

/**
 * Scroll the place `find()` names to the top of its page and focus `field(place)`, its first control. The place then stays
 * there, whatever loads around it and however late; when a repaint draws it anew, `find()` gives the new one and the hold,
 * the focus and the highlight go on to it. That ends when the person scrolls, clicks or presses a key, when the address
 * changes, and with the next jump.
 * `ready`: the read that fills the place. The scroll does not wait for it, the focus does, so nobody types into a form
 * that has no values yet. `behavior`: scrollIntoView's.
 */
export function jumpTo(find, { field = () => null, ready = null, behavior = 'smooth' } = {}) {
  let el = find();
  if (!el) return;
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  holds.get(doc)?.();
  const life = new win.AbortController();
  const drawn = typeof win.requestAnimationFrame === 'function';   // jsdom draws nothing and has no layout: nothing to hold
  const address = win.location.hash;
  let filled = !ready;
  let focused = null;    // the field this jump gave the focus to
  let box = null;        // what scrolls the place
  let goal = 0;          // where the scroll under way ends
  let frame = 0;         // the next look at it
  let still = 0;
  let last = NaN;
  let landed = false;    // it is over, and the place is held from here on
  let height = 0;        // the page's height when the place was last put where it belongs

  const focusField = () => {
    if (!filled || focused?.isConnected || dialogOpen(doc)) return;
    if (focused && doc.activeElement !== doc.body) return;   // it went on from the field by itself
    const f = field(el);
    f?.focus({ preventScroll: true });
    if (f && doc.activeElement === f) focused = f;
  };
  /** How far the box still has to scroll, as far as it can. A page can get its box later, with its length. */
  const missing = () => {
    box = scrollBoxOf(el);
    if (!box) return 0;
    const margin = parseFloat(win.getComputedStyle(el).scrollMarginTop) || 0;
    const by = el.getBoundingClientRect().top - box.getBoundingClientRect().top - margin;
    return Math.max(-box.scrollTop, Math.min(by, box.scrollHeight - box.clientHeight - box.scrollTop));
  };
  const shown = () => el.getClientRects().length > 0;   // not hidden by the interface mode or a flag
  const hold = () => {
    const by = missing();
    if (Math.abs(by) > SLACK) box.scrollTop += by;
    landed = true;
    height = box?.scrollHeight || 0;
  };
  // A smooth scroll says nothing when it stops early: in Chrome a repaint that writes scrollTop in the middle of one can
  // leave it standing, with no `scrollend`. So its position tells when it is over, and the rest of the way is made at once.
  const look = () => {
    frame = 0;
    still = box?.scrollTop === last ? still + 1 : 0;
    last = box?.scrollTop;
    if (still < STILL) frame = win.requestAnimationFrame(look);
    else if (shown()) hold();
  };
  const scroll = () => {
    el.scrollIntoView({ block: 'start', behavior });
    if (!drawn) return;
    const by = missing();
    goal = by + (box?.scrollTop || 0);
    still = 0;
    frame ||= win.requestAnimationFrame(look);
  };
  // Something changed its size or its content. While a smooth scroll runs only another one can turn it: it writes over a
  // plain scrollTop.
  const follow = () => {
    if (!el.isConnected) {
      const lit = el.classList.contains('is-found');
      el = find();
      if (!el) { life.abort(); return; }
      if (lit && !el.classList.contains('is-found')) highlight(el);
      watch();
    }
    focusField();
    if (!drawn || !shown()) return;
    if (landed) { hold(); return; }
    const by = missing();
    if (!frame || Math.abs(by + (box?.scrollTop || 0) - goal) > SLACK) scroll();
  };
  const changes = new win.MutationObserver(follow);
  const sizes = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(follow) : null;
  const watch = () => {
    changes.disconnect();
    changes.observe(el, { childList: true, subtree: true });
    if (!sizes) return;
    sizes.disconnect();
    // Every box beside the place on the way up: one that grows pushes it, also where the page as a whole keeps its size.
    for (let n = el; n.parentElement; n = n.parentElement) for (const s of n.parentElement.children) sizes.observe(s);
  };

  scroll();
  focusField();
  const fill = () => { filled = true; if (!life.signal.aborted) focusField(); };
  void ready?.then(fill, fill);   // a failed read leaves the form as it is, and still open to the keyboard

  const on = (target, type, fn) => target.addEventListener(type, fn, { capture: true, passive: true, signal: life.signal });
  onTakeover(doc, life.signal, () => life.abort());
  on(win, 'hashchange', () => { if (win.location.hash !== address) life.abort(); });
  // A page that moved without growing was scrolled by someone: a dragged scroll bar, a screen reader, another feature.
  on(doc, 'scroll', (e) => {
    if (landed && e.target === box && box.scrollHeight === height && el.isConnected && !(shown() && Math.abs(missing()) <= SLACK)) life.abort();
  });
  watch();
  life.signal.addEventListener('abort', () => { changes.disconnect(); sizes?.disconnect(); if (frame) win.cancelAnimationFrame(frame); });
  holds.set(doc, () => life.abort());
}

/** jumpTo, and the place highlighted for 3 s, from the end of the read that fills it (`ready`): during a slow one the 3 s
 *  would be over before the place is there to look at. A repeat pick restarts it. */
export function markFound(find, o = {}) {
  const place = find();
  if (!place) return;
  jumpTo(find, o);
  if (!o.ready) { highlight(place); return; }
  const doc = place.ownerDocument;
  const { location } = doc.defaultView;
  const [jump, address] = [holds.get(doc), location.hash];
  const light = () => {
    const now = holds.get(doc) === jump && location.hash === address && find();   // unless the person went on to something else
    if (now) highlight(now);
  };
  void o.ready.then(light, light);
}
function highlight(place) {
  clearTimeout(foundTimers.get(place));
  place.classList.remove('is-found');
  void place.offsetWidth;                                 // restart the fade when the same place is picked again
  place.classList.add('is-found');
  foundTimers.set(place, setTimeout(() => place.classList.remove('is-found'), 3000));
}
