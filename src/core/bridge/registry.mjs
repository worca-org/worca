import { listGlobalModels, openRouterConfig, providerConfig, providerSecretSet, resolveProviderSecret } from '../settings.mjs';
import { listPluginModels, pluginUpstream } from '../plugin-models.mjs';
import { policyCatalogModels } from '../policy/cache.mjs';
import { isLocalBaseUrl, isOpenRouterBaseUrl, OWN_SIGNIN_ENGINES } from '../model-env.mjs';
import { brokerEnabled } from '../broker-client.mjs';
import { routeBridgedUpstream } from '../broker-routing.mjs';
import { VAULT_MESSAGES, isVaultRef } from '../secrets/refs.mjs';

export function keyOptional(provider, baseUrl) {
  return provider === 'openai' && isLocalBaseUrl(baseUrl);
}

function originOf(u) {
  try { return new URL(String(u || '').trim()).origin.toLowerCase(); } catch { return ''; }
}

export function providerKeyFor(upstream, cfg) {
  if (upstream && upstream.baseUrl && originOf(upstream.baseUrl) !== originOf(cfg && cfg.baseUrl)) return '';
  return resolveProviderSecret(cfg && cfg.apiKey, process.env, providerKeyField(upstream));
}

const providerKeyField = (upstream) => `providers.${upstream && upstream.provider === 'anthropic' ? 'anthropic' : 'openai'}.apiKey`;
const lockedRef = (v, field) => isVaultRef(v) && !resolveProviderSecret(v, process.env, field);
const lockedMessage = (p) => `provider ${p}: ${VAULT_MESSAGES['store-locked']}`;

const openRouterCfg = () => ({ openrouter: openRouterConfig(), openai: providerConfig('openai') });
const hasText = (v) => typeof v === 'string' && v.trim() !== '';
const unsetRef = (v, field) => hasText(v) && !isVaultRef(v) && !resolveProviderSecret(v, process.env, field);
const isHttps = (u) => { try { return new URL(String(u || '').trim()).protocol === 'https:'; } catch { return false; } };
const cfgParts = (cfg) => ({ r: (cfg && cfg.openrouter) || {}, oa: (cfg && cfg.openai) || {} });
const nonEmptyList = (v) => Array.isArray(v) && v.length > 0;

const effectiveBase = (upstream, oa) => (upstream && upstream.baseUrl) || oa.baseUrl;

export function isOpenRouterEntry(upstream, oa) {
  return !!upstream && upstream.provider === 'openai' && isOpenRouterBaseUrl(effectiveBase(upstream, oa));
}

export function openRouterKeyFor(upstream, cfg = openRouterCfg()) {
  const own = resolveProviderSecret(upstream && upstream.apiKey, process.env, 'models.upstream.apiKey');
  if (own) return { value: own, source: 'entry' };
  const { r, oa } = cfgParts(cfg);
  if (!isOpenRouterEntry(upstream, oa)) return { value: '', source: '' };
  if (hasText(r.apiKey)) {
    return isHttps(effectiveBase(upstream, oa)) ? { value: resolveProviderSecret(r.apiKey, process.env, 'providers.openrouter.apiKey'), source: 'openrouter' } : { value: '', source: '' };
  }
  const sameOrigin = !upstream.baseUrl || originOf(upstream.baseUrl) === originOf(oa.baseUrl);
  if (isOpenRouterBaseUrl(oa.baseUrl) && hasText(oa.apiKey) && sameOrigin) {
    return { value: providerKeyFor(upstream, oa), source: 'openai-legacy' };
  }
  return { value: '', source: '' };
}

export function openRouterRouting(upstream, cfg = openRouterCfg()) {
  const o = (upstream && upstream.openrouter) || {};
  const op = o.provider && typeof o.provider === 'object' ? o.provider : {};
  const { r } = cfgParts(cfg);
  const provider = {};
  if (nonEmptyList(op.order)) provider.order = [...op.order];
  else if (nonEmptyList(r.order)) provider.order = [...r.order];
  const sort = op.sort || r.sort;
  if (sort) provider.sort = sort;
  if (typeof op.allow_fallbacks === 'boolean') provider.allow_fallbacks = op.allow_fallbacks;
  else if (r.allowFallbacks === false) provider.allow_fallbacks = false;
  const out = {};
  if (nonEmptyList(o.models)) out.models = [...o.models];
  if (Object.keys(provider).length) out.provider = provider;
  return Object.keys(out).length ? out : undefined;
}

export const pluginBridgedUpstream = (m) => pluginUpstream(m, { withSecrets: !brokerEnabled() });

const bridgedUpstream = (m) => (m.upstream && ![...OWN_SIGNIN_ENGINES, 'copilot'].includes(m.engine || 'claude') ? m.upstream : null);

export function findBridgedEntry(id) {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (!key) return null;
  const g = listGlobalModels().find((m) => m.id.toLowerCase() === key);
  if (g) return bridgedUpstream(g) ? { id: g.id, label: g.label, upstream: g.upstream, cost: g.cost, source: 'global' } : null;
  const p = listPluginModels().find((m) => m.id.toLowerCase() === key);
  if (p) return bridgedUpstream(p) ? { id: p.id, label: p.label, upstream: pluginBridgedUpstream(p), cost: p.cost, source: 'plugin', plugin: p.plugin } : null;
  let t = null;
  try { t = policyCatalogModels().find((m) => m.id.toLowerCase() === key); } catch { t = null; }
  if (t && bridgedUpstream(t)) return { id: t.id, label: t.label, upstream: t.upstream, source: 'policy' };
  return null;
}

export function providerReadiness(upstream) {
  if (!upstream) return { ok: true };
  const p = upstream.provider;
  if (brokerEnabled()) {
    const r = routeBridgedUpstream(upstream);
    return r.error ? { ok: false, reason: 'no_key', message: `provider ${p}: ${r.error}` } : { ok: true };
  }
  if (p === 'copilot') {
    const cfg = providerConfig('copilot');
    if (!resolveProviderSecret(cfg.githubToken, process.env, 'providers.copilot.githubToken')) {
      if (isVaultRef(cfg.githubToken)) return { ok: false, reason: 'not_signed_in', message: lockedMessage(p) };
      return { ok: false, reason: 'not_signed_in', message: 'provider copilot: not signed in; run `worca models login copilot` or open Models › Providers' };
    }
    return { ok: true };
  }
  const cfg = providerConfig(p);
  if (p === 'openai' && isOpenRouterEntry(upstream, cfg)) return openRouterReadiness(upstream, { openrouter: openRouterConfig(), openai: cfg });
  const key = resolveProviderSecret(upstream.apiKey, process.env, 'models.upstream.apiKey') || providerKeyFor(upstream, cfg);
  const providerKeyHere = !upstream.baseUrl || originOf(upstream.baseUrl) === originOf(cfg.baseUrl);
  if (!key && (lockedRef(upstream.apiKey, 'models.upstream.apiKey') || (providerKeyHere && lockedRef(cfg.apiKey, providerKeyField(upstream))))) {
    return { ok: false, reason: 'no_key', message: lockedMessage(p) };
  }
  const has = (providerKeyHere && providerSecretSet(p)) || !!upstream.apiKey;
  if (!key && (has || !keyOptional(p, upstream.baseUrl || cfg.baseUrl))) {
    return {
      ok: false, reason: 'no_key',
      message: has
        ? `provider ${p}: the API key's \${VAR} is not set in worca's environment`
        : providerKeyHere
          ? `provider ${p}: no API key; open Models › Providers`
          : `provider ${p}: no API key for ${originOf(upstream.baseUrl)}; the provider's key is for ${originOf(cfg.baseUrl)}, so give the model its own key (its Connection › Advanced)`,
    };
  }
  return { ok: true };
}

function openRouterReadiness(upstream, cfg) {
  const k = openRouterKeyFor(upstream, cfg);
  if (k.value) return { ok: true };
  const deciding = k.source === 'openrouter' ? cfg.openrouter.apiKey : k.source === 'openai-legacy' ? cfg.openai.apiKey : '';
  const no = (message) => ({ ok: false, reason: 'no_key', message });
  const decidingField = k.source === 'openrouter' ? 'providers.openrouter.apiKey' : 'providers.openai.apiKey';
  if (lockedRef(upstream.apiKey, 'models.upstream.apiKey') || lockedRef(deciding, decidingField)) return no(lockedMessage('openai'));
  if (unsetRef(upstream.apiKey, 'models.upstream.apiKey') || unsetRef(deciding, decidingField)) return no('provider openai: the API key\'s ${VAR} is not set in worca\'s environment');
  if (hasText(cfg.openrouter.apiKey) && !isHttps(effectiveBase(upstream, cfg.openai))) {
    return no('provider openai: the OpenRouter key goes only over https; use https://openrouter.ai/api/v1 as the model\'s base URL');
  }
  return no('provider openai: no API key; set the OpenRouter key under Models › Providers');
}

export function upstreamSettings(upstream) {
  const cfg = providerConfig(upstream.provider);
  const p = upstream.provider;
  const common = {
    provider: p,
    api: upstream.api,
    model: upstream.model,
    baseUrl: upstream.baseUrl || cfg.baseUrl || null,
    headers: upstream.headers || {},
    capabilities: upstream.capabilities || {},
  };
  if (p === 'openai' && isOpenRouterEntry(upstream, cfg)) {
    const orCfg = { openrouter: openRouterConfig(), openai: cfg };
    const routing = openRouterRouting(upstream, orCfg);
    return {
      ...common,
      apiKey: openRouterKeyFor(upstream, orCfg).value,
      githubToken: null,
      accountType: null,
      ...(routing ? { openrouter: routing } : {}),
      maxConcurrent: orCfg.openrouter.maxConcurrent,
      queue: 'openrouter',
    };
  }
  return {
    ...common,
    apiKey: p === 'copilot' ? null : (resolveProviderSecret(upstream.apiKey, process.env, 'models.upstream.apiKey') || providerKeyFor(upstream, cfg) || ''),
    githubToken: p === 'copilot' ? resolveProviderSecret(cfg.githubToken, process.env, 'providers.copilot.githubToken') : null,
    accountType: p === 'copilot' ? cfg.accountType : null,
    enterpriseHost: p === 'copilot' ? (cfg.enterpriseHost || null) : null,
    ...(upstream.openrouter ? { openrouter: upstream.openrouter } : {}),
    maxConcurrent: cfg.maxConcurrent,
    queue: p,
  };
}
