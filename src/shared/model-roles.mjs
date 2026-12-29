import { MODEL_ENGINE_NAMES } from './engine-switch.mjs';
import { MODEL_JOBS, jobRole } from './model-jobs.mjs';

export const MODEL_ROLES = Object.freeze(['deep', 'everyday', 'quick']);
export const ROLE_LABELS = Object.freeze({ deep: 'Deep thinking', everyday: 'Everyday tasks', quick: 'Quick jobs' });
export const ROLE_SUBS = Object.freeze({ deep: 'Plans and reviews', everyday: 'Code and Chat answers', quick: 'Short helper calls' });
export const ROLE_HARNESSES = MODEL_ENGINE_NAMES;
export const TEAM_ROLE_HARNESSES = Object.freeze(['claude', 'codex']);

export const CLI_DECIDES = Object.freeze({ cliDecides: true });
export const isCliDecides = (pick) => !!pick && typeof pick === 'object' && pick.cliDecides === true;
export function decidesLabel(engineLabel) { return `Let ${engineLabel} decide`; }
export function toolDecidesText(engineLabel) { return `${engineLabel} decides: Worca can't know which model runs`; }

const DEEP_STEP_KEYS = new Set(['planner', 'planReviewer', 'refiner', 'reviewer', 'deckReviewer', 'hindsight']);
const DEEP_STEP_NAMES = new Set(['plan', 'plan review', 'refine plan', 'review implementation', 'bug root cause', 'deck review']);
export const SLOT_ROLES = Object.freeze(Object.fromEntries(
  MODEL_JOBS.filter((r) => r.settingsKey).map((r) => [r.settingsKey, jobRole('claude', r.id)])));

export const isModelRole = (v) => MODEL_ROLES.includes(v);

export function roleOf(slot, { name = '', modelRole = null } = {}) {
  const id = typeof slot === 'string' ? slot : '';
  if (id.startsWith('steps.')) {
    if (isModelRole(modelRole)) return modelRole;
    const key = id.slice('steps.'.length);
    return DEEP_STEP_KEYS.has(key) || DEEP_STEP_NAMES.has(String(name || '').trim().toLowerCase()) ? 'deep' : 'everyday';
  }
  if (id === 'secondOpinionModel' || id === 'utilityModels.secondOpinion') return null;
  if (id === 'utilityModels.workspaceScan') return SLOT_ROLES.workspaceScan;
  if (id.startsWith('utilityModels.')) return 'quick';
  return Object.hasOwn(SLOT_ROLES, id) ? SLOT_ROLES[id] : null;
}

const CLAUDE_JOB_KEYS = Object.freeze({
  title: 'titleModel', classifier: 'autoWorkflowModel', prDescription: 'prDescriptionModel',
  workspaceScan: 'workspaceScan', overview: 'utilityModels.overview', secondOpinion: 'secondOpinionModel',
});
const ENGINE_FREE_JOB_KEYS = Object.freeze({
  agentGen: 'agentGenModel', naming: 'namingModel', commandSummary: 'commandSummaryModel', requirementsInterview: 'requirementsInterview',
});

export function jobSlot(engine, job) {
  if (Object.hasOwn(ENGINE_FREE_JOB_KEYS, job)) return ENGINE_FREE_JOB_KEYS[job];
  return engine === 'claude' && Object.hasOwn(CLAUDE_JOB_KEYS, job) ? CLAUDE_JOB_KEYS[job] : `utilityModels.${job}`;
}
export const roleOfJob = (engine, job) => roleOf(jobSlot(engine, job));

export function roleOfSettingId(settingId, { name = '', modelRole = null } = {}) {
  const m = /^models\.([A-Za-z0-9_-]+)\.(.+)$/.exec(typeof settingId === 'string' ? settingId : '');
  if (!m) return null;
  const [, engine, rest] = m;
  if (rest.startsWith('roles.')) return null;
  if (rest.startsWith('steps.')) return roleOf(rest, { name, modelRole });
  if (rest === 'design.lead') return roleOf('designLead');
  if (rest === 'design.builder') return roleOf('designBuilder');
  const job = rest.startsWith('utility.') ? rest.slice('utility.'.length) : rest;
  return roleOfJob(engine, job);
}

export const SUBAGENT_ALIAS_LABELS = Object.freeze({
  opus: `Opus (${ROLE_LABELS.deep.toLowerCase()})`,
  sonnet: `Sonnet (${ROLE_LABELS.everyday.toLowerCase()})`,
  fable: 'Fable (premium)',
  auto: 'agent picks',
  inherit: 'inherit',
});
const SUBAGENT_ALIAS_MODELS = Object.freeze({ opus: 'Opus', sonnet: 'Sonnet', fable: 'Fable' });

export function subagentAliasLabel(v) {
  return Object.hasOwn(SUBAGENT_ALIAS_LABELS, v) ? SUBAGENT_ALIAS_LABELS[v] : v;
}
export function subagentAliasTitle(v) {
  return Object.hasOwn(SUBAGENT_ALIAS_MODELS, v) ? `Always Claude's ${SUBAGENT_ALIAS_MODELS[v]}: sub-agents don't follow your model roles` : '';
}
