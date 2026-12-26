export function createSearchUnlock({ levelOk, flagOk, openMode, closeMode, go, labsHash }) {
  let pending = null;

  const unmet = () => pending.locks.find((l) => (l.type === 'mode' ? !levelOk(l.min) : !flagOk(l.key)));
  const where = (lock) => (lock.type === 'mode' ? 'mode' : `flag:${lock.key}`);

  function step() {
    const lock = unmet();
    const was = pending.placed;
    if (lock && where(lock) === was) return;
    pending.placed = '';
    if (was === 'mode') closeMode();
    if (!lock) { const href = pending.href; pending = null; go(href); return; }
    pending.placed = where(lock);
    if (lock.type === 'mode') openMode();
    else go(labsHash(lock.key));
  }

  return Object.freeze({
    arm(row) { pending = { href: row.href, locks: row.locks || [], placed: '' }; step(); },
    changed() { if (pending) step(); },
    modeClosed() { if (pending && pending.placed === 'mode') pending = null; },
    routed(view, param = '') {
      if (pending && pending.placed.startsWith('flag:') && !(view === 'settings' && /^experimental(\/|$)/.test(param))) pending = null;
    },
    isArmed: () => pending !== null,
  });
}
