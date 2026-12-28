import { CHAT_ENGINE_NAMES } from './engine-switch.mjs';
import { DESIGN_ENGINE_NAMES } from './design-names.mjs';

const row = (r) => Object.freeze({ ...r, ...(r.roleOn ? { roleOn: Object.freeze({ ...r.roleOn }) } : {}) });

export const MODEL_JOBS = Object.freeze([
  row({ id: 'steps.judgement', label: 'the Plan, Plan review, Refine plan, Review implementation, Deck review and Bug Root Cause steps', role: 'deep', engines: 'all', kind: 'step' }),
  row({ id: 'steps.other', label: 'every other step', role: 'everyday', engines: 'all', kind: 'step' }),
  row({ id: 'chat', label: 'Chat', role: 'everyday', slot: 'ask', settingsKey: 'askModels', engines: 'ask', kind: 'job' }),
  row({ id: 'pinpoint', label: 'Pinpoint', role: 'everyday', slot: 'ask', borrowed: true, engines: 'claude', effort: 'low', kind: 'job' }),
  row({ id: 'chatSuggestion', label: "Chat's next-message suggestions", role: 'quick', engines: 'ask', effort: 'low', kind: 'job' }),
  row({ id: 'title', label: 'Titles', role: 'quick', slot: 'title', settingsKey: 'titleModel', engines: 'helpers', effort: 'low', kind: 'job' }),
  row({ id: 'classifier', label: 'Auto workflow classifier', role: 'quick', roleOn: { claude: 'everyday' }, slot: 'classifier', settingsKey: 'autoWorkflowModel', engines: 'helpers', effort: 'medium', kind: 'job' }),
  row({ id: 'prTriage', label: 'PR comment triage', role: 'quick', slot: 'classifier', borrowed: true, engines: 'helpers', effort: 'low', kind: 'job' }),
  row({ id: 'prDescription', label: 'PR description', role: 'quick', slot: 'prDescription', settingsKey: 'prDescriptionModel', engines: 'helpers', effort: 'low', kind: 'job' }),
  row({ id: 'overview', label: 'Run overview', role: 'quick', slot: 'overview', engines: 'helpers', effort: 'low', kind: 'job' }),
  row({ id: 'memoryDefrag', label: 'Memory defragment', role: 'quick', slot: 'memoryDefrag', settingsKey: 'memoryDefrag', engines: 'helpers', kind: 'job' }),
  row({ id: 'workspaceScan', label: 'Workspace scan', role: 'everyday', slot: 'workspaceScan', settingsKey: 'workspaceScan', engines: 'helpers', kind: 'job' }),
  row({ id: 'agentGen', label: 'Agent generation', role: 'everyday', slot: 'agentGen', settingsKey: 'agentGenModel', engines: 'claude', kind: 'job' }),
  row({ id: 'naming', label: 'Run naming', role: 'quick', slot: 'naming', settingsKey: 'namingModel', engines: 'claude', effort: 'low', kind: 'job' }),
  row({ id: 'automationTriage', label: 'Automation triage', role: 'quick', slot: 'naming', borrowed: true, engines: 'claude', effort: 'low', kind: 'job' }),
  row({ id: 'commandSummary', label: 'Command summaries', role: 'quick', slot: 'commandSummary', settingsKey: 'commandSummaryModel', engines: 'claude', effort: 'low', kind: 'job' }),
  row({ id: 'requirementsInterview', label: 'Requirements interview', role: 'everyday', slot: 'requirementsInterview', settingsKey: 'requirementsInterview', engines: 'claude', effort: 'medium', kind: 'job' }),
  row({ id: 'awayDecider', label: "Away mode's decider", role: 'deep', settingsKey: 'nightMode.deciderModel', engines: 'all', effort: 'medium', kind: 'job' }),
  row({ id: 'designLead', label: 'Design lead', role: 'deep', settingsKey: 'designLead', designKey: 'lead', engines: 'design', effort: 'high', kind: 'job' }),
  row({ id: 'designBuilder', label: 'Design builders', role: 'everyday', settingsKey: 'designBuilder', designKey: 'builder', engines: 'design', effort: 'medium', kind: 'job' }),
  row({ id: 'workflowTestJudge', label: 'Workflow-test judge', role: 'deep', engines: 'claude', kind: 'job' }),
  row({ id: 'secondOpinion', label: 'Second-opinion reviewer', role: null, slot: 'secondOpinion', engines: 'helpers', kind: 'job',
    why: 'from a role it would run on its step\'s model and undo the second opinion' }),
  row({ id: 'subagentAlias', label: 'Sub-agent aliases', role: null, engines: 'claude', kind: 'job',
    why: "an alias always names one Claude model (Opus, Sonnet, Fable); sub-agents don't follow your roles" }),
]);

export const HELPER_ENGINE_NOTE = 'Cursor, Gemini, Goose, OpenCode and Qwen runs: helpers run on Claude Code and follow Claude\'s roles.';

const BY_ID = new Map(MODEL_JOBS.map((r) => [r.id, r]));
export const jobRow = (id) => BY_ID.get(id) ?? null;
export function jobRole(engine, id) {
  const r = BY_ID.get(id);
  if (!r) return null;
  return r.roleOn && Object.hasOwn(r.roleOn, engine) ? r.roleOn[engine] : r.role;
}

const HELPER_ENGINES = Object.freeze(['claude', 'codex', 'copilot']);
const runsOnEngine = (r, engine, lists) => {
  switch (r.engines) {
    case 'all': return true;
    case 'helpers': return HELPER_ENGINES.includes(engine);
    case 'claude': return engine === 'claude';
    case 'design': return (lists.design || []).includes(engine);
    case 'ask': return (lists.ask || []).includes(engine);
    default: return false;
  }
};

export function coversOf(role, engine, lists = { ask: CHAT_ENGINE_NAMES, design: DESIGN_ENGINE_NAMES }) {
  if (!role) return [];
  return MODEL_JOBS.filter((r) => jobRole(engine, r.id) === role && runsOnEngine(r, engine, lists)).map((r) => r.label);
}

const helper = (engine, key, label, extra) => Object.freeze({
  key,
  label,
  settingId: ['memoryDefrag', 'workspaceScan', 'requirementsInterview', 'secondOpinion'].includes(key)
    ? `models.${engine}.${key}` : `models.${engine}.utility.${key}`,
  role: jobRole(engine, MODEL_JOBS.find((r) => (r.helperKey ?? r.id) === key)?.id),
  ...extra,
});

export const HELPER_JOBS = Object.freeze({
  claude: Object.freeze([
    helper('claude', 'title', 'Titles', { modelOnly: true }),
    helper('claude', 'classifier', 'Auto workflow classifier', { modelOnly: true }),
    helper('claude', 'prDescription', 'PR description', { modelOnly: true }),
    helper('claude', 'memoryDefrag', 'Memory defragment'),
    helper('claude', 'agentGen', 'Agent generation'),
    helper('claude', 'naming', 'Run naming', { flag: 'smartRunNaming' }),
    helper('claude', 'commandSummary', 'Command summaries', { flag: 'commandSummaries' }),
    helper('claude', 'secondOpinion', 'Second-opinion reviewer'),
    helper('claude', 'requirementsInterview', 'Requirements interview', { flag: 'requirements' }),
  ]),
  codex: Object.freeze([
    helper('codex', 'title', 'Titles'),
    helper('codex', 'classifier', 'Auto workflow classifier'),
    helper('codex', 'overview', 'Run overview'),
    helper('codex', 'prDescription', 'PR description'),
    helper('codex', 'memoryDefrag', 'Memory defragment'),
    helper('codex', 'workspaceScan', 'Workspace scan'),
    helper('codex', 'secondOpinion', 'Second-opinion reviewer'),
  ]),
});

export const DESIGN_JOBS = Object.freeze(['lead', 'builder'].map((key) => {
  const r = MODEL_JOBS.find((j) => j.designKey === key);
  return Object.freeze({ key, label: r.label, role: jobRole('claude', r.id) });
}));
