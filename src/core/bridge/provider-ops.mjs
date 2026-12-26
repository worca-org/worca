import {
  providerConfig, allProviders, updateProvider, resolveProviderSecret, providerSecretSet,
  clearCopilotSignIn,
  listGlobalModels, addGlobalModel, updateGlobalModel, updateSpeech, updateImages, updateSound,
  openRouterConfig, updateOpenRouter, maskStoredSecret,
} from '../settings.mjs';
import { speechState } from '../speech.mjs';
import { imagesState } from '../images.mjs';
import { soundState } from '../sound.mjs';
import { speechAssetStore } from '../speech-assets.mjs';
import { modelEnvRef, UPSTREAM_PROVIDERS, isUpstreamBaseUrl, isOpenRouterBaseUrl, EFFORTS } from '../model-env.mjs';
import {
  startDeviceFlow, pollDeviceFlow, githubLogin, copilotToken, invalidateCopilotToken,
  listCopilotModels, copilotUsage, catalogEntryForCopilotModel, copilotApiFor,
  copilotHeaders, normalizeCopilotModel, copilotCatalogId, copilotAccountHost,
  copilotRefusalText,
} from './providers/copilot.mjs';
import { keyOptional, openRouterKeyFor, providerKeyFor } from './registry.mjs';
import { copilotBlockHost } from '../ghe-host.mjs';
import { listEndpointModels, catalogEntryForEndpointModel, importableModel } from './providers/endpoint.mjs';
import { brokerEnabled, brokerInfo, cachedBrokerInfo, mintSpawnToken, revokeSpawnToken, slotBaseUrl, personSlots } from '../broker-client.mjs';
import { routeUpstream } from '../broker-routing.mjs';
import { resolveBillTo } from '../billing.mjs';
import { harnessesOf } from '../../shared/connections.mjs';
import { fmtUsd } from '../../shared/format.mjs';
import { opencodeModelIds } from '../engines/opencode.mjs';
import { agyModels, collapseAgyModels } from '../engines/gemini.mjs';

export { copilotCatalogId };

export function brokerRefusal(what) {
  if (!brokerEnabled()) return null;
  const keyPage = cachedBrokerInfo()?.publicUrl;
  return Object.assign(new Error(`worca can't ${what}: with the credential broker, each person does that on the key page${keyPage ? ` (${keyPage})` : ''}`), { code: 'BROKER' });
}
function refuseWithBroker(what) { const err = brokerRefusal(what); if (err) throw err; }

async function withAuxBrokerToken(slot, fn) {
  const info = await brokerInfo();
  let billTo = resolveBillTo(null);
  if (info.mode === 'multi' && (!billTo || billTo === 'local')) {
    throw Object.assign(new Error('sign in through the identity proxy first: the provider is asked with your own key'), { code: 'BROKER' });
  }
  const minted = await mintSpawnToken({ billTo: billTo || 'local', slots: [slot], kind: 'aux' });
  try { return await fn(minted.token); } finally { revokeSpawnToken(minted.spawnId); }
}

async function brokerFailure(res, what) {
  try {
    const j = await res.json();
    const m = j?.error?.message;
    if (typeof m === 'string' && m) return m;
  } catch {}
  return `${what} answered ${res.status}`;
}
import { isOpenRouter } from './openrouter.mjs';
import { isMaskedEcho } from '../../shared/is.mjs';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

const sessions = new Map();
const SESSION_TTL_MS = 20 * 60 * 1000;

function sweepSessions(now = Date.now()) {
  for (const [k, s] of sessions) if (s.expiresAt < now) sessions.delete(k);
}

export async function beginCopilotLogin({ fetch: f } = {}) {
  refuseWithBroker('sign in to GitHub Copilot');
  const enterpriseHost = copilotAccountHost(providerConfig('copilot'));
  sweepSessions();
  const flow = await startDeviceFlow({ fetch: f, enterpriseHost });
  sessions.set(flow.deviceCode, { startedAt: Date.now(), expiresAt: Date.now() + Math.min(flow.expiresIn * 1000, SESSION_TTL_MS), interval: flow.interval, enterpriseHost });
  return flow;
}

export async function pollCopilotLogin(deviceCode, { fetch: f } = {}) {
  sweepSessions();
  const s = sessions.get(deviceCode);
  if (!s) return { error: 'unknown or expired sign-in session; start again' };
  const eh = s.enterpriseHost;
  const r = await pollDeviceFlow(deviceCode, { fetch: f, enterpriseHost: eh });
  if (r.pending) { if (r.interval) s.interval = r.interval; return { pending: true, interval: s.interval }; }
  sessions.delete(deviceCode);
  if (r.error) return { error: r.error };
  let login = '';
  try { login = await githubLogin(r.token, { fetch: f, enterpriseHost: eh }); } catch { login = ''; }
  try {
    await copilotToken(r.token, { fetch: f, force: true, enterpriseHost: eh });
  } catch (err) {
    if (err && err.code === 'AUTH') return { error: copilotRefusalText({ host: eh || 'github.com', status: err.status, login, github: err.github, via: 'sign-in' }) };
    return { error: err && err.code === 'EXCHANGE' ? `signed in as ${login || 'GitHub user'}, but the account has no Copilot access: ${err.message}` : (err.message || String(err)) };
  }
  try {
    await updateProvider('copilot', { githubToken: r.token, ...(login ? { login } : {}) }, { expectCopilotHost: eh });
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
  return { ok: true, login };
}

export async function copilotLogout({ agreedSignOut } = {}) {
  const cfg = providerConfig('copilot');
  const tok = resolveProviderSecret(cfg.githubToken, process.env, 'providers.copilot.githubToken');
  await clearCopilotSignIn({ agreedSignOut });
  if (tok) invalidateCopilotToken(tok, { enterpriseHost: safeAccountHost(cfg) });
}

function safeAccountHost(cfg) {
  const h = copilotBlockHost(cfg);
  return h === 'github.com' ? null : h;
}

const secretSource = (v) => (!v ? null : modelEnvRef(v) ? 'env' : 'stored');

export async function providersState({ quota = false, fetch: f, person = resolveBillTo(null) } = {}) {
  const all = allProviders();
  const c = all.copilot;
  const token = resolveProviderSecret(c.githubToken, process.env, 'providers.copilot.githubToken');
  const copilot = {
    connected: !!token,
    login: c.login || null,
    accountType: c.accountType,
    enterpriseHost: c.enterpriseHost || null,
    githubHost: copilotBlockHost(c),
    maxConcurrent: c.maxConcurrent,
    tokenSource: secretSource(c.githubToken),
    tokenRef: modelEnvRef(c.githubToken) ? c.githubToken : null,
    quota: null,
  };
  if (quota && token) {
    try { copilot.quota = await copilotUsage(token, { fetch: f, enterpriseHost: copilotAccountHost(c) }); } catch { copilot.quota = null; }
  }
  const keyed = (name) => {
    const p = all[name];
    return {
      configured: !!resolveProviderSecret(p.apiKey, process.env, `providers.${name}.apiKey`),
      keyOptional: keyOptional(name, p.baseUrl),
      keySet: providerSecretSet(name),
      keySource: secretSource(p.apiKey),
      keyRef: modelEnvRef(p.apiKey) ? p.apiKey : null,
      keyMasked: p.apiKey && !modelEnvRef(p.apiKey) ? maskStoredSecret(p.apiKey, `providers.${name}.apiKey`) : null,
      baseUrl: p.baseUrl,
      maxConcurrent: p.maxConcurrent,
    };
  };
  const broker = brokerEnabled() ? await brokerProviders(all, person) : { enabled: false };
  return { copilot, openrouter: openRouterState(), openai: keyed('openai'), anthropic: keyed('anthropic'), speech: { ...speechState(), cacheBytes: speechCacheBytes() }, images: imagesState(), sound: soundState(), broker };
}

function openRouterState() {
  const { key: k, text } = openRouterAccount();
  const { maxConcurrent, order, sort, allowFallbacks } = openRouterConfig();
  return {
    keySet: !!k.value,
    keySource: secretSource(text),
    keyRef: modelEnvRef(text) ? text : null,
    keyMasked: text && !modelEnvRef(text) ? maskStoredSecret(text, k.source === 'openai-legacy' ? 'providers.openai.apiKey' : 'providers.openrouter.apiKey') : null,
    legacyKey: k.source === 'openai-legacy',
    maxConcurrent, order, sort, allowFallbacks,
  };
}

async function brokerProviders(all, person) {
  const info = cachedBrokerInfo() || await brokerInfo().catch(() => null);
  const out = { enabled: true, keyPage: info?.publicUrl || null, mode: info?.mode || null, providers: {} };
  const slots = info?.slots || [];
  const route = (name) => {
    if (name === 'copilot') {
      const s = slots.find((x) => x.auth === 'copilot');
      return s ? { slot: s.id } : { state: 'none', error: 'the credential broker has no GitHub Copilot slot' };
    }
    const r = name === 'openrouter'
      ? routeUpstream({ provider: 'openai', baseUrl: OPENROUTER_BASE_URL }, { slots })
      : routeUpstream({ provider: name, baseUrl: all[name].baseUrl || null }, { slots });
    return r.slot ? { slot: r.slot } : r.keyless ? { state: 'keyless' } : { state: 'none', error: r.error };
  };
  for (const name of ['copilot', 'openrouter', 'openai', 'anthropic']) out.providers[name] = route(name);
  const who = out.mode === 'multi' ? person : 'local';
  if (!who || (out.mode === 'multi' && who === 'local')) { out.signInNeeded = true; return out; }
  try {
    const mine = new Map(((await personSlots(who)).slots || []).map((x) => [x.id, x]));
    for (const p of Object.values(out.providers)) {
      if (!p.slot) continue;
      const s = mine.get(p.slot);
      p.state = s ? s.state : 'missing';
      if (s && s.suffix) p.suffix = s.suffix;
      if (s && s.label) p.label = s.label;
    }
  } catch (err) {
    out.error = err.message;
  }
  return out;
}

function dropMaskedKeys(patch, keys) {
  const p = { ...patch };
  for (const k of keys) if (isMaskedEcho(p[k])) delete p[k];
  return p;
}

async function patchKeyedBlock(patch, update, what) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return update(patch);
  const p = dropMaskedKeys(patch, ['apiKey']);
  if (typeof p.apiKey === 'string' && p.apiKey.trim()) refuseWithBroker(what);
  return update(p);
}

export async function patchProvider(name, patch = {}) {
  if (!UPSTREAM_PROVIDERS.includes(name)) throw new Error(`unknown provider ${JSON.stringify(name)}`);
  const p = dropMaskedKeys(patch, ['apiKey', 'githubToken']);
  if (brokerEnabled() && ['apiKey', 'githubToken'].some((k) => typeof p[k] === 'string' && p[k].trim())) refuseWithBroker('store a provider key');
  if (name !== 'copilot') return updateProvider(name, p);
  const { agreedSignOut, ...fields } = p;
  const was = providerConfig('copilot');
  const out = await updateProvider(name, fields, { agreedSignOut });
  const oldTok = resolveProviderSecret(was.githubToken, process.env, 'providers.copilot.githubToken');
  if (oldTok && !out.githubToken) invalidateCopilotToken(oldTok, { enterpriseHost: safeAccountHost(was) });
  return out;
}

function speechCacheBytes() {
  try { return speechAssetStore().size(); } catch { return null; }
}

export async function patchSpeech(patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('speech patch must be an object');
  const p = {};
  for (const [kind, side] of Object.entries(patch)) {
    p[kind] = side && typeof side === 'object' && !Array.isArray(side) ? dropMaskedKeys(side, ['apiKey']) : side;
  }
  if (brokerEnabled() && Object.values(p).some((s) => s && typeof s.apiKey === 'string' && s.apiKey.trim())) refuseWithBroker('store a speech key');
  return updateSpeech(p);
}

export async function patchImages(patch = {}) {
  return patchKeyedBlock(patch, updateImages, 'store an image service key');
}

export async function patchSound(patch = {}) {
  return patchKeyedBlock(patch, updateSound, 'store a sound key');
}

export function openRouterAccount() {
  const cfg = { openrouter: openRouterConfig(), openai: providerConfig('openai') };
  const own = typeof cfg.openrouter.apiKey === 'string' && cfg.openrouter.apiKey.trim() !== '';
  const legacyBase = String(cfg.openai.baseUrl || '').trim().replace(/\/+$/, '');
  const base = !own && isOpenRouter(legacyBase) ? legacyBase : OPENROUTER_BASE_URL;
  const key = openRouterKeyFor({ provider: 'openai', baseUrl: base }, cfg);
  const text = own ? cfg.openrouter.apiKey : key.source === 'openai-legacy' ? cfg.openai.apiKey : '';
  return { base, key, text };
}

export async function patchOpenRouter(patch = {}) {
  return patchKeyedBlock(patch, updateOpenRouter, 'store a provider key');
}

export async function copilotModelsForImport({ fetch: f } = {}) {
  let list;
  if (brokerEnabled()) {
    const route = routeUpstream({ provider: 'copilot' }, { slots: (await brokerInfo()).slots || [] });
    if (route.error) throw new Error(route.error);
    list = await withAuxBrokerToken(route.slot, async (token) => {
      const r = await (f || globalThis.fetch)(`${slotBaseUrl(route.slot)}/models`, { headers: copilotHeaders(token) });
      if (!r.ok) throw Object.assign(new Error(await brokerFailure(r, 'Copilot /models')), { status: r.status });
      const j = await r.json();
      const data = Array.isArray(j.data) ? j.data : (Array.isArray(j) ? j : []);
      return data.map(normalizeCopilotModel).filter((m) => m && (!m.type || m.type === 'chat'));
    });
  } else {
    const c = providerConfig('copilot');
    const token = resolveProviderSecret(c.githubToken, process.env, 'providers.copilot.githubToken');
    if (!token) throw Object.assign(new Error('not signed in to GitHub Copilot'), { code: 'NOT_SIGNED_IN' });
    list = await listCopilotModels(token, { accountType: c.accountType, enterpriseHost: copilotAccountHost(c), fetch: f });
  }
  const have = new Set(listGlobalModels().map((m) => m.id.toLowerCase()));
  return list.map((m) => { const catalogId = copilotCatalogId(m.id); return { ...m, api: copilotApiFor(m), catalogId, inCatalog: have.has(catalogId.toLowerCase()) }; })
    .sort((a, b) => (Number(b.pickerEnabled) - Number(a.pickerEnabled)) || a.name.localeCompare(b.name));
}

export async function importCopilotModels(ids, { fetch: f } = {}) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).map((s) => String(s)));
  if (!wanted.size) throw new Error('pick at least one model to import');
  const list = await copilotModelsForImport({ fetch: f });
  const byId = new Map(list.map((m) => [m.id, m]));
  const created = []; const updated = []; const skipped = [];
  for (const id of wanted) {
    const m = byId.get(id);
    if (!m) { skipped.push(id); continue; }
    const entry = catalogEntryForCopilotModel(m);
    if (m.inCatalog) {
      const current = listGlobalModels().find((x) => x.id.toLowerCase() === entry.id.toLowerCase());
      if (!current || !current.upstream || current.upstream.provider !== 'copilot') { skipped.push(id); continue; }
      const patch = { upstream: { ...current.upstream, api: entry.upstream.api, model: entry.upstream.model, capabilities: entry.upstream.capabilities } };
      const autoMediumOnly = current.upstream.api !== 'anthropic' && entry.upstream.api !== 'anthropic'
        && Array.isArray(current.efforts) && current.efforts.length === 1 && current.efforts[0] === 'medium'
        && !(current.upstream.capabilities && current.upstream.capabilities.reasoning === true);
      if (autoMediumOnly) {
        const next = entry.efforts === undefined ? [...EFFORTS] : entry.efforts;
        if (!(next.length === 1 && next[0] === 'medium')) patch.efforts = next;
      }
      await updateGlobalModel(current.id, patch);
      updated.push(current.id);
    } else {
      await addGlobalModel(entry);
      created.push(entry.id);
    }
  }
  return { created, updated, skipped };
}

function endpointBase(baseUrl) {
  const b = String(baseUrl || '').trim() || providerConfig('openai').baseUrl || '';
  if (!isUpstreamBaseUrl(b)) throw new Error('baseUrl must be an http(s) URL with no query or fragment');
  return b.replace(/\/+$/, '');
}

export async function endpointModelsForImport({ baseUrl, apiKey: entryKey = '', providerApiKey, providerBaseUrl, fetch: f } = {}) {
  const stored = providerConfig('openai');
  const p = { ...stored, baseUrl: providerBaseUrl ?? stored.baseUrl, apiKey: providerApiKey !== undefined ? providerApiKey : stored.apiKey };
  const base = endpointBase(baseUrl || p.baseUrl);
  const ownKey = typeof entryKey === 'string' ? entryKey.trim() : '';
  if (ownKey && brokerEnabled()) refuseWithBroker('store a model key');
  if (ownKey && modelEnvRef(ownKey) && !resolveProviderSecret(ownKey, process.env, null)) throw new Error(`${ownKey} is not set in worca's environment; export it where worca starts`);
  let out;
  const route = brokerEnabled() ? routeUpstream({ provider: 'openai', baseUrl: base }, { slots: (await brokerInfo()).slots || [] }) : null;
  if (route && route.error) throw new Error(route.error);
  if (route && route.slot) {
    out = await withAuxBrokerToken(route.slot, (token) => listEndpointModels(`${slotBaseUrl(route.slot)}${route.prefix}`, { apiKey: token, fetch: f, realBaseUrl: base }));
    out = { ...out, baseUrl: base };
  } else {
    const key = brokerEnabled() ? '' : ownKey ? resolveProviderSecret(ownKey, process.env, null)
      : isOpenRouterBaseUrl(base) ? openRouterKeyFor({ provider: 'openai', baseUrl: base }, { openrouter: openRouterConfig(), openai: p }).value
        : providerKeyFor({ baseUrl: base }, p);
    out = await listEndpointModels(base, { apiKey: key, fetch: f });
  }
  const models = listGlobalModels();
  const ctx = { server: out.server, baseUrl: out.baseUrl, providerBaseUrl: p.baseUrl, apiKey: ownKey };
  return {
    ...out,
    models: out.models.map((m) => {
      const t = endpointImportTarget(m, ctx, models);
      const usable = importableModel(m);
      return { ...m, catalogId: t.catalogId, inCatalog: !!t.current, importable: usable.ok, ...(usable.ok ? {} : { blocked: usable.why }) };
    }),
  };
}

const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();

function existingEndpointEntry(upstreamId, baseUrl, providerBaseUrl, models = listGlobalModels()) {
  const want = trimUrl(baseUrl);
  return models.find((x) => x.upstream && x.upstream.provider === 'openai'
    && x.upstream.model === upstreamId && trimUrl(x.upstream.baseUrl || providerBaseUrl) === want) || null;
}

function endpointImportTarget(m, { server, baseUrl, providerBaseUrl = '', apiKey = '' }, models = listGlobalModels()) {
  const entry = catalogEntryForEndpointModel(m, { server, baseUrl, providerBaseUrl, apiKey });
  const current = existingEndpointEntry(m.id, baseUrl, providerBaseUrl, models)
    || models.find((x) => x.id.toLowerCase() === entry.id.toLowerCase()) || null;
  return { entry, current, catalogId: current ? current.id : entry.id };
}

export async function importEndpointModels(ids, { baseUrl, apiKey = '', fetch: f } = {}) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).map((s) => String(s)));
  if (!wanted.size) throw new Error('pick at least one model to import');
  const ownKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const out = await endpointModelsForImport({ baseUrl, apiKey: ownKey, fetch: f });
  const byId = new Map(out.models.map((m) => [m.id, m]));
  const p = providerConfig('openai');
  const created = []; const updated = []; const skipped = [];
  for (const id of wanted) {
    const m = byId.get(id);
    if (!m) { skipped.push({ id, why: 'the endpoint does not serve it' }); continue; }
    if (!m.importable) { skipped.push({ id, why: m.blocked || 'not usable in a pipeline' }); continue; }
    const { entry, current } = endpointImportTarget(m, { server: out.server, baseUrl: out.baseUrl, providerBaseUrl: p.baseUrl, apiKey: ownKey });
    if (current) {
      if (!current.upstream || current.upstream.provider !== 'openai') { skipped.push({ id, why: `"${current.id}" already exists and is not an OpenAI-compatible entry` }); continue; }
      await updateGlobalModel(current.id, { upstream: { ...current.upstream, model: entry.upstream.model, ...(entry.upstream.baseUrl ? { baseUrl: entry.upstream.baseUrl } : {}), ...(entry.upstream.apiKey ? { apiKey: entry.upstream.apiKey } : {}), ...(entry.upstream.capabilities ? { capabilities: entry.upstream.capabilities } : {}) } });
      updated.push(current.id);
    } else {
      await addGlobalModel(entry);
      created.push(entry.id);
    }
  }
  return { created, updated, skipped, server: out.server, serverLabel: out.serverLabel, baseUrl: out.baseUrl, warnings: out.warnings };
}

const stripUserinfo = (s) => String(s).replace(/(\/\/)[^/\s:@]+(?::[^/\s@]*)?@/g, '$1');

export async function pendingImportIds({ copilot = null, openai = null } = {}, { endpointModels = endpointModelsForImport } = {}) {
  const have = new Set(listGlobalModels().map((m) => m.id.toLowerCase()));
  const pending = [];
  const copilotHarnesses = harnessesOf({ upstream: { provider: 'copilot' } });
  for (const id of copilot || []) {
    const catalogId = copilotCatalogId(id);
    if (!have.has(catalogId.toLowerCase())) pending.push({ id: catalogId, harnesses: copilotHarnesses, from: 'copilot-import' });
  }
  let unreachable = null;
  if (openai && Array.isArray(openai.ids) && openai.ids.length) {
    try {
      const out = await endpointModels({ baseUrl: openai.baseUrl, providerApiKey: openai.apiKey, providerBaseUrl: openai.providerBaseUrl });
      const want = new Set(openai.ids);
      for (const m of out.models || []) {
        if (!want.has(m.id) || !m.importable || m.inCatalog) continue;
        const entry = catalogEntryForEndpointModel(m, { server: out.server, baseUrl: out.baseUrl, providerBaseUrl: openai.providerBaseUrl || '' });
        pending.push({ id: m.catalogId, harnesses: harnessesOf(entry), from: 'openai-import' });
      }
    } catch (err) {
      unreachable = stripUserinfo(err && err.message ? err.message : err).replace(/\.$/, '');
    }
  }
  return { pending, unreachable };
}

export async function opencodeModelsForImport() {
  const ids = await opencodeModelIds();
  const have = new Set(listGlobalModels().map((m) => m.id.toLowerCase()));
  return ids.map((id) => {
    const hub = id.indexOf('/');
    const provider = hub > 0 ? id.slice(0, hub) : '';
    return { id, provider, name: hub > 0 ? id.slice(hub + 1) : id, catalogId: id, inCatalog: have.has(id.toLowerCase()) };
  });
}

function catalogEntryForOpencodeModel(m) {
  return { id: m.id, label: `${m.name} (OpenCode)`, engine: 'opencode' };
}

export async function importOpencodeModels(ids, { add = addGlobalModel } = {}) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).map((s) => String(s).trim()).filter(Boolean));
  if (!wanted.size) throw new Error('pick at least one model to import');
  const list = await opencodeModelsForImport();
  const byId = new Map(list.map((m) => [m.id, m]));
  const created = []; const skipped = [];
  for (const id of wanted) {
    const m = byId.get(id);
    if (!m) { skipped.push({ id, why: 'your opencode does not list it' }); continue; }
    const entry = catalogEntryForOpencodeModel(m);
    const current = m.inCatalog ? listGlobalModels().find((x) => x.id.toLowerCase() === entry.id.toLowerCase()) : null;
    if (current) {
      if (current.engine !== 'opencode') skipped.push({ id, why: `"${current.id}" already exists and is not an OpenCode model` });
      continue;
    }
    try {
      await add(entry);
      created.push(entry.id);
    } catch (err) {
      skipped.push({ id, why: String((err && err.message) || err) });
    }
  }
  return { created, updated: [], skipped };
}

function agyVendorOf(id) {
  const lc = String(id || '').toLowerCase();
  if (lc.startsWith('claude-')) return 'Anthropic';
  if (lc.startsWith('gemini-')) return 'Google';
  if (lc.startsWith('gpt-')) return 'OpenAI';
  return 'Antigravity';
}

export async function geminiModelsForImport({ listModels: list = agyModels } = {}) {
  const rows = collapseAgyModels(await list());
  const have = new Set(listGlobalModels().map((m) => m.id.toLowerCase()));
  return rows.map((m) => ({
    id: m.id,
    provider: agyVendorOf(m.id),
    name: m.name || m.id,
    catalogId: m.id,
    efforts: m.efforts,
    variants: m.variants,
    inCatalog: have.has(m.id.toLowerCase()),
    variantsInCatalog: m.variants.filter((v) => v.toLowerCase() !== m.id.toLowerCase() && have.has(v.toLowerCase())),
  }));
}

function catalogEntryForGeminiModel(m) {
  const entry = { id: m.id, label: `${m.name || m.id} (AGY)`, engine: 'gemini' };
  if (Array.isArray(m.efforts) && m.efforts.length) entry.efforts = [...m.efforts];
  return entry;
}

export async function importGeminiModels(ids, { add = addGlobalModel, listModels: list = agyModels } = {}) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).map((s) => String(s).trim()).filter(Boolean));
  if (!wanted.size) throw new Error('pick at least one model to import');
  const listed = await list();
  const rows = await geminiModelsForImport({ listModels: async () => listed });
  const byId = new Map(rows.map((m) => [m.id, m]));
  const raw = new Map(listed.map((m) => [m.id, m]));
  const have = new Set(listGlobalModels().map((m) => m.id.toLowerCase()));
  const created = []; const skipped = [];
  for (const id of wanted) {
    let m = byId.get(id);
    if (!m && raw.has(id)) {
      const r = raw.get(id);
      m = { id: r.id, name: r.name || r.id, efforts: [], inCatalog: have.has(r.id.toLowerCase()) };
    }
    if (!m) { skipped.push({ id, why: 'your agy CLI does not list it' }); continue; }
    const entry = catalogEntryForGeminiModel(m);
    const current = m.inCatalog ? listGlobalModels().find((x) => x.id.toLowerCase() === entry.id.toLowerCase()) : null;
    if (current) {
      if (current.engine !== 'gemini') skipped.push({ id, why: `"${current.id}" already exists and is not an Antigravity (AGY) model` });
      continue;
    }
    try {
      await add(entry);
      created.push(entry.id);
    } catch (err) {
      skipped.push({ id, why: String((err && err.message) || err) });
    }
  }
  return { created, updated: [], skipped };
}

const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export async function openRouterKeyInfo(baseUrl, apiKey, { fetch: f = globalThis.fetch, timeoutMs = 10_000 } = {}) {
  if (!apiKey) return null;
  try {
    const r = await f(`${String(baseUrl || '').replace(/\/+$/, '')}/key`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const j = await r.json();
    const d = j && j.data;
    if (!d || typeof d !== 'object') return null;
    const fd = d.free_model_daily_requests;
    const rl = d.rate_limit;
    return {
      limit: finiteOrNull(d.limit),
      limitRemaining: finiteOrNull(d.limit_remaining),
      usage: finiteOrNull(d.usage),
      usageDaily: finiteOrNull(d.usage_daily),
      isFreeTier: d.is_free_tier === true,
      freeDaily: fd && typeof fd === 'object' && finiteOrNull(fd.limit) !== null
        ? { used: finiteOrNull(fd.used) ?? 0, limit: fd.limit, remaining: finiteOrNull(fd.remaining) ?? Math.max(0, fd.limit - (finiteOrNull(fd.used) ?? 0)) }
        : null,
      rateLimit: rl && typeof rl === 'object' && finiteOrNull(rl.requests) > 0 ? { requests: rl.requests, interval: String(rl.interval || '') } : null,
    };
  } catch { return null; }
}

export function formatOpenRouterKeyInfo(info) {
  if (!info) return '';
  const bits = [];
  if (info.limit !== null && info.limit !== undefined) {
    const left = info.limitRemaining ?? (info.usage !== null && info.usage !== undefined ? Math.max(0, info.limit - info.usage) : null);
    bits.push(left !== null ? `credit ${fmtUsd(left)} of ${fmtUsd(info.limit)} left` : `credit limit ${fmtUsd(info.limit)}`);
  } else {
    bits.push('no credit limit');
    if (info.usage !== null && info.usage !== undefined) bits.push(`${fmtUsd(info.usage)} used`);
  }
  if (info.freeDaily) bits.push(`free-model requests today ${info.freeDaily.remaining} / ${info.freeDaily.limit}`);
  if (info.isFreeTier) bits.push('free tier');
  if (info.rateLimit) bits.push(`rate limit ${info.rateLimit.requests} per ${info.rateLimit.interval}`);
  return bits.join(' · ');
}

async function testOpenRouterKey(base, key, f) {
  if (!key) return { ok: false, message: 'no API key configured; OpenRouter lists models without one, but every call needs it' };
  try {
    const r = await f(`${base}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    if (r.status === 401 || r.status === 403) return { ok: false, message: `authentication failed (${r.status})` };
    if (!r.ok) return { ok: false, message: `endpoint answered ${r.status}` };
    const j = await r.json().catch(() => null);
    const n = j && Array.isArray(j.data) ? j.data.length : undefined;
    const info = await openRouterKeyInfo(base, key, { fetch: f });
    if (!info) return { ok: false, message: 'authentication failed; OpenRouter did not accept the key (its /key check failed)' };
    return { ok: true, ...(n !== undefined ? { models: n } : {}), openrouter: info, detail: formatOpenRouterKeyInfo(info) };
  } catch (err) {
    return { ok: false, message: `endpoint unreachable: ${err && err.message ? err.message : String(err)}` };
  }
}

export async function testProviderConnection(name, { fetch: f = globalThis.fetch, baseUrl = '', apiKey } = {}) {
  if (brokerEnabled()) {
    const keyPage = cachedBrokerInfo()?.publicUrl;
    return { ok: false, message: `keys are held by the credential broker: test yours on the key page${keyPage ? ` (${keyPage})` : ''}` };
  }
  if (name === 'copilot') {
    const c = providerConfig('copilot');
    const token = resolveProviderSecret(c.githubToken, process.env, 'providers.copilot.githubToken');
    if (!token) return { ok: false, message: 'not signed in' };
    try { await copilotToken(token, { fetch: f, force: true, enterpriseHost: copilotAccountHost(c) }); return { ok: true }; } catch (err) { return { ok: false, message: err.message || String(err) }; }
  }
  if (name === 'openrouter') {
    const typed = typeof apiKey === 'string' && !isMaskedEcho(apiKey) ? apiKey.trim() : null;
    const { base, key, text } = typed === null
      ? openRouterAccount()
      : { base: OPENROUTER_BASE_URL, key: { value: resolveProviderSecret(typed, process.env, null) }, text: typed };
    if (!key.value && modelEnvRef(text)) return { ok: false, message: `the key's ${text} is not set in worca's environment` };
    return testOpenRouterKey(base, key.value, f);
  }
  if (!UPSTREAM_PROVIDERS.includes(name)) return { ok: false, message: `unknown provider ${name}` };
  const stored = providerConfig(name);
  const typedKey = typeof apiKey === 'string' && !isMaskedEcho(apiKey) ? apiKey.trim() : null;
  const p = {
    ...stored,
    ...(baseUrl && isUpstreamBaseUrl(baseUrl) ? { baseUrl: baseUrl.trim().replace(/\/+$/, '') } : {}),
    ...(typedKey === null ? {} : { apiKey: typedKey }),
  };
  const key = resolveProviderSecret(p.apiKey, process.env, typedKey === null ? `providers.${name}.apiKey` : null);
  const keyIsSet = typedKey === null ? providerSecretSet(name) : !!typedKey;
  if (!key && (keyIsSet || !keyOptional(name, p.baseUrl))) return { ok: false, message: keyIsSet ? 'the key\'s ${VAR} is not set in worca\'s environment' : `no API key configured for ${p.baseUrl}` };
  const base = (p.baseUrl || '').replace(/\/+$/, '');
  if (name === 'openai' && isOpenRouter(base)) return testOpenRouterKey(base, key, f);
  const url = name === 'anthropic' ? (/\/v1$/.test(base) ? `${base}/models` : `${base}/v1/models`) : `${base}/models`;
  const headers = name === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : (key ? { authorization: `Bearer ${key}` } : {});
  try {
    const r = await f(url, { headers, signal: AbortSignal.timeout(15_000) });
    if (r.status === 401 || r.status === 403) return { ok: false, message: `authentication failed (${r.status})` };
    if (!r.ok) return { ok: false, message: `endpoint answered ${r.status}` };
    const j = await r.json().catch(() => null);
    const n = j && Array.isArray(j.data) ? j.data.length : undefined;
    return { ok: true, ...(n !== undefined ? { models: n } : {}) };
  } catch (err) {
    return { ok: false, message: `endpoint unreachable: ${err && err.message ? err.message : String(err)}` };
  }
}
