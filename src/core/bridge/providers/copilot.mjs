import { EFFORTS, REASONING_EFFORT_LEVELS } from '../../model-env.mjs';
import { GHE_COM_ACCOUNT_TYPE, copilotBlockHost, gheUrls, gheGatewayFallback, isTenantOrigin } from '../../ghe-host.mjs';
import { redactHead } from '../../ask/redact.mjs';

export const GITHUB_CLIENT_ID = 'Iv1.b507a08c87ecfe98';
export const GITHUB_SCOPES = 'read:user';
export const GITHUB_BASE = 'https://github.com';
export const GITHUB_API = 'https://api.github.com';
export const COPILOT_API_VERSION = '2025-04-01';
// Why: Copilot's gateway serves only known editors: with Worca's own name here it refuses every call.
const EDITOR_VERSION = 'vscode/1.104.0';
const PLUGIN_VERSION = 'copilot-chat/0.31.0';
const USER_AGENT = 'GitHubCopilotChat/0.31.0';

function noHostError() {
  return Object.assign(new Error('GitHub Copilot is set to a GHE.com tenant but has no valid host — set it under Models › Providers › GitHub Copilot (worca models set copilot enterpriseHost=<tenant>.ghe.com)'), { code: 'NO_HOST' });
}

export function copilotAccountHost(block = {}) {
  const h = copilotBlockHost(block);
  if (h === 'github.com') return null;
  if (!h) throw noHostError();
  return h;
}

export function isGithubCopilotOrigin(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password
      && (u.hostname === 'githubcopilot.com' || u.hostname.endsWith('.githubcopilot.com'));
  } catch { return false; }
}

export function copilotApiHost(accountType, enterpriseHost = null) {
  if (accountType === GHE_COM_ACCOUNT_TYPE) return gheGatewayFallback(copilotAccountHost({ accountType, enterpriseHost }));
  if (accountType === 'business') return 'https://api.business.githubcopilot.com';
  if (accountType === 'enterprise') return 'https://api.enterprise.githubcopilot.com';
  return 'https://api.githubcopilot.com';
}

export function copilotGateway({ apiHost, accountType, enterpriseHost } = {}) {
  if (!enterpriseHost) return apiHost || copilotApiHost(accountType);
  const h = copilotAccountHost({ accountType: GHE_COM_ACCOUNT_TYPE, enterpriseHost });
  return apiHost && (isTenantOrigin(apiHost, h) || isGithubCopilotOrigin(apiHost)) ? apiHost : gheGatewayFallback(h);
}

export function githubHeaders(githubToken) {
  return {
    'content-type': 'application/json',
    accept: 'application/json',
    ...(githubToken ? { authorization: `token ${githubToken}` } : {}),
    'editor-version': EDITOR_VERSION,
    'editor-plugin-version': PLUGIN_VERSION,
    'user-agent': USER_AGENT,
    'x-github-api-version': COPILOT_API_VERSION,
  };
}

export function copilotHeaders(copilotToken, { vision = false, initiator = 'user', requestId } = {}) {
  return {
    authorization: `Bearer ${copilotToken}`,
    'content-type': 'application/json',
    'copilot-integration-id': 'vscode-chat',
    'editor-version': EDITOR_VERSION,
    'editor-plugin-version': PLUGIN_VERSION,
    'user-agent': USER_AGENT,
    'openai-intent': 'conversation-panel',
    'x-github-api-version': COPILOT_API_VERSION,
    'x-request-id': requestId || cryptoRandomId(),
    'x-initiator': initiator === 'agent' ? 'agent' : 'user',
    ...(vision ? { 'copilot-vision-request': 'true' } : {}),
  };
}

function cryptoRandomId() {
  const h = [...Array(32)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`;
}

export function bodyHasImage(body) {
  const msgs = body && Array.isArray(body.messages) ? body.messages : [];
  for (const m of msgs) {
    if (!Array.isArray(m?.content)) continue;
    for (const b of m.content) {
      if (b?.type === 'image') return true;
      if (b?.type === 'tool_result' && Array.isArray(b.content) && b.content.some((x) => x?.type === 'image')) return true;
    }
  }
  return false;
}

export function requestInitiator(body) {
  const msgs = body && Array.isArray(body.messages) ? body.messages : [];
  let i = msgs.length - 1;
  while (i >= 0 && msgs[i] && msgs[i].role === 'system') i -= 1;
  const last = msgs[i];
  if (!last) return 'user';
  if (last.role === 'assistant') return 'agent';
  if (Array.isArray(last.content) && last.content.some((b) => b?.type === 'tool_result')) return 'agent';
  return 'user';
}

const REFUSAL_BODY_CAP = 8 * 1024;
const REFUSAL_MESSAGE_CAP = 300;

const httpsUrl = (v) => {
  if (typeof v !== 'string') return null;
  try { return new URL(v).protocol === 'https:' ? v : null; } catch { return null; }
};

export async function readGithubRefusal(res) {
  const out = { message: null, url: null, sso: null, notificationId: null };
  try {
    const raw = typeof res?.text === 'function' ? String(await res.text()).slice(0, REFUSAL_BODY_CAP) : '';
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    if (body && typeof body === 'object') {
      const d = body.error_details && typeof body.error_details === 'object' ? body.error_details : {};
      const msg = [d.message, body.message].find((m) => typeof m === 'string' && m.trim());
      if (msg) {
        const clean = msg.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
        out.message = clean.length > REFUSAL_MESSAGE_CAP ? `${redactHead(clean, REFUSAL_MESSAGE_CAP)}…` : clean || null;
      }
      out.url = httpsUrl(d.url);
      if (typeof d.notification_id === 'string' && d.notification_id && d.notification_id.length <= 100) out.notificationId = d.notification_id;
    }
  } catch {}
  try {
    const v = res?.headers?.get?.('x-github-sso');
    if (typeof v === 'string' && v) {
      const m = /\burl=(\S+?)(?:[;,\s]|$)/.exec(v);
      out.sso = { required: /\brequired\b/.test(v), url: m ? httpsUrl(m[1]) : null };
    }
  } catch {}
  return out;
}

export function githubReasonText(g) {
  if (!g) return '';
  let text = '';
  if (g.message) text = `GitHub says: "${g.message}"${g.url ? ` (${g.url})` : ''}`;
  else if (g.url) text = `GitHub gave a link: ${g.url}`;
  if (g.sso && g.sso.required) {
    const sso = `single sign-on authorization is required${g.sso.url ? `: ${g.sso.url}` : ''}`;
    text = text ? `${text}; ${sso}` : sso;
  }
  return text;
}

export function copilotRefusalText({ host, status, login = '', github = null, via = 'sign-in' }) {
  const lead = via === 'token'
    ? `GitHub refused Copilot access for this token on ${host} (${status})`
    : `the sign-in on ${host} worked${login ? ` (as ${login})` : ''}, but GitHub refused Copilot access (${status})`;
  const reason = githubReasonText(github);
  const step = host === 'github.com'
    ? 'Check that this GitHub account has a Copilot subscription or seat.'
    : `Ask your enterprise admin to check your Copilot seat and that the Copilot policy allows this editor.`;
  return `${lead}${reason ? `: ${reason}` : ' and gave no reason'}. ${step}`;
}

export async function startDeviceFlow({ fetch: f = globalThis.fetch, enterpriseHost = null } = {}) {
  const { host, web } = gheUrls(enterpriseHost);
  const r = await f(`${web}/login/device/code`, {
    method: 'POST', headers: githubHeaders(),
    body: JSON.stringify({ client_id: GITHUB_CLIENT_ID, scope: GITHUB_SCOPES }),
  });
  if (!r.ok) {
    throw new Error(enterpriseHost
      ? `GitHub device flow could not start on ${host} (${r.status}); check the host, and that your enterprise allows the GitHub Copilot app`
      : `GitHub device flow could not start (${r.status})`);
  }
  const j = await r.json();
  if (!j.device_code || !j.user_code) throw new Error('GitHub device flow: malformed response');
  return {
    deviceCode: j.device_code,
    userCode: j.user_code,
    verificationUri: j.verification_uri || `${web}/login/device`,
    interval: Number(j.interval) || 5,
    expiresIn: Number(j.expires_in) || 900,
    host,
  };
}

export async function pollDeviceFlow(deviceCode, { fetch: f = globalThis.fetch, enterpriseHost = null } = {}) {
  const { host, web } = gheUrls(enterpriseHost);
  const r = await f(`${web}/login/oauth/access_token`, {
    method: 'POST', headers: githubHeaders(),
    body: JSON.stringify({ client_id: GITHUB_CLIENT_ID, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
  });
  const j = await r.json().catch(() => ({}));
  if (j.access_token) return { ok: true, token: j.access_token };
  if (j.error === 'authorization_pending') return { pending: true };
  if (j.error === 'slow_down') return { pending: true, interval: Number(j.interval) || 10 };
  if (j.error === 'expired_token') return { error: 'the device code expired; start the sign-in again' };
  if (j.error === 'access_denied') return { error: `the sign-in was denied on ${host}` };
  return { error: j.error_description || j.error || `GitHub answered ${r.status}` };
}

export async function githubLogin(githubToken, { fetch: f = globalThis.fetch, enterpriseHost = null } = {}) {
  const r = await f(`${gheUrls(enterpriseHost).api}/user`, { headers: githubHeaders(githubToken) });
  if (!r.ok) throw new Error(`GitHub /user answered ${r.status}`);
  const j = await r.json();
  return typeof j.login === 'string' ? j.login : '';
}

const REFRESH_MARGIN_S = 60;
const cache = new Map();
const refusalLogged = new Map();
const REFUSAL_LOG_EVERY_MS = 10 * 60 * 1000;
const defaultLog = (line) => console.warn(line);
const logSafeUrl = (v) => {
  try { const u = new URL(v); return `${u.origin}${u.pathname}`; } catch { return String(v).split(/[?#]/)[0]; }
};
const cacheKey = (githubToken, enterpriseHost) => `${enterpriseHost || 'github.com'}\n${githubToken}`;

function logRefusal({ log, now, githubToken, url, host, status, github }) {
  const dedupeKey = `${host}|${status}|${github.message || ''}`;
  const at = now();
  const last = refusalLogged.get(dedupeKey);
  if (last !== undefined && at - last < REFUSAL_LOG_EVERY_MS) return;
  if (refusalLogged.size >= 100) {
    for (const [k, v] of refusalLogged) if (at - v >= REFUSAL_LOG_EVERY_MS) refusalLogged.delete(k);
  }
  refusalLogged.set(dedupeKey, at);
  const line = `[worca] copilot: token exchange ${url} answered ${status}${github.message ? `: ${github.message}` : ' with no reason'}`
    + `${github.url ? ` (${logSafeUrl(github.url)})` : ''}${github.notificationId ? ` [notification ${github.notificationId}]` : ''}`
    + `${github.sso ? ` [sso${github.sso.required ? ' required' : ''}]` : ''}`;
  try { log(line.split(githubToken).join('[redacted]')); } catch {}
}

export async function copilotToken(githubToken, { fetch: f = globalThis.fetch, now = Date.now, force = false, enterpriseHost = null, log = defaultLog } = {}) {
  if (!githubToken) throw Object.assign(new Error('not signed in to GitHub Copilot'), { code: 'NOT_SIGNED_IN' });
  const key = cacheKey(githubToken, enterpriseHost);
  const hit = cache.get(key);
  if (!force && hit && hit.expiresAt - now() > REFRESH_MARGIN_S * 1000) return { token: hit.token, apiHost: hit.apiHost };
  const url = `${gheUrls(enterpriseHost).api}/copilot_internal/v2/token`;
  const r = await f(url, { headers: githubHeaders(githubToken) });
  if (r.status === 401 || r.status === 403) {
    cache.delete(key);
    const github = await readGithubRefusal(r);
    const host = enterpriseHost || 'github.com';
    logRefusal({ log, now, githubToken, url, host, status: r.status, github });
    const reason = githubReasonText(github);
    throw Object.assign(
      new Error(`GitHub rejected the stored token (${r.status}); sign in again${reason ? ` (${reason})` : ''}`),
      { code: 'AUTH', status: r.status, host, github },
    );
  }
  if (!r.ok) throw Object.assign(new Error(`Copilot token exchange answered ${r.status}`), { code: 'EXCHANGE', status: r.status });
  const j = await r.json();
  if (!j.token) throw Object.assign(new Error('Copilot token exchange: no token in the response (is Copilot enabled for this account?)'), { code: 'EXCHANGE' });
  const expiresAt = Number(j.expires_at) > 0 ? Number(j.expires_at) * 1000 : now() + 25 * 60 * 1000;
  const apiHost = j.endpoints && typeof j.endpoints.api === 'string' ? j.endpoints.api.replace(/\/+$/, '') : null;
  cache.set(key, { token: j.token, expiresAt, apiHost });
  return { token: j.token, apiHost };
}

export function invalidateCopilotToken(githubToken, { enterpriseHost = null } = {}) { cache.delete(cacheKey(githubToken, enterpriseHost)); }
export function _resetCopilotCache() { cache.clear(); refusalLogged.clear(); }

const REASONING_ID_RE = /^(o\d|gpt-5|codex|.*-thinking|.*reasoning)/i;

export function normalizeCopilotModel(m) {
  if (!m || typeof m !== 'object' || typeof m.id !== 'string') return null;
  const caps = m.capabilities && typeof m.capabilities === 'object' ? m.capabilities : {};
  const supports = caps.supports && typeof caps.supports === 'object' ? caps.supports : {};
  const limits = caps.limits && typeof caps.limits === 'object' ? caps.limits : {};
  const vendor = typeof m.vendor === 'string' ? m.vendor : '';
  const efforts = Array.isArray(supports.reasoning_effort)
    ? REASONING_EFFORT_LEVELS.filter((e) => supports.reasoning_effort.includes(e))
    : null;
  const reasoning = (efforts !== null && efforts.some((e) => e !== 'none'))
    || supports.reasoning_effort === true || supports.thinking === true || REASONING_ID_RE.test(m.id);
  return {
    id: m.id,
    name: typeof m.name === 'string' && m.name ? m.name : m.id,
    vendor,
    family: typeof caps.family === 'string' ? caps.family : '',
    type: typeof caps.type === 'string' ? caps.type : '',
    preview: m.preview === true,
    pickerEnabled: m.model_picker_enabled !== false,
    policyState: m.policy && typeof m.policy === 'object' && typeof m.policy.state === 'string' ? m.policy.state : 'enabled',
    toolCalls: supports.tool_calls !== false,
    vision: supports.vision === true,
    reasoning,
    reasoningEfforts: efforts && efforts.length ? efforts : null,
    endpoints: Array.isArray(m.supported_endpoints) ? m.supported_endpoints.filter((e) => typeof e === 'string') : null,
    maxPromptTokens: Number(limits.max_prompt_tokens) || null,
    maxOutputTokens: Number(limits.max_output_tokens) || null,
    contextWindow: Number(limits.max_context_window_tokens) || null,
  };
}

export function isAnthropicVendor(m) {
  return /anthropic/i.test(m.vendor || '') || /^claude/i.test(m.id || '');
}

export function copilotApiFor(m) {
  if (isAnthropicVendor(m)) return 'anthropic';
  const eps = Array.isArray(m.endpoints) ? m.endpoints : null;
  if (eps && eps.includes('/responses') && (/openai/i.test(m.vendor || '') || !eps.includes('/chat/completions'))) return 'openai-responses';
  return 'openai-chat';
}

export function copilotEfforts(m) {
  if (isAnthropicVendor(m)) return undefined;
  if (Array.isArray(m.reasoningEfforts) && m.reasoningEfforts.length) {
    const eff = EFFORTS.filter((e) => m.reasoningEfforts.includes(e));
    if (!eff.length) return ['medium'];
    return eff.length === EFFORTS.length ? undefined : eff;
  }
  return m.reasoning ? undefined : ['medium'];
}

export const copilotCatalogId = (id) => `copilot-${id}`;

export function catalogEntryForCopilotModel(m) {
  const api = copilotApiFor(m);
  const capabilities = {
    toolCalls: m.toolCalls, vision: m.vision, reasoning: m.reasoning,
    ...(m.maxPromptTokens ? { maxPromptTokens: m.maxPromptTokens } : {}),
    ...(m.maxOutputTokens ? { maxOutputTokens: m.maxOutputTokens } : {}),
    ...(api !== 'anthropic' && Array.isArray(m.reasoningEfforts) && m.reasoningEfforts.length ? { reasoningEfforts: m.reasoningEfforts } : {}),
  };
  return {
    id: copilotCatalogId(m.id),
    label: `${m.name} (Copilot)`,
    efforts: copilotEfforts(m),
    upstream: { provider: 'copilot', api, model: m.id, capabilities },
    cost: { free: true },
  };
}

export async function listCopilotModels(githubToken, { accountType = 'individual', enterpriseHost = null, fetch: f = globalThis.fetch } = {}) {
  const { token, apiHost } = await copilotToken(githubToken, { fetch: f, enterpriseHost });
  const host = copilotGateway({ apiHost, accountType, enterpriseHost });
  const r = await f(`${host}/models`, { headers: copilotHeaders(token) });
  if (!r.ok) throw Object.assign(new Error(`Copilot /models answered ${r.status}`), { status: r.status });
  const j = await r.json();
  const data = Array.isArray(j.data) ? j.data : (Array.isArray(j) ? j : []);
  return data.map(normalizeCopilotModel).filter((m) => m && (!m.type || m.type === 'chat'));
}

export async function copilotUsage(githubToken, { fetch: f = globalThis.fetch, enterpriseHost = null } = {}) {
  const r = await f(`${gheUrls(enterpriseHost).api}/copilot_internal/user`, { headers: githubHeaders(githubToken) });
  if (!r.ok) return null;
  const j = await r.json().catch(() => null);
  const q = j && j.quota_snapshots && j.quota_snapshots.premium_interactions;
  if (!q || typeof q !== 'object') return null;
  const entitlement = Number.isFinite(Number(q.entitlement)) ? Number(q.entitlement) : null;
  const remaining = Number.isFinite(Number(q.remaining)) ? Number(q.remaining) : null;
  return {
    used: entitlement != null && remaining != null ? Math.max(0, entitlement - remaining) : null,
    entitlement,
    remaining,
    percentRemaining: Number.isFinite(Number(q.percent_remaining)) ? Number(q.percent_remaining) : null,
    unlimited: q.unlimited === true,
    resetDate: typeof j.quota_reset_date === 'string' ? j.quota_reset_date : null,
  };
}
