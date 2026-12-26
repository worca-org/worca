import { GIT_MISSING } from '../../src/shared/git-missing.mjs';

export const GIT_MISSING_TEXT = GIT_MISSING.message;

const docOf = (doc) => doc || globalThis.document;
const listeners = new Set();

export function gitOn(doc) { return docOf(doc)?.documentElement?.dataset.git !== 'off'; }

export function onGitChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; }

export function applyGit(state, doc) {
  const d = docOf(doc);
  const before = gitOn(d);
  const available = state && state.available;
  if (typeof available !== 'boolean') return before;
  d.documentElement.dataset.git = available ? 'on' : 'off';
  if (available !== before) {
    for (const fn of [...listeners]) { try { fn(available); } catch (e) { console.warn('[worca] git listener failed', e); } }
    const Ev = (d.defaultView && d.defaultView.CustomEvent) || globalThis.CustomEvent;
    d.dispatchEvent(new Ev('worca:git', { detail: { available } }));
  }
  return available;
}

export async function refreshGit({ fetchImpl = globalThis.fetch, doc } = {}) {
  try {
    const res = await fetchImpl('/api/git');
    if (!res || !res.ok) return gitOn(doc);
    return applyGit(await res.json(), doc);
  } catch {
    return gitOn(doc);
  }
}
