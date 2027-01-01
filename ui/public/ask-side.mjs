export const SIDE_MIN = 360;
export const SIDE_MAX = 680;
export const SIDE_DEFAULT = 440;
export const SIDE_MS = 320;
export const PAGE_MIN = 640;
export const MENU_W = 256;
export const OPEN_KEY = 'worca-cc.askSide.open';
export const WIDTH_KEY = 'worca-cc.askSide.width';
const STEP = 20;

export function clampWidth(px) {
  if (px === null || px === undefined || px === '') return SIDE_DEFAULT;
  const n = Number(px);
  if (!Number.isFinite(n)) return SIDE_DEFAULT;
  return Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(n)));
}

export function sideTier(innerWidth) {
  const w = Number(innerWidth) || 0;
  if (w > 1080) return 'push';
  if (w > 760) return 'over';
  return 'full';
}

export function railForced({ innerWidth, sideW, termW = 0, shown }) {
  return !!shown && sideTier(innerWidth) === 'push' && (Number(innerWidth) || 0) - MENU_W - (Number(sideW) || 0) - (Number(termW) || 0) < PAGE_MIN;
}

export function menuRoom({ innerWidth, sideW, termW = 0, shown }) {
  if (!shown || sideTier(innerWidth) !== 'push') return Infinity;
  return (Number(innerWidth) || 0) - (Number(sideW) || 0) - (Number(termW) || 0) - PAGE_MIN;
}

export function createAskSide({ doc, win, storage, aside, button, getTermW = () => 0, onShow = () => {}, onHide = () => {}, onLayout = () => {} }) {
  const read = (k) => { try { return storage ? storage.getItem(k) : null; } catch { return null; } };
  const write = (k, v) => { try { if (storage) storage.setItem(k, v); } catch {} };
  const st = { available: false, shown: false, width: clampWidth(read(WIDTH_KEY)), timer: null, drag: null, dead: false, parked: false };
  const body = doc.body;
  const reduced = () => {
    try { return !!(win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return false; }
  };
  const wanted = () => read(OPEN_KEY) === '1';

  const grip = doc.createElement('div');
  grip.className = 'ask-side-grip';
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-orientation', 'vertical');
  grip.setAttribute('aria-label', 'Resize the chat');
  grip.setAttribute('aria-valuemin', String(SIDE_MIN));
  grip.setAttribute('aria-valuemax', String(SIDE_MAX));
  grip.setAttribute('aria-valuenow', String(st.width));
  grip.tabIndex = 0;
  aside.prepend(grip);

  function setWidth(px, { store = false } = {}) {
    st.width = clampWidth(px);
    body.style.setProperty('--ask-side-w', `${st.width}px`);
    grip.setAttribute('aria-valuenow', String(st.width));
    if (store) write(WIDTH_KEY, String(st.width));
    onLayout();
  }
  function clearMotion() {
    if (st.timer) { win.clearTimeout(st.timer); st.timer = null; }
    aside.classList.remove('is-entering', 'is-leaving');
  }
  function reveal({ focus = false, button: viaButton = false } = {}) {
    if (st.shown || st.dead) return;
    clearMotion();
    st.shown = true;
    aside.hidden = false;
    body.classList.add('ask-side-open');
    body.style.setProperty('--ask-side-w', `${st.width}px`);
    button.setAttribute('aria-expanded', 'true');
    if (!reduced()) {
      aside.classList.add('is-entering');
      st.timer = win.setTimeout(() => { st.timer = null; aside.classList.remove('is-entering'); }, SIDE_MS);
    }
    onShow({ focus: !!focus, button: !!viaButton });
    onLayout();
  }
  function conceal({ animate = true } = {}) {
    if (!st.shown) {
      if (!animate && aside.classList.contains('is-leaving')) { clearMotion(); aside.hidden = true; body.classList.remove('ask-side-open'); }
      return;
    }
    clearMotion();
    st.shown = false;
    button.setAttribute('aria-expanded', 'false');
    const done = () => {
      st.timer = null;
      aside.classList.remove('is-leaving');
      aside.hidden = true;
      body.classList.remove('ask-side-open');
    };
    onHide();
    onLayout();
    if (animate && !reduced()) {
      aside.classList.add('is-leaving');
      st.timer = win.setTimeout(done, SIDE_MS);
    } else done();
  }
  function show({ focus = false, button: viaButton = false } = {}) {
    write(OPEN_KEY, '1');
    if (st.available) reveal({ focus, button: viaButton });
  }
  function hide() {
    write(OPEN_KEY, '0');
    const hadFocus = aside.contains(doc.activeElement);
    conceal();
    if (hadFocus) { try { button.focus(); } catch {} }
  }
  function toggle() {
    if (st.shown) hide();
    else show({ focus: true, button: true });
  }
  function uncover() {
    if (!st.shown || sideTier(win.innerWidth) === 'push') return;
    st.parked = true;
    const f = doc.activeElement;
    const hadFocus = !f || f === doc.body || aside.contains(f);
    conceal();
    if (hadFocus) { try { button.focus(); } catch {} }
  }
  function setAvailable(on) {
    st.available = !!on;
    if (!st.available) { st.parked = false; conceal({ animate: false }); }
    else if (wanted() && !st.parked) reveal({ focus: false });
  }

  const onButton = () => toggle();
  const onResize = () => onLayout();
  const onMove = (e) => {
    if (!st.drag) return;
    if (!e.buttons) { onUp(); return; }
    const right = aside.getBoundingClientRect().right;
    setWidth(right - e.clientX);
  };
  const onUp = () => {
    if (!st.drag) return;
    st.drag = null;
    aside.classList.remove('is-resizing');
    doc.removeEventListener('pointermove', onMove);
    doc.removeEventListener('pointerup', onUp);
    doc.removeEventListener('pointercancel', onUp);
    write(WIDTH_KEY, String(st.width));
  };
  const onDown = (e) => {
    if (e.button !== 0 || st.drag) return;
    e.preventDefault();
    st.drag = { id: e.pointerId };
    try { grip.setPointerCapture?.(e.pointerId); } catch {}
    aside.classList.add('is-resizing');
    doc.addEventListener('pointermove', onMove);
    doc.addEventListener('pointerup', onUp);
    doc.addEventListener('pointercancel', onUp);
  };
  const onKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    setWidth(st.width + (e.key === 'ArrowLeft' ? STEP : -STEP), { store: true });
  };
  button.addEventListener('click', onButton);
  grip.addEventListener('pointerdown', onDown);
  grip.addEventListener('keydown', onKey);
  win.addEventListener('resize', onResize);

  return {
    show,
    hide,
    toggle,
    uncover,
    setAvailable,
    available: () => st.available,
    shown: () => st.shown,
    wanted,
    width: () => st.width,
    forcesRail: () => railForced({ innerWidth: win.innerWidth || 0, sideW: st.width, termW: getTermW(), shown: st.shown }),
    menuRoom: () => menuRoom({ innerWidth: win.innerWidth || 0, sideW: st.width, termW: getTermW(), shown: st.shown }),
    relayout: () => onLayout(),
    destroy() {
      st.dead = true;
      clearMotion();
      onUp();
      button.removeEventListener('click', onButton);
      grip.removeEventListener('pointerdown', onDown);
      grip.removeEventListener('keydown', onKey);
      win.removeEventListener('resize', onResize);
      grip.remove();
    },
  };
}
