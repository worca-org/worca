const SLIDE_END_MS = 600;

function setAway(node, away) {
  if (!node) return;
  node.toggleAttribute('inert', away);
  if (away) node.setAttribute('aria-hidden', 'true');
  else node.removeAttribute('aria-hidden');
}

export function createSlideDetail({ shell, host, slider, list, backSel, isOpen, hold, slides = () => true, keepFocus = () => {}, syncPane = null, beforeEmpty = null }) {
  function open(screen, { instant = false } = {}) {
    if (instant) hold();
    shell().classList.add('detail-open');
    host().setAttribute('aria-hidden', 'false');
    host().removeAttribute('inert');
    if (syncPane) syncPane();
    else setAway(list(), true);
    if (slides()) screen.querySelector(backSel).focus({ preventScroll: true });
    else keepFocus(screen);
  }

  function close({ instant = false, focusBack = null, onClosed = null } = {}) {
    const page = host();
    const still = instant || !slides();
    page.setAttribute('aria-hidden', 'true');
    setAway(list(), false);
    if (!still && focusBack) focusBack();
    page.setAttribute('inert', '');
    if (still) hold();
    shell().classList.remove('detail-open');
    if (syncPane) syncPane();

    const finish = () => {
      if (onClosed) onClosed();
      if (isOpen()) return;
      if (beforeEmpty) beforeEmpty(page);
      page.innerHTML = '';
    };
    const track = slider();
    if (still || !track) { finish(); return; }
    const onEnd = (e) => { if (e.target === track && e.propertyName === 'transform') end(); };
    const timer = setTimeout(() => end(), SLIDE_END_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    const end = () => { track.removeEventListener('transitionend', onEnd); clearTimeout(timer); finish(); };
    track.addEventListener('transitionend', onEnd);
  }

  return { open, close };
}
