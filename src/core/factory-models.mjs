import { ROLE_LABELS } from '../shared/model-roles.mjs';

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  return Object.freeze(o);
};

export const WORKSPACE_SCAN_DEFAULT_MODELS = deepFreeze({
  scanModel: 'claude-sonnet-5', scanEffort: 'medium', agentModel: 'sonnet', agentEffort: 'medium',
});

export const FACTORY_MODELS = deepFreeze({
  steps: {
    planReviewer: { model: 'claude-sonnet-5-5', effort: 'medium' },
  },
  helpers: {
    secondOpinion: { model: 'claude-opus-5-5', effort: 'medium' },
    workspaceScan: WORKSPACE_SCAN_DEFAULT_MODELS,
  },
});

export const FACTORY_SETTING_LABELS = Object.freeze({
  'steps.planReviewer': 'Plan Review',
  secondOpinion: 'Second-opinion reviewer', memoryDefrag: 'Memory defragment', workspaceScan: 'Workspace scan', care: 'Care',
});

export const factorySettingLabel = (setting, { effort = false } = {}) => (effort && setting === 'care' ? 'Effort' : FACTORY_SETTING_LABELS[setting] || setting);

const SCAN_FANOUT_KEYS = new Set(['workspaceScanner', 'workspaceUsageMapper']);

export function factoryNodePick(authoredKey, spec) {
  const scan = WORKSPACE_SCAN_DEFAULT_MODELS;
  if (SCAN_FANOUT_KEYS.has(authoredKey)) {
    return { setting: 'workspaceScan', pick: { model: scan.scanModel, effort: scan.scanEffort, subagentModel: scan.agentModel, subagentEffort: scan.agentEffort } };
  }
  if (authoredKey === 'workspaceSynthesizer') return { setting: 'workspaceScan', pick: { model: scan.scanModel, effort: scan.scanEffort } };
  if (spec && Object.hasOwn(FACTORY_MODELS.steps, authoredKey)) return { setting: `steps.${authoredKey}`, pick: { ...FACTORY_MODELS.steps[authoredKey] } };
  return null;
}

export function factoryRolePick(spec) {
  const key = spec && typeof spec.secondOpinion === 'string' ? spec.secondOpinion : null;
  if (!key || !Array.isArray(spec.roles) || !spec.roles.some((r) => r && r.key === key)) return null;
  return { roleKey: key, setting: 'secondOpinion', pick: { ...FACTORY_MODELS.helpers.secondOpinion } };
}

export function needsClaudeSignIn(modelId, { connection, routed }) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return false;
  try {
    return connection(id)?.kind === 'signin' && !routed(id);
  } catch {
    return false;
  }
}

export function variedEffort(efforts, nodeEffort) {
  const list = Array.isArray(efforts) ? efforts.filter((e) => typeof e === 'string' && e) : [];
  if (list.length < 2) return null;
  const base = nodeEffort && list.includes(nodeEffort) ? nodeEffort : (list.includes('medium') ? 'medium' : list[0]);
  const at = list.indexOf(base);
  return at + 1 < list.length ? list[at + 1] : list[at - 1];
}

const labelOf = (labels, id) => (labels && typeof labels === 'object' && typeof labels[id] === 'string' && labels[id]) || id;

export function factoryFallbackLines(notes, labels, { effort = false } = {}) {
  const out = [];
  const seen = new Set();
  for (const n of Array.isArray(notes) ? notes : []) {
    if (!n || seen.has(n.setting)) continue;
    seen.add(n.setting);
    const used = n.used || {};
    let usedLabel = used.model ? labelOf(labels, used.model) : "Claude's default model";
    if (n.role) usedLabel += used.effort ? ` · ${used.effort}` : ' (same model and effort as the step)';
    out.push(`${factorySettingLabel(n.setting, { effort })}: ${labelOf(labels, n.wanted?.model)} needs Claude Code sign-in; using ${usedLabel}`);
  }
  return out;
}

function whereOf(b) {
  if (b.source === 'runModel') return "the run's model";
  if (b.role) {
    if (b.source === 'slot') return 'Models › Jobs › Helper jobs › Second-opinion reviewer';
    if (b.source === 'run') return `this run's pick for ${b.node} · ${b.role}`;
    if (b.source === 'project') return `the project's pick for ${b.node} · ${b.role}`;
    return `the workflow's ${b.node} · ${b.role} step`;
  }
  switch (b.source) {
    case 'run': return `this run's pick for ${b.node}`;
    case 'project': return `the project's pick for ${b.node}`;
    case 'legacy': case 'slot': return `Models › Jobs › Steps › ${b.node}`;
    case 'role': return `Models › Jobs › Roles › ${ROLE_LABELS[b.modelRole] || b.modelRole}`;
    case 'pair': return b.pair === 'scan' ? 'the workspace scan model' : 'Models › Jobs › Helper jobs › Memory defragment';
    default: return `the workflow's ${b.node} step`;
  }
}

export function signInRefusalText(blocked, labels) {
  const items = (Array.isArray(blocked) ? blocked : []).map((b) => `${whereOf(b)} names ${labelOf(labels, b.model)}`);
  return `Claude Code isn't signed in, and ${items.join('; ')}, which ${items.length > 1 ? 'need' : 'needs'} it; pick a model routed through a provider on the Models page, or sign in (run \`claude\`, then /login)`;
}

export function roleUnsetRefusalText(list) {
  const byRole = new Map();
  for (const u of Array.isArray(list) ? list : []) {
    const k = u && u.role ? u.role : 'everyday';
    if (!byRole.has(k)) byRole.set(k, []);
    if (!byRole.get(k).includes(u.node)) byRole.get(k).push(u.node);
  }
  return [...byRole].map(([role, steps]) => `Set the ${ROLE_LABELS[role] || role} role in Models › Jobs: ${steps.join(', ')} ${steps.length > 1 ? 'have' : 'has'} no model, because Claude Code isn't signed in and Worca's default needs it`)
    .join('; ') + '. Or choose “Let Claude Code decide”.';
}

export function factoryModelsPayload() {
  const { secondOpinion } = FACTORY_MODELS.helpers;
  return { claude: { steps: FACTORY_MODELS.steps, helpers: { secondOpinion } } };
}
