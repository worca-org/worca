import { dialogOpen } from '../modal-guard.mjs';

const TAKES_OVER = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);
const SLACK = 2;
const STILL = 10;

const holds = new WeakMap();
const foundTimers = new WeakMap();

function onTakeover(doc, signal, fn) {
  for (const type of TAKES_OVER) doc.addEventListener(type, (e) => { if (!MODIFIERS.has(e.key)) fn(); }, { capture: true, passive: true, signal });
}

export function wentOn(doc) {
  const life = new doc.defaultView.AbortController();
  const from = doc.activeElement;
  let acted = false;
  let scrolled = false;
  onTakeover(doc, life.signal, () => { acted = true; });
  doc.addEventListener('scroll', (e) => { if (acted && e.target.contains(doc.querySelector('.view:not(.hidden)'))) scrolled = true; },
    { capture: true, passive: true, signal: life.signal });
  return () => {
    life.abort();
    return scrolled || (acted && doc.activeElement !== doc.body && doc.activeElement !== from);
  };
}

function scrollBoxOf(el) {
  const win = el.ownerDocument.defaultView;
  let n = el.parentElement;
  while (n && !(n.scrollHeight - n.clientHeight > SLACK && /auto|scroll/.test(win.getComputedStyle(n).overflowY))) n = n.parentElement;
  return n;
}

export function jumpTo(find, { field = () => null, ready = null, behavior = 'smooth' } = {}) {
  let el = find();
  if (!el) return;
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  holds.get(doc)?.();
  const life = new win.AbortController();
  const drawn = typeof win.requestAnimationFrame === 'function';
  const address = win.location.hash;
  let filled = !ready;
  let focused = null;
  let box = null;
  let goal = 0;
  let frame = 0;
  let still = 0;
  let last = NaN;
  let landed = false;
  let height = 0;

  const focusField = () => {
    if (!filled || focused?.isConnected || dialogOpen(doc)) return;
    if (focused && doc.activeElement !== doc.body) return;
    const f = field(el);
    f?.focus({ preventScroll: true });
    if (f && doc.activeElement === f) focused = f;
  };
  const missing = () => {
    box = scrollBoxOf(el);
    if (!box) return 0;
    const margin = parseFloat(win.getComputedStyle(el).scrollMarginTop) || 0;
    const by = el.getBoundingClientRect().top - box.getBoundingClientRect().top - margin;
    return Math.max(-box.scrollTop, Math.min(by, box.scrollHeight - box.clientHeight - box.scrollTop));
  };
  const shown = () => el.getClientRects().length > 0;
  const hold = () => {
    const by = missing();
    if (Math.abs(by) > SLACK) box.scrollTop += by;
    landed = true;
    height = box?.scrollHeight || 0;
  };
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
    for (let n = el; n.parentElement; n = n.parentElement) for (const s of n.parentElement.children) sizes.observe(s);
  };

  scroll();
  focusField();
  const fill = () => { filled = true; if (!life.signal.aborted) focusField(); };
  void ready?.then(fill, fill);

  const on = (target, type, fn) => target.addEventListener(type, fn, { capture: true, passive: true, signal: life.signal });
  onTakeover(doc, life.signal, () => life.abort());
  on(win, 'hashchange', () => { if (win.location.hash !== address) life.abort(); });
  on(doc, 'scroll', (e) => {
    if (landed && e.target === box && box.scrollHeight === height && el.isConnected && !(shown() && Math.abs(missing()) <= SLACK)) life.abort();
  });
  watch();
  life.signal.addEventListener('abort', () => { changes.disconnect(); sizes?.disconnect(); if (frame) win.cancelAnimationFrame(frame); });
  holds.set(doc, () => life.abort());
}

export function markFound(find, o = {}) {
  const place = find();
  if (!place) return;
  jumpTo(find, o);
  if (!o.ready) { highlight(place); return; }
  const doc = place.ownerDocument;
  const { location } = doc.defaultView;
  const [jump, address] = [holds.get(doc), location.hash];
  const light = () => {
    const now = holds.get(doc) === jump && location.hash === address && find();
    if (now) highlight(now);
  };
  void o.ready.then(light, light);
}
function highlight(place) {
  clearTimeout(foundTimers.get(place));
  place.classList.remove('is-found');
  void place.offsetWidth;
  place.classList.add('is-found');
  foundTimers.set(place, setTimeout(() => place.classList.remove('is-found'), 3000));
}
