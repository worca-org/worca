import { setEngineLocks, applyEngineLocks } from './engine-locks.mjs';

const FRESH_MS = 60_000;
const RETRY_MS = 3000;
const RETRY_MAX = 3;

export function createEngineReady() {
  let names = null;
  let at = 0;
  let loading = null;
  let rows = null;
  let answer = null;
  const waiters = new Set();
  let retries = 0;
  let timer = null;
  const wake = (list) => { for (const w of list) { try { w(); } catch {} } };
  const drain = () => { const list = [...waiters]; waiters.clear(); return list; };
  const scheduleRetry = () => {
    if (timer || retries >= RETRY_MAX) return;
    timer = setTimeout(() => {
      timer = null;
      if (loading || rows !== null) return;
      retries++;
      loading = load();
    }, RETRY_MS);
  };
  const load = () => fetch('/api/engines').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((d) => {
    if (!Array.isArray(d?.engines)) {
      const wiped = rows !== null;
      names = null; rows = null; answer = null;
      if (wiped) wake([...waiters]);
      scheduleRetry();
      return;
    }
    names = d.engines.filter((e) => e.ready).map((e) => e.name);
    rows = d.engines;
    answer = { runEngine: d.runEngine, chatEngine: d.chatEngine };
    at = Date.now();
    retries = 0;
    clearTimeout(timer);
    timer = null;
    setEngineLocks(d.engines);
    applyEngineLocks();
    wake(drain());
  }).finally(() => { loading = null; });
  const ready = (onLoad) => {
    if (Date.now() - at < FRESH_MS) return names;
    if (typeof onLoad === 'function') waiters.add(onLoad);
    if (!loading) loading = load();
    return names;
  };
  return {
    ready,
    async reload(onLoad) {
      if (loading) await loading;
      at = 0;
      ready(onLoad);
    },
    rows(onLoad) { ready(onLoad); return rows; },
    get current() { return rows; },
    get answer() { return answer; },
  };
}
