import { messageTime } from '../../../src/shared/format.mjs';
import { placePop } from '../pinpoint-model.mjs';

const TAP_MS = 500;
const SKIP = 'a, button:not(.msg-line-go), input, textarea, select, [contenteditable], [role=menu], [role=menuitem], [data-card-id], details > summary';

export function messageAt(row, { live = false } = {}) {
  if (!row) return null;
  const at = Date.parse(row.createdAt ?? '');
  if (!Number.isFinite(at)) return null;
  if (row.role === 'user') return (row.blocks || []).some((b) => b && b.synthetic) ? null : at;
  if (row.role !== 'assistant' || live || row.status === 'streaming') return null;
  return Number.isFinite(row.durationMs) ? at + row.durationMs : at;
}

let tips = 0;

export function mountMessageTime({ doc, win, scroller, column, page, now, rowFor, isLive, blocked, restMs = 2000, showMs = 2000, jitter = 4 }) {
  const tip = doc.createElement('div');
  tip.className = 'pointer-tip';
  tip.id = `msg-time-tip-${++tips}`;
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  page.appendChild(tip);

  let dead = false;
  let rest = null;
  let spent = false;
  let lastTarget = null;
  let pressed = false;
  let touch = null;
  let restTimer = null;
  let showTimer = null;
  let described = null;
  let focusArmed = null;

  function clearTimers() {
    focusArmed = null;
    if (restTimer != null) { win.clearTimeout(restTimer); restTimer = null; }
    if (showTimer != null) { win.clearTimeout(showTimer); showTimer = null; }
  }

  function hide() {
    clearTimers();
    tip.hidden = true;
    if (described) { described.removeAttribute('aria-describedby'); described = null; }
  }

  function selecting() {
    const sel = win.getSelection ? win.getSelection() : null;
    return !!sel && !sel.isCollapsed;
  }

  function readable(target) {
    if (!target || typeof target.closest !== 'function' || target.closest(SKIP)) return null;
    const hit = rowFor(target);
    if (!hit) return null;
    const text = messageTime(messageAt(hit.row, { live: isLive(hit.row) }), { now: now() });
    return text ? { ...hit, text } : null;
  }

  function showAt(x, y, hit) {
    hide();
    tip.textContent = hit.text;
    tip.hidden = false;
    const box = column.getBoundingClientRect();
    const view = { left: Math.max(box.left, 0), right: Math.min(box.right, win.innerWidth), top: Math.max(box.top, 0), bottom: Math.min(box.bottom, win.innerHeight) };
    const at = placePop({ left: x, width: 0, top: y - 1, bottom: y + 16 }, { w: tip.offsetWidth, h: tip.offsetHeight }, view);
    tip.style.left = `${at.left}px`;
    tip.style.top = `${at.top}px`;
    hit.surface.setAttribute('aria-describedby', tip.id);
    described = hit.surface;
    showTimer = win.setTimeout(() => { showTimer = null; if (dead) return; hide(); spent = true; }, showMs);
  }

  function ready() {
    return !dead && !spent && !selecting() && !pressed && !blocked();
  }

  function tryShowAtPointer(p) {
    restTimer = null;
    if (!ready()) return;
    const target = (doc.elementFromPoint && doc.elementFromPoint(p.x, p.y)) || lastTarget;
    const hit = readable(target);
    if (hit) showAt(p.x, p.y, hit);
  }

  function onMove(e) {
    if (e.pointerType === 'touch') return;
    lastTarget = e.target;
    const p = { x: e.clientX, y: e.clientY };
    if (rest && Math.hypot(p.x - rest.x, p.y - rest.y) <= jitter) return;
    rest = p;
    hide();
    spent = false;
    restTimer = win.setTimeout(() => { if (!dead) tryShowAtPointer(p); }, restMs);
  }

  function cancel() {
    hide();
    rest = null;
  }

  function onDown(e) {
    pressed = true;
    if (e.pointerType === 'touch') touch = { x: e.clientX, y: e.clientY, at: now() };
    cancel();
  }

  function onUp(e) {
    pressed = false;
    if (e.pointerType !== 'touch') return;
    if (!touch) { hide(); return; }
    const tap = touch;
    touch = null;
    const still = Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= jitter && now() - tap.at < TAP_MS;
    hide();
    if (!still || dead || selecting() || blocked() || (e.target.closest && e.target.closest('.msg-line-go'))) return;
    const hit = readable(e.target);
    if (hit) showAt(e.clientX, e.clientY, hit);
  }

  function onFocusIn(e) {
    const t = e.target;
    let visible = false;
    try { visible = !!t.matches && t.matches(':focus-visible'); } catch {}
    if (!visible) return;
    const hit = readable(t);
    if (!hit || hit.surface !== t) return;
    hide();
    focusArmed = t;
    restTimer = win.setTimeout(() => {
      restTimer = null;
      focusArmed = null;
      if (dead || selecting() || blocked()) return;
      const box = t.getBoundingClientRect();
      showAt(box.left + box.width / 2, box.bottom - 16, hit);
    }, restMs);
  }

  function onFocusOut(e) {
    if (e.target === focusArmed || e.target === described) cancel();
  }

  function onLeave(e) {
    if (e.pointerType !== 'touch') cancel();
  }

  function onKey() { cancel(); }

  const listeners = [
    [scroller, 'pointermove', onMove], [scroller, 'pointerleave', onLeave], [scroller, 'scroll', cancel],
    [scroller, 'pointerdown', onDown], [doc, 'pointerup', onUp], [doc, 'pointercancel', onUp],
    [doc, 'keydown', onKey, true], [scroller, 'focusin', onFocusIn], [scroller, 'focusout', onFocusOut],
  ];
  for (const [target, type, fn, capture] of listeners) target.addEventListener(type, fn, capture);

  function destroy() {
    dead = true;
    hide();
    for (const [target, type, fn, capture] of listeners) target.removeEventListener(type, fn, capture);
    tip.remove();
  }

  return { hide: cancel, reset: () => { cancel(); spent = false; }, destroy };
}
