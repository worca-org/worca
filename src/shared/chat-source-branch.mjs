export { isSafeBranchName as isFixedBranchName } from './branch-name.mjs';

export const CHAT_SOURCE_BRANCH_ID = 'chat.sourceBranch';
export const CHAT_SOURCE_BRANCH_SETTING = 'Chat runs: source branch';
export const CHAT_SOURCE_BRANCH_MODES = Object.freeze(['current', 'require', 'decide', 'fixed']);
export const DEFAULT_CHAT_SOURCE_BRANCH = 'current';
export const CHAT_SOURCE_BRANCH_LABELS = Object.freeze({
  current: 'Auto (HEAD)', require: 'Chat asks me', decide: 'Chat decides', fixed: 'Fixed branch',
});
export const CHAT_SOURCE_BRANCH_FIXED_ID = 'chat.sourceBranchFixed';
export const CHAT_SOURCE_BRANCH_FIXED_LABEL = 'Chat runs: fixed branch';
export const RETIRED_CHAT_SOURCE_BRANCH = Object.freeze({ ask: 'require' });
export const CHAT_SOURCE_BRANCH_ROW = 'When the chat names no branch';
export const CHAT_SOURCE_BRANCH_INFO = 'Where a chat run starts when the chat names no branch. A pick on the card wins.';

export function normalizeChatSourceBranch(value) {
  if (CHAT_SOURCE_BRANCH_MODES.includes(value)) return value;
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(RETIRED_CHAT_SOURCE_BRANCH, value)) return RETIRED_CHAT_SOURCE_BRANCH[value];
  return DEFAULT_CHAT_SOURCE_BRANCH;
}

export function soleBranchPick({ need, branches, want }) {
  return need === true && !want && Array.isArray(branches) && branches.length === 1 ? branches[0] : want || '';
}

export function currentBranchLabel(name) {
  return name && name !== 'HEAD' ? `${CHAT_SOURCE_BRANCH_LABELS.current}: ${name}` : CHAT_SOURCE_BRANCH_LABELS.current;
}

export function fixedBranchLabel(name) {
  return name ? `${CHAT_SOURCE_BRANCH_LABELS.fixed}: ${name}` : CHAT_SOURCE_BRANCH_LABELS.fixed;
}

const WHERE = `Set in this project's Settings › Chat › ${CHAT_SOURCE_BRANCH_SETTING}.`;
export const quoteName = (name) => JSON.stringify(String(name));

export const SOURCE_BRANCH_TEXT = Object.freeze({
  pick: 'Pick a source branch to start this run.',
  members: (names) => `Pick a source branch for: ${names.join(', ')}.`,
  empty: 'No branches found. Ask in the chat which branch to use.',
  failed: 'Could not load the branches. Ask in the chat which branch to use.',
  where: WHERE,
  perProject: `${CHAT_SOURCE_BRANCH_ID} is set per project. ${WHERE}`,
  invalid: `${CHAT_SOURCE_BRANCH_ID} must be one of ${CHAT_SOURCE_BRANCH_MODES.join(' | ')}`,
  failedList: 'Could not load the branches. Open the list again.',
  fixedNeedsBranch: `${CHAT_SOURCE_BRANCH_LABELS.fixed} needs a branch. ${WHERE}`,
  fixedPick: `Pick a branch for ${CHAT_SOURCE_BRANCH_LABELS.fixed}.`,
  fixedNeedsName: `${CHAT_SOURCE_BRANCH_LABELS.fixed} needs a branch name.`,
  fixedBadName: `${CHAT_SOURCE_BRANCH_LABELS.fixed} needs a valid branch name.`,
  fixedInvalid: `${CHAT_SOURCE_BRANCH_FIXED_ID} must be a branch name`,
  fixedNone: `No branch is picked for ${CHAT_SOURCE_BRANCH_LABELS.fixed}. ${WHERE}`,
  fixedOption: 'Fixed branch',
  option: 'Pick a branch…',
  loading: 'Loading branches…',
  notPicked: 'not picked',
});

export function proposalSourceRequired(name) {
  return `No source branch for ${quoteName(name)}: its "${CHAT_SOURCE_BRANCH_SETTING}" setting is "${CHAT_SOURCE_BRANCH_LABELS.require}". `
    + 'Ask the user in the chat which branch to start from, then propose again with sourceBranch.';
}

export function proposalSourceRequiredMembers(names) {
  return `No source branch for ${names.map(quoteName).join(', ')}: their "${CHAT_SOURCE_BRANCH_SETTING}" setting is "${CHAT_SOURCE_BRANCH_LABELS.require}". `
    + 'Ask the user in the chat which branch to start from, then propose again with sourceBranch or sourceBranchByKey.';
}

export function fixedBranchMissing(branch) {
  return `The fixed branch ${quoteName(branch)} no longer exists. ${WHERE}`;
}

export function fixedBranchUnchecked(branch, why = 'the remote could not be reached') {
  return `The fixed branch ${quoteName(branch)} could not be checked: ${why}. Start the run again.`;
}

export function proposalFixedMissing(name, branch) {
  return `The fixed source branch ${quoteName(branch || '(none picked)')} of ${quoteName(name)} no longer exists: its "${CHAT_SOURCE_BRANCH_SETTING}" setting is "${CHAT_SOURCE_BRANCH_LABELS.fixed}". `
    + 'Tell the user, or ask which branch to start from and propose again with sourceBranch.';
}

export function proposalFixedMissingMembers(entries) {
  const list = entries.map((e) => `${quoteName(e.name)} (${quoteName(e.branch || '(none picked)')})`).join(', ');
  return `The fixed source branch no longer exists for ${list}: their "${CHAT_SOURCE_BRANCH_SETTING}" setting is "${CHAT_SOURCE_BRANCH_LABELS.fixed}". `
    + 'Tell the user, or ask which branch to start from and propose again with sourceBranch or sourceBranchByKey.';
}
