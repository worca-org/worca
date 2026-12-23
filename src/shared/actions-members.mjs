// src/shared/actions-members.mjs — which members of a run its Actions tab offers. The tab and the server's totals both ask
// this one rule. Pure: no imports.

/** A member the run changed: the only ones the tab offers. `affected: null` means its facts could not
 *  be decided (a legacy run, or one still going) — treat that as changed and offer it, rather than
 *  silently hiding work. */
export const isChangedMember = (m) => m.affected !== false && (m.state !== 'no-branch' || m.workMode === 'folder');
