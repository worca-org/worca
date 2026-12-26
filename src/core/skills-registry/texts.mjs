import { parseSkillId } from './ids.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';

export { SKILL_HOOKS_TEXT } from '../../shared/skill-texts.mjs';

export const SKILL_PROBLEM_REASONS = ['missing-skill', 'plugin-disabled', 'invalid-skill', 'name-taken', 'cap'];
export const SKILL_LAYER_REASONS = ['sideload-disabled', 'cli-no-plugin-dir', 'engine-no-skill-mount'];

const WHY = {
  'missing-skill': 'the skill is no longer installed',
  'plugin-disabled': 'plugin disabled',
  'invalid-skill': 'the skill is invalid; check it in Connectors › Skills',
  'needs-consent': 'turn it on in the team checklist',
  off: 'off',
  'opted-out': 'opted out for this run',
  'chat-off': 'switched off for this chat',
  'name-taken': 'another skill of this set has the same name',
  cap: 'over the skill limit for one spawn',
};

const LAYER_WHY = {
  'sideload-disabled': "this machine's managed Claude Code settings turn off --plugin-dir (disableSideloadFlags)",
  'cli-no-plugin-dir': 'this Claude Code has no --plugin-dir option',
  'engine-no-skill-mount': (engine) => `${engine ? engineLabel(engine) : 'this engine'} reads skills from the run's .agents/skills mount, and this run has none`,
};

export function skillSkipReasonText(skip) {
  const reason = skip?.reason;
  return Object.hasOwn(WHY, reason) ? WHY[reason] : String(reason ?? 'skipped');
}

export function skillSkipMessage(skip) {
  const name = skip?.name || parseSkillId(skip?.skillId)?.name || skip?.skillId || 'a skill';
  return `${name} in ${skip?.setName ?? skip?.setId} skipped: ${skillSkipReasonText(skip)}`;
}

export function skillLayerText(reason, engine = null) {
  if (!Object.hasOwn(LAYER_WHY, reason)) return String(reason);
  const why = LAYER_WHY[reason];
  return typeof why === 'function' ? why(engine) : why;
}

export function skillHooksIgnoredText(engine, names) {
  const n = names.length;
  return `${n === 1 ? 'set skill' : 'set skills'} ${names.join(', ')} ${n === 1 ? 'declares' : 'declare'} hooks, which ${engineLabel(engine)} does not run; the ${n === 1 ? 'skill loads' : 'skills load'} without them`;
}
