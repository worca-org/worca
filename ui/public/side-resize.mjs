export const SIDE_W_KEY = 'worca-cc.sidebar.width';
export const SIDE_W_MIN = 212;
export const SIDE_W_MAX = 400;
export const SIDE_W_DEFAULT = 256;
export const SIDE_SNAP = 140;
export const SIDE_RAIL_W = 60;
export const SIDE_KEY_STEP = 16;

function readStore(storage, key) { try { return storage ? storage.getItem(key) : null; } catch { return null; } }
function writeStore(storage, key, v) { try { if (storage) storage.setItem(key, v); } catch {} }
function dropStore(storage, key) { try { if (storage) storage.removeItem(key); } catch {} }

export function clampSideWidth(px, cap = Infinity) {
  if (px === null || px === undefined || px === '') return SIDE_W_DEFAULT;
  const n = Number(px);
  if (!Number.isFinite(n)) return SIDE_W_DEFAULT;
  const c = Number(cap);
  const hi = Math.max(SIDE_W_MIN, Math.min(SIDE_W_MAX, Number.isNaN(c) ? SIDE_W_MAX : c));
  return Math.min(hi, Math.max(SIDE_W_MIN, Math.round(n)));
}

export function storedSideWidth(raw) {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) ? clampSideWidth(n) : null;
}

export function dragTarget(x, cap = Infinity) {
  return x < SIDE_SNAP ? { rail: true } : { rail: false, width: clampSideWidth(x, cap) };
}

export function mountSideResize({ doc, win, storage, aside, isRail, setRail, locked, room = () => Infinity }) {
  const handle = doc.createElement('div');
  handle.className = 'side-resize';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-controls', 'side-rail');
  handle.setAttribute('aria-label', 'Resize the menu');
  handle.setAttribute('aria-valuemin', String(SIDE_RAIL_W));
  handle.setAttribute('aria-valuemax', String(SIDE_W_MAX));
  handle.tabIndex = 0;
  aside.append(handle);

  let chosen = storedSideWidth(readStore(storage, SIDE_W_KEY));
  let drag = null;
  const roomNow = () => { const r = Number(room()); return Number.isNaN(r) ? Infinity : r; };
  const width = () => chosen ?? SIDE_W_DEFAULT;
  const shown = () => Math.max(SIDE_W_MIN, Math.min(width(), roomNow()));
  const attr = (name, value) => { if (handle.getAttribute(name) !== value) handle.setAttribute(name, value); };
  const paint = () => {
    const w = shown();
    if (w !== SIDE_W_DEFAULT) aside.style.setProperty('--side-w', `${w}px`);
    else aside.style.removeProperty('--side-w');
    const hide = !!locked();
    if (handle.hidden !== hide) handle.hidden = hide;
    const rail = isRail();
    attr('aria-valuenow', String(rail ? SIDE_RAIL_W : w));
    attr('aria-valuetext', rail ? 'Icons only' : `${w} pixels`);
  };
  const reset = () => { chosen = null; dropStore(storage, SIDE_W_KEY); paint(); };

  function end() {
    if (!drag) return;
    const { startChosen } = drag;
    drag = null;
    doc.removeEventListener('pointermove', onMove);
    doc.removeEventListener('pointerup', end);
    doc.removeEventListener('pointercancel', end);
    win.removeEventListener('blur', end);
    aside.classList.remove('is-resizing');
    doc.body.classList.remove('side-resizing');
    if (isRail()) {
      chosen = startChosen;
      paint();
    } else if (chosen !== startChosen) writeStore(storage, SIDE_W_KEY, String(chosen));
  }
  function onMove(e) {
    if (!drag) return;
    // Why: a button released over an iframe never reaches this document, and the drag would go on.
    if (!e.buttons || locked()) { end(); return; }
    const r = roomNow();
    const t = dragTarget(e.clientX - drag.left + drag.offset, r);
    if (t.rail) {
      if (!isRail()) setRail(true);
      return;
    }
    chosen = t.width >= r && (drag.startChosen ?? SIDE_W_DEFAULT) >= r ? drag.startChosen : t.width;
    if (isRail()) setRail(false);
    paint();
  }
  const onDown = (e) => {
    if (e.button !== 0 || drag || locked()) return;
    e.preventDefault();
    handle.focus({ preventScroll: true });
    try { handle.setPointerCapture?.(e.pointerId); } catch {}
    const left = aside.getBoundingClientRect().left;
    const edge = isRail() ? SIDE_RAIL_W : shown();
    drag = { left, offset: edge - (e.clientX - left), startChosen: chosen };
    aside.classList.add('is-resizing');
    doc.body.classList.add('side-resizing');
    doc.addEventListener('pointermove', onMove);
    doc.addEventListener('pointerup', end);
    doc.addEventListener('pointercancel', end);
    win.addEventListener('blur', end);
  };
  const onKey = (e) => {
    if (locked() || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (isRail()) { setRail(false); return; }
      if (shown() < width()) return;
      chosen = clampSideWidth(shown() + SIDE_KEY_STEP, roomNow());
      writeStore(storage, SIDE_W_KEY, String(chosen));
      paint();
    } else if (e.key === 'ArrowLeft') {
      if (isRail()) return;
      e.preventDefault();
      if (shown() <= SIDE_W_MIN) { setRail(true); return; }
      chosen = clampSideWidth(shown() - SIDE_KEY_STEP, roomNow());
      writeStore(storage, SIDE_W_KEY, String(chosen));
      paint();
    } else if (e.key === 'Home') {
      e.preventDefault();
      reset();
    }
  };
  const onDbl = (e) => {
    if (locked()) return;
    e.preventDefault();
    reset();
  };
  handle.addEventListener('pointerdown', onDown);
  handle.addEventListener('keydown', onKey);
  handle.addEventListener('dblclick', onDbl);
  handle.addEventListener('focus', paint);
  paint();

  return {
    width,
    shown,
    paint,
    reset,
    destroy() {
      end();
      handle.removeEventListener('pointerdown', onDown);
      handle.removeEventListener('keydown', onKey);
      handle.removeEventListener('dblclick', onDbl);
      handle.removeEventListener('focus', paint);
      handle.remove();
      aside.style.removeProperty('--side-w');
    },
  };
}
