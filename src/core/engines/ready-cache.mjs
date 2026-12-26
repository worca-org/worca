export const READINESS_TTL_MS = 60_000;
let cache = null;

export function storeReadiness(list, at = Date.now()) { cache = { at, list }; }
export function cachedReadiness(now = Date.now()) { return cache && now - cache.at < READINESS_TTL_MS ? cache.list : null; }
export function readyEnginesCached(now = Date.now()) {
  const list = cachedReadiness(now);
  return list ? list.filter((e) => e.ready).map((e) => e.name) : null;
}
export function resetEngineReadiness() { cache = null; }
