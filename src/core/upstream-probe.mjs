import { findBridgedEntry } from './bridge/registry.mjs';
import { copilotApiHost } from './bridge/providers/copilot.mjs';
import { providerConfig } from './settings.mjs';
import { resolveModelEnv } from './config.mjs';
import { brokerEnabled, slotOfBaseUrl, cachedBrokerInfo } from './broker-client.mjs';

export const ANTHROPIC_API = 'https://api.anthropic.com';
export const PROBE_TIMEOUT_MS = 5_000;
const UNREACHABLE_STATUS = new Set([502, 503, 504]);
const PROVIDER_MODE_KEYS = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const DEFAULT_BASE = { openai: 'https://api.openai.com/v1', anthropic: ANTHROPIC_API };
const DEFAULT_DEPS = { findBridgedEntry, resolveModelEnv, providerConfig, copilotApiHost, brokerEnabled, slotOfBaseUrl, cachedBrokerInfo };

const isOn = (v) => typeof v === 'string' && v !== '' && !/^(0|false)$/i.test(v.trim());
const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };
const target = (url, via) => { const origin = originOf(url); return origin && origin !== 'null' ? { origin, via } : null; };

function brokerUpstream(deps, { id = null, protocol = null } = {}) {
  const slots = deps.cachedBrokerInfo()?.slots || [];
  const s = (id && slots.find((x) => x.id === id)) || (protocol && slots.find((x) => x.protocol === protocol));
  return s && typeof s.upstream === 'string' ? s.upstream : null;
}

export function probeTargetForModel(modelId, { env = process.env, deps = DEFAULT_DEPS } = {}) {
  try {
    const bridged = modelId ? deps.findBridgedEntry(modelId) : null;
    if (bridged) {
      const up = bridged.upstream || {};
      if (up.provider === 'copilot') {
        if (deps.brokerEnabled(env)) {
          const s = (deps.cachedBrokerInfo()?.slots || []).find((x) => x.auth === 'copilot');
          return s && typeof s.upstream === 'string' ? target(s.upstream, 'broker') : null;
        }
        const c = deps.providerConfig('copilot');
        return target(deps.copilotApiHost(c.accountType, c.enterpriseHost || null), 'bridge');
      }
      return target(up.baseUrl || deps.providerConfig(up.provider).baseUrl || DEFAULT_BASE[up.provider], 'bridge');
    }
    const base = modelId ? deps.resolveModelEnv(modelId)?.ANTHROPIC_BASE_URL : null;
    if (base) {
      const slot = deps.slotOfBaseUrl(base, env);
      if (slot) return target(brokerUpstream(deps, { id: slot }) || ANTHROPIC_API, 'broker');
      return target(base, 'env');
    }
    if (deps.brokerEnabled(env)) return target(brokerUpstream(deps, { protocol: 'anthropic' }) || ANTHROPIC_API, 'broker');
    if (PROVIDER_MODE_KEYS.some((k) => isOn(env[k]))) return null;
    if (env.ANTHROPIC_BASE_URL) return target(env.ANTHROPIC_BASE_URL, 'ambient');
    return { origin: ANTHROPIC_API, via: 'default' };
  } catch {
    return null;
  }
}

export async function probeReachable(origin, { timeoutMs = PROBE_TIMEOUT_MS, signal, fetch: f = globalThis.fetch } = {}) {
  const sig = signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs);
  try {
    const res = await f(origin, { method: 'HEAD', redirect: 'manual', signal: sig });
    try { await res.body?.cancel?.(); } catch {}
    return !UNREACHABLE_STATUS.has(res.status);
  } catch (err) {
    if (signal?.aborted) throw err;
    return false;
  }
}

export function hostOf(origin) {
  try { return new URL(origin).host; } catch { return String(origin || ''); }
}
