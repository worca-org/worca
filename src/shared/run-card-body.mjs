import { applyPresetStart } from './run-presets.mjs';
import { planInputOfCard } from './plan-input.mjs';
import { isObj } from './is.mjs';
import { DEFAULT_WORKFLOW_ID, capabilitiesOf } from './workflow-capabilities.mjs';

const NAMED_ORDER = ['engine', 'execEnv', 'guardrails', 'models', 'pr', 'attachments', 'tags', 'preset'];
const set = (v) => v !== undefined && v !== null;

export function cardTarget(card) {
  if (!card || typeof card !== 'object') return null;
  if (card.target === 'none' || card.target === 'workspace' || card.target === 'project') return card.target;
  if (card.target !== undefined && card.target !== null) return null;
  return card.workspaceId ? 'workspace' : card.projectKey ? 'project' : null;
}

export const workflowIdOf = (card) => card.workflowId || DEFAULT_WORKFLOW_ID;

export function namedOf(card) {
  if (!card || typeof card !== 'object') return [];
  if (Array.isArray(card.named)) return card.named.slice();
  const has = {
    engine: Boolean(card.engine),
    execEnv: Boolean(card.execEnv),
    guardrails: typeof card.guardrailsId === 'string' && card.guardrailsId !== '' && card.guardrailsId !== 'normal',
    models: isObj(card.nodes) && Object.keys(card.nodes).length > 0,
    pr: isObj(card.pr) && Boolean(card.pr.open),
    attachments: Array.isArray(card.attachments) && card.attachments.length > 0,
    tags: Array.isArray(card.tags) && card.tags.length > 0,
    preset: set(card.preset),
  };
  return NAMED_ORDER.filter((k) => has[k]);
}

export function scheduleFieldsOf(s) {
  if (s && s.kind === 'once') return { scheduledFor: s.runAt };
  if (s && s.kind === 'repeat') return { repeat: { rule: s.rule, overlap: s.overlap, maxFailures: s.maxFailures } };
  if (s && s.kind === 'after') return { after: { kind: s.after.kind, id: s.after.id, title: s.after.title }, afterPolicy: s.policy || 'done', ...(s.sourceFromPrevious ? { sourceFromPrevious: true } : {}) };
  return null;
}

export function runSourceOf(s) {
  if (!s || s.type !== 'plugin') return null;
  return {
    type: 'plugin', plugin: s.plugin, sourceId: s.sourceId, taskId: s.taskId,
    ...(s.profile ? { profile: s.profile } : {}), ...(s.inputs ? { inputs: s.inputs } : {}),
  };
}

export function runBodyFromCard(card, { threadId, cardId, projectDirOf = null } = {}) {
  const named = namedOf(card);
  const body = {
    prompt: String(card.brief || ''),
    workflowId: workflowIdOf(card),
    ...(named.includes('guardrails') && card.guardrailsId ? { guardrailsId: card.guardrailsId } : {}),
    ...(card.title ? { title: card.title } : {}),
    mock: false,
    askThreadId: threadId, askCardId: cardId,
  };
  if (card.memoryScope && capabilitiesOf(body.workflowId).takesMemoryScope) body.memoryScope = card.memoryScope;
  if (Array.isArray(card.tags) && card.tags.length) body.tags = card.tags;
  if (card.engine) body.engine = card.engine;
  if (card.execEnv) body.execEnv = card.execEnv;
  if (card.source) { delete body.prompt; body.source = runSourceOf(card.source); }
  if (card.plan) {
    body.plan = planInputOfCard(card.plan);
    if (!body.prompt) delete body.prompt;
  }
  const nodes = {};
  if (card.workflowId === body.workflowId && isObj(card.nodes)) {
    for (const [id, p] of Object.entries(card.nodes)) {
      if (!p || typeof p !== 'object' || typeof p.model !== 'string' || !p.model) continue;
      nodes[id] = { model: p.model, effort: typeof p.effort === 'string' ? p.effort : '',
        ...(typeof p.subagentModel === 'string' && p.subagentModel ? { subagentModel: p.subagentModel } : {}) };
    }
  }
  if (Object.keys(nodes).length) body.overlay = { nodes };
  const target = cardTarget(card);
  if (target === 'none') body.noProject = true;
  else {
    if (card.pr && typeof card.pr.open === 'string' && card.pr.open) body.pr = { open: card.pr.open };
    if (card.sameAsSource === true) body.sameAsSource = true;
    else if (card.featureBranch) {
      body.featureBranch = card.featureBranch;
      if (card.featureBranchDerived === true) body.featureBranchSuggested = true;
    }
    if (target === 'workspace') {
      body.workspaceId = card.workspaceId;
      if (card.sourceBranch) body.sourceBranch = card.sourceBranch;
      if (isObj(card.sourceBranchByKey)) body.sourceBranchByKey = card.sourceBranchByKey;
    } else {
      const dir = typeof projectDirOf === 'function' ? projectDirOf(card.projectKey) : card.projectDir;
      if (!dir) return null;
      body.projectDir = dir;
      if (card.sourceBranch) body.sourceBranch = card.sourceBranch;
    }
  }
  const schedule = scheduleFieldsOf(card.schedule);
  if (schedule) Object.assign(body, schedule);
  if (body.sourceFromPrevious) { delete body.sourceBranch; delete body.sourceBranchByKey; }
  if (card.preset) applyPresetStart(body, card.preset);
  return body;
}
