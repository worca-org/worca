export const RANK = Object.freeze({ diverged: 4, dirty: 3, behind: 2, offline: 1, local: 0.5, ok: 0 });
export function chipState(b) {
  if (!b || !b.remote || b.state === 'unknown') return null;
  if (b.stale) return 'offline';
  if (b.state === 'diverged') return 'diverged';
  if (b.dirty && b.checkedOutHere) return 'dirty';
  if (b.state === 'behind') return 'behind';
  if (b.state === 'remote-only') return null;
  if (b.state === 'no-upstream' || b.state === 'missing') return 'local';
  return 'ok';
}
