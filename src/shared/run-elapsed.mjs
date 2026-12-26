export function runElapsedMs(run, { now = 0, live = false } = {}) {
  const ms = run?.elapsedMs;
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const since = run.elapsedSince;
  if (since == null) return ms > 0 ? ms : null;
  return ms + (live ? Math.max(0, now - since) : 0);
}

export function runHeadlineMs(run, opts) {
  const elapsed = runElapsedMs(run, opts);
  if (elapsed != null) return elapsed;
  const total = run?.totalActiveMs;
  return typeof total === 'number' && Number.isFinite(total) ? total : null;
}
