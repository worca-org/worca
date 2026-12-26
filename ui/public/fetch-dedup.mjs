export const DEDUP_PATHS = Object.freeze(['/api/projects', '/api/workflows', '/api/guardrails', '/api/workspaces', '/api/run-defaults']);

const methodOf = (input, init) => String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
const urlOf = (input) => (typeof input === 'string' ? input : input instanceof URL ? input.href : typeof input?.url === 'string' ? input.url : null);

export function dedupKey(url, origin = 'http://localhost') {
  if (typeof url !== 'string') return null;
  let u;
  try { u = new URL(url, origin); } catch { return null; }
  if (u.origin !== new URL(origin).origin) return null;
  return DEDUP_PATHS.includes(u.pathname) ? u.pathname + u.search : null;
}

export function dedupeFetch(fetchFn, { origin = globalThis.location?.origin || 'http://localhost' } = {}) {
  const inflight = new Map();
  let shared = 0;
  let epoch = 0;
  const invalidate = () => { epoch += 1; inflight.clear(); };
  const wrapped = function dedupedFetch(input, init) {
    const method = methodOf(input, init);
    const url = urlOf(input);
    if (method !== 'GET' && method !== 'HEAD') {
      let api = false;
      try { api = !!url && new URL(url, origin).pathname.startsWith('/api/'); } catch {}
      if (!api) return fetchFn.call(this, input, init);
      invalidate();
      const w = Promise.resolve().then(() => fetchFn.call(this, input, init));
      // Why: A GET asked during the write may hold the old list; a re-read after it must not join that GET.
      // Why: A read begun during a write may be older than it: a GET after the write must not join that one.
      w.then(invalidate, invalidate);
      return w;
    }
    const plain = typeof input === 'string' || input instanceof URL;
    // Why: A shared request that one caller aborts fails for all, so a call with its own signal is not shared.
    const own = init && (init.body != null || init.signal || init.headers || (init.cache && init.cache !== 'default'));
    const key = method === 'GET' && plain && !own ? dedupKey(url, origin) : null;
    if (!key) return fetchFn.call(this, input, init);
    const running = inflight.get(key);
    if (running && running.epoch === epoch) {
      shared += 1;
      return running.promise.then((r) => (typeof r?.clone === 'function' ? r.clone() : fetchFn.call(this, input, init)));
    }
    const p = Promise.resolve().then(() => fetchFn.call(this, input, init));
    const entry = { promise: p, epoch };
    inflight.set(key, entry);
    const drop = () => { if (inflight.get(key) === entry) inflight.delete(key); };
    p.then(drop, drop);
    // Why: Returning `p` itself lets the first caller read the body, and clone() then throws for the joiners.
    return p.then((r) => (typeof r?.clone === 'function' ? r.clone() : r));
  };
  wrapped.dedupStats = () => ({ shared, inflight: inflight.size });
  wrapped.dedupInvalidate = invalidate;
  return wrapped;
}

export function installFetchDedup(win = globalThis) {
  const f = win?.fetch;
  if (typeof f !== 'function' || f.dedupStats) return;
  win.fetch = dedupeFetch(f.bind(win), { origin: win.location?.origin || 'http://localhost' });
}
