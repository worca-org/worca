export const READINESS_TTL_MS = 60_000;
let cache = null;
let epoch = 0;

export const readinessEpoch = () => epoch;
export function storeReadiness(list, at = Date.now(), seen = undefined) {
  if (seen !== undefined && seen !== epoch) return;
  cache = { at, list };
}
export function cachedReadiness(now = Date.now()) { return cache && now - cache.at < READINESS_TTL_MS ? cache.list : null; }
export function readyEnginesCached(now = Date.now()) {
  const list = cachedReadiness(now);
  return list ? list.filter((e) => e.ready).map((e) => e.name) : null;
}
export function resetEngineReadiness() { cache = null; epoch++; }
