import { appConfigured, loadAppConfig, mintInstallationToken } from './github-app.mjs';
import { currentBillTo } from './billing.mjs';
import { personGithubToken } from './broker-client.mjs';
import { withGitConfig } from './git-guard.mjs';

// Why: A key missing here reaches every agent and script: they start with a copy of this environment.
export const GITHUB_CREDENTIAL_KEYS = Object.freeze([
  'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
  'WORCA_GH_READ_TOKEN', 'WORCA_GH_WRITE_TOKEN', 'WORCA_GIT_TOKEN',
  'WORCA_GH_APP_ID', 'WORCA_GH_APP_KEY_FILE', 'WORCA_GH_APP_KEY_B64', 'WORCA_GH_APP_INSTALLATION_ID',
]);

const val = (v) => (typeof v === 'string' ? v.trim() : '');

export function stripGithubCredentials(env) {
  const out = { ...env };
  for (const k of GITHUB_CREDENTIAL_KEYS) delete out[k];
  return out;
}

export function tokenMode(single, read, write) {
  return { mode: read || write ? 'split' : single ? 'single' : 'none', read: read || single, write: write || single };
}

export function readGithubCredentials(env = process.env) {
  if (appConfigured(env)) return { mode: 'app', read: null, write: null };
  const single = val(env.GH_TOKEN) || val(env.GITHUB_TOKEN) || null;
  return tokenMode(single, val(env.WORCA_GH_READ_TOKEN) || null, val(env.WORCA_GH_WRITE_TOKEN) || null);
}

export const GIT_CREDENTIAL_HELPER =
  '!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$WORCA_GIT_TOKEN"; }; f';
const HELPER_KEY = 'credential.https://github.com.helper';

export function credentialEnv(role, base = process.env) {
  const creds = readGithubCredentials(base);
  return withToken(base, role === 'write' ? creds.write : creds.read);
}

export async function githubEnv(role, { base = process.env, repo = null, fetchImpl = fetch, now = Date.now(), asPerson = true, readAsPerson = false, person = undefined } = {}) {
  if (role === 'write' && asPerson) {
    const p = await personWriteEnv(base, person === undefined ? currentBillTo() : person);
    if (p) return p;
  }
  // Why: Installs, metrics and other reads everyone shares never set readAsPerson:
  // one person's access would decide what all others get.
  if (role === 'read' && asPerson && readAsPerson) {
    const p = await personReadEnv(base, person === undefined ? currentBillTo() : person, now);
    if (p) return p;
  }
  if (readGithubCredentials(base).mode !== 'app') return { env: credentialEnv(role, base), error: null };
  try {
    const { token } = await mintInstallationToken(loadAppConfig(base), { role, repo, fetchImpl, now });
    return { env: withToken(base, token), error: null };
  } catch (e) {
    return { env: stripGithubCredentials(base), error: e.message };
  }
}

export function asPersonMode(env = process.env) {
  const v = String(env.WORCA_GH_AS_PERSON || '').trim().toLowerCase();
  if (!(typeof env.WORCA_BROKER_URL === 'string' && env.WORCA_BROKER_URL.trim())) return null;
  return v === 'prefer' || v === 'required' ? v : null;
}

async function personWriteEnv(base, person) {
  const mode = asPersonMode(base);
  if (!mode) return null;
  const who = typeof person === 'string' && person.includes('@') ? person : null;
  if (!who) {
    return mode === 'required'
      ? { env: stripGithubCredentials(base), error: 'pushes go out as the person who acted (WORCA_GH_AS_PERSON=required), and nobody signed in is behind this one' }
      : null;
  }
  try {
    const { token } = await personGithubToken(who);
    return { env: withToken(base, token), error: null, as: who };
  } catch (err) {
    if (mode === 'required') {
      return { env: stripGithubCredentials(base), error: `pushing as ${who}: ${err.message.replace(/^credential broker: /, '')}` };
    }
    if (err.code !== 'not_connected') console.warn(`[worca] push as ${who}: ${err.message}; using worca's own GitHub credential`);
    return null;
  }
}

const READ_TOKEN_TTL_MS = 60_000;
const NOT_CONNECTED_TTL_MS = 30_000;
const readTokens = new Map();

export function resetPersonTokenCache() {
  readTokens.clear();
}

async function personReadEnv(base, person, now) {
  if (!asPersonMode(base)) return null;
  const who = typeof person === 'string' && person.includes('@') ? person.toLowerCase() : null;
  if (!who) return null;
  const hit = readTokens.get(who);
  if (hit && hit.until > now) return hit.token ? { env: withToken(base, hit.token), error: null, as: who } : null;
  try {
    const { token, expiresAt } = await personGithubToken(who);
    const exp = expiresAt ? Date.parse(expiresAt) - 5 * 60_000 : Infinity;
    readTokens.set(who, { token, until: Math.min(now + READ_TOKEN_TTL_MS, exp) });
    return { env: withToken(base, token), error: null, as: who };
  } catch (err) {
    if (err.code === 'not_connected') readTokens.set(who, { token: null, until: now + NOT_CONNECTED_TTL_MS });
    else console.warn(`[worca] GitHub read as ${who}: ${err.message}; using worca's own GitHub credential`);
    return null;
  }
}

function withToken(base, token) {
  const env = stripGithubCredentials(base);
  if (!token) return env;
  return { ...withGitConfig(env, [[HELPER_KEY, ''], [HELPER_KEY, GIT_CREDENTIAL_HELPER]]), WORCA_GIT_TOKEN: token, GH_TOKEN: token };
}
