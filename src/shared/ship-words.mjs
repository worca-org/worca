export const CREATE_PR_LABEL = 'Create PR';
export const VIEW_PR_LABEL = 'View PR';
export const VIEW_PRS_LABEL = 'View PRs';
export const PR_CREATED = 'PR created';
export const CREATE_PR_FAILED = 'Could not create PR';
export const CREATING_PR = 'Creating…';
export function createPrLabel(n = 1) {
  return n > 1 ? `Create ${n} PRs` : CREATE_PR_LABEL;
}

export function viewPrLabel(number) {
  return number ? `${VIEW_PR_LABEL} #${number}` : VIEW_PR_LABEL;
}

const DONE_WORDS = Object.freeze({
  ready: 'Ready to ship',
  'in-review': 'In review',
  merged: 'Merged',
  'needs-you': 'Needs you',
});

export function doneStatusWord(state) {
  return DONE_WORDS[state] || '';
}
