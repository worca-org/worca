export const PR_OPEN = Object.freeze(['none', 'draft', 'ready']);
export const PR_OPEN_LABELS = Object.freeze({ none: "Don't create a PR", draft: 'Create a draft PR', ready: 'Create a PR ready for review' });
export const PR_EXEMPT = Object.freeze(['automation', 'pr-watch', 'round', 'resolve', 'no-work', 'same-as-source', 'no-project', 'workflow-test']);

const SOURCE_TEXT = Object.freeze({
  run: 'This run', project: 'Project setting', workspace: 'Workspace setting',
  team: 'Team default', default: 'Worca default', sequence: 'From the run sequence',
});
export const PR_SEQUENCE_WAITING = 'This run opens no PR of its own: the run sequence opens one pull request when every run is done.';
const EXEMPT_TEXT = Object.freeze({
  automation: "The Git automation opens this run's PR",
  'pr-watch': 'A PR-watch run never creates a PR of its own',
  round: "A requirements round's work goes into its feature, not a PR of its own",
  resolve: 'A conflict-resolution run never creates a PR of its own',
  'no-work': 'This kind of run changes no repository, so it opens no PR',
  'same-as-source': 'This run works on the source branch, so there is no branch to create a PR from',
  'no-project': 'A run with no project has no repository to create a PR in',
  'workflow-test': "A workflow test's try works in Worca's copy of the project and never creates a PR",
});

export function prSourceText(source) { return SOURCE_TEXT[source] || (source ? String(source) : ''); }
export function prExemptText(exempt) { return EXEMPT_TEXT[exempt] || EXEMPT_TEXT['no-work']; }
