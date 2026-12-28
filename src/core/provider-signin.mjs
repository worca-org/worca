const lazy = (load, pick) => async (...args) => (await load())[pick](...args);
const providersState = lazy(() => import('./bridge/provider-ops.mjs'), 'providersState');
const readyEnginesCached = lazy(() => import('./engines/ready-cache.mjs'), 'readyEnginesCached');
const mockEnabled = lazy(() => import('./claude-runner.mjs'), 'mockEnabled');

const IGNORED_ENGINES = new Set(['claude', 'mock']);

async function guarded(fn, fallback) {
  try { return await fn(); } catch { return fallback; }
}

export async function anyProviderSignedIn({ claudeConnected = false, providers = providersState, engines = readyEnginesCached, mock = mockEnabled } = {}) {
  const via = [];
  if (claudeConnected) via.push('claude');
  const state = await guarded(() => providers(), null);
  if (state?.copilot?.connected) via.push('copilot');
  if (state?.openai?.configured) via.push('openai');
  if (state?.anthropic?.configured) via.push('anthropic');
  if (state?.openrouter?.keySet) via.push('openrouter');
  const ready = await guarded(() => engines(), null);
  if (Array.isArray(ready)) {
    for (const name of ready) if (!IGNORED_ENGINES.has(name) && !via.includes(name)) via.push(name);
  }
  if (await guarded(() => mock(), false)) via.push('mock');
  return { signedIn: via.length > 0, via };
}
