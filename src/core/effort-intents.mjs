import { resolveModelFamily } from './model-addons.mjs';
import { nearestEffort } from '../shared/connections.mjs';

export const EFFORT_INTENTS = Object.freeze(['light', 'standard', 'deep']);
export const DEFAULT_INTENT = 'standard';

const intents = (deep, light, standard) => Object.freeze(Object.fromEntries([
  ...deep.map((k) => [k, 'deep']), ...light.map((k) => [k, 'light']), ...standard.map((k) => [k, 'standard']),
].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));

export const STEP_INTENTS = intents(
  ['planner', 'planReviewer', 'refiner', 'reviewer', 'deckReviewer', 'deckAudit',
    'workspaceReviewer', 'promoReview', 'architect', 'hindsight'],
  ['decomposer', 'manualTestsChecklist', 'deckExport', 'promoCapture'],
  ['implementer', 'clarify', 'architectSetup', 'deckBuilder', 'deckClarify', 'deckNarrative', 'deckOutputs', 'deckSystem',
    'manualWebUiTesting', 'prerequisites', 'promoBrand', 'promoExplorer', 'promoMascot', 'promoScenes', 'promoSetup', 'promoVoice', 'promoWriter',
    'testKeeper', 'testWriter', 'workspaceScanner', 'workspaceSynthesizer', 'workspaceUsageMapper'],
);

export const STEP_INTENT_NAMES = Object.freeze({
  plan: 'deep', 'plan review': 'deep', 'refine plan': 'deep', 'review implementation': 'deep', 'bug root cause': 'deep',
  'deck review': 'deep',
  'bug report analysis': 'light', 'bug triage report': 'light', decompose: 'light', 'manual tests checklist': 'light',
  'deck export': 'light',
});

export const ROLE_INTENTS = Object.freeze({ deep: 'deep', everyday: 'standard', quick: 'light' });

export const INTENT_EFFORTS = Object.freeze({
  'fable-5-2': Object.freeze({ light: 'low', standard: 'medium', deep: 'high' }),
  'opus-5-5': Object.freeze({ light: 'low', standard: 'medium', deep: 'high' }),
  'sonnet-5-5': Object.freeze({ light: 'low', standard: 'medium', deep: 'high' }),
  'opus-4-8': Object.freeze({ light: 'medium', standard: 'high', deep: 'xhigh' }),
  'haiku-5-5': Object.freeze({ light: 'low', standard: 'medium', deep: 'high' }),
});

export function stepIntent(agentKey, { name = '', modelRole = null } = {}) {
  if (typeof agentKey === 'string' && Object.hasOwn(STEP_INTENTS, agentKey)) return STEP_INTENTS[agentKey];
  if (typeof modelRole === 'string' && Object.hasOwn(ROLE_INTENTS, modelRole)) return ROLE_INTENTS[modelRole];
  const n = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (n && Object.hasOwn(STEP_INTENT_NAMES, n)) return STEP_INTENT_NAMES[n];
  return DEFAULT_INTENT;
}

function mappedFamily(model, engine) {
  const family = resolveModelFamily(model, { engine });
  return family && Object.hasOwn(INTENT_EFFORTS, family) ? family : null;
}

export function intentEffort({ intent, model, engine, efforts } = {}) {
  const family = mappedFamily(model, engine);
  if (!family || !EFFORT_INTENTS.includes(intent)) return null;
  return nearestEffort(INTENT_EFFORTS[family][intent], efforts);
}

export async function intentEffortFor({ agentKey, name, modelRole, model, engine, efforts } = {}) {
  if (!mappedFamily(model, engine)) return null;
  const list = typeof efforts === 'function' ? await efforts() : efforts;
  return intentEffort({ intent: stepIntent(agentKey, { name, modelRole }), model, engine, efforts: list });
}
