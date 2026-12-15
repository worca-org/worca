// Harnesses this instance will not run as asked, by kind (GET /api/engine-locks rows `{ engine, reason, kind }`, or GET
// /api/engines rows `{ name, broker: true, reason }`):
//   'broker'  the credential broker is on and only Claude Code spends through it: every engine picker disables it.
//   'off'     switched off in Models › Jobs: a settings picker marks it and keeps it clickable (that is how it is turned on
//             again); New run's harness select (#engineSelect) disables it, since a run cannot start there. The server
//             refuses a start on it with a reason either way.

const locks = new Map();   // engine -> { reason, kind }
const marked = new WeakSet();   // the options this file has disabled or titled, so a lifted lock can be undone
const PICKERS = '#engineSelect, .ask-card-engine, .inherit-field[data-setting="run.engine"] select, .inherit-field[data-setting="askEngine"] select, #wiz-scan-engine, #sm-scan-engine, #wsScanEngine';
const SUFFIX_BROKER = ': off while the credential broker is on';
const SUFFIX_OFF = ' · Off: turn on in Models';

/** Take the lock rows; a missing list keeps no locks (offer every engine, the server still decides). A row with a `kind`
 *  other than 'off' or 'broker', or none and no `broker` flag (an ordinary readiness row), is no lock. A broker lock wins
 *  over an off one for the same engine. `keepOff`: keep the Off rows already known (the list is readiness rows, which carry none). */
export function setEngineLocks(list, { keepOff = false } = {}) {
  // A readiness list (GET /api/engines) knows the broker's locks but not the Off ones: `keepOff` keeps the Off rows the last
  // GET /api/engine-locks gave, so a Models visit does not wipe them.
  const off = keepOff ? [...locks].filter(([, l]) => l.kind === 'off') : [];
  locks.clear();
  for (const e of Array.isArray(list) ? list : []) {
    const name = e && (typeof e.engine === 'string' ? e.engine : e.name);
    if (typeof name !== 'string' || !name) continue;
    const kind = e.kind === 'off' || e.kind === 'broker' ? e.kind : e.broker ? 'broker' : null;
    if (!kind || (kind === 'off' && locks.get(name)?.kind === 'broker')) continue;
    locks.set(name, { reason: e.reason || '', kind });
  }
  for (const [name, l] of off) if (!locks.has(name)) locks.set(name, l);
}

/** Why the broker bars `engine`, else null. Only this disables a picker or tile. */
export function engineLock(engine) { return locks.get(engine)?.kind === 'broker' ? locks.get(engine).reason : null; }

/** Why `engine` is off (switched off in Models), else null. */
export function engineOff(engine) { return locks.get(engine)?.kind === 'off' ? locks.get(engine).reason : null; }

/** Every lock as { name, reason, kind }: what the harness tiles and the step model picker take. */
export function engineLockRows() { return [...locks].map(([name, l]) => ({ name, reason: l.reason, kind: l.kind })); }

/** Mark a picker's locked options: a broker lock disables the option (title says why), an off one only carries the title
 *  and the suffix, and is disabled too with `disableOff` (a picker that starts something, not one that sets a default).
 *  Returns whether the selected option is now a broker-locked one, so the caller can move off it. */
export function lockEngineOptions(select, { disableOff = false } = {}) {
  if (!select || !select.options) return false;
  for (const o of select.options) {
    const lock = locks.get(o.value);
    // A suffix of an earlier call (the locks change when they are re-read) is taken off first.
    for (const old of [SUFFIX_BROKER, SUFFIX_OFF]) if (o.textContent.endsWith(old)) o.textContent = o.textContent.slice(0, -old.length);
    if (!lock) {
      if (marked.delete(o)) { o.disabled = false; o.title = ''; }
      continue;
    }
    marked.add(o);
    o.disabled = lock.kind === 'broker' || (disableOff && lock.kind === 'off');
    o.title = lock.reason;
    o.textContent += lock.kind === 'broker' ? SUFFIX_BROKER : SUFFIX_OFF;
  }
  return engineLock(select.value) !== null;
}

/** Lock every engine picker under `root`. */
export function applyEngineLocks(root = globalThis.document) {
  if (!root || !root.querySelectorAll) return;
  for (const s of root.querySelectorAll(PICKERS)) lockEngineOptions(s, { disableOff: s.id === 'engineSelect' });
}
