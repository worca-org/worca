import { stripGithubCredentials, tokenMode } from './github-credentials.mjs';
import { stripAzureCredentials } from './azure-credentials.mjs';
import { stripBitbucketCredentials } from './bitbucket-credentials.mjs';
import { withGitConfig } from './git-guard.mjs';

// Why: A token variable missing from this list reaches every agent's environment.
export const BITBUCKET_SERVER_CREDENTIAL_KEYS = Object.freeze([
  'WORCA_BB_SERVER_TOKEN', 'WORCA_BB_SERVER_READ_TOKEN', 'WORCA_BB_SERVER_WRITE_TOKEN',
]);
export const BITBUCKET_SERVER_HOSTS_KEY = 'WORCA_BB_SERVER_HOSTS';

const val = (v) => (typeof v === 'string' ? v.trim() : '');

export function stripBitbucketServerCredentials(env) {
  const out = { ...env };
  for (const k of BITBUCKET_SERVER_CREDENTIAL_KEYS) delete out[k];
  return out;
}

export function bitbucketServerHosts(env = process.env) {
  const raw = val(env && env[BITBUCKET_SERVER_HOSTS_KEY]);
  return new Set(String(raw).split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export function isBitbucketServerHost(host, env = process.env) {
  return typeof host === 'string' && bitbucketServerHosts(env).has(host.toLowerCase());
}

export function readBitbucketServerCredentials(env = process.env) {
  const single = val(env.WORCA_BB_SERVER_TOKEN) || null;
  return tokenMode(single, val(env.WORCA_BB_SERVER_READ_TOKEN) || null, val(env.WORCA_BB_SERVER_WRITE_TOKEN) || null);
}

const tokenOf = (c, role) => (role === 'write' ? c.write : c.read);

export function withBitbucketServerToken(base, token, host) {
  const env = stripBitbucketServerCredentials(base);
  if (!token || !host) return env;
  const key = `http.https://${host}/.extraHeader`;
  return withGitConfig(env, [[key, ''], [key, `Authorization: Bearer ${token}`]]);
}

export function bitbucketServerEnv(role, host, base = process.env) {
  const c = readBitbucketServerCredentials(base);
  const env = stripAzureCredentials(stripGithubCredentials(stripBitbucketCredentials(base)));
  return withBitbucketServerToken(env, tokenOf(c, role), host);
}
