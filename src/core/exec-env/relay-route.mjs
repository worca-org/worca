import { createHash } from 'node:crypto';
import { modelCredential, engineCredential, ENGINE_SANDBOX, SECRET_VAR_NAME, withArticle } from './policy.mjs';
import { OAUTH_BETA, mergeBetas } from '../../broker/wire.mjs';
import { isGithubCopilotOrigin } from '../bridge/providers/copilot.mjs';
import { isVaultRef } from '../secrets/refs.mjs';
import { pinnedEngineClis } from './backends/e2b-template.mjs';

const ANTHROPIC = 'https://api.anthropic.com';
const SIGNING_FLAGS = ['BEDROCK', 'VERTEX', 'FOUNDRY'];
const ENTRY_KEYS = new Set(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']);
const FORBIDDEN_HEADER = /^(authorization|x-api-key|host|proxy-.*)$/i;

const refuse = (message) => Object.assign(new Error(message), { errorClass: 'config' });
let copilotVersion = null;
const copilotCliVersion = () => (copilotVersion ??= (() => { try { return pinnedEngineClis().copilot; } catch { return '1.0.100'; } })());
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const truthy = (v) => { const s = str(v).toLowerCase(); return s !== '' && s !== '0' && s !== 'false'; };

function parseCustomHeaders(raw) {
  const out = {};
  for (const line of String(raw || '').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim(); const value = line.slice(i + 1).trim();
    if (!name) continue;
    if (FORBIDDEN_HEADER.test(name)) throw refuse(`This model's ANTHROPIC_CUSTOM_HEADERS sets ${name}, which worca controls on a relayed call. Pick Local for this model.`);
    out[name] = value;
  }
  return out;
}

export function remoteModelRoute({ spawnEnv = {}, modelEnv = null, serverEnv = {}, label }) {
  let url;
  try { url = new URL(str(spawnEnv?.ANTHROPIC_BASE_URL) || ANTHROPIC); } catch { throw refuse("This model's ANTHROPIC_BASE_URL is not a valid URL."); }
  if (url.username || url.password) throw refuse(`This model's ANTHROPIC_BASE_URL carries a user name or password, which never enters ${withArticle(label)}. Pick Local for this model.`);
  if (url.search || url.hash || /[?#]/.test(str(spawnEnv?.ANTHROPIC_BASE_URL))) {
    throw refuse("This model's ANTHROPIC_BASE_URL has a query or fragment, which the relay cannot extend. Pick Local for this model.");
  }
  // Why: Decide by the parsed origin, never by the text: a host name that only
  // starts like Anthropic's would get the server's credential.
  const origin = url.origin;
  const base = url.pathname === '/' ? origin : url.href;

  for (const x of SIGNING_FLAGS) {
    if (truthy(spawnEnv?.[`CLAUDE_CODE_USE_${x}`])) throw refuse(`This model signs its own requests (CLAUDE_CODE_USE_${x}), which ${withArticle(label)} cannot relay. Pick Local for this model.`);
  }
  for (const k of Object.keys(modelEnv || {})) {
    if (SECRET_VAR_NAME.test(k) && !ENTRY_KEYS.has(k)) throw refuse(`This model's setting ${k} holds a secret, which never enters ${withArticle(label)}. Pick Local for this model.`);
  }
  const extraHeaders = parseCustomHeaders(spawnEnv?.ANTHROPIC_CUSTOM_HEADERS);

  const authToken = str(modelEnv?.ANTHROPIC_AUTH_TOKEN);
  const apiKey = str(modelEnv?.ANTHROPIC_API_KEY);
  if (isVaultRef(authToken) || isVaultRef(apiKey)) {
    throw refuse("This model's key is in the secret vault, which cannot be read right now. Unlock the OS key store (worca secrets status), then start the run again.");
  }
  let authHeaders; let credential = null;
  if (authToken) { credential = authToken; authHeaders = () => ({ authorization: `Bearer ${authToken}` }); }
  else if (apiKey) { credential = apiKey; authHeaders = () => ({ 'x-api-key': apiKey }); }
  else if (origin === ANTHROPIC) {
    const server = modelCredential(serverEnv);
    if (!server) throw refuse("This model has no credential: there is no model credential in the worca server's environment.");
    if (server.CLAUDE_CODE_OAUTH_TOKEN) {
      credential = server.CLAUDE_CODE_OAUTH_TOKEN.trim();
      authHeaders = (incoming = {}) => ({ authorization: `Bearer ${credential}`, 'anthropic-beta': mergeBetas(incoming['anthropic-beta'], OAUTH_BETA) });
    } else { credential = server.ANTHROPIC_API_KEY.trim(); authHeaders = () => ({ 'x-api-key': credential }); }
  } else if (!str(modelEnv?.ANTHROPIC_BASE_URL) && str(serverEnv?.ANTHROPIC_BASE_URL) && str(spawnEnv?.ANTHROPIC_BASE_URL) === str(serverEnv.ANTHROPIC_BASE_URL)) {
    const token = str(serverEnv.ANTHROPIC_AUTH_TOKEN); const key = str(serverEnv.ANTHROPIC_API_KEY);
    if (token) { credential = token; authHeaders = () => ({ authorization: `Bearer ${token}` }); }
    else if (key) { credential = key; authHeaders = () => ({ 'x-api-key': key }); }
    else throw refuse(`The worca server's ANTHROPIC_BASE_URL points at ${origin}, but the server has no ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY for it. Set one, or pick Local for this model.`);
  } else authHeaders = () => ({});

  const secrets = [...(credential ? [credential] : []), ...Object.values(extraHeaders).filter(Boolean)];
  return { upstream: base, origin, firstParty: origin === ANTHROPIC, signed: !!credential, authHeaders, extraHeaders, secrets };
}

export const ENGINE_UPSTREAMS = Object.freeze({
  openai: 'https://api.openai.com/v1', github: 'https://api.github.com', copilotApi: null, cursor: 'https://api2.cursor.sh',
});
export const RELAY_DUMMY = 'worca-relay-no-credential';
export const CODEX_RELAY_KEY_ENV = 'WORCA_RELAY_KEY';
const COPILOT_CLI_API_VERSION = '2026-08-01';
const CURSOR_TOKEN_MARGIN_MS = 5 * 60_000;
const CURSOR_TOKEN_FALLBACK_MS = 30 * 60_000;
const HOST_LOOKUP_MS = 15_000;
const CURSOR_PATHS = Object.freeze([['POST', '/agent.v1.AgentService/RunSSE'], ['POST', '/aiserver.v1.AiService/GetUsableModels'],
  ['POST', '/aiserver.v1.BidiService/BidiAppend'], ['POST', '/aiserver.v1.DashboardService/GetMe']]);
const CURSOR_FORWARD = Object.freeze(['connect-protocol-version', 'connect-timeout-ms', 'connect-content-encoding', 'content-encoding',
  'x-cursor-client-type', 'x-cursor-client-version', 'x-request-id', 'traceparent']);

const tomlStr = (s) => JSON.stringify(String(s));
const sha = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const addAll = (list, values) => { for (const v of values || []) if (!list.includes(v)) list.push(v); };

function checkBase(raw, what) {
  let url;
  try { url = new URL(String(raw || '')); } catch { throw refuse(`${what} is not a valid URL.`); }
  if (!/^https?:$/.test(url.protocol)) throw refuse(`${what} is not an http(s) URL.`);
  if (url.username || url.password) throw refuse(`${what} carries a user name or password. Pick Local for this model.`);
  if (url.search || url.hash || /[?#]/.test(String(raw))) throw refuse(`${what} has a query or fragment, which the relay cannot extend. Pick Local for this model.`);
  return url.pathname === '/' ? url.origin : url.href.replace(/\/+$/, '');
}

export function codexRelayArgs(baseUrl) {
  const at = 'model_providers.worca_relay';
  return ['-c', 'model_provider="worca_relay"', '-c', `${at}.name="worca relay"`, '-c', `${at}.base_url=${tomlStr(baseUrl)}`,
    '-c', `${at}.wire_api="responses"`, '-c', `${at}.env_key=${tomlStr(CODEX_RELAY_KEY_ENV)}`, '-c', `${at}.supports_websockets=false`,
    '--disable', 'plugins', '--disable', 'apps', '--disable', 'remote_plugin', '--disable', 'in_app_updates', '-c', 'analytics.enabled=false'];
}

function codexRoute({ serverEnv, endpoint, upstreams, label }) {
  let upstream; let key; let headers = {};
  if (endpoint) {
    upstream = checkBase(endpoint.baseUrl, `This model's endpoint (${String(endpoint.baseUrl || '').slice(0, 100)})`);
    key = String(endpoint.apiKey || '');
    for (const [k, v] of Object.entries(endpoint.headers || {})) {
      if (FORBIDDEN_HEADER.test(k)) throw refuse(`This model's endpoint sets the ${k} header, which worca controls on a relayed call. Pick Local for this model.`);
      headers[k] = String(v);
    }
  } else {
    const cred = engineCredential('codex', serverEnv);
    if (cred.problem) throw refuse(cred.problem);
    key = cred.value;
    upstream = upstreams?.openai || ENGINE_UPSTREAMS.openai;
  }
  return {
    engine: 'codex', upstream, origin: new URL(upstream).origin, protocol: 'openai', call: `an OpenAI Responses call from codex in ${withArticle(label)}`,
    allow: [['POST', '/responses'], ['GET', '/models']],
    authHeaders: () => (key ? { authorization: `Bearer ${key}` } : {}),
    extraHeaders: headers, forwardHeaders: [], secrets: [key, ...Object.values(headers)].filter(Boolean),
    spawn: (baseUrl) => ({ env: { [CODEX_RELAY_KEY_ENV]: RELAY_DUMMY }, args: codexRelayArgs(baseUrl) }),
  };
}

export function copilotWire(model) {
  const m = String(model || '').toLowerCase();
  if (/^claude/.test(m)) return { type: 'anthropic', api: null, path: '/v1/messages' };
  if (/^(gpt-5|o\d|codex)/.test(m)) return { type: 'openai', api: 'responses', path: '/responses' };
  return { type: 'openai', api: 'completions', path: '/chat/completions' };
}

function copilotHost({ pat, upstreams, fetchImpl, cache }) {
  if (upstreams?.copilotApi) return Promise.resolve(upstreams.copilotApi);
  const key = `copilot-host:${sha(pat)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const p = (async () => {
    const r = await fetchImpl(`${(upstreams?.github || ENGINE_UPSTREAMS.github).replace(/\/+$/, '')}/copilot_internal/user`, {
      headers: { authorization: `Bearer ${pat}`, accept: 'application/json', 'x-github-api-version': COPILOT_CLI_API_VERSION },
      redirect: 'manual', signal: AbortSignal.timeout(HOST_LOOKUP_MS) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status} to the Copilot account lookup${r.status === 401 || r.status === 403 ? ': check that COPILOT_GITHUB_TOKEN has the Copilot Requests permission' : ''}`);
    const api = String((await r.json())?.endpoints?.api || '').replace(/\/+$/, '');
    if (!isGithubCopilotOrigin(api)) throw new Error('GitHub named no Copilot API host for this account');
    return new URL(api).origin;
  })();
  cache.set(key, p);
  p.catch(() => { if (cache.get(key) === p) cache.delete(key); });
  return p;
}

function copilotRoute({ serverEnv, spawnEnv, model, upstreams, fetchImpl, cache, label }) {
  const own = Object.keys(spawnEnv || {}).find((k) => /^COPILOT_PROVIDER_/.test(k));
  if (own) throw refuse(`This run's environment sets ${own}. In ${withArticle(label)} worca points copilot at its model relay itself and takes no provider of your own. Remove ${own}, or pick Local.`);
  const cred = engineCredential('copilot', serverEnv);
  if (cred.problem) throw refuse(cred.problem);
  const pat = cred.value;
  const wire = copilotWire(model);
  return {
    engine: 'copilot', upstream: () => copilotHost({ pat, upstreams, fetchImpl, cache }), protocol: wire.type === 'anthropic' ? 'anthropic' : 'openai',
    call: `the ${wire.path} call copilot makes for ${model} in ${withArticle(label)}`,
    allow: [['POST', wire.path]],
    authHeaders: () => ({ authorization: `Bearer ${pat}` }),
    extraHeaders: { 'copilot-integration-id': 'copilot-developer-cli', 'editor-version': `copilot/${copilotCliVersion()}`,
      'x-github-api-version': COPILOT_CLI_API_VERSION, 'openai-intent': 'conversation-agent' },
    forwardHeaders: ['x-initiator', 'x-interaction-type'],
    secrets: [pat],
    onStatus: (status) => { if (status === 401 || status === 404) cache.delete(`copilot-host:${sha(pat)}`); },
    spawn: (baseUrl) => ({ env: { COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: baseUrl, COPILOT_PROVIDER_API_KEY: RELAY_DUMMY,
      COPILOT_PROVIDER_TYPE: wire.type, ...(wire.api ? { COPILOT_PROVIDER_WIRE_API: wire.api } : {}) } }),
  };
}

function jwtExpiry(token) {
  try { const exp = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'))?.exp; return Number.isFinite(exp) ? exp * 1000 : null; }
  catch { return null; }
}

function cursorToken({ apiKey, origin, fetchImpl, now, cache, secrets }) {
  const key = `cursor-token:${sha(apiKey)}`;
  const hit = cache.get(key);
  if (hit?.token && hit.renewAt > now()) { addAll(secrets, hit.secrets); return Promise.resolve(hit.token); }
  if (hit?.pending) return hit.pending.then((t) => { addAll(secrets, cache.get(key)?.secrets); return t; });
  const pending = (async () => {
    const r = await fetchImpl(`${origin}/auth/exchange_user_api_key`, {
      method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
      body: '{}', redirect: 'manual', signal: AbortSignal.timeout(HOST_LOOKUP_MS) });
    if (!r.ok) throw new Error(`Cursor answered ${r.status} to the API key exchange${r.status === 401 || r.status === 403 ? ': check CURSOR_API_KEY' : ''}`);
    const j = await r.json();
    if (typeof j?.accessToken !== 'string' || !j.accessToken) throw new Error('Cursor returned no access token for the API key');
    const exp = jwtExpiry(j.accessToken);
    const got = [j.accessToken, ...(typeof j.refreshToken === 'string' ? [j.refreshToken] : [])];
    cache.set(key, { token: j.accessToken, secrets: got, renewAt: exp ? exp - CURSOR_TOKEN_MARGIN_MS : now() + CURSOR_TOKEN_FALLBACK_MS });
    return j.accessToken;
  })();
  cache.set(key, { pending });
  const out = pending.then((t) => { addAll(secrets, cache.get(key)?.secrets); return t; });
  out.catch(() => { if (cache.get(key)?.pending === pending) cache.delete(key); });
  return out;
}

function cursorRoute({ serverEnv, upstreams, fetchImpl, now, cache, label }) {
  const cred = engineCredential('cursor', serverEnv);
  if (cred.problem) throw refuse(cred.problem);
  const origin = String(upstreams?.cursor || ENGINE_UPSTREAMS.cursor).replace(/\/+$/, '');
  const secrets = [cred.value];
  return {
    engine: 'cursor', upstream: origin, origin, protocol: 'connect', call: `a Connect call cursor-agent makes over HTTP/1.1 in ${withArticle(label)}`,
    allow: CURSOR_PATHS,
    authHeaders: async () => ({ authorization: `Bearer ${await cursorToken({ apiKey: cred.value, origin, fetchImpl, now, cache, secrets })}` }),
    extraHeaders: {}, forwardHeaders: CURSOR_FORWARD, responseHeaders: ['connect-content-encoding'], secrets,
    onStatus: (status) => { if (status === 401) cache.delete(`cursor-token:${sha(cred.value)}`); },
    spawn: (baseUrl) => ({ env: { CURSOR_API_ENDPOINT: baseUrl, CURSOR_AUTH_TOKEN: RELAY_DUMMY, CURSOR_AGENT_CLI_AUTHLESS_MODE: 'true' } }),
  };
}

export const CURSOR_CLI_CONFIG = `${JSON.stringify({ network: { useHttp1ForAgent: true } }, null, 2)}\n`;

export function engineModelRoute({ engine, serverEnv = {}, spawnEnv = {}, model = null, endpoint = null, label, upstreams = null,
  fetchImpl = globalThis.fetch, now = Date.now, cache = new Map() }) {
  const upstream = Object.hasOwn(ENGINE_SANDBOX, engine) ? ENGINE_SANDBOX[engine].relay?.upstream : null;
  if (upstream === 'openai') return codexRoute({ serverEnv, endpoint, upstreams, label });
  if (upstream === 'copilot') return copilotRoute({ serverEnv, spawnEnv, model, upstreams, fetchImpl, cache, label });
  if (upstream === 'cursor') return cursorRoute({ serverEnv, upstreams, fetchImpl, now, cache, label });
  throw refuse(`the ${engine} engine has no model route`);
}
