export const FLIP_MS = 460;
export const FLIP_EASE = 'cubic-bezier(.22,1,.36,1)';
export const ARM_TTL_MS = 2000;
export const PART_DELAYS = Object.freeze([30, 150, 210, 260]);

export function prefersReducedMotion(win) {
  try {
    return !!(win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch { return false; }
}

export function createHeroFlip({ doc, win = doc.defaultView || globalThis, page, parts = () => [], now = () => Date.now() }) {
  let armed = null;
  let last = page ? (page.dataset.view || '') : '';
  let dead = false;
  const box = () => (page ? (page.querySelector('.ask-composer-box') || page.querySelector('.ask-composer')) : null);
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };

  function arm() {
    if (dead || !page || page.dataset.host === 'dock' || prefersReducedMotion(win)) { armed = null; return false; }
    const el = box();
    if (!el) return false;
    armed = { from: page.dataset.view || '', rect: rectOf(el), at: now() };
    return true;
  }

  function play(from, to) {
    const el = box();
    if (!el || typeof el.animate !== 'function') return;
    const r = rectOf(el);
    if (!(r.width > 0) || !(from.width > 0)) return;
    el.animate([
      { transform: `translate(${Math.round(from.left - r.left)}px, ${Math.round(from.top - r.top)}px)`, width: `${from.width}px`, height: `${from.height}px` },
      { transform: 'translate(0px, 0px)', width: `${r.width}px`, height: `${r.height}px` },
    ], { duration: FLIP_MS, easing: FLIP_EASE });
    if (to === 'thread') {
      const tr = page.querySelector('.ask-transcript');
      if (tr && typeof tr.animate === 'function') tr.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: 90, easing: 'ease-out', fill: 'backwards' });
      return;
    }
    const list = [...(parts() || [])].filter(Boolean);
    list.forEach((p, i) => {
      if (typeof p.animate !== 'function') return;
      p.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'translateY(0px)' }],
        { duration: 320, delay: PART_DELAYS[Math.min(i, PART_DELAYS.length - 1)], easing: FLIP_EASE, fill: 'backwards' });
    });
  }

  const onClick = (e) => {
    const t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    if (t.closest('[data-ask-new-btn]') && page.dataset.view === 'thread') { arm(); return; }
    armed = null;
  };
  if (page) page.addEventListener('click', onClick, true);
  const mo = page && typeof win.MutationObserver === 'function' ? new win.MutationObserver(() => {
    const view = page.dataset.view || '';
    if (view === last) return;
    const prev = last;
    last = view;
    const a = armed;
    armed = null;
    if (dead || !a || a.from !== prev || now() - a.at > ARM_TTL_MS || prefersReducedMotion(win)) return;
    play(a.rect, view);
  }) : null;
  if (mo) mo.observe(page, { attributes: true, attributeFilter: ['data-view'] });

  return {
    arm,
    disarm() { armed = null; },
    armed: () => armed,
    destroy() {
      dead = true;
      armed = null;
      if (mo) mo.disconnect();
      if (page) page.removeEventListener('click', onClick, true);
    },
  };
}
