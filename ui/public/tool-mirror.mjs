import { scopeKey, scopeQuery, targetOfState } from './tool-tabs.mjs';

const MIRRORED = new Set(['chat', 'project']);
const SEEN_MAX = 64;
export const MIRROR_DEBOUNCE_MS = 400;

export function mirrorTab(t) {
  const url = t.kind === 'browser' && typeof t.state?.url === 'string' ? t.state.url : undefined;
  const target = t.kind === 'files' ? targetOfState(t.state)
    : t.kind === 'terminal' && typeof t.state?.member === 'string' && t.state.member ? { member: t.state.member } : null;
  return { id: t.id, kind: t.kind, ...(url ? { url } : {}), ...(target ? { target } : {}), at: t.at };
}

export function createTabMirror({ win, fetch, model, debounceMs = MIRROR_DEBOUNCE_MS }) {
  const sent = new Map();
  const seen = new Map();
  let timer = 0;
  let stopped = false;
  function lists() {
    const out = new Map();
    for (const t of model.tabs()) {
      if (!MIRRORED.has(t.scope.type)) continue;
      if (t.state?.att) continue;
      const k = scopeKey(t.scope);
      if (!out.has(k)) out.set(k, { scope: { type: t.scope.type, id: t.scope.id }, tabs: [] });
      out.get(k).tabs.push(mirrorTab(t));
    }
    return out;
  }
  async function put(key, scope, tabs) {
    const sig = JSON.stringify(tabs);
    if (sent.get(key)?.sig === sig) return;
    sent.set(key, { scope, sig });
    try {
      const res = await fetch(`/api/tools/tabs?${scopeQuery(scope)}`, { method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tabs, seen: [...(seen.get(key) || [])] }) });
      await res.json().catch(() => null);
      if (!res.ok) sent.delete(key);
    } catch { sent.delete(key); }
  }
  function flush() {
    timer = 0;
    if (stopped) return;
    const now = lists();
    for (const [key, v] of now) void put(key, v.scope, v.tabs);
    for (const [key, v] of [...sent]) if (!now.has(key)) void put(key, v.scope, []);
  }
  const schedule = () => { if (!timer && !stopped) timer = win.setTimeout(flush, debounceMs); };
  async function pull(scope, { keep } = {}) {
    if (!scope || !MIRRORED.has(scope.type) || stopped) return [];
    let data = null;
    try {
      const res = await fetch(`/api/tools/tabs?${scopeQuery(scope)}`);
      data = res.ok ? await res.json() : null;
    } catch { data = null; }
    const fresh = (Array.isArray(data?.tabs) ? data.tabs : []).filter((t) => t && t.delivered === false && !model.get(t.id));
    if (!fresh.length) return [];
    const added = model.adopt(scope, fresh, { keep });
    const key = scopeKey(scope);
    const s = seen.get(key) || new Set();
    for (const t of added) s.add(t.id);
    seen.set(key, new Set([...s].slice(-SEEN_MAX)));
    schedule();
    return added;
  }
  return { schedule, pull, flush, stop() { stopped = true; win.clearTimeout(timer); } };
}
