import { ENGINE_NAMES, engineChoiceLabel, engineLabel, pinsSubagentModel } from '../../src/shared/engine-switch.mjs';
import { runsOn } from '../../src/shared/connections.mjs';

const knownEngine = (e) => typeof e === 'string' && ENGINE_NAMES.includes(e);

export function scanEngineOptions() {
  return ENGINE_NAMES.map((e) => ({ value: e, label: engineChoiceLabel(e) }));
}

export function scanEngineShown({ pick = null, settingsPick = null, runEngine = null } = {}) {
  for (const e of [pick && pick.engine, settingsPick && settingsPick.engine, runEngine]) if (knownEngine(e)) return e;
  return 'claude';
}

export function scanModelsOn(catalog, engine, keep = null) {
  return (Array.isArray(catalog) ? catalog : []).filter((m) => m && runsOn(m, engine) && m.custom !== 'project'
    && (!m.hidden || m.id === keep) && (!m.needsSignIn || m.id === keep));
}

export function scanStartModel(engine, data, list) {
  const rows = Array.isArray(list) ? list : [];
  const listed = (id) => typeof id === 'string' && rows.some((m) => m.id === id);
  for (const id of [data?.modelRoles?.[engine]?.everyday?.model, data?.roleDefaults?.[engine]?.everyday?.model]) if (listed(id)) return id;
  return rows[0]?.id ?? null;
}

export function scanListEmpty(catalog, list) {
  return Array.isArray(catalog) && catalog.length > 0 && list.length === 0;
}

export function scanRefusalEngine(data, known = null) {
  const m = /^engine ([a-z][a-z0-9-]*):/.exec(String((data && data.error) || ''));
  if (m && knownEngine(m[1])) return m[1];
  return knownEngine(known) ? known : null;
}

export function scanPickToSend({ read, engineTouched = false, storedPick = null }) {
  const engine = knownEngine(read.engine) ? read.engine : 'claude';
  const agents = pinsSubagentModel(engine);
  const out = {
    scanModel: read.scanModel, scanEffort: read.scanEffort || null,
    agentModel: agents ? read.agentModel : null, agentEffort: agents ? read.agentEffort : null,
  };
  const storedEngine = !!storedPick && typeof storedPick.engine === 'string' && !!storedPick.engine;
  if (engineTouched || storedEngine || engine !== 'claude') out.engine = engine;
  return out;
}

export function scanLabels(engine) {
  const name = engineLabel(engine);
  return { title: `Not scanned on ${name}`, confirmLabel: `Scan on ${name}` };
}

export function scanNoteText({ engine, listEmpty, untouched, hasPickForEngine }) {
  const name = engineLabel(engine);
  if (listEmpty) return `No model in your catalog runs on ${name}; add one on the Models page.`;
  if (pinsSubagentModel(engine)) return '';
  const order = untouched && !hasPickForEngine
    ? ` Until you change a field, the scan uses ${name}'s Workspace scan setting, else your Everyday tasks role, else ${name}'s default.`
    : '';
  return `Project agents run on the scan model on ${name}.${order}`;
}
