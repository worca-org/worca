import { button, h as el } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { ENDPOINT_PRESETS, OPENROUTER_PRESET, infoTip, wheresFor } from '../bridge-view.mjs';
import { providerState } from './provider-state.mjs';
import { renderHarnessTiles } from './harness-tiles.mjs';
import { markedSelect, markTile } from './brand-marks.mjs';
import { PROVIDER_LABELS } from '../../../src/shared/connections.mjs';

export const ADD_PROVIDERS = Object.freeze(['copilot', 'openrouter', 'openai', 'anthropic']);
export const ADD_PROVIDER_LABELS = Object.freeze({ ...PROVIDER_LABELS, openrouter: 'OpenRouter' });
const CODEX_PROVIDERS = Object.freeze(ADD_PROVIDERS.filter((p) => p === 'openrouter' || p === 'openai'));
const providersFor = (engine) => (engine === 'codex' ? CODEX_PROVIDERS : ADD_PROVIDERS);

const WHERE_CARDS = Object.freeze([
  Object.freeze({ where: 'provider', icon: 'cloud', title: 'A provider', text: ADD_PROVIDERS.map((p) => ADD_PROVIDER_LABELS[p]).join(', ') }),
  Object.freeze({ where: 'signin', icon: 'key', title: 'A sign-in', text: 'A CLI you are signed in to, such as Claude Code' }),
  Object.freeze({ where: 'env', icon: 'terminal', title: 'A custom endpoint', text: 'Set by env vars. Claude Code only' }),
]);
const WHERES = Object.freeze(WHERE_CARDS.map((c) => c.where));
const PRESET_LABELS = Object.freeze({ gemini: 'Gemini', qwen: 'Qwen' });

let fieldSeq = 0;

function stepNames(doc, current) {
  const ol = el(doc, 'ol', 'mdl-steps');
  ol.setAttribute('aria-label', 'Steps');
  ['1 Where it runs', '2 The model'].forEach((name, i) => {
    const li = el(doc, 'li', null, name);
    if (i + 1 === current) li.setAttribute('aria-current', 'step');
    ol.appendChild(li);
  });
  return ol;
}

function headOf(doc, step, { steps = true, title = '' } = {}) {
  const head = el(doc, 'div', 'mdl-add-head');
  head.appendChild(el(doc, 'h3', 'mv-editor-title', title || 'Add model'));
  if (steps) head.appendChild(stepNames(doc, step));
  const close = button(doc, null, { size: 'sm', variant: 'quiet', cls: 'btn-icon mdl-close' });
  close.setAttribute('aria-label', 'Close');
  close.appendChild(icon(doc, 'x', 16));
  head.appendChild(close);
  return head;
}

function screenOf(doc, step) {
  const root = el(doc, 'section', 'card mdl-add');
  root.dataset.step = String(step);
  return root;
}

function providerSelect(doc, provider, offered = ADD_PROVIDERS) {
  const sel = el(doc, 'select', 'select mdl-add-provider');
  for (const p of offered) {
    const o = el(doc, 'option', null, ADD_PROVIDER_LABELS[p]);
    o.value = p;
    sel.appendChild(o);
  }
  sel.value = offered.includes(provider) ? provider : offered[0];
  return sel;
}

function providerPart(doc, root, provider, providers, offered) {
  const field = el(doc, 'div', 'mv-field mdl-add-pfield');
  const sel = providerSelect(doc, provider, offered);
  sel.id = `mdl-add-provider-${++fieldSeq}`;
  const label = el(doc, 'label', 'mv-field-label', 'Provider');
  label.htmlFor = sel.id;
  const row = el(doc, 'div', 'mdl-add-prow');
  row.appendChild(markedSelect(doc, sel, 'provider'));
  const paint = () => {
    row.querySelector('.mdl-st')?.remove();
    if (!providers) return;
    const s = providerState(providers, sel.value, { hasModels: true });
    row.appendChild(el(doc, 'span', `mdl-st ${s.tone}`, s.text));
  };
  sel.addEventListener('change', () => {
    root.dataset.provider = sel.value;
    paint();
  });
  paint();
  field.append(label, row);
  return field;
}

function harnessPart(doc, root, { engines, engine, locks }) {
  const field = el(doc, 'div', 'mv-field mdl-add-hfield');
  const tiles = renderHarnessTiles(doc, { engines, picked: engine, locks, label: 'Harness' });
  const pressed = tiles.querySelector('.mdl-hx-t[aria-pressed="true"]');
  if (pressed) root.dataset.engine = pressed.dataset.engine;
  tiles.addEventListener('click', (e) => {
    const tile = e.target.closest && e.target.closest('.mdl-hx-t');
    if (tile && !tile.disabled) root.dataset.engine = tile.dataset.engine;
  });
  const label = el(doc, 'span', 'mv-field-label', 'Harness');
  label.setAttribute('aria-hidden', 'true');
  field.append(label, tiles);
  return field;
}

function whereCard(doc, card, { checked, disabled, text = card.text }) {
  const b = button(doc, null, { cls: 'mdl-opt' });
  b.setAttribute('role', 'radio');
  b.dataset.where = card.where;
  b.setAttribute('aria-checked', String(checked));
  b.tabIndex = checked ? 0 : -1;
  b.disabled = disabled;
  const kind = el(doc, 'span', 'mdl-opt-kind');
  kind.appendChild(icon(doc, card.icon, 18));
  b.append(kind, el(doc, 'span', 'mdl-opt-t', card.title), el(doc, 'span', 'mdl-opt-d', text));
  return b;
}

export function renderAddStep1(state, { doc = globalThis.document, providers = null, engines = null, locks = [], fixedEngine = '', title = '' } = {}) {
  const s = state || {};
  const allowed = fixedEngine ? wheresFor(fixedEngine) : WHERES;
  const where = WHERES.includes(s.where) && allowed.includes(s.where) ? s.where : 'signin';
  const offered = providersFor(fixedEngine);
  const provider = offered.includes(s.provider) ? s.provider : offered[0];
  const engine = fixedEngine || s.engine || 'claude';

  const root = screenOf(doc, 1);
  root.dataset.where = where;
  root.dataset.provider = provider;
  root.dataset.engine = engine;
  if (fixedEngine) root.dataset.fixedEngine = fixedEngine;
  root.appendChild(headOf(doc, 1, { steps: !fixedEngine, title }));

  const main = el(doc, 'div', 'mdl-add-main');
  const group = el(doc, 'div', 'mdl-opts');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Where it runs');
  const offeredText = offered.map((p) => ADD_PROVIDER_LABELS[p]).join(', ');
  const cards = WHERE_CARDS.map((card) => whereCard(doc, card, {
    checked: card.where === where, disabled: !allowed.includes(card.where), text: card.where === 'provider' ? offeredText : card.text,
  }));
  group.append(...cards);

  const parts = {
    provider: providerPart(doc, root, provider, providers, offered),
    signin: fixedEngine ? null : harnessPart(doc, root, { engines, engine, locks }),
    env: null,
  };
  const partHost = el(doc, 'div', 'mdl-add-part');
  const show = (w) => {
    const part = parts[w];
    partHost.replaceChildren(...(part ? [part] : []));
    partHost.hidden = !part;
  };
  const pick = (card) => {
    root.dataset.where = card.dataset.where;
    for (const c of cards) {
      const on = c === card;
      c.setAttribute('aria-checked', String(on));
      c.tabIndex = on ? 0 : -1;
    }
    show(card.dataset.where);
  };
  for (const card of cards) card.addEventListener('click', () => { if (!card.disabled) pick(card); });
  group.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const enabled = cards.filter((c) => !c.disabled);
    const at = enabled.findIndex((c) => c.getAttribute('aria-checked') === 'true');
    const next = enabled[(at + step + enabled.length) % enabled.length];
    if (!next) return;
    e.preventDefault();
    pick(next);
    next.focus();
  });
  show(where);
  main.append(group, partHost);
  root.appendChild(main);

  const foot = el(doc, 'div', 'mdl-add-foot mv-editor-btns');
  foot.append(button(doc, 'Cancel', { cls: 'btn mv-cancel' }), button(doc, fixedEngine ? 'Continue' : 'Next', { variant: 'primary', cls: 'mdl-next' }));
  root.appendChild(foot);
  return root;
}

export function collectAddStep1(root) {
  const d = (root && root.dataset) || {};
  const card = root && root.querySelector('.mdl-opt[aria-checked="true"]');
  const sel = root && root.querySelector('select.mdl-add-provider');
  const tile = root && root.querySelector('.mdl-hx-t[aria-pressed="true"]');
  return {
    where: (card && card.dataset.where) || d.where || 'signin',
    provider: (sel && sel.value) || d.provider || ADD_PROVIDERS[0],
    engine: (tile && tile.dataset.engine) || d.engine || 'claude',
  };
}

function withId(node, id) {
  node.id = id;
  node.classList.add(id);
  return node;
}

function textInput(doc, id, placeholder, value = '') {
  const input = withId(el(doc, 'input', 'input'), id);
  input.type = 'text';
  input.placeholder = placeholder;
  input.value = value;
  return input;
}

function tippedLabelField(doc, cls, labelText, forId, tip, body) {
  const field = el(doc, 'div', `mv-field ${cls}`);
  const row = el(doc, 'div', 'label-row');
  const label = el(doc, 'label', 'mv-field-label', labelText);
  label.htmlFor = forId;
  row.append(label, infoTip(doc, labelText, tip));
  field.append(row, body);
  return field;
}

function endpointRow(doc, baseUrl) {
  const box = el(doc, 'div', 'mdl-add-src');
  const base = textInput(doc, 'mimp-base', 'http://127.0.0.1:11434/v1', baseUrl);
  const line = el(doc, 'span', 'mimp-base-row');
  line.append(base, withId(button(doc, 'List models', { cls: 'btn' }), 'mimp-list'));
  const presets = el(doc, 'span', 'mimp-presets');
  for (const name of Object.keys(ENDPOINT_PRESETS)) {
    const b = button(doc, PRESET_LABELS[name] || name, { size: 'sm', variant: 'quiet', cls: 'mimp-preset' });
    b.dataset.preset = name;
    presets.appendChild(b);
  }
  const baseBody = el(doc, 'div', 'mdl-add-base');
  baseBody.append(line, presets);
  box.appendChild(tippedLabelField(doc, 'mdl-add-basefield', 'Base URL', 'mimp-base',
    'llama.cpp, Ollama, LM Studio, vLLM or a gateway, on this machine or your network, or a hosted API such as Gemini or Qwen.',
    baseBody));
  const key = textInput(doc, 'mimp-key', ENDPOINT_PRESETS.gemini.keyRef);
  key.autocomplete = 'off';
  key.spellcheck = false;
  box.appendChild(tippedLabelField(doc, 'mdl-add-keyfield', 'API key (optional)', 'mimp-key',
    'For an endpoint that is not the OpenAI-compatible provider\'s: stored on each imported model. A ${VAR} keeps the key itself out of settings.json. The provider\'s own key is only ever sent to its own host.',
    key));
  return box;
}

export function renderAddStep2(state, { doc = globalThis.document, providers = null } = {}) {
  const s = state || {};
  const provider = ADD_PROVIDERS.includes(s.provider) ? s.provider : ADD_PROVIDERS[0];
  const engine = s.engine === 'opencode' || s.engine === 'gemini' ? s.engine : '';
  const root = screenOf(doc, 2);
  root.dataset.provider = provider;
  if (engine) root.dataset.engine = engine;
  root.appendChild(headOf(doc, 2));

  const main = el(doc, 'div', 'mdl-add-main');
  const bar = el(doc, 'div', 'mdl-add-bar');
  const filter = withId(el(doc, 'input', 'input'), 'mimp-filter');
  filter.type = 'search';
  filter.dataset.dirtyIgnore = '';
  filter.setAttribute('aria-label', 'Filter the listed models');
  filter.placeholder = 'Filter by model, id or vendor';
  if (engine) {
    const tag = el(doc, 'span', 'mdl-add-source');
    tag.setAttribute('aria-hidden', 'true');
    tag.append(markTile(doc, { kind: 'harness', key: engine, size: 'sm' }), el(doc, 'span', 'mdl-add-source-t', engine === 'gemini' ? 'Antigravity (AGY)' : 'OpenCode'));
    bar.append(tag, filter, button(doc, 'Enter an id instead', { variant: 'quiet', cls: 'mdl-manual' }));
  } else {
    const sel = providerSelect(doc, provider);
    sel.setAttribute('aria-label', 'Provider');
    bar.append(markedSelect(doc, sel, 'provider'), filter, button(doc, 'Enter an id instead', { variant: 'quiet', cls: 'mdl-manual' }));
  }
  main.appendChild(bar);
  if (!engine && provider === 'openai') main.appendChild(endpointRow(doc, s.baseUrl || providers?.openai?.baseUrl || ''));
  const msg = withId(el(doc, 'p', 'form-msg'), 'mimp-msg');
  msg.setAttribute('aria-live', 'polite');
  main.appendChild(msg);
  main.appendChild(withId(el(doc, 'div'), 'mimp-body'));
  const shown = el(doc, 'p', 'hint mdl-add-shown');
  shown.hidden = true;
  main.appendChild(shown);
  const blocked = el(doc, 'div', 'mdl-add-blocked');
  blocked.hidden = true;
  blocked.append(el(doc, 'span', 'mdl-st'), button(doc, null, { size: 'sm', cls: 'mdl-add-fix' }));
  main.appendChild(blocked);
  root.appendChild(main);

  const foot = el(doc, 'div', 'mdl-add-foot mv-editor-btns');
  const go = withId(button(doc, 'Add models', { variant: 'primary' }), 'mimp-go');
  go.disabled = true;
  foot.append(el(doc, 'span', 'mdl-add-note', ''), button(doc, 'Back', { cls: 'btn mv-back' }), go);
  root.appendChild(foot);
  return root;
}

export function addStep2Plan(provider, providers, { baseUrl = '', engine = '' } = {}) {
  if (engine === 'opencode') return { kind: 'list', source: 'opencode' };
  if (engine === 'gemini') return { kind: 'list', source: 'gemini' };
  if (provider === 'copilot' || provider === 'openrouter') {
    const s = providerState(providers, provider, { hasModels: true });
    if (s.tone === 'ok') {
      return provider === 'copilot'
        ? { kind: 'list', source: 'copilot' }
        : { kind: 'list', source: 'endpoint', baseUrl: OPENROUTER_PRESET.baseUrl, auto: true };
    }
    return { kind: 'blocked', text: s.text, fix: s.fix || (provider === 'copilot' ? 'Sign in' : 'Set key'), row: provider };
  }
  if (provider === 'openai') {
    const url = baseUrl || providers?.openai?.baseUrl || '';
    return { kind: 'list', source: 'endpoint', baseUrl: url, auto: !!url };
  }
  return { kind: 'nolist', text: 'No list to pick from' };
}

export function paintAddList(root) {
  const line = root && root.querySelector('.mdl-add-shown');
  const sheet = root && root.querySelector('.mimp-body .mvi');
  const rows = sheet ? [...sheet.querySelectorAll('tbody tr[data-id]')] : [];
  const seen = rows.filter((tr) => !tr.classList.contains('is-filtered'));
  if (line) {
    line.hidden = !rows.length;
    line.textContent = rows.length ? `${seen.length} of ${rows.length} shown` : '';
  }
  const all = sheet && sheet.querySelector('.mvi-all');
  if (!all) return;
  const boxes = seen.map((tr) => tr.querySelector('.mvi-cb')).filter((c) => c && !c.disabled);
  const ticked = boxes.filter((c) => c.checked).length;
  all.checked = boxes.length > 0 && ticked === boxes.length;
  all.indeterminate = ticked > 0 && ticked < boxes.length;
}

export function paintAddSelection(root, n) {
  const count = Math.max(0, Math.floor(Number(n)) || 0);
  const note = root && root.querySelector('.mdl-add-note');
  const go = root && root.querySelector('.mimp-go');
  if (note) note.textContent = count ? `${count} selected` : '';
  if (go) {
    go.textContent = count === 1 ? 'Add 1 model' : count ? `Add ${count} models` : 'Add models';
    go.disabled = !count;
  }
}
