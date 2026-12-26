import { renderConnectionSection, collectConnection, applyConnectionMode, connectionWhere, setConnectionWhere, wheresFor, infoTip, tippedField } from './bridge-view.mjs';
import { modelMark, markedSelect, paintMarkedSelect } from './models/brand-marks.mjs';
import { displayName } from './models/catalogue-model.mjs';
import { providerState } from './models/provider-state.mjs';
import { button, h } from './dom.mjs';
import { icon } from './icons.mjs';
import { copyButton } from './copy-button.mjs';
import { engineChoiceLabel, MODEL_ENGINE_NAMES, SIGN_IN_ENGINE_NAMES, CHAT_ENGINE_NAMES, engineReportsCost } from '../../src/shared/engine-switch.mjs';
import { suggestModelHandle, HARNESS_EFFORTS, HARNESS_DEFAULT_EFFORTS, connectionOf } from '../../src/shared/connections.mjs';
import { SECRETISH_RE } from '../../src/shared/secret-names.mjs';
import { isMaskedEcho } from '../../src/shared/is.mjs';

const effortLists = (efforts, codexEfforts, copilotEfforts = [], gooseEfforts = [], opencodeEfforts = []) => ({ claude: efforts, codex: codexEfforts, copilot: copilotEfforts,
  ...Object.fromEntries(SIGN_IN_ENGINE_NAMES.map((e) => [e, [...(HARNESS_EFFORTS[e] || [])]])), goose: gooseEfforts, opencode: opencodeEfforts });

export const COST_RATES = [
  ['input', 'Input'],
  ['output', 'Output'],
  ['cacheRead', 'Cache read'],
  ['cacheWrite', 'Cache write (5m)'],
  ['cacheWrite1h', 'Cache write (1h)'],
];

export function costSummary(cost) {
  if (!cost || typeof cost !== 'object') return '';
  if (cost.free) return 'priced free';
  const p = cost.perMtok;
  if (!p || typeof p !== 'object') return '';
  const set = COST_RATES.filter(([k]) => p[k] != null);
  if (!set.length) return '';
  return `${set.map(([k, lab]) => `${lab.toLowerCase()} $${p[k]}`).join(' · ')} /Mtok`;
}

export function suggestDuplicateId(id, takenIds = []) {
  const taken = new Set([...takenIds].map((t) => String(t).toLowerCase()));
  const base = `${id}-copy`;
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n += 1) {
    const c = `${base}-${n}`;
    if (!taken.has(c.toLowerCase())) return c;
  }
  return base;
}

export function suggestDuplicateLabel(src) {
  const label = String(src?.label ?? '');
  return label && label !== src.id ? `${label} copy` : '';
}

function envRow(doc, key = '', value = '') {
  const row = h(doc, 'div', 'mv-env-row');
  const k = h(doc, 'input', 'input mv-env-key');
  k.type = 'text'; k.placeholder = 'NAME'; k.value = key;
  const v = h(doc, 'input', 'input mv-env-val');
  v.type = 'text'; v.placeholder = 'value, or ${VAR} to read your shell env'; v.value = value;
  if (value) v.dataset.original = value;
  row.appendChild(k); row.appendChild(v);
  if (key) {
    row.dataset.key = key;
    const cp = copyButton(doc, { name: 'Copy the real (unmasked) value', cls: 'mv-env-copy' });
    row.appendChild(cp);
  }
  const rm = h(doc, 'button', 'btn btn-sm btn-quiet btn-icon mv-env-rm');
  rm.type = 'button';
  rm.title = 'Remove this variable';
  rm.setAttribute('aria-label', rm.title);
  rm.append(icon(doc, 'x', 14));
  row.appendChild(rm);
  return row;
}

const WHERE_KINDS = Object.freeze(['signin', 'env', 'provider']);
const COST_MODES = Object.freeze([['cli', 'Trust the CLI'], ['free', 'Free ($0)'], ['perMtok', 'Per million tokens']]);
const idPlaceholder = (engine) => (engine === 'goose' || engine === 'opencode' ? 'provider/model' : 'claude-opus-4-8, glm-4.7, a fine-tune id…');
const PROVIDER_ENV_KEYS = Object.freeze(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL']);
const ENDPOINT_ENV_KEYS = Object.freeze(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']);

const TIPS = Object.freeze({
  id: 'What runs and settings name this entry by. A sign-in model uses the model’s own id (a built-in id overrides that built-in); through a provider the id is yours, and the endpoint is sent the upstream model id below.',
  harness: 'The harness whose sign-in runs this model. A Cursor or Qwen Code model takes no effort, and Worca cannot price it. '
    + 'An Antigravity (AGY) model connects through your Antigravity sign-in (base models take --effort; suffixed and orchestrator slugs fix their own). '
    + "A Goose model's id is provider/model (for example google/gemini-2.5-flash); Goose's own providers connect it. "
    + "An OpenCode model's id is provider/model (as `opencode models` lists it); OpenCode's own providers connect it, and its effort is OpenCode's --variant.",
  harnessFixed: 'Fixed once created. Delete the model and add it again to change it.',
  env: 'e.g. ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN. ANTHROPIC_MODEL sets the wire id sent to --model (the id above stays worca’s handle). Stored values show masked; leave masked to keep. WORCA_* and process keys are reserved. Through a provider, the bridge owns ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY / ANTHROPIC_MODEL. Setting them here is refused.',
  pricing: 'Only for an endpoint the CLI prices by NAME rather than from what the endpoint reports (an on-prem or proxied model). '
    + 'Trust the CLI is the default and leaves spend exactly as today. Blank rates count as $0, except Cache write (1h), '
    + 'which falls back to the 5m rate when blank.',
});

let fieldSeq = 0;

// Why: A <label> around a group presses its first button or box when its name is clicked.
function fieldOf(doc, text, box, { tip = '', names = box } = {}) {
  const control = /^(?:INPUT|SELECT|TEXTAREA)$/.test(names.tagName);
  if (control && tip && names === box) return tippedField(doc, text, box, tip);
  const wrap = h(doc, 'div', 'mv-field');
  const name = h(doc, control ? 'label' : 'span', 'mv-field-label', text);
  if (control) {
    names.id = `mv-field-${++fieldSeq}`;
    name.htmlFor = names.id;
  } else {
    name.id = `mv-field-${++fieldSeq}`;
    names.setAttribute('role', 'group');
    names.setAttribute('aria-labelledby', name.id);
  }
  if (tip) {
    const row = h(doc, 'div', 'label-row');
    row.append(name, infoTip(doc, text, tip));
    wrap.appendChild(row);
  } else wrap.appendChild(name);
  wrap.appendChild(box);
  return wrap;
}

function stepNames(doc) {
  const ol = h(doc, 'ol', 'mdl-steps');
  ol.setAttribute('aria-label', 'Steps');
  ol.appendChild(h(doc, 'li', null, '1 Where it runs'));
  const now = h(doc, 'li', null, '2 The model');
  now.setAttribute('aria-current', 'step');
  ol.appendChild(now);
  return ol;
}

export function renderModelEditor(model, efforts, { doc = globalThis.document, providers = null, copilotModels = [], codexEfforts = HARNESS_EFFORTS.codex, copilotEfforts = [], gooseEfforts = HARNESS_EFFORTS.goose, opencodeEfforts = HARNESS_EFFORTS.opencode, where = '', steps = false, provider = '', takenIds = [], copyFrom = '', id = '', label = '' } = {}) {
  const copying = !!(model && copyFrom);
  const editing = !!model && !copying;
  const root = h(doc, 'section', 'card mv-editor');
  const lists = effortLists(efforts, codexEfforts, copilotEfforts, gooseEfforts, opencodeEfforts);
  root.dataset.effortLists = JSON.stringify(lists);
  const engineNow = model && MODEL_ENGINE_NAMES.includes(model.engine) ? model.engine : 'claude';
  root.dataset.mode = editing ? 'edit' : 'create';
  if (editing) {
    root.dataset.id = model.id;
    root.dataset.envKeys = Object.keys(model.env || {}).join('\n');
  }
  if (copying) root.dataset.copyFrom = copyFrom;
  if (!editing) root.dataset.takenIds = [...(takenIds || [])].map((t) => String(t).toLowerCase()).join('\n');
  const whereNow = WHERE_KINDS.includes(where) ? where : model ? connectionOf(model).kind : 'signin';
  root.dataset.where = whereNow;

  const head = h(doc, 'div', 'mv-editor-head');
  if (model) head.appendChild(modelMark(doc, copying ? { ...model, plugin: undefined } : model, 'lg'));
  head.appendChild(h(doc, 'h3', 'mv-editor-title', editing ? `Edit ${displayName(model)}` : copying ? 'Add a copy' : 'Add model'));
  if (steps) head.appendChild(stepNames(doc));
  const close = h(doc, 'button', 'btn btn-quiet btn-sm btn-icon mdl-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.appendChild(icon(doc, 'x', 16));
  head.appendChild(close);
  root.appendChild(head);

  const grid = h(doc, 'div', 'mv-editor-grid');
  const labelInput = h(doc, 'input', 'input mv-label');
  labelInput.type = 'text';
  labelInput.placeholder = 'Display name (defaults to the id)';
  labelInput.value = editing ? (model.label === model.id ? '' : model.label) : copying ? label : '';
  grid.appendChild(fieldOf(doc, 'Name', labelInput));

  const idInput = h(doc, 'input', 'input mv-id');
  idInput.type = 'text';
  idInput.placeholder = idPlaceholder(engineNow);
  idInput.value = editing ? model.id : copying ? id : '';
  idInput.disabled = editing;
  if (copying) idInput.dataset.auto = 'off';
  if (!editing && typeof idInput.addEventListener === 'function') idInput.addEventListener('input', () => { idInput.dataset.auto = 'off'; });
  grid.appendChild(fieldOf(doc, 'ID', idInput, { tip: editing ? '' : TIPS.id }));

  const engineSel = h(doc, 'select', 'select mv-engine');
  for (const v of MODEL_ENGINE_NAMES) {
    const o = doc.createElement('option');
    o.value = v; o.textContent = engineChoiceLabel(v);
    engineSel.appendChild(o);
  }
  engineSel.value = engineNow;
  engineSel.disabled = editing;
  grid.appendChild(fieldOf(doc, 'Harness', markedSelect(doc, engineSel, 'harness'), { tip: editing ? TIPS.harnessFixed : TIPS.harness, names: engineSel }));

  const connEl = renderConnectionSection(model, { doc, providers, copilotModels, where: whereNow, provider });
  if (editing) connEl.dataset.editing = '1';
  connEl._applyEditor = () => applyConnectionModeIn(root);
  grid.appendChild(connEl);

  const envWrap = h(doc, 'div', 'mv-env');
  const rows = model && model.env ? Object.entries(model.env) : [];
  for (const [k, v] of rows) envWrap.appendChild(envRow(doc, k, v));
  if (!model && whereNow === 'env') for (const k of ENDPOINT_ENV_KEYS) envWrap.appendChild(starterRow(doc, k));
  const envField = fieldOf(doc, 'Env vars', envWrap, { tip: TIPS.env });
  envField.classList.add('mv-wide');
  const envBtns = h(doc, 'div', 'mv-env-btns');
  const add = h(doc, 'button', 'btn mv-env-add', 'Env var');
  add.prepend(icon(doc, 'plus', 14));
  add.type = 'button';
  envBtns.appendChild(add);
  if (rows.length) {
    const reveal = h(doc, 'button', 'btn mv-env-reveal', 'Show values');
    reveal.type = 'button';
    reveal.title = 'Reveal the real stored values';
    envBtns.appendChild(reveal);
  }
  const problem = h(doc, 'span', 'mdl-st fail mv-env-problem');
  problem.hidden = true;
  envBtns.append(problem, h(doc, 'span', 'mv-env-note'));
  envField.appendChild(envBtns);
  grid.appendChild(envField);

  const effWrap = h(doc, 'div', 'mv-efforts');
  const effortList = lists[engineNow] || efforts;
  const selected = new Set(model && Array.isArray(model.efforts) ? model.efforts : defaultTicks(engineNow, effortList));
  for (const lab of effortBoxes(doc, effortList, selected)) effWrap.appendChild(lab);
  const effField = fieldOf(doc, 'Efforts', effWrap);
  effField.classList.add('mv-wide');
  effField.appendChild(h(doc, 'small', 'hint mv-efforts-hint', 'All checked = every effort (the default).'));
  grid.appendChild(effField);

  const costWrap = h(doc, 'div', 'mv-cost-edit');
  const seg = h(doc, 'div', 'seg mv-cost-seg');
  const modes = h(doc, 'div', 'mv-cost-modes');
  modes.hidden = true;
  const groupName = `mv-cost-mode-${editing ? model.id : 'new'}`;
  for (const [value, text] of COST_MODES) {
    const b = h(doc, 'button', null, text);
    b.type = 'button'; b.dataset.mode = value; b.setAttribute('aria-pressed', 'false');
    seg.appendChild(b);
    const lab = h(doc, 'label', 'mv-cost-mode');
    const rb = h(doc, 'input', 'mv-cost-mode-rb');
    rb.type = 'radio'; rb.name = groupName; rb.value = value;
    lab.appendChild(rb);
    lab.appendChild(h(doc, 'span', null, text));
    modes.appendChild(lab);
  }
  seg.addEventListener('click', (e) => {
    const b = e.target && e.target.closest ? e.target.closest('button[data-mode]') : null;
    if (!b) return;
    for (const rb of modes.querySelectorAll('.mv-cost-mode-rb')) rb.checked = rb.value === b.dataset.mode;
    applyCostMode(root);
  });
  costWrap.append(seg, modes);

  const rates = h(doc, 'div', 'mv-cost-rates');
  for (const [key, labelText] of COST_RATES) {
    const lab = h(doc, 'label', 'mv-cost-rate');
    lab.appendChild(h(doc, 'span', 'mv-cost-rate-label', labelText));
    const inp = h(doc, 'input', 'input mv-cost-rate-in');
    inp.type = 'number'; inp.min = '0'; inp.step = '0.01'; inp.placeholder = '0';
    inp.dataset.rate = key;
    lab.appendChild(inp);
    lab.appendChild(h(doc, 'span', 'mv-cost-rate-unit', '$/Mtok'));
    rates.appendChild(lab);
  }
  costWrap.appendChild(rates);
  const pricingField = fieldOf(doc, 'Pricing', costWrap, { tip: TIPS.pricing, names: seg });
  pricingField.classList.add('mv-wide');
  grid.appendChild(pricingField);

  const more = connEl.querySelector('.mv-conn-more');
  if (more) grid.appendChild(more);
  root.appendChild(grid);

  setModelCost(root, model ? model.cost : null);
  root.dataset.engine = engineNow;
  setModelEngine(root, engineNow);
  applyConnectionModeIn(root);
  const msg = h(doc, 'p', 'form-msg mv-editor-msg');
  msg.setAttribute('aria-live', 'polite');
  root.appendChild(msg);

  const btns = h(doc, 'div', 'mv-editor-btns');
  if (steps) btns.appendChild(button(doc, 'Back', { cls: 'btn mv-back' }));
  if (editing) btns.appendChild(button(doc, 'Change where it runs', { variant: 'quiet', cls: 'mv-rewhere' }));
  btns.append(button(doc, 'Cancel', { cls: 'btn mv-cancel' }), button(doc, editing ? 'Save' : 'Add model', { variant: 'primary', cls: 'mv-save' }));
  root.appendChild(btns);
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('input', (e) => {
      if (e.target && e.target.closest && e.target.closest('.mv-id, .mv-env-row')) paintEditorSave(root);
    });
  }
  paintEditorSave(root);
  return root;
}

function defaultTicks(engine, list) {
  const dflt = HARNESS_DEFAULT_EFFORTS[engine];
  return dflt ? list.filter((e) => dflt.includes(e)) : [...list];
}

function effortBoxes(doc, list, selected) {
  return list.map((e) => {
    const lab = h(doc, 'label', 'mv-effort');
    const cb = h(doc, 'input', 'mv-effort-cb');
    cb.type = 'checkbox'; cb.value = e; cb.checked = selected ? selected.has(e) : true;
    lab.appendChild(cb);
    lab.appendChild(h(doc, 'span', null, e));
    return lab;
  });
}

export function setModelEngine(rootEl, engine) {
  const sel = rootEl && rootEl.querySelector('.mv-engine');
  if (!sel) return;
  const next = MODEL_ENGINE_NAMES.includes(engine) ? engine : 'claude';
  sel.value = next;
  paintMarkedSelect(sel.closest('.mdl-picksel'));
  if (rootEl.dataset.engine !== next) {
    let lists = {};
    try { lists = JSON.parse(rootEl.dataset.effortLists || '{}') || {}; } catch { lists = {}; }
    const wrap = rootEl.querySelector('.mv-efforts');
    if (wrap) wrap.replaceChildren(...effortBoxes(rootEl.ownerDocument, lists[next] || [], new Set(defaultTicks(next, lists[next] || []))));
    rootEl.dataset.engine = next;
  }
  const noEnv = next !== 'claude';
  const envField = rootEl.querySelector('.mv-env')?.closest('.mv-field');
  if (envField) envField.hidden = noEnv;
  const signIn = SIGN_IN_ENGINE_NAMES.includes(next);
  const pricing = rootEl.querySelector('.mv-cost-edit')?.closest('.mv-field');
  if (pricing) pricing.hidden = signIn && !engineReportsCost(next) && !CHAT_ENGINE_NAMES.includes(next);
  const effField = rootEl.querySelector('.mv-efforts')?.closest('.mv-field');
  let nextEfforts = [];
  try { nextEfforts = (JSON.parse(rootEl.dataset.effortLists || '{}') || {})[next] || []; } catch { nextEfforts = []; }
  if (effField) effField.hidden = signIn && !nextEfforts.length;
  const idIn = rootEl.querySelector('.mv-id');
  if (idIn) idIn.placeholder = idPlaceholder(next);
  const conn = rootEl.querySelector('.mv-conn');
  if (conn) { conn.dataset.engine = next; applyConnectionMode(conn); }
  paintHarness(rootEl);
  paintEditorSave(rootEl);
}

export function setModelCost(rootEl, cost) {
  const rates = rootEl && rootEl.querySelector('.mv-cost-rates');
  if (!rates) return;
  const mode = !cost ? 'cli' : (cost.free ? 'free' : 'perMtok');
  for (const rb of rootEl.querySelectorAll('.mv-cost-mode-rb')) rb.checked = rb.value === mode;
  const p = cost && cost.perMtok && typeof cost.perMtok === 'object' ? cost.perMtok : {};
  for (const inp of rootEl.querySelectorAll('.mv-cost-rate-in')) {
    const v = p[inp.dataset.rate];
    inp.value = v == null ? '' : String(v);
  }
  applyCostMode(rootEl);
}

export function applyCostMode(rootEl) {
  const rates = rootEl && rootEl.querySelector('.mv-cost-rates');
  if (!rates) return;
  const picked = rootEl.querySelector('.mv-cost-mode-rb:checked');
  const mode = picked ? picked.value : 'cli';
  rates.hidden = mode !== 'perMtok';
  for (const b of rootEl.querySelectorAll('.mv-cost-seg button[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
}

export function makeEnvRow({ doc = globalThis.document } = {}) {
  return envRow(doc);
}

function starterRow(doc, key) {
  const row = makeEnvRow({ doc });
  row.querySelector('.mv-env-key').value = key;
  return row;
}

export function envRowsProblem(rows, { provider = false, endpoint = false } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const names = list.map((r) => String((r && r.key) ?? '').trim()).filter(Boolean);
  if (names.some((k) => k.startsWith('WORCA_'))) return 'WORCA_ names are reserved';
  const owned = provider ? names.find((k) => PROVIDER_ENV_KEYS.includes(k)) : '';
  if (owned) return `${owned} is set by the provider`;
  if (names.some((k, i) => names.indexOf(k) !== i)) return 'Two variables share a name';
  if (list.some((r) => !String((r && r.key) ?? '').trim() && String((r && r.value) ?? '').trim())) return 'Name the variable';
  if (endpoint && !list.some((r) => String((r && r.key) ?? '').trim() === 'ANTHROPIC_BASE_URL' && String((r && r.value) ?? '').trim())) return 'ANTHROPIC_BASE_URL needs a value';
  return '';
}

export function paintEditorSave(ed) {
  if (!ed || !ed.querySelector) return;
  const provider = connectionWhere(ed) === 'provider';
  const endpoint = connectionWhere(ed) === 'env';
  const envField = ed.querySelector('.mv-env')?.closest('.mv-field');
  const rows = [...ed.querySelectorAll('.mv-env .mv-env-row')].map((r) => ({ key: r.querySelector('.mv-env-key')?.value || '', value: r.querySelector('.mv-env-val')?.value || '' }));
  const problem = envField && !envField.hidden ? envRowsProblem(rows, { provider, endpoint }) : '';
  const out = ed.querySelector('.mv-env-problem');
  if (out) { out.textContent = problem; out.hidden = !problem; }
  const note = ed.querySelector('.mv-env-note');
  if (note) {
    note.hidden = !!problem;
    note.textContent = provider ? 'Passed to Claude Code. The provider sets the address, key and model itself.' : 'Passed to Claude Code when this model runs.';
  }
  const save = ed.querySelector('.mv-save');
  if (!save || save.dataset.fbState === 'busy') return;
  const id = (ed.querySelector('.mv-id')?.value || '').trim();
  const taken = ed.dataset.mode !== 'edit' && !!id && (ed.dataset.takenIds || '').split('\n').includes(id.toLowerCase());
  save.disabled = !id || taken || !!problem;
}

export function setFormWhere(ed, where) {
  if (!ed || !ed.querySelector) return;
  const prev = connectionWhere(ed);
  setConnectionWhere(ed, where);
  const now = connectionWhere(ed);
  const wrap = ed.querySelector('.mv-env');
  const keyOf = (row) => (row.querySelector('.mv-env-key')?.value || '').trim();
  if (wrap && now !== prev && now === 'env') {
    const named = new Set([...wrap.querySelectorAll('.mv-env-row')].map(keyOf));
    for (const k of ENDPOINT_ENV_KEYS) if (!named.has(k)) wrap.appendChild(starterRow(ed.ownerDocument, k));
  } else if (wrap && now !== prev && prev === 'env') {
    for (const row of [...wrap.querySelectorAll('.mv-env-row')]) if (ENDPOINT_ENV_KEYS.includes(keyOf(row))) row.remove();
  }
  paintEditorSave(ed);
}

function paintHarness(rootEl) {
  const sel = rootEl.querySelector('.mv-engine');
  const field = sel && sel.closest('.mv-field');
  if (!field) return;
  const where = connectionWhere(rootEl);
  field.hidden = where === 'provider';
  for (const o of sel.options) o.hidden = o.disabled = where === 'env' && o.value !== 'claude';
}

function paintProviderState(rootEl, conn) {
  const word = rootEl.querySelector('.mv-conn-provider-hint');
  if (!word) return;
  const choice = rootEl.querySelector('.mv-conn-provider')?.value || '';
  paintMarkedSelect(rootEl.querySelector('.mv-conn-provider')?.closest('.mdl-picksel'));
  const st = conn._providers && choice ? providerState(conn._providers, choice, { hasModels: true }) : null;
  word.hidden = !st || !st.text;
  word.textContent = st ? st.text : '';
  word.className = `mdl-st mv-conn-provider-hint${st ? ` ${st.tone}` : ''}`;
}

export function collectModelEditor(rootEl) {
  const editing = rootEl.dataset.mode === 'edit';
  const id = editing ? rootEl.dataset.id : (rootEl.querySelector('.mv-id')?.value || '').trim();
  const label = (rootEl.querySelector('.mv-label')?.value || '').trim();
  const boxes = [...rootEl.querySelectorAll('.mv-effort-cb')];
  const efforts = boxes.filter((c) => c.checked).map((c) => c.value);
  const engineValue = rootEl.querySelector('.mv-engine')?.value;
  const engine = MODEL_ENGINE_NAMES.includes(engineValue) ? engineValue : 'claude';
  const isDefault = efforts.join() === defaultTicks(engine, boxes.map((c) => c.value)).join();
  const copyFrom = editing ? '' : rootEl.dataset.copyFrom || '';

  const env = {};
  const seen = new Set();
  for (const row of rootEl.querySelectorAll('.mv-env-row')) {
    const k = (row.querySelector('.mv-env-key')?.value || '').trim();
    const v = row.querySelector('.mv-env-val')?.value ?? '';
    if (!k) continue;
    seen.add(k);
    env[k] = v;
  }
  if (editing) {
    for (const k of (rootEl.dataset.envKeys || '').split('\n').filter(Boolean)) {
      if (!seen.has(k)) env[k] = null;
    }
  }

  const mode = rootEl.querySelector('.mv-cost-mode-rb:checked')?.value || 'cli';
  let cost = null;
  if (mode === 'free') cost = { free: true };
  else if (mode === 'perMtok') {
    const perMtok = {};
    for (const inp of rootEl.querySelectorAll('.mv-cost-rate-in')) {
      const raw = (inp.value ?? '').trim();
      if (raw !== '') perMtok[inp.dataset.rate] = Number(raw);
    }
    cost = { perMtok };
  }

  const { upstream } = collectConnection(rootEl);
  const sentEnv = engine !== 'claude' ? {} : env;
  const masked = Object.values(sentEnv).some(isMaskedEcho) || isMaskedEcho(upstream && upstream.apiKey);

  const body = {
    ...(editing ? {} : { id }),
    ...(!editing && engine !== 'claude' ? { engine } : {}),
    label,
    efforts: isDefault ? [] : efforts,
    env: sentEnv,
    cost,
    ...(upstream === undefined || (!editing && upstream === null) ? {} : { upstream }),
    ...(copyFrom && masked ? { copyFrom } : {}),
  };
  return { id: editing ? id : null, body };
}

export function applyConnectionModeIn(rootEl) {
  const conn = rootEl && rootEl.querySelector && rootEl.querySelector('.mv-conn');
  if (!conn) return;
  applyConnectionMode(conn);
  const where = connectionWhere(conn);
  const creating = rootEl.dataset.mode !== 'edit';
  if (creating && rootEl.dataset.engine && !wheresFor(rootEl.dataset.engine).includes(where)) setModelEngine(rootEl, 'claude');
  paintHarness(rootEl);
  const idIn = rootEl.querySelector('.mv-id');
  const upstreamId = (conn.querySelector('.mv-conn-model')?.value || '').trim();
  if (creating && idIn && idIn.dataset.auto !== 'off' && where === 'provider' && upstreamId) {
    idIn.value = suggestModelHandle(upstreamId, conn.dataset.provider || 'openai');
    idIn.dataset.auto = 'on';
  }
  paintProviderState(rootEl, conn);
  paintEditorSave(rootEl);
}

export function renderExportWizard(globals, { doc = globalThis.document } = {}) {
  const root = h(doc, 'section', 'card mv-editor mvx');
  const head = h(doc, 'div', 'mvx-head');
  head.appendChild(h(doc, 'h3', 'mv-editor-title', 'Share as plugin'));
  const close = h(doc, 'button', 'btn btn-quiet btn-sm btn-icon mdl-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.appendChild(icon(doc, 'x', 16));
  head.appendChild(close);
  root.appendChild(head);

  const step = (title, name, tip) => {
    const s = h(doc, 'div', 'mvx-step');
    s.appendChild(h(doc, 'h4', 'mvx-step-title', title));
    if (tip) s.appendChild(infoTip(doc, name, tip));
    root.appendChild(s);
    return s;
  };

  const pick = step('1 Models', 'Models', 'Only your global models can be shared.');
  if (globals.length) {
    const list = h(doc, 'div', 'mvx-models');
    for (const m of globals) {
      const lab = h(doc, 'label', 'mvx-model opt-row');
      const cb = h(doc, 'input', 'mvx-model-cb');
      cb.type = 'checkbox'; cb.value = m.id;
      cb.dataset.envKeys = Object.keys(m.env || {}).join('\n');
      lab.append(cb, modelMark(doc, m, 'sm'), h(doc, 'span', 'opt-name', displayName(m)));
      list.appendChild(lab);
    }
    pick.appendChild(list);
  } else pick.appendChild(h(doc, 'div', 'hist-empty', 'No global models to share yet.'));

  const shareEnvRow = (key) => {
    const row = h(doc, 'div', 'mvx-env-row');
    row.dataset.key = key;
    row.appendChild(h(doc, 'span', 'mono mvx-env-key', key));
    const credential = SECRETISH_RE.test(key);
    if (credential) row.appendChild(h(doc, 'span', 'badge mvx-warn', 'Looks like a credential'));
    const seg = h(doc, 'div', 'seg mvx-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', key);
    const sel = h(doc, 'select', 'select mvx-mode');
    sel.hidden = true;
    for (const [v, label] of [['include', 'Include value'], ['secret', 'Require at install'], ['omit', 'Omit']]) {
      const opt = h(doc, 'option', null, label);
      opt.value = v;
      sel.appendChild(opt);
      const b = h(doc, 'button', null, label);
      b.type = 'button';
      b.dataset.mode = v;
      seg.appendChild(b);
    }
    sel.value = credential ? 'secret' : 'include';
    const paint = () => {
      for (const b of seg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.mode === sel.value));
    };
    seg.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('button[data-mode]') : null;
      if (!b || b.dataset.mode === sel.value) return;
      sel.value = b.dataset.mode;
      const ev = doc.createEvent('Event');
      ev.initEvent('change', true, false);
      sel.dispatchEvent(ev);
    });
    sel.addEventListener('change', paint);
    paint();
    row.append(seg, sel);
    return row;
  };

  const envKeys = [...new Set(globals.flatMap((m) => Object.keys(m.env || {})))];
  const pol = step('2 Env vars', 'Env vars',
    'Include value commits the stored value to the plugin (it will live in a git repo). ' +
    'Require at install strips it: teammates are prompted once and the value stays on their machine.');
  if (envKeys.length) {
    const list = h(doc, 'div', 'mvx-envs');
    for (const k of envKeys) list.appendChild(shareEnvRow(k));
    pol.appendChild(list);
  } else pol.appendChild(h(doc, 'small', 'hint', 'No env vars on your models. Nothing to decide.'));

  const meta = step('3 Plugin');
  const fields = h(doc, 'div', 'mvx-fields');
  const field = (labelText, cls, placeholder, { tip = '', wide = false } = {}) => {
    const input = h(doc, 'input', `input ${cls}`);
    input.type = 'text'; input.placeholder = placeholder;
    const wrap = fieldOf(doc, labelText, input, { tip });
    if (wide) wrap.classList.add('mvx-wide');
    fields.appendChild(wrap);
    return input;
  };
  const name = field('Plugin name', 'mvx-name', 'team-models', { tip: 'Kebab-case: it becomes the folder name and the install name.' });
  field('Version', 'mvx-version', '0.1.0');
  field('Description', 'mvx-desc', 'What these models are for', { wide: true });
  const dest = field('Destination folder', 'mvx-dest', '~/dev/team-models',
    { wide: true, tip: 'Must be new or empty. The scaffold goes here. Run git init + push it to share.' });
  meta.appendChild(fields);

  const msg = h(doc, 'p', 'form-msg mvx-msg');
  msg.setAttribute('aria-live', 'polite');
  root.appendChild(msg);
  const btns = h(doc, 'div', 'mv-editor-btns');
  const cancel = h(doc, 'button', 'btn mvx-cancel', 'Cancel');
  cancel.type = 'button';
  const go = h(doc, 'button', 'btn btn-primary mvx-export', 'Export scaffold');
  go.type = 'button';
  btns.append(cancel, go);
  root.appendChild(btns);

  const paintExport = () => {
    const ticked = [...root.querySelectorAll('.mvx-model-cb')].some((cb) => cb.checked);
    go.disabled = !ticked || !name.value.trim() || !dest.value.trim();
  };
  root.addEventListener('change', paintExport);
  root.addEventListener('input', paintExport);
  paintExport();
  return root;
}

export function collectExportWizard(rootEl) {
  const modes = {};
  for (const row of rootEl.querySelectorAll('.mvx-env-row')) {
    modes[row.dataset.key] = row.querySelector('.mvx-mode')?.value || 'include';
  }
  const models = [...rootEl.querySelectorAll('.mvx-model-cb')]
    .filter((cb) => cb.checked)
    .map((cb) => ({
      id: cb.value,
      env: Object.fromEntries((cb.dataset.envKeys || '').split('\n').filter(Boolean)
        .map((k) => [k, modes[k] || 'include'])),
    }));
  const val = (cls) => (rootEl.querySelector(`.${cls}`)?.value || '').trim();
  return {
    name: val('mvx-name'),
    description: val('mvx-desc'),
    ...(val('mvx-version') ? { version: val('mvx-version') } : {}),
    dest: val('mvx-dest'),
    models,
  };
}

export function deleteRefsSummary(id, refs) {
  if (refs && refs.predefinedShadow) {
    return `Remove the override of built-in "${id}"? The built-in entry comes back; nothing else changes.`;
  }
  const list = (key) => (refs && Array.isArray(refs[key]) ? refs[key] : []);
  const jobs = list('jobs');
  const defrag = !!(refs && refs.memoryDefrag) && !jobs.some((j) => j && j.engine === 'claude' && j.key === 'memoryDefrag');
  const n = jobs.length + list('steps').length + list('nodes').length + (defrag ? 1 : 0);
  if (!n) return `Delete model "${id}"? No job uses it.`;
  return n === 1
    ? `Delete model "${id}"? This also clears 1 job that uses it.`
    : `Delete model "${id}"? This also clears ${n} jobs that use it.`;
}
