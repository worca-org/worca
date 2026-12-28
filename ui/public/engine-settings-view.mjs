import { icon } from './icons.mjs';
import { jobRow } from '../../src/shared/model-jobs.mjs';
import { renderInheritField, readDirtyFields } from './inherit-field.mjs';
import { engineLabel, engineChoiceLabel, isBetaEngine, ENGINE_NAMES, MODEL_ENGINE_NAMES, SIGN_IN_ENGINE_NAMES, CHAT_ENGINE_NAMES, ENGINES } from '../../src/shared/engine-switch.mjs';
import { HARNESS_EFFORTS } from '../../src/shared/connections.mjs';
import { applyEngineLocks, engineLock } from './engine-locks.mjs';
import { ROLE_LABELS, roleOfSettingId, toolDecidesText, isCliDecides, jobSlot } from '../../src/shared/model-roles.mjs';
const roleLabelText = (role) => `From ${ROLE_LABELS[role]}`;
export const ENGINE_EFFORTS = HARNESS_EFFORTS;
const engineName = (v) => (v == null ? null : engineLabel(v));
const RUN_HELPER_JOBS = ['title', 'overview', 'prDescription', 'classifier', 'prTriage', 'awayDecider'].map((id) => jobRow(id).label).join(', ');
export const helpersNote = (engine) => (engine === 'copilot' ? `Copilot runs its helper jobs (${RUN_HELPER_JOBS}) on its own default model.`
  : `${engineLabel(engine)} runs its helper jobs (${RUN_HELPER_JOBS}) on Claude. Pick them under Claude Code.`);
export const JOB_LABELS = Object.freeze({ title: 'Titles', classifier: 'Auto workflow classifier', overview: 'Run overview', prDescription: 'PR description', memoryDefrag: 'Memory defragment', agentGen: 'Agent generation', naming: 'Run naming', commandSummary: 'Command summaries', workspaceScan: 'Workspace scan', requirementsInterview: 'Requirements interview', secondOpinion: 'Second-opinion reviewer' });
const OWN_RUN_JOBS = new Set(['memoryDefrag', 'workspaceScan', 'requirementsInterview', 'secondOpinion']);
export const utilityId = (engine, job) => (OWN_RUN_JOBS.has(job) ? `models.${engine}.${job}` : `models.${engine}.utility.${job}`);
const EMPTY = Object.freeze({ own: undefined, inherited: { value: undefined, source: 'default' } });
export const DESIGN_ROW_LABELS = Object.freeze({ lead: 'Design lead', builder: 'Design builders' });
export const DESIGN_ROW_HINTS = Object.freeze({
  lead: 'The main agent of a Design build: plans the sections, then puts them together. A design can pick its own.',
  builder: 'The agents that build one section each, side by side. A design can pick its own.',
});
export const designRowId = (engine, role) => `models.${engine}.design.${role}`;
export const JOB_HINTS = Object.freeze({
  title: 'Writes the short title every run and chat gets.',
  classifier: 'Reads an Auto run\'s task and picks the workflow it runs.',
  overview: 'Writes the overview a finished run opens on.',
  prDescription: 'Drafts the pull request description ("Generate").',
  memoryDefrag: 'Runs Memory defragment, which restructures saved memory.',
  agentGen: 'Drafts a new agent\'s prompt and metadata in Workflows › Agents (Generate).',
  naming: 'Suggests the title and branch name on the New run form (Smart run naming). Unset: the cheapest ready Claude model.',
  commandSummary: 'Writes the one-line summary of a chat command when the chat gave none, from the command alone (secrets hidden, never its output). Turn it off in Settings › Chat › Summarise commands. Unset: the cheapest ready Claude model; with none ready, commands keep their raw text.',
  workspaceScan: 'Runs the workspace scan that maps how member projects connect.',
  requirementsInterview: 'Makes product briefs, does code looks for a feature and runs the interview rounds on the Requirements page.',
  secondOpinion: 'The one role review that runs on another model than its step, so one reviewer judges on its own.',
});

function slotTable(doc, cls, title, rows, { what, from, onTest = null, always = false }) {
  const box = doc.createElement('section'); box.className = `engine-slots ${cls}`;
  const bar = doc.createElement('div'); bar.className = 'engine-slot-bar';
  const head = doc.createElement('h4'); head.textContent = title; bar.append(head); box.append(bar);
  const cols = doc.createElement('div'); cols.className = 'engine-slot-head';
  cols.append(doc.createElement('span'), Object.assign(doc.createElement('span'), { textContent: 'Model' }), Object.assign(doc.createElement('span'), { textContent: 'Effort' }), doc.createElement('span'));
  box.append(cols);
  for (const r of rows) {
    r.el.classList.add('engine-slot'); r.el.hidden = !always && !r.set;
    if (r.hint) r.el.querySelector('.label-row label')?.setAttribute('title', r.hint);
    const actions = doc.createElement('div'); actions.className = 'engine-slot-actions';
    const model = r.el.querySelector('.inherit-model');
    if (onTest && model) {
      const test = doc.createElement('button'); test.type = 'button'; test.className = 'btn btn-sm engine-slot-test'; test.textContent = 'Test';
      test.title = 'Send one tiny prompt to this model';
      const paintTest = () => { test.hidden = !model.value; };
      model.addEventListener('change', paintTest); paintTest();
      test.addEventListener('click', () => onTest(model.value, test));
      actions.append(test);
    }
    const clear = r.el.querySelector('.inherit-clear');
    if (clear) { clear.replaceChildren(icon(doc, 'x', 14)); clear.setAttribute('aria-label', `Clear ${r.label}`); clear.classList.add('engine-slot-clear'); actions.append(clear); }
    r.el.append(actions);
    box.append(r.el);
  }
  const rest = doc.createElement('small'); rest.className = 'hint engine-slot-rest';
  const add = doc.createElement('select'); add.className = 'select engine-slot-add'; add.setAttribute('aria-label', `Override a ${what}`);
  const all = doc.createElement('button'); all.type = 'button'; all.className = 'btn btn-sm engine-slot-all'; all.dataset.minLevel = 'expert';
  let showAll = false;
  const followsRole = (r) => r.el.dataset.roleSet === '1';
  const fromOf = (hidden, one) => {
    const withRole = hidden.filter(followsRole).length;
    if (!withRole) return from;
    const role = one ? 'its model role' : 'their model role';
    return withRole === hidden.length ? role : `${role} or ${from}`;
  };
  const paint = () => {
    const hidden = rows.filter((r) => r.el.hidden);
    const shown = rows.length - hidden.length;
    cols.hidden = shown === 0;
    rest.textContent = !hidden.length ? '' : shown === 0
      ? `Every ${what} follows ${fromOf(hidden, true)}.`
      : `${hidden.length} other ${what}${hidden.length === 1 ? '' : 's'} follow${hidden.length === 1 ? 's' : ''} ${fromOf(hidden, hidden.length === 1)}.`;
    for (const r of rows) {
      const clear = r.el.querySelector('.inherit-clear');
      if (clear) clear.title = `Clear: follow ${followsRole(r) ? ROLE_LABELS[r.el.dataset.role] : from}`;
    }
    rest.hidden = !rest.textContent;
    add.replaceChildren(Object.assign(doc.createElement('option'), { value: '', textContent: `Override a ${what}…` }));
    for (const r of hidden) add.append(Object.assign(doc.createElement('option'), { value: r.id, textContent: r.label }));
    add.value = ''; add.hidden = !hidden.length;
    all.textContent = showAll ? 'Show only changes' : `Show all ${rows.length}`;
    all.hidden = rows.length === 0 || (!showAll && !hidden.length);
  };
  add.addEventListener('change', () => {
    const r = rows.find((x) => x.id === add.value); if (!r) return;
    r.el.hidden = false; paint(); r.el.querySelector('select')?.focus();
  });
  all.addEventListener('click', () => {
    showAll = !showAll;
    for (const r of rows) r.el.hidden = !showAll && !r.set && r.el.dataset.dirty !== '1';
    paint();
  });
  if (always) { box.append(rest); paint(); add.hidden = true; all.hidden = true; return box; }
  bar.append(add, all); box.append(rest); paint();
  return box;
}

export function renderEngineSection(host, options) {
  const doc = host.ownerDocument; host.replaceChildren(); const field = (id) => options.fields?.[id] || EMPTY;
  const run = field('run.engine'); host.append(renderInheritField(doc, { id: 'run.engine', label: 'Default engine', kind: 'select', level: options.level, hint: 'New run starts on this engine. You can still switch per run.', options: ENGINE_NAMES.map((e) => ({ value: e, label: engineChoiceLabel(e) })), own: run.own, inherited: run.inherited, format: engineName }));
  applyEngineLocks(host);
  const from = options.level === 'project' ? 'your settings' : "Worca's defaults";
  const noEffort = new Set(options.noEffort || []);
  const runEngine = run.own ?? run.inherited?.value;
  const first = MODEL_ENGINE_NAMES.includes(runEngine) ? runEngine : 'claude';
  const cards = {};
  const sw = engineSwitch(doc, MODEL_ENGINE_NAMES, (engine) => pick(engine));
  const head = doc.createElement('div'); head.className = 'field engine-models-head'; head.dataset.minLevel = 'advanced';
  head.append(Object.assign(doc.createElement('span'), { className: 'label', textContent: 'Models per engine' }), Object.assign(doc.createElement('small'), { className: 'hint', textContent: 'Each engine keeps its own step and helper models. They apply whenever a run uses that engine.' }), sw.el);
  host.append(head);
  const pick = (engine) => {
    for (const [e, c] of Object.entries(cards)) c.hidden = e !== engine;
    sw.pick(engine);
  };
  for (const engine of MODEL_ENGINE_NAMES) {
    const card = doc.createElement('section'); card.className = 'engine-card'; card.dataset.engine = engine; card.dataset.minLevel = 'advanced';
    const heading = doc.createElement('h3'); heading.className = 'engine-card-name'; heading.textContent = engineLabel(engine); if (isBetaEngine(engine)) { const beta = doc.createElement('span'); beta.className = 'flag-chip flag-chip-beta beta-badge'; beta.textContent = 'Beta'; heading.append(beta); } card.append(heading);
    if (engine !== 'claude') { const status = doc.createElement('small'); status.className = 'engine-card-status'; card.append(status); }
    if (options.notes?.[engine]) { const note = doc.createElement('small'); note.className = 'hint engine-card-note'; note.textContent = options.notes[engine]; card.append(note); }
    const row = (id, label, defaultLabel, hint = null) => {
      const value = field(id); const role = roleOfSettingId(id, { name: label });
      const rolePick = role && options.modelRoles?.[engine]?.[role];
      const ownInherited = value.inherited?.value !== undefined;
      const inherited = rolePick && rolePick.model && !ownInherited ? { value: rolePick, source: 'role', label: roleLabelText(role) } : value.inherited;
      const el = renderInheritField(doc, { id, label, kind: 'model', level: options.level, engine, catalog: options.catalog || [], efforts: ENGINE_EFFORTS[engine], own: value.own, inherited, defaultLabel, noEffort: noEffort.has(id) });
      if (role && !ownInherited) { el.dataset.role = role; el.dataset.roleSet = rolePick && rolePick.model ? '1' : ''; }
      return { id, label, hint, set: value.own !== undefined && value.own !== null, el };
    };
    const steps = (options.roles || []).map((role) => row(`models.${engine}.steps.${role.key}`, role.label || role.key, options.defaultLabels?.steps || (SIGN_IN_ENGINE_NAMES.includes(engine) ? `${engineLabel(engine)}'s default model` : "the workflow's model"), options.stepHints?.[engine]?.[role.key] || null));
    card.append(slotTable(doc, 'engine-steps', 'Step models', steps, { what: 'step', from, onTest: options.onTest }));
    const jobs = options.jobs?.[engine] || [];
    if (jobs.length) {
      const helpers = jobs.map((job) => row(utilityId(engine, job), JOB_LABELS[job] || job, options.defaultLabels?.[engine] || (engine === 'codex' ? `${engineLabel('codex')}'s default model (GPT-6.2 Sol)` : 'the default model'), JOB_HINTS[job]));
      card.append(slotTable(doc, 'engine-helpers', 'Helper jobs', helpers, { what: 'helper job', from, onTest: options.onTest }));
    } else if (SIGN_IN_ENGINE_NAMES.includes(engine) || engine === 'copilot') {
      const sec = doc.createElement('section'); sec.className = 'engine-slots engine-helpers';
      const bar = doc.createElement('div'); bar.className = 'engine-slot-bar'; bar.append(Object.assign(doc.createElement('h4'), { textContent: 'Helper jobs' }));
      sec.append(bar, Object.assign(doc.createElement('small'), { className: 'hint engine-slot-rest', textContent: helpersNote(engine) }));
      card.append(sec);
    }
    if ((options.designEngines || []).includes(engine)) {
      const dflt = SIGN_IN_ENGINE_NAMES.includes(engine) || engine === 'copilot' ? `${engineLabel(engine)}'s default model` : (options.defaultLabels?.[engine] || (engine === 'codex' ? "Codex's default model (GPT-6.2 Sol)" : 'the default model'));
      const rows = ['lead', 'builder'].map((role) => row(designRowId(engine, role), DESIGN_ROW_LABELS[role], dflt, DESIGN_ROW_HINTS[role]));
      card.append(slotTable(doc, 'engine-design', 'Design', rows, { what: 'Design agent', from, onTest: options.onTest }));
    }
    host.append(card); cards[engine] = card;
  }
  pick(first);
  if (options.status) {
    const paintStatus = () => { const n = host.querySelectorAll('.inherit-field[data-dirty="1"]').length; options.status.textContent = n ? `${n} unsaved change${n === 1 ? '' : 's'}` : ''; };
    bindStatusOnce(host, paintStatus, ['change', 'input', 'click']);
    paintStatus();
  }
  return {};
}
const STATUS_HOST = new WeakMap();
function bindStatusOnce(host, paint, events) {
  const bound = STATUS_HOST.has(host);
  STATUS_HOST.set(host, paint);
  if (!bound) for (const ev of events) host.addEventListener(ev, () => STATUS_HOST.get(host)());
}

function engineSwitch(doc, engines, onPick) {
  const sw = doc.createElement('div'); sw.className = 'seg engine-switch'; sw.setAttribute('role', 'group'); sw.setAttribute('aria-label', 'Engine'); sw.dataset.minLevel = 'expert';
  for (const engine of engines) {
    const btn = doc.createElement('button'); btn.type = 'button'; btn.dataset.engine = engine; btn.textContent = engineLabel(engine);
    if (isBetaEngine(engine)) { const beta = doc.createElement('span'); beta.className = 'flag-chip flag-chip-beta beta-badge'; beta.textContent = 'Beta'; btn.append(beta); }
    btn.addEventListener('click', () => onPick(engine)); sw.append(btn);
  }
  const pick = (engine) => { for (const b of sw.querySelectorAll('button')) { const on = b.dataset.engine === engine; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } };
  return { el: sw, pick };
}

const WORCA_DEFAULT_HARNESSES = Object.freeze(['claude', 'codex']);
export function roleEmptyLabel(h, role, { roleDefaults = null, claudeAuth = 'unknown', catalog = [], own } = {}) {
  const dflt = roleDefaults && !(h === 'claude' && claudeAuth === 'signed-out') ? roleDefaults?.[h]?.[role]?.model : null;
  const refuses = !!roleDefaults && !dflt && WORCA_DEFAULT_HARNESSES.includes(h);
  const label = !roleDefaults ? "each job's own default"
    : dflt ? `Worca's default (${catalog.find((m) => m?.id === dflt)?.label || dflt})`
      : refuses ? (h === 'claude' && claudeAuth === 'signed-out' ? 'None: its jobs stop until you sign in or pick one' : 'None: its jobs stop until you pick one')
        : toolDecidesText(engineLabel(h));
  return { label, dflt, refuses, decide: !!(dflt || refuses || isCliDecides(own)) };
}
export function rolesPatchToSettingsBody(dirty) {
  const body = {};
  for (const [id, value] of Object.entries(dirty || {})) { const [, h, , r] = id.split('.'); ((body.modelRoles ||= {})[h] ||= {})[r] = value; }
  return body;
}
const CLAUDE_PAIR_KEYS = new Set(['memoryDefrag', 'agentGenModel', 'namingModel', 'commandSummaryModel', 'secondOpinionModel']);
export function enginePatchToSettingsBody(patch) {
  const body = {};
  for (const [id, value] of Object.entries(patch || {})) {
    if (id === 'run.engine') { body.runEngine = value; continue; }
    let match = new RegExp(`^models\\.(${MODEL_ENGINE_NAMES.join('|')})\\.steps\\.(.+)$`).exec(id); if (match) { ((body.stepModels ||= {})[match[1]] ||= {})[match[2]] = value; continue; }
    match = new RegExp(`^models\\.(${MODEL_ENGINE_NAMES.join('|')})\\.design\\.(lead|builder)$`).exec(id);
    if (match) { ((body.designModels ||= {})[match[1]] ||= {})[match[2]] = value && value.model ? { model: value.model, ...(value.effort ? { effort: value.effort } : {}) } : null; continue; }
    match = /^models\.(codex)\.(?:utility\.)?(title|classifier|overview|prDescription|memoryDefrag|workspaceScan|secondOpinion)$/.exec(id); if (match) ((body.utilityModels ||= {})[match[1]] ||= {})[match[2]] = value;
    if (id === 'models.claude.requirementsInterview') {
      const pair = {}; if (value && value.model) pair.model = value.model; if (value && value.effort) pair.effort = value.effort;
      body.requirementsInterview = Object.keys(pair).length ? pair : null; continue;
    }
    match = /^models\.claude\.(?:utility\.)?(title|classifier|prDescription|memoryDefrag|agentGen|naming|commandSummary|secondOpinion)$/.exec(id);
    if (match) { const key = jobSlot('claude', match[1]); body[key] = CLAUDE_PAIR_KEYS.has(key) ? (value && value.model ? { model: value.model, effort: value.effort || '' } : null) : (value && value.model) || ''; }
  }
  return body;
}

export function renderAskEngineSection(host, { catalog = [], askEngine, askEngineUnavailable = null, askModels = {}, defaults = {}, onTest = null, status = null } = {}) {
  const doc = host.ownerDocument; host.replaceChildren();
  const others = CHAT_ENGINE_NAMES.filter((e) => e !== 'claude');
  const offered = Object.fromEntries(others.map((e) => [e, catalog.some((m) => m && m.engine === e)]));
  const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
  const missing = others.filter((e) => !offered[e]);
  const broker = missing.filter((e) => engineLock(e) !== null);
  const rest = missing.filter((e) => engineLock(e) === null);
  const needModel = rest.filter((e) => ENGINES[e].signin);
  const sentences = [];
  if (broker.length) sentences.push(`Chat on ${list(broker.map(engineLabel))} is off while the credential broker is on.`);
  if (needModel.length === 1) sentences.push(`Chat on ${engineLabel(needModel[0])} needs a ${engineLabel(needModel[0])} model: add one on the Models page.`);
  else if (needModel.length > 1) sentences.push(`Chat on ${list(needModel.map(engineLabel))} needs a model of their own: add one for each on the Models page.`);
  const oldVersion = rest.filter((x) => !ENGINES[x].signin);
  if (oldVersion.length === 1) sentences.push(`Chat on ${engineLabel(oldVersion[0])} is unavailable on this ${oldVersion[0]} version.`);
  else if (oldVersion.length > 1) sentences.push(`Chat on ${list(oldVersion.map(engineLabel))} is unavailable on these engine versions.`);
  if (broker.length || rest.length > needModel.length) sentences.push(`New chats start on ${engineLabel('claude')}.`);
  const notes = sentences.join(' ');
  const unavail = typeof askEngineUnavailable === 'string' && askEngineUnavailable && !CHAT_ENGINE_NAMES.includes(askEngineUnavailable) ? askEngineUnavailable : null;
  const options = [
    { value: 'claude', label: engineLabel('claude') },
    ...others.map((e) => ({ value: e, label: offered[e] ? engineChoiceLabel(e) : `${engineLabel(e)} (unavailable)` })),
    ...(unavail ? [{ value: unavail, label: `${engineLabel(unavail)} (unavailable)` }] : []),
  ];
  const askField = renderInheritField(doc, { id: 'askEngine', label: 'Engine for new chats', kind: 'select', level: 'user',
    hint: `New chats start here. A chat can move to another engine later, from its model picker.${notes ? ` ${notes}` : ''}`,
    options,
    own: unavail || (askEngine ?? undefined), inherited: { value: 'claude', source: 'default' }, format: engineName });
  if (unavail) {
    const opt = [...askField.querySelectorAll('select option')].find((o) => o.value === unavail);
    if (opt) opt.disabled = true;
    const warn = doc.createElement('small');
    warn.className = 'hint err ask-engine-unavailable';
    warn.textContent = `Your saved Chat engine (${engineLabel(unavail)}) is no longer available for Chat. Pick another engine or click Use default, then Save.`;
    askField.append(warn);
  }
  host.append(askField);
  applyEngineLocks(host);
  const rows = [];
  for (const engine of ['claude', ...others]) {
    if (engine !== 'claude' && !offered[engine]) continue;
    const id = `models.${engine}.ask`; const label = engineChoiceLabel(engine);
    rows.push({ id, label, set: askModels[engine] != null,
      hint: engine === 'claude' ? null
        : `On ${engineLabel(engine)} the per-turn cost cap is checked when a reply ends, and needs a model worca can price (its Models page price, or a list price worca knows).`,
      el: renderInheritField(doc, { id, label, kind: 'model', level: 'user', engine, catalog, efforts: ENGINE_EFFORTS[engine], own: askModels[engine], inherited: { value: defaults[engine] || undefined, source: 'default' } }) });
  }
  host.append(slotTable(doc, 'ask-chat-models', 'Chat models', rows, { what: 'engine', from: "Worca's defaults", onTest, always: true }));
  if (status) {
    const paintStatus = () => { const n = host.querySelectorAll('.inherit-field[data-dirty="1"]').length; status.textContent = n ? `${n} unsaved change${n === 1 ? '' : 's'}` : ''; };
    bindStatusOnce(host, paintStatus, ['change', 'click']); paintStatus();
  }
}
export const readAskEngineSection = (host) => readDirtyFields(host);
const ASK_SLOT_RE = new RegExp(`^models\\.(${CHAT_ENGINE_NAMES.join('|')})\\.ask$`);
export function askPatchToSettingsBody(patch) {
  const body = {};
  for (const [id, value] of Object.entries(patch || {})) {
    if (id === 'askEngine') { body.askEngine = value; continue; }
    const match = ASK_SLOT_RE.exec(id);
    if (match) (body.askModels ||= {})[match[1]] = value;
  }
  return body;
}
