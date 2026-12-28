const NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
  'Enter', ' ', 'Escape', 'F6']);
const FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

export function keyInputMode(e) {
  if (!e || e.metaKey || e.ctrlKey || e.altKey || !NAV_KEYS.has(e.key)) return null;
  const t = e.target;
  const inField = !!(t && typeof t.closest === 'function' && t.closest(FIELD));
  if (inField && e.key !== 'Tab' && e.key !== 'Escape') return null;
  return 'keyboard';
}

export function installInputMode(doc) {
  const root = doc.documentElement;
  root.dataset.input = 'pointer';
  doc.addEventListener('keydown', (e) => { const m = keyInputMode(e); if (m) root.dataset.input = m; }, true);
  doc.addEventListener('pointerdown', () => { root.dataset.input = 'pointer'; }, true);
}
