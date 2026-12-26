const ATTACH_TRIES = 120;
const REACQUIRE_FRAMES = 60;
const GLIDE_MS = 2500;
const BRING_EVERY = 1200;

const frame = (win) => (typeof win.requestAnimationFrame === 'function'
  ? (fn) => win.requestAnimationFrame(fn)
  : (fn) => win.setTimeout(fn, 16));
const cancel = (win) => (typeof win.cancelAnimationFrame === 'function'
  ? (h) => win.cancelAnimationFrame(h)
  : (h) => win.clearTimeout(h));

function visible(el) {
  if (!el || el.hidden) return false;
  const b = el.getBoundingClientRect();
  return b.width > 0 || b.height > 0;
}
function stillMatches(el, sel) {
  try { return el.matches(sel); } catch { return true; }
}

export function createGuideSpot({
  target, text, mode = 'spotlight', lift = [], tries = ATTACH_TRIES,
  onDismiss, onTargetClick, onNext = null, nextLabel = 'Next', doc = globalThis.document, win = globalThis.window,
}) {
  const targets = Array.isArray(target) ? target : [target];
  const texts = Array.isArray(text) ? text : [text];
  const raf = frame(win);
  const caf = cancel(win);
  let alive = true;
  let handle = 0;
  let cleanup = () => {};

  const layer = doc.createElement('div');
  layer.className = `guide-layer ${mode}`;
  layer.dataset.target = targets.join(', ');
  let scrim = null;
  if (mode === 'spotlight') {
    scrim = doc.createElement('div');
    scrim.className = 'guide-scrim';
    scrim.addEventListener('click', () => nudge());
    layer.appendChild(scrim);
  }
  const ring = doc.createElement('div');
  ring.className = 'guide-ring';
  ring.hidden = true;
  const balloon = doc.createElement('div');
  balloon.className = 'guide-balloon';
  balloon.setAttribute('role', 'status');
  balloon.hidden = true;
  const line = doc.createElement('span');
  line.className = 'guide-text';
  line.textContent = texts[0] || '';
  const skip = doc.createElement('button');
  skip.type = 'button';
  skip.className = 'guide-skip';
  skip.textContent = 'Skip';
  skip.addEventListener('click', () => dismiss());
  const actions = doc.createElement('div');
  actions.className = 'guide-actions';
  if (typeof onNext === 'function') {
    const next = doc.createElement('button');
    next.type = 'button';
    next.className = 'btn btn-sm btn-primary guide-next';
    next.textContent = nextLabel || 'Next';
    next.addEventListener('click', () => { if (alive) onNext(); });
    actions.appendChild(next);
  }
  actions.appendChild(skip);
  balloon.append(line, actions);
  layer.append(ring, balloon);
  doc.body.appendChild(layer);

  const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); dismiss(); } };
  doc.addEventListener('keydown', onKey);
  let userScrolled = false;
  let lastBring = 0;
  const onUserScroll = (e) => {
    if (e.type === 'keydown' && !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(e.key)) return;
    if (e.type === 'scroll' && Date.now() - lastBring < GLIDE_MS) return;
    userScrolled = true;
  };
  for (const t of ['wheel', 'touchmove', 'keydown', 'scroll']) doc.addEventListener(t, onUserScroll, { passive: true, capture: true });

  function destroy() {
    if (!alive) return;
    alive = false;
    caf(handle);
    cleanup();
    doc.removeEventListener('keydown', onKey);
    for (const t of ['wheel', 'touchmove', 'keydown', 'scroll']) doc.removeEventListener(t, onUserScroll, { capture: true });
    layer.remove();
  }
  function dismiss() {
    if (!alive) return;
    destroy();
    if (onDismiss) onDismiss();
  }
  function nudge() {
    if (!alive) return;
    for (const el of [ring, balloon]) {
      el.classList.remove('nudge');
      void el.offsetWidth;
      el.classList.add('nudge');
    }
  }
  const onNudgeEnd = (e) => { e.currentTarget.classList.remove('nudge'); };
  ring.addEventListener('animationend', onNudgeEnd);
  balloon.addEventListener('animationend', onNudgeEnd);

  function place(rect) {
    const vw = win.innerWidth || doc.documentElement.clientWidth || 0;
    const vh = win.innerHeight || doc.documentElement.clientHeight || 0;
    const pad = 6;
    ring.style.left = `${rect.left - pad}px`;
    ring.style.top = `${rect.top - pad}px`;
    ring.style.width = `${rect.width + pad * 2}px`;
    ring.style.height = `${rect.height + pad * 2}px`;
    ring.hidden = false;
    balloon.hidden = false;
    const box = balloon.getBoundingClientRect();
    const centre = rect.left + rect.width / 2;
    const left = Math.max(8, Math.min(centre - box.width / 2, Math.max(8, vw - box.width - 8)));
    const gap = 14;
    // Why: With the balloon off screen, Next and Skip are gone and the scrim swallows all other clicks.
    const fitsBelow = vh > 0 && rect.bottom + gap >= 8 && rect.bottom + gap + box.height <= vh - 8;
    const fitsAbove = rect.top - gap - box.height >= 8 && rect.top - gap <= vh - 8;
    // Why: A control taller than the window would put the balloon, with Skip and Next, off screen.
    const pinned = vh > 0 && !fitsBelow && !fitsAbove;
    const above = !pinned && !fitsBelow && fitsAbove;
    balloon.classList.toggle('above', above);
    balloon.classList.toggle('pinned', pinned);
    balloon.style.left = `${left}px`;
    if (pinned) {
      const top = Math.max(16, Math.min(rect.top + gap, vh - box.height - 16));
      balloon.style.top = `${top}px`;
    } else {
      balloon.style.top = above ? `${rect.top - box.height - gap}px` : `${rect.bottom + gap}px`;
    }
    balloon.style.setProperty('--arrow-x', `${Math.max(16, Math.min(centre - left, box.width - 16))}px`);
  }

  let attempts = 0;
  function attach() {
    if (!alive) return;
    let el = null; let which = 0;
    for (let i = 0; i < targets.length && !el; i++) {
      const cand = doc.querySelector(targets[i]);
      if (visible(cand)) { el = cand; which = i; }
    }
    if (!el) {
      if (++attempts < tries) { handle = raf(attach); return; }
      dismiss();
      return;
    }
    el.classList.add('guide-target');
    try {
      const pos = win.getComputedStyle(el).position;
      if (!pos || pos === 'static') el.classList.add('guide-target-static');
    } catch { el.classList.add('guide-target-static'); }
    line.textContent = texts[which] ?? texts[0] ?? '';
    layer.dataset.target = targets[which];
    const lifted = [];
    for (const sel of lift) {
      const a = el.closest(sel);
      if (!a) continue;
      a.classList.add('guide-lift');
      try { if (win.getComputedStyle(a).position === 'static') a.classList.add('guide-lift-static'); } catch {}
      lifted.push(a);
    }
    let bring = () => {};
    if (typeof el.scrollIntoView === 'function') {
      let reduced = false;
      try { reduced = !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch {}
      let block = 'center';
      try { const vh = win.innerHeight || 0; if (vh && el.getBoundingClientRect().height > vh * 0.6) block = 'start'; } catch {}
      bring = () => { lastBring = Date.now(); try { el.scrollIntoView({ block, inline: 'nearest', behavior: reduced ? 'auto' : 'smooth' }); } catch {} };
      userScrolled = false;
      bring();
    }
    const onClick = () => {
      if (!alive) return;
      if (onTargetClick) onTargetClick();
    };
    el.addEventListener('click', onClick);
    let last = '';
    const track = () => {
      if (!alive) return;
      if (!doc.contains(el) || !visible(el) || !stillMatches(el, targets[which])) {
        cleanup();
        cleanup = () => {};
        attempts = Math.max(0, tries - REACQUIRE_FRAMES);
        handle = raf(attach);
        return;
      }
      const b = el.getBoundingClientRect();
      const vh = win.innerHeight || 0;
      if (!userScrolled && vh && (b.bottom < 0 || b.top > vh) && Date.now() - lastBring > BRING_EVERY) bring();
      const key = `${b.top}|${b.left}|${b.width}|${b.height}`;
      if (key !== last) { last = key; place(b); }
      handle = raf(track);
    };
    cleanup = () => {
      el.classList.remove('guide-target', 'guide-target-static');
      for (const a of lifted) a.classList.remove('guide-lift', 'guide-lift-static');
      el.removeEventListener('click', onClick);
    };
    track();
  }
  attach();

  return { destroy, layer };
}
