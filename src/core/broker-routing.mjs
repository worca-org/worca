import { brokerEnabled, cachedBrokerInfo, slotOfBaseUrl } from './broker-client.mjs';
import { isLocalBaseUrl } from './model-env.mjs';
import { findBridgedEntry } from './bridge/registry.mjs';
import { providerConfig, listGlobalModels } from './settings.mjs';
import { listPluginModels } from './plugin-models.mjs';
import { pluginModelRoute } from './plugin-broker-slots.mjs';

const DEFAULT_BASE = Object.freeze({ openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com' });

export function slotForBaseUrl(baseUrl, slots = [], protocol = null) {
  let u;
  try { u = new URL(String(baseUrl || '').trim()); } catch { return null; }
  const same = slots.filter((x) => x.auth !== 'copilot' && x.auth !== 'github-user' && x.upstream === u.origin);
  const s = (protocol && same.find((x) => x.protocol === protocol)) || same[0];
  if (!s) return null;
  return { slot: s.id, prefix: u.pathname.replace(/\/+$/, '') };
}

export function routeUpstream(upstream, { slots = [], providerBaseUrl = null } = {}) {
  if (!upstream) return { slot: 'anthropic', prefix: '' };
  if (upstream.provider === 'copilot') {
    const s = slots.find((x) => x.auth === 'copilot');
    return s ? { slot: s.id, prefix: '', copilot: true } : { error: 'the credential broker has no GitHub Copilot slot' };
  }
  const base = upstream.baseUrl || providerBaseUrl || DEFAULT_BASE[upstream.provider] || null;
  if (!base) return { error: `provider ${upstream.provider} has no base URL` };
  const protocol = upstream.api === 'anthropic' || upstream.provider === 'anthropic' ? 'anthropic' : 'openai';
  const hit = slotForBaseUrl(base, slots, protocol);
  if (hit) return hit;
  if (isLocalBaseUrl(base)) return { keyless: true };
  let host = base;
  try { host = new URL(base).host; } catch {}
  return { error: `no credential slot for ${host}: the broker's operator adds it to WORCA_BROKER_SLOTS_FILE` };
}

export function brokerSlots() {
  return cachedBrokerInfo()?.slots || [];
}

export function routeBridgedUpstream(upstream) {
  let providerBaseUrl = null;
  try { providerBaseUrl = upstream && upstream.provider !== 'copilot' ? (providerConfig(upstream.provider).baseUrl || null) : null; } catch {}
  return routeUpstream(upstream, { slots: brokerSlots(), providerBaseUrl });
}

export function manifestModels(manifest, out = new Set(), depth = 0) {
  if (!manifest || typeof manifest !== 'object' || depth > 8) return out;
  if (Array.isArray(manifest)) { for (const x of manifest) manifestModels(x, out, depth + 1); return out; }
  for (const [k, v] of Object.entries(manifest)) {
    if (depth === 0 && k === 'runOverlay') continue;
    if (k === 'wanted') continue;
    if (k === 'model' && typeof v === 'string' && v.trim()) out.add(v.trim());
    else if (v && typeof v === 'object') manifestModels(v, out, depth + 1);
  }
  return out;
}

export function manifestNeedsModel(manifest) {
  if (!manifest || typeof manifest !== 'object' || manifest.auto) return true;
  const nodes = manifest.graph?.nodes ?? manifest.nodes;
  if (!Array.isArray(nodes)) return true;
  return nodes.some((n) => n && n.kind === 'agent');
}

export function workflowNeedsModel(row) {
  if (!row || typeof row !== 'object' || row.auto || !Array.isArray(row.nodes)) return true;
  return row.nodes.some((n) => n && n.kind === 'agent');
}

export function missingCredentials(modelIds, slotOf, status = []) {
  const need = new Map();
  const errors = [];
  for (const id of new Set(modelIds)) {
    const r = slotOf(id);
    if (!r || r.keyless) continue;
    if (r.error) { errors.push(`${id}: ${r.error}`); continue; }
    if (!need.has(r.slot)) need.set(r.slot, []);
    need.get(r.slot).push(id);
  }
  const byId = new Map(status.map((s) => [s.id, s]));
  const missing = [];
  for (const [slot, models] of need) {
    const s = byId.get(slot);
    if (s && ['set', 'keyless', 'operator'].includes(s.state)) continue;
    missing.push({ slot, label: s?.label || slot, state: s?.state || 'missing', models });
  }
  return { missing, errors };
}

export function describeMissing({ missing, errors }, keyPage) {
  const parts = missing.map((m) => `${m.label} (${m.state === 'invalid' ? 'rejected by the provider' : 'not added'}; needed by ${m.models.join(', ')})`);
  const where = keyPage ? ` Add them on the key page (${keyPage}), then start again.` : '';
  return [
    parts.length ? `missing credentials: ${parts.join('; ')}.${where}` : '',
    errors.length ? `models that can't reach a credential: ${errors.join('; ')}.` : '',
  ].filter(Boolean).join(' ');
}

export function modelSlot(modelId) {
  if (!brokerEnabled()) return null;
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return null;
  const bridged = findBridgedEntry(id);
  if (bridged) {
    const r = routeBridgedUpstream(bridged.upstream);
    return r.slot ? { slot: r.slot } : r;
  }
  const pr = pluginModelRoute(id);
  if (pr) return pr.slot ? { slot: pr.slot } : pr;
  const lc = id.toLowerCase();
  let entry = null;
  try { entry = listGlobalModels().find((m) => m.id.toLowerCase() === lc) || listPluginModels().find((m) => m.id.toLowerCase() === lc) || null; } catch { entry = null; }
  const base = entry && entry.env && typeof entry.env.ANTHROPIC_BASE_URL === 'string' ? entry.env.ANTHROPIC_BASE_URL : null;
  if (!base) return { slot: 'anthropic' };
  const s = slotOfBaseUrl(base);
  return s ? { slot: s } : { error: 'this model routes around the credential broker' };
}
