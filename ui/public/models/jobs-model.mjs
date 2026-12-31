import { HELPER_JOBS, DESIGN_JOBS, coversOf } from '../../../src/shared/model-jobs.mjs';
import { MODEL_ROLES, ROLE_LABELS, ROLE_SUBS, roleOfSettingId, jobSlot, isCliDecides, CLI_DECIDES, decidesLabel, toolDecidesText } from '../../../src/shared/model-roles.mjs';
import { DESIGN_ENGINE_NAMES } from '../../../src/shared/design-names.mjs';
import { engineLabel, SIGN_IN_ENGINE_NAMES } from '../../../src/shared/engine-switch.mjs';
import { rolesPatchToSettingsBody, enginePatchToSettingsBody, helpersNote } from '../engine-settings-view.mjs';
import { pickLabel, modelName } from './model-picker.mjs';

const str = (v) => (typeof v === 'string' && v ? v : '');
const plain = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : {});
const own = (o, key) => (Object.hasOwn(plain(o), key) ? o[key] : undefined);
const ROLE_ID_RE = /^models\.[^.]+\.roles\./;
const UTILITY_SLOT = 'utilityModels.';
const DEFAULT_MODEL = 'The default model';
const WORCA_DEFAULT = "Worca's default";

function norm(v) {
  if (typeof v === 'string') return v ? { model: v } : null;
  if (!v || typeof v !== 'object') return null;
  if (isCliDecides(v)) return { ...CLI_DECIDES };
  const model = str(v.model);
  const effort = str(v.effort);
  return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : null;
}
const same = (a, b) => isCliDecides(a) === isCliDecides(b) && (a?.model || '') === (b?.model || '') && (a?.effort || '') === (b?.effort || '');
const toolName = (engine) => (engine === 'codex' ? 'Codex' : engineLabel(engine));

export function jobsSaved(settings) {
  const s = plain(settings);
  const out = {};
  const put = (id, raw) => { const v = norm(raw); if (v) out[id] = v; };
  for (const [e, roles] of Object.entries(plain(s.modelRoles))) for (const r of MODEL_ROLES) put(`models.${e}.roles.${r}`, own(roles, r));
  for (const [e, steps] of Object.entries(plain(s.stepModels))) for (const [k, v] of Object.entries(plain(steps))) put(`models.${e}.steps.${k}`, v);
  for (const [e, jobs] of Object.entries(HELPER_JOBS)) {
    for (const job of jobs) {
      const slot = jobSlot(e, job.key);
      put(job.settingId, slot.startsWith(UTILITY_SLOT) ? own(own(s.utilityModels, e), slot.slice(UTILITY_SLOT.length)) : own(s, slot));
    }
  }
  for (const [e, design] of Object.entries(plain(s.designModels))) for (const d of DESIGN_JOBS) put(`models.${e}.design.${d.key}`, own(design, d.key));
  return out;
}

export function jobValue(id, draft, saved) {
  return norm(Object.hasOwn(plain(draft), id) ? draft[id] : own(saved, id));
}

export function jobsDirty(draft, saved) {
  return Object.keys(plain(draft)).filter((id) => !same(norm(draft[id]), norm(own(saved, id)))).sort();
}

export function jobsSaveBody(draft, saved) {
  const roles = {};
  const others = {};
  for (const id of jobsDirty(draft, saved)) (ROLE_ID_RE.test(id) ? roles : others)[id] = norm(draft[id]);
  return { ...rolesPatchToSettingsBody(roles), ...enginePatchToSettingsBody(others) };
}

const labelOf = (id, catalog) => {
  const m = (Array.isArray(catalog) ? catalog : []).find((x) => x && x.id === id);
  return (m && modelName(m)) || id;
};
const pairText = (p, catalog) => ({ text: `${labelOf(p.model, catalog)} (default)`, effort: str(p.effort) ? `${p.effort} (default)` : '' });

export function jobDefaultText(id, { engine, settings, catalog } = {}) {
  const m = /^models\.([^.]+)\.(.+)$/.exec(typeof id === 'string' ? id : '');
  const e = (m ? m[1] : '') || str(engine) || 'claude';
  const rest = m ? m[2] : '';
  const words = (text) => ({ text, effort: '' });
  const ownDefault = `${engineLabel(e)}'s default model`;
  if (rest.startsWith('steps.')) return words(SIGN_IN_ENGINE_NAMES.includes(e) ? ownDefault : "The workflow's model");
  if (rest.startsWith('design.')) {
    if (e === 'codex') return words("Codex's default model");
    return words(e === 'copilot' || SIGN_IN_ENGINE_NAMES.includes(e) ? ownDefault : DEFAULT_MODEL);
  }
  if (e === 'codex') return words(`${engineLabel('codex')}'s default model`);
  if (e !== 'claude') return words(DEFAULT_MODEL);
  const s = plain(settings);
  const job = rest.startsWith('utility.') ? rest.slice('utility.'.length) : rest;
  if (job === 'secondOpinion') {
    const p = own(own(own(s.factoryModels, 'claude'), 'helpers'), job);
    if (p && str(p.model)) return pairText(p, catalog);
  }
  return words(DEFAULT_MODEL);
}

const countText = (n, one, many) => (n === 1 ? one : `${n} ${many}`);

export function buildJobs(data, draft, view) {
  const d = plain(data);
  const settings = plain(d.settings);
  const catalog = Array.isArray(d.catalog) ? d.catalog : [];
  const flags = plain(d.flags);
  const flagOn = (name) => flags[name] === true;
  const testable = d.testable instanceof Set ? d.testable : new Set(Array.isArray(d.testable) ? d.testable : []);
  const v = plain(view);
  const showAll = plain(v.showAll);
  const revealed = v.revealed instanceof Set ? v.revealed : new Set();
  const defaultEngine = str(settings.runEngine) || 'claude';
  const engine = str(v.engine) || defaultEngine;
  const saved = jobsSaved(settings);
  const valueOf = (id) => jobValue(id, draft, saved);
  const ctx = { engine, settings, catalog };

  const rolePick = (role) => {
    if (!role) return null;
    const pick = valueOf(`models.${engine}.roles.${role}`);
    return pick && pick.model ? pick : null;
  };
  const defaults = plain(own(plain(settings.roleDefaults), engine));
  const hasDefaults = Object.keys(defaults).length > 0 && !(engine === 'claude' && settings.claudeAuth === 'signed-out');
  const knowsDefaults = Object.keys(plain(settings.roleDefaults)).length > 0;
  const roleDefault = (role) => (hasDefaults && role ? str(own(plain(own(defaults, role)), 'model')) : '');
  const roleCliDecides = (role) => !!role && isCliDecides(valueOf(`models.${engine}.roles.${role}`));
  const refusesHere = knowsDefaults && (engine === 'claude' || engine === 'codex');
  const roleRefuses = (role) => refusesHere && !!role && !roleDefault(role);
  const noneText = engine === 'claude' && settings.claudeAuth === 'signed-out' ? 'None: its jobs stop until you sign in or pick one'
    : 'None: its jobs stop until you pick one';
  const fallback = (id, role) => {
    const pick = rolePick(role);
    if (pick) return { text: `From ${ROLE_LABELS[role]} · ${labelOf(pick.model, catalog)}`, effort: pick.effort || '' };
    if (role && roleCliDecides(role)) return { text: `From ${ROLE_LABELS[role]} · ${toolName(engine)} decides`, effort: '' };
    const dflt = roleDefault(role);
    if (dflt) return { text: `From ${ROLE_LABELS[role]} · ${labelOf(dflt, catalog)} (Worca default)`, effort: '' };
    if (roleRefuses(role)) return { text: `From ${ROLE_LABELS[role]} · not set: this job stops`, effort: '' };
    return jobDefaultText(id, ctx);
  };

  const roles = MODEL_ROLES.map((role) => {
    const id = `models.${engine}.roles.${role}`;
    const value = valueOf(id);
    const decides = isCliDecides(value);
    const label = value && !decides ? pickLabel(value, catalog) : null;
    const dflt = roleDefault(role);
    const emptyText = !knowsDefaults ? "Each job's own default"
      : dflt ? `Worca default · ${labelOf(dflt, catalog)}` : roleRefuses(role) ? noneText : toolDecidesText(engineLabel(engine));
    return {
      id, role, name: ROLE_LABELS[role], sub: ROLE_SUBS[role], value,
      covers: coversOf(role, engine),
      text: decides ? decidesLabel(toolName(engine)) : value && value.model ? label.text : emptyText,
      effortText: !value || decides ? '' : value.effort ? `${value.effort} effort` : 'Model default effort',
      model: label ? label.model : null,
      clearLabel: !knowsDefaults ? "Each job's own default" : dflt ? `Worca's default (${labelOf(dflt, catalog)})` : roleRefuses(role) ? noneText : toolDecidesText(engineLabel(engine)),
      decideLabel: hasDefaults || roleRefuses(role) ? decidesLabel(toolName(engine)) : '',
    };
  });

  const rowOf = ({ id, name, role, modelOnly = false, allowEffortOnly = false }) => {
    const value = valueOf(id);
    const clearLabel = role ? `Follow ${ROLE_LABELS[role]}` : WORCA_DEFAULT;
    if (!value) {
      const f = fallback(id, role);
      return { id, name, sub: '', own: false, value: null, text: f.text, effort: f.effort, model: null, missing: false, inherit: true,
        role, clearLabel, modelOnly, allowEffortOnly, canTest: false };
    }
    const label = pickLabel(value, catalog);
    return {
      id, name, sub: `Instead of ${role ? ROLE_LABELS[role] : WORCA_DEFAULT}`, own: true, value,
      text: value.model ? label.text : fallback(id, role).text, effort: value.effort || '', model: label.model, missing: label.missing,
      inherit: false, role, clearLabel, modelOnly, allowEffortOnly, canTest: !!value.model && testable.has(value.model),
    };
  };

  const section = ({ key, title, jobs, overrideLabel, always = false, showingAll = false }) => {
    const rows = jobs.map(rowOf);
    const folded = always ? [] : rows.filter((r) => !r.own && !revealed.has(r.id));
    const follow = folded.filter((r) => rolePick(r.role)).length;
    const parts = [];
    if (follow) parts.push(countText(follow, '1 more follows its role', 'more follow their role'));
    if (folded.length - follow) parts.push(countText(folded.length - follow, "1 uses Worca's default", "use Worca's default"));
    const shows = (r) => always || showingAll || revealed.has(r.id);
    return {
      key, title, count: jobs.length, overrideLabel, note: '',
      rows: [...rows.filter((r) => r.own), ...rows.filter((r) => !r.own && shows(r))],
      moreText: parts.join(' · '), canFold: !always && rows.some((r) => !r.own), showingAll: always || showingAll,
      choices: rows.map((r) => ({ id: r.id, name: r.name, group: r.role || null, taken: r.own })),
    };
  };

  const stepJobs = (Array.isArray(d.steps) ? d.steps : []).filter((s) => s && str(s.key)).map((s) => {
    const id = `models.${engine}.steps.${s.key}`;
    const name = str(s.label) || s.key;
    return { id, name, role: roleOfSettingId(id, { name, modelRole: s.modelRole }), allowEffortOnly: true };
  });
  const sections = [section({ key: 'steps', title: 'Steps', jobs: stepJobs, overrideLabel: 'Override a step', showingAll: !!showAll.steps })];

  const helperJobs = Object.hasOwn(HELPER_JOBS, engine) ? HELPER_JOBS[engine] : null;
  if (helperJobs) {
    const jobs = helperJobs.filter((j) => !j.flag || flagOn(j.flag))
      .map((j) => ({ id: j.settingId, name: j.label, role: j.role, modelOnly: !!j.modelOnly }));
    sections.push(section({ key: 'helpers', title: 'Helper jobs', jobs, overrideLabel: 'Override a helper job', showingAll: !!showAll.helpers }));
  } else {
    sections.push({ key: 'helpers', title: 'Helper jobs', count: 0, overrideLabel: '', note: helpersNote(engine), rows: [], moreText: '',
      canFold: false, showingAll: !!showAll.helpers, choices: [] });
  }

  if (flagOn('design') && DESIGN_ENGINE_NAMES.includes(engine)) {
    const jobs = DESIGN_JOBS.map((j) => ({ id: `models.${engine}.design.${j.key}`, name: j.label, role: j.role }));
    sections.push(section({ key: 'design', title: 'Design', jobs, overrideLabel: '', always: true }));
  }

  const ready = (Array.isArray(d.engines) ? d.engines : []).find((x) => x && x.name === engine) || null;
  const label = (ready && str(ready.label)) || engineLabel(engine);
  const local = !ready ? ''
    : !ready.ready ? `${label} can't start runs yet: ${String(ready.reason || 'its check did not answer').replace(/\.$/, '')}.`
      : ready.reason ? `${label} can start runs: its CLI is installed and signed in. Note: ${String(ready.reason).replace(/\.$/, '')}.` : '';
  const box = ready && ready.sandbox && Array.isArray(ready.sandbox.titles)
    ? `Remote sandbox (${ready.sandbox.titles.join(', ')}): ${ready.sandbox.ready ? 'Worca can sign its model calls from the sandbox.'
      : `${String(ready.sandbox.reason || 'Worca cannot sign its model calls').replace(/\.$/, '')}.`}` : '';
  const reason = [local, box].filter(Boolean).join(' ');
  const lock = (Array.isArray(d.locks) ? d.locks : []).find((l) => l && l.name === engine) || null;
  const isDefault = defaultEngine === engine;
  const dirty = jobsDirty(draft, saved).length;
  return {
    engine, engineLabel: engineLabel(engine), defaultEngine, isDefault, canDefault: !isDefault && !lock, defaultTitle: lock ? str(lock.reason) : '',
    reason, roles, sections, dirty, dirtyText: `${dirty} unsaved change${dirty === 1 ? '' : 's'}`,
  };
}
