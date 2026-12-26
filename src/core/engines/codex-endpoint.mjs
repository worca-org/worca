import { listGlobalModels } from '../settings.mjs';
import { listPluginModels } from '../plugin-models.mjs';
import { policyCatalogModels } from '../policy/cache.mjs';
import { providerReadiness, upstreamSettings } from '../bridge/registry.mjs';
import { codexReaches } from '../../shared/connections.mjs';
import { codexBuiltinModels } from '../codex-catalog.mjs';
import { catalogueEfforts } from './model-efforts.mjs';

export const CODEX_PROVIDER_KEY_ENV = 'WORCA_CODEX_PROVIDER_KEY';
const HEADER_ENV_PREFIX = 'WORCA_CODEX_PROVIDER_HEADER_';

const tomlStr = (s) => JSON.stringify(String(s));

export function findCodexEndpointEntry(id) {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (!key) return null;
  const hit = (m) => m && typeof m.id === 'string' && m.id.toLowerCase() === key;
  const shape = (m, source) => (codexReaches(m.upstream) ? { id: m.id, upstream: m.upstream, ...(m.cost ? { cost: m.cost } : {}), source } : null);
  try {
    const g = listGlobalModels().find(hit);
    if (g) return shape(g, 'global');
    const p = listPluginModels().find(hit);
    if (p) return shape(p, 'plugin');
    const t = policyCatalogModels().find(hit);
    return t ? shape(t, 'policy') : null;
  } catch {
    return null;
  }
}

export function codexModelEfforts(id) {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (!key) return null;
  const own = catalogueEfforts(key, 'codex');
  if (own) return own;
  try {
    const builtin = codexBuiltinModels().find((m) => m.id.toLowerCase() === key);
    return builtin ? [...builtin.efforts] : null;
  } catch {
    return null;
  }
}

export const hasCodexEndpoint = (id) => !!findCodexEndpointEntry(id);

export function codexEndpointSpawn(id) {
  const entry = findCodexEndpointEntry(id);
  if (!entry) return null;
  const ready = providerReadiness(entry.upstream);
  if (!ready.ok) {
    throw Object.assign(new Error(`model "${entry.id}": ${ready.message}`), { errorClass: 'auth', bridgeReason: ready.reason, bridgeProvider: entry.upstream.provider });
  }
  const us = upstreamSettings(entry.upstream);
  const pid = `worca_${entry.id.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`;
  const at = `model_providers.${pid}`;
  const args = ['-c', `model_provider=${tomlStr(pid)}`,
    '-c', `${at}.name=${tomlStr(`${entry.id} (worca)`)}`,
    '-c', `${at}.base_url=${tomlStr(us.baseUrl)}`,
    '-c', `${at}.wire_api="responses"`];
  const env = {};
  if (us.apiKey) {
    env[CODEX_PROVIDER_KEY_ENV] = us.apiKey;
    args.push('-c', `${at}.env_key=${tomlStr(CODEX_PROVIDER_KEY_ENV)}`);
  }
  const headers = Object.entries(us.headers || {});
  if (headers.length) {
    headers.forEach(([, v], i) => { env[`${HEADER_ENV_PREFIX}${i}`] = v; });
    // Why: Plain http_headers would put the values on argv, which every local user can read.
    args.push('-c', `${at}.env_http_headers={${headers.map(([k], i) => `${tomlStr(k)}=${tomlStr(`${HEADER_ENV_PREFIX}${i}`)}`).join(',')}}`);
  }
  return { model: us.model, args, env, secrets: Object.values(env), baseUrl: us.baseUrl, apiKey: us.apiKey || '', headers: Object.fromEntries(headers) };
}
