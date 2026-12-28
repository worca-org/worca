import { modelGroups, effortsOn, HARNESS_EFFORTS } from '../../../src/shared/connections.mjs';
import { CLI_DECIDES, isCliDecides } from '../../../src/shared/model-roles.mjs';
import { displayName } from './catalogue-model.mjs';
import { splitModels } from './model-family.mjs';
import { modelMark } from './brand-marks.mjs';
import { placeFlyout } from '../side-flyout.mjs';
import { checkMark } from '../ask/composer-parts.mjs';
import { openPicker } from './open-picker.mjs';
import { h as make } from '../dom.mjs';

const str = (v) => (typeof v === 'string' && v ? v : '');
const modelOf = (value) => (value && typeof value === 'object' ? str(value.model) : '');
const effortOf = (value) => (value && typeof value === 'object' ? str(value.effort) : '');
const rowsOf = (catalog) => (Array.isArray(catalog) ? catalog : []).filter((m) => m && typeof m.id === 'string' && m.id);
const harnessEfforts = (engine) => [...(HARNESS_EFFORTS[engine || 'claude'] || [])];
const shape = (model, effort) => (model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : null);
const withUpstream = (m) => ({ ...m, upstream: m.upstream || (m.upstreamModel ? { model: m.upstreamModel } : undefined) });
const missingText = (id) => `${id} (not in the catalog)`;

export function modelName(m) {
  if (!m || typeof m !== 'object') return '';
  return displayName(withUpstream(m));
}

export function splitForPicker(catalog, engine, current = '') {
  return splitModels(rowsOf(catalog), { current, engine: engine || 'claude', blocked: 'row' });
}

export function pickerItems({ catalog, engine, value = null, clearLabel, decideLabel = '', modelOnly = false, allowEffortOnly = false, effortRow = true, pane = 'main' }) {
  const rows = rowsOf(catalog);
  const model = modelOf(value);
  const effort = effortOf(value);
  const entry = model ? rows.find((m) => m.id === model) || null : null;
  const efforts = entry ? effortsOn(entry, engine) : harnessEfforts(engine);
  const item = (label, extra = {}) => ({ kind: 'item', label, tick: false, disabled: false, ...extra });
  const sep = () => ({ kind: 'sep', label: '', tick: false, disabled: false });
  const back = (label) => item(label, { back: true, act: { type: 'pane', pane: 'main' } });
  const byConnection = (models) => {
    const groups = modelGroups(models, { engine: engine || 'claude' });
    const out = [];
    for (const g of groups) {
      if (groups.length > 1) out.push({ kind: 'head', label: g.label, tick: false, disabled: false });
      for (const m of g.models) {
        out.push(item(modelName(m), { tick: m.id === model, disabled: !!m.blocked, ...(m.blocked ? { hint: m.hint } : {}), model: m, act: { type: 'model', id: m.id } }));
      }
    }
    return out;
  };
  if (pane === 'effort') {
    return [
      back('Effort'), sep(),
      item('Model default', { tick: !effort, act: { type: 'effort', effort: '' } }),
      ...efforts.map((e) => item(e, { tick: e === effort, act: { type: 'effort', effort: e } })),
    ];
  }
  const split = splitForPicker(rows, engine, model);
  if (pane === 'more') return [back('Models'), sep(), ...byConnection(split.rest)];
  const decides = isCliDecides(value);
  const out = str(clearLabel) ? [item(str(clearLabel), { tick: !decides && !model && !effort, act: { type: 'clear' } })] : [];
  if (str(decideLabel)) out.push(item(str(decideLabel), { tick: decides, act: { type: 'cli' } }));
  if (out.length) out.push(sep());
  if (model && !entry) out.push(item(missingText(model), { tick: true, act: { type: 'model', id: model } }));
  out.push(...byConnection(split.primary));
  if (effortRow || split.rest.length) out.push(sep());
  const unsupported = modelOnly || !efforts.length;
  if (effortRow) out.push(item('Effort', {
    next: true,
    hint: unsupported ? 'not supported' : effort || 'Model default',
    disabled: unsupported || (!model && !allowEffortOnly),
    act: { type: 'pane', pane: 'effort' },
  }));
  if (split.rest.length) out.push(item('More models', { next: true, act: { type: 'pane', pane: 'more' } }));
  return out;
}

export function applyPick(value, act, { catalog, engine, modelOnly = false, allowEffortOnly = false } = {}) {
  const model = modelOf(value);
  const effort = effortOf(value);
  const type = act && typeof act === 'object' ? act.type : '';
  if (type === 'clear') return null;
  if (type === 'cli') return { ...CLI_DECIDES };
  if (type === 'model' && str(act.id)) {
    if (modelOnly || !effort) return shape(act.id, '');
    const entry = rowsOf(catalog).find((m) => m.id === act.id);
    if (!entry && act.id === model) return shape(model, effort);
    return shape(act.id, entry && effortsOn(entry, engine).includes(effort) ? effort : '');
  }
  if (type === 'effort') {
    if (modelOnly || (!model && !allowEffortOnly)) return value;
    return shape(model, str(act.effort));
  }
  return value;
}

export function pickLabel(value, catalog) {
  const model = modelOf(value);
  const effort = effortOf(value);
  if (!model) return { model: null, text: '', effort, missing: false };
  const entry = rowsOf(catalog).find((m) => m.id === model);
  return entry ? { model: entry, text: modelName(entry), effort, missing: false } : { model: null, text: missingText(model), effort, missing: true };
}

function offTitle(item, { model, modelOnly }) {
  if (item.model) return str(item.model.signInMessage) || 'Its provider is not set up yet. Set it up on the Providers tab.';
  if (item.hint === 'not supported') {
    if (modelOnly) return 'This job takes a model only, with no effort.';
    return model ? 'This model takes no reasoning effort.' : 'This harness takes no reasoning effort.';
  }
  return 'Pick a model to change the effort.';
}

function itemNode(doc, item, ctx, onAct) {
  if (item.kind === 'sep') {
    const d = make(doc, 'div', 'ask-pop-divider');
    d.setAttribute('role', 'separator');
    return d;
  }
  if (item.kind === 'head') return make(doc, 'div', 'ask-pop-subgroup', item.label);
  const act = item.act || {};
  const cls = item.back ? 'ask-pane-back'
    : item.next ? (act.pane === 'effort' ? 'ask-effort-row' : 'ask-more-models')
      : act.type === 'effort' ? 'ask-effort-item' : 'ask-model-item';
  const b = make(doc, 'button', `menu-item ask-pop-item ${cls}`);
  b.type = 'button';
  b.setAttribute('role', 'menuitem');
  b.tabIndex = -1;
  if (item.back) b.append(make(doc, 'span', null, `‹ ${item.label}`));
  else if (item.next) {
    b.append(make(doc, 'span', null, item.label));
    if (item.hint) b.append(make(doc, 'span', 'ask-pop-row-value', item.hint));
    if (!item.disabled) b.append(make(doc, 'span', 'ask-pop-row-chev', '›'));
  } else {
    if (item.model) b.append(modelMark(doc, withUpstream(item.model), 'sm'));
    b.append(make(doc, 'span', 'ask-model-name', item.label));
    if (item.hint) b.append(make(doc, 'span', 'ask-pop-row-value', item.hint));
    if (item.tick) b.append(checkMark(doc));
  }
  if (item.tick) b.dataset.ticked = '';
  if (item.disabled) {
    b.disabled = true;
    b.title = offTitle(item, ctx);
  }
  b.addEventListener('click', () => { if (!b.disabled) onAct(act); });
  return b;
}

export function openModelPicker({ doc, win, anchor, catalog, engine, value, clearLabel, decideLabel = '', modelOnly = false, allowEffortOnly = false, effortRow = true, onPick }) {
  const view = win || doc.defaultView;
  const opts = { catalog, engine, value: value ?? null, clearLabel, decideLabel, modelOnly: !!modelOnly, allowEffortOnly: !!allowEffortOnly, effortRow };
  const ctx = { model: modelOf(value), modelOnly: !!modelOnly };
  const root = make(doc, 'div', 'menu ask-pop ask-pop-model mdl-pick-pop');
  root.setAttribute('role', 'menu');

  const enabled = () => [...root.querySelectorAll('[role="menuitem"]:not([disabled])')];
  const focusItem = (b) => {
    if (!b) return;
    for (const x of root.querySelectorAll('[role="menuitem"]')) x.tabIndex = -1;
    b.tabIndex = 0;
    try { b.focus(); } catch {}
  };
  const place = () => placeFlyout(root, anchor, { mode: 'below', win: view });
  let shell = null;

  function onAct(act) {
    if (act.type === 'pane') {
      draw(act.pane);
      focusItem(enabled()[0]);
      return;
    }
    const next = applyPick(opts.value, act, opts);
    shell.pick(() => { if (typeof onPick === 'function') onPick(next); });
  }

  function draw(pane) {
    root.replaceChildren(...pickerItems({ ...opts, pane }).map((item) => itemNode(doc, item, ctx, onAct)));
    place();
  }

  root.addEventListener('keydown', (e) => {
    const list = enabled();
    if (!list.length) return;
    const at = list.indexOf(doc.activeElement);
    const go = (i) => focusItem(list[(i + list.length) % list.length]);
    if (e.key === 'ArrowDown') { e.preventDefault(); go(at + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(at < 0 ? -1 : at - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(list.length - 1); }
    else if ((e.key === 'Enter' || e.key === ' ') && at >= 0) { e.preventDefault(); list[at].click(); }
  });

  shell = openPicker({ doc, win: view, anchor, root, place });
  if (!shell) return { close() {} };
  draw('main');
  focusItem(enabled().find((b) => 'ticked' in b.dataset) || enabled()[0]);
  return { close: () => shell.close(false) };
}
