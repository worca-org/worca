const locks = new Map();
const PICKERS = '#engineSelect, .ask-card-engine, .inherit-field[data-setting="run.engine"] select, .inherit-field[data-setting="askEngine"] select, #wiz-scan-engine, #sm-scan-engine, #wsScanEngine';
const SUFFIX = ': off while the credential broker is on';

export function setEngineLocks(list) {
  locks.clear();
  for (const e of Array.isArray(list) ? list : []) if (e && e.broker && typeof e.name === 'string') locks.set(e.name, e.reason || '');
}

export function engineLock(engine) { return locks.has(engine) ? locks.get(engine) : null; }

export function lockEngineOptions(select) {
  if (!select || !select.options) return false;
  for (const o of select.options) {
    const why = engineLock(o.value);
    if (why === null) continue;
    o.disabled = true;
    o.title = why;
    if (!o.textContent.endsWith(SUFFIX)) o.textContent += SUFFIX;
  }
  return engineLock(select.value) !== null;
}

export function applyEngineLocks(root = globalThis.document) {
  if (!root || !root.querySelectorAll) return;
  for (const s of root.querySelectorAll(PICKERS)) lockEngineOptions(s);
}
