// src/shared/branch-chip.mjs
// The one word that says how a branch stands to its remote, on the Projects and Workspaces lists, and which word is worse.
// The server picks a workspace's worst member with it and the page paints it.

/** No ties: the workspace chip must not depend on member order. */
export const RANK = Object.freeze({ diverged: 4, dirty: 3, behind: 2, offline: 1, local: 0.5, ok: 0 });
/** 'diverged'|'dirty'|'behind'|'offline'|'local'|'ok' — the chip word ('local' = the branch is not on
 *  the remote: never "up to date"); null = no chip. */
export function chipState(b) {
  if (!b || !b.remote || b.state === 'unknown') return null;
  if (b.stale) return 'offline';
  if (b.state === 'diverged') return 'diverged';
  if (b.dirty && b.checkedOutHere) return 'dirty';
  if (b.state === 'behind') return 'behind';
  // remote-only = the branch IS on the remote, only the local copy is missing: no chip.
  if (b.state === 'remote-only') return null;
  if (b.state === 'no-upstream' || b.state === 'missing') return 'local';
  return 'ok';
}
