let saved = '';
let source = null;
let profile = '';
const listeners = new Set();

const firstWord = (text) => text.split(/\s+/u)[0] || '';

export const nameApplies = () => source !== null;
export const savedName = () => saved;
export const profileName = () => profile;
export const shownName = () => (nameApplies() ? saved || profile : '');
export const greetingName = () => (nameApplies() ? saved || firstWord(profile) : '');

function change(mutate) {
  const before = [shownName(), greetingName(), nameApplies()];
  mutate();
  const after = [shownName(), greetingName(), nameApplies()];
  if (before.some((v, i) => v !== after[i])) for (const fn of [...listeners]) fn();
}

export function setSavedName(value) {
  change(() => { saved = typeof value === 'string' ? value : ''; });
}

export function setNameSource(next) {
  change(() => { source = typeof next === 'string' ? next : null; });
}

export function setProfileName(value) {
  change(() => { profile = typeof value === 'string' ? value.trim() : ''; });
}

export function onShownName(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
