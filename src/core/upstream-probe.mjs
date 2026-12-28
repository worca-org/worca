import { findBridgedEntry } from './bridge/registry.mjs';
import { copilotApiHost } from './bridge/providers/copilot.mjs';
import { providerConfig } from './settings.mjs';
import { resolveModelEnv } from './config.mjs';
import { brokerEnabled, slotOfBaseUrl, cachedBrokerInfo } from './broker-client.mjs';
import { readUserSignIn } from './engines/claude-sign-in.mjs';

export const ANTHROPIC_API = 'https://api.anthropic.com';
export const PROBE_TIMEOUT_MS = 5_000;
const UNREACHABLE_STATUS = new Set([502, 503, 504]);
const PROVIDER_MODE_KEYS = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const DEFAULT_BASE = { openai: 'https://api.openai.com/v1', anthropic: ANTHROPIC_API };
const DEFAULT_DEPS = { findBridgedEntry, resolveModelEnv, providerConfig, copilotApiHost, brokerEnabled, slotOfBaseUrl, cachedBrokerInfo, userEnv: () => readUserSignIn().env };

const isOn = (v) => typeof v === 'string' && v !== '' && !/^(0|false)$/i.test(v.trim());
const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };
export function isDefaultAnthropicBase(url) {
  try { return new URL(String(url).trim()).origin === ANTHROPIC_API; } catch { return false; }
}
const target = (url, via) => { const origin = originOf(url); return origin && origin !== 'null' ? { origin, via } : null; };

function brokerUpstream(deps, { id = null, protocol = null } = {}) {
  const slots = deps.cachedBrokerInfo()?.slots || [];
  const s = (id && slots.find((x) => x.id === id)) || (protocol && slots.find((x) => x.protocol === protocol));
  return s && typeof s.upstream === 'string' ? s.upstream : null;
}

const settingsFileName = (env) => (String(env?.CLAUDE_CONFIG_DIR ?? '').trim() ? 'settings.json in CLAUDE_CONFIG_DIR' : '~/.claude/settings.json');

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
    const fileEnv = (typeof deps.userEnv === 'function' ? deps.userEnv() : null) || {};
    if (PROVIDER_MODE_KEYS.some((k) => isOn(env[k]) || isOn(fileEnv[k]))) return null;
    const fromFile = typeof fileEnv.ANTHROPIC_BASE_URL === 'string' && fileEnv.ANTHROPIC_BASE_URL.trim() ? fileEnv.ANTHROPIC_BASE_URL : null;
    const ambient = fromFile || env.ANTHROPIC_BASE_URL;
    if (ambient && !isDefaultAnthropicBase(ambient)) {
      const t = target(ambient, 'ambient');
      return t && { ...t, variable: 'ANTHROPIC_BASE_URL', ...(fromFile ? { file: settingsFileName(env) } : {}) };
    }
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
