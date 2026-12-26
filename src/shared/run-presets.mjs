import { overPick } from './graph/role-slots.mjs';

// Why: A per-start consent never goes in here: a preset would then give it again without asking.
export const PRESET_SETUP_KEYS = Object.freeze([
  'workflowId', 'engine', 'guardrailsId', 'mcpOptOut', 'mock', 'nightMode', 'humanInLoop',
  'sourceBranch', 'sourceBranchByKey', 'sameAsSource', 'syncBeforeStart', 'tags', 'overlay', 'pr',
]);
export const PRESET_LIMITS = Object.freeze({ nameMax: 80, setupBytes: 32 * 1024 });
export const PRESET_SCOPES = Object.freeze(['global', 'project', 'workspace']);
const BRANCH_KEYS = ['sourceBranch', 'sourceBranchByKey'];

export function setupFromBody(body, { scope = 'global' } = {}) {
  const out = {};
  for (const k of PRESET_SETUP_KEYS) {
    if (!body || body[k] === undefined) continue;
    if (scope === 'global' && BRANCH_KEYS.includes(k)) continue;
    out[k] = structuredClone(body[k]);
  }
  return out;
}

export function bodyFromSetup(setup, task) {
  return { ...structuredClone(setup || {}), ...task };
}

export function checkPresetName(name) {
  if (typeof name !== 'string' || !name.trim()) return 'name is required';
  if (name.trim().length > PRESET_LIMITS.nameMax) return `name too long (max ${PRESET_LIMITS.nameMax} characters)`;
  if (/[\u0000-\u001f]/.test(name)) return 'name must not contain control characters';
  return '';
}

export function nodeLabel(node) {
  const own = node && node.config && typeof node.config.label === 'string' && node.config.label.trim();
  if (own) return own;
  const key = node && typeof node.key === 'string' && node.key ? node.key : String(node?.id || 'agent');
  return key.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export function presetRunBody(preset, task) {
  return { ...bodyFromSetup(preset.setup, task), presetId: preset.id };
}

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function overriddenKeys(body, setup) {
  return PRESET_SETUP_KEYS.filter((k) => body && body[k] !== undefined && !sameValue(body[k], setup ? setup[k] : undefined));
}

export function bodyFollowingPreset(request, preset, { keep = [] } = {}) {
  const keepBranches = !preset.scope || preset.scope.kind === 'global';
  const task = {};
  for (const [k, v] of Object.entries(request || {})) {
    if (PRESET_SETUP_KEYS.includes(k) && !keep.includes(k) && !(keepBranches && BRANCH_KEYS.includes(k))) continue;
    task[k] = v;
  }
  return presetRunBody(preset, task);
}

export function overlayOver(base, top) {
  const nodes = { ...(base?.nodes || {}) };
  for (const [id, pick] of Object.entries(top?.nodes || {})) nodes[id] = overPick(nodes[id], pick);
  const wires = { ...(base?.wires || {}), ...(top?.wires || {}) };
  return { ...(Object.keys(nodes).length ? { nodes: structuredClone(nodes) } : {}), ...(Object.keys(wires).length ? { wires: structuredClone(wires) } : {}) };
}

const CARD_ONLY_KEYS = ['humanInLoop', 'nightMode', 'mcpOptOut', 'syncBeforeStart', 'mock'];
const CARD_NODE_KEYS = ['model', 'effort', 'subagentModel', 'engine'];
export function applyPresetStart(body, cardPreset) {
  const s = cardPreset.setup || {};
  body.presetId = cardPreset.id;
  for (const k of CARD_ONLY_KEYS) if (s[k] !== undefined) body[k] = structuredClone(s[k]);
  if (body.workflowId === cardPreset.workflowId && s.overlay) {
    const hidden = {};
    for (const [id, pick] of Object.entries(s.overlay.nodes || {})) {
      const rest = Object.fromEntries(Object.entries(pick || {}).filter(([k]) => !CARD_NODE_KEYS.includes(k)));
      if (Object.keys(rest).length) hidden[id] = rest;
    }
    const merged = overlayOver({ ...(Object.keys(hidden).length ? { nodes: hidden } : {}), ...(s.overlay.wires ? { wires: s.overlay.wires } : {}) }, body.overlay);
    if (Object.keys(merged).length) body.overlay = merged;
  }
  return body;
}
