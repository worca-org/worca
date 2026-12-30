let saved = '';
let source = null;
const listeners = new Set();

export const nameApplies = () => source === 'local' || source === 'operator';
export const savedName = () => saved;
export const shownName = () => (nameApplies() ? saved : '');

function change(mutate) {
  const before = shownName();
  const appliedBefore = nameApplies();
  mutate();
  if (before !== shownName() || appliedBefore !== nameApplies()) for (const fn of [...listeners]) fn(shownName());
}

export function setSavedName(value) {
  change(() => { saved = typeof value === 'string' ? value : ''; });
}

export function setNameSource(next) {
  change(() => { source = typeof next === 'string' ? next : null; });
}

export function onShownName(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
