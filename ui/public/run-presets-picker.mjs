import { PRESET_LIMITS, checkPresetName } from '../../src/shared/run-presets.mjs';
import { presetEngineName, UNKNOWN_ENGINE_LABEL } from './run-presets-names.mjs';
import { overPick } from '../../src/shared/graph/role-slots.mjs';
import { DEFAULT_WORKFLOW_ID } from '../../src/shared/workflow-capabilities.mjs';

export const BROKEN_SCOPE_HINT = 'Edit the preset\'s scope in Settings › Presets';
export const BROKEN_SCOPE_HINT_SIMPLE = 'Delete the preset from the Preset menu, or switch to Advanced to edit its scope';

export function presetMenuGroups(presets, names = {}) {
  const groups = new Map([['global', { label: 'Any project', items: [] }]]);
  for (const p of presets) {
    const key = p.scope.kind === 'global' ? 'global' : `${p.scope.kind}:${p.scope.ref}`;
    if (!groups.has(key)) groups.set(key, { label: names[key] || p.scope.ref, items: [] });
    groups.get(key).items.push(p);
  }
  return [...groups.values()].filter((g) => g.items.length);
}

export function presetNodePick(patch, def = {}) {
  const pick = {};
  const model = patch.model || def.model || '';
  if (model) {
    pick.model = model;
    pick.effort = patch.model ? (patch.effort || '') : (def.effort || '');
    const engine = patch.model ? patch.engine : def.engine;
    if (typeof engine === 'string' && engine) pick.engine = engine;
  }
  for (const k of ['fanOut', 'askQuestions']) {
    if (typeof patch[k] === 'boolean') pick[k] = patch[k];
    else if (patch[k] === null) pick[k] = !!def[k];
  }
  const sub = patch.subagentModel || def.subagentModel || '';
  if (sub) pick.subagentModel = sub;
  return pick;
}

export function presetHiddenItems(setup) {
  const items = [];
  const n = Object.values(setup?.overlay?.nodes || {}).filter((p) => p && typeof p.model === 'string' && p.model).length;
  if (n) items.push(n === 1 ? '1 agent pick' : `${n} agent picks`);
  const w = Object.keys(setup?.overlay?.wires || {}).length;
  if (w) items.push(w === 1 ? '1 loop budget' : `${w} loop budgets`);
  if (setup?.nightMode) items.push('Away mark');
  const o = (setup?.mcpOptOut || []).length;
  if (o) items.push(o === 1 ? '1 Sets opt-out' : `${o} Sets opt-outs`);
  if (setup?.engine && setup.engine !== 'claude') {
    const label = presetEngineName(setup.engine);
    items.push(label === UNKNOWN_ENGINE_LABEL ? label : `${label} engine`);
  }
  if (setup?.noCheckoutSettings) items.push('Checkout settings not loaded');
  if (setup?.mock) items.push('Mock mode');
  return items;
}

export function renderBrokenCard(doc, broken, { onReset, canEditScope = true, title = 'This preset needs attention', scopeHint = '' } = {}) {
  const card = doc.createElement('div');
  card.className = 'card card-warn preset-broken';
  card.hidden = !broken.length;
  const h = doc.createElement('strong');
  h.textContent = title;
  card.append(h);
  for (const b of broken) {
    const row = doc.createElement('div');
    row.className = 'preset-broken-row';
    row.dataset.item = b.item;
    const msg = doc.createElement('span');
    msg.textContent = b.message;
    row.append(msg);
    if (b.reset) {
      const btn = doc.createElement('button');
      btn.type = 'button'; btn.className = 'btn btn-sm'; btn.textContent = 'Reset to default';
      btn.addEventListener('click', () => onReset && onReset(b));
      row.append(btn);
    } else {
      const hint = doc.createElement('span');
      hint.className = 'muted';
      hint.textContent = scopeHint || (canEditScope ? BROKEN_SCOPE_HINT : BROKEN_SCOPE_HINT_SIMPLE);
      row.append(hint);
    }
    card.append(row);
  }
  return card;
}

export function resetItem(setup, item, { projectWorkflowId = DEFAULT_WORKFLOW_ID, defaultEngine = 'claude' } = {}) {
  const next = structuredClone(setup);
  if (item.item === 'guardrails') delete next.guardrailsId;
  else if (item.item === 'engine') next.engine = defaultEngine;
  else if (item.item === 'workflow') { next.workflowId = projectWorkflowId; delete next.overlay; }
  else if ((item.item === 'model' || item.item === 'node') && next.overlay?.nodes) delete next.overlay.nodes[item.ref];
  else if (item.item === 'loop' && next.overlay?.wires) delete next.overlay.wires[item.ref];
  return next;
}

export function configWithPreset(config, workflowId, setup) {
  const out = structuredClone(config || {});
  const wf = workflowId || DEFAULT_WORKFLOW_ID;
  out.workflows = out.workflows || {};
  const cur = out.workflows[wf] || { nodes: {}, feedbacks: {} };
  const nodes = { ...(cur.nodes || {}) };
  for (const [id, pick] of Object.entries(setup?.overlay?.nodes || {})) {
    const merged = { ...(nodes[id] || {}), ...pick };
    const paired = overPick(nodes[id] || {}, pick);
    for (const k of ['model', 'effort', 'engine']) {
      if (Object.hasOwn(paired, k)) merged[k] = paired[k];
      else delete merged[k];
    }
    nodes[id] = merged;
  }
  const wires = { ...(cur.wires || {}) };
  for (const [id, w] of Object.entries(setup?.overlay?.wires || {})) wires[id] = { ...(wires[id] || {}), ...w };
  out.workflows[wf] = { ...cur, nodes, wires };
  if (typeof setup?.humanInLoop === 'boolean') out.humanInLoop = setup.humanInLoop;
  return out;
}

export function saveDialogError(name, existingNames) {
  const bad = checkPresetName(name);
  if (bad) return bad;
  if (existingNames.some((n) => n.toLowerCase() === name.trim().toLowerCase())) return 'A preset with this name already exists';
  return '';
}
export { PRESET_LIMITS };
