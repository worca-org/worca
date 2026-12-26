import { toggleMenu, closeMenus } from './menu.mjs';

const GAP = 8;
const INSET = 24;
const TONES = ['is-incomplete', 'is-warning'];

export function createTopFit({ doc, els }) {
  const { stage, tl, tr, status, more, badge, chip } = els || {};
  if (!stage || !tl || !tr || !status || !more || !chip) return { fit() {}, destroy() {} };
  const win = doc.defaultView;
  const folded = () => status.dataset.compact === 'true';
  const menuOpen = () => more.getAttribute('aria-expanded') === 'true';
  const stacked = () => typeof win.matchMedia === 'function' && win.matchMedia('(max-width:760px)').matches;
  const words = (el) => (el && !el.hidden ? el.textContent.trim() : '');

  function sync() {
    more.hidden = !(folded() && !chip.hidden);
    for (const t of TONES) more.classList.toggle(t, chip.classList.contains(t));
    const problem = words(chip);
    more.setAttribute('aria-label', problem ? `${problem}. Show details` : 'Show details');
    more.title = problem;
    if (more.hidden && menuOpen()) closeMenus();
  }

  function fit() {
    const room = stage.clientWidth - INSET;
    if (!(room > 0)) return;
    stage.style.setProperty('--wfv-tr-w', '0px');
    status.dataset.compact = 'false';
    more.hidden = true;
    const need = stacked() ? tr.offsetWidth : tl.offsetWidth + GAP + tr.offsetWidth;
    status.dataset.compact = need > room ? 'true' : 'false';
    sync();
    stage.style.setProperty('--wfv-tr-w', `${tr.offsetWidth}px`);
  }

  function openMenu() {
    const holds = words(badge);
    toggleMenu({ doc, anchor: more, align: 'end', label: 'Status', items: [
      ...(holds ? [{ header: holds }] : []),
      { label: words(chip), title: 'Show the first one', onSelect: () => chip.click() },
    ] });
  }

  more.addEventListener('click', openMenu);
  win.addEventListener('resize', fit);
  const ro = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => fit()) : null;
  if (ro) for (const el of [stage, tl, tr]) ro.observe(el);
  const mo = typeof win.MutationObserver === 'function' ? new win.MutationObserver(() => fit()) : null;
  if (mo) for (const el of [chip, badge]) if (el) mo.observe(el, { attributes: true, attributeFilter: ['hidden', 'class'], childList: true, characterData: true, subtree: true });

  return {
    fit,
    destroy() {
      more.removeEventListener('click', openMenu);
      win.removeEventListener('resize', fit);
      if (ro) ro.disconnect();
      if (mo) mo.disconnect();
      if (menuOpen()) closeMenus();
      status.dataset.compact = 'false';
      more.hidden = true;
      stage.style.removeProperty('--wfv-tr-w');
    },
  };
}
