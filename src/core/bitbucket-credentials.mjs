import { stripGithubCredentials, tokenMode } from './github-credentials.mjs';
import { stripAzureCredentials } from './azure-credentials.mjs';
import { withGitConfig } from './git-guard.mjs';

// Why: A token variable missing from this list reaches every agent's environment.
export const BITBUCKET_CREDENTIAL_KEYS = Object.freeze([
  'WORCA_BB_TOKEN', 'WORCA_BB_READ_TOKEN', 'WORCA_BB_WRITE_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER',
]);

const val = (v) => (typeof v === 'string' ? v.trim() : '');

export function stripBitbucketCredentials(env) {
  const out = { ...env };
  for (const k of BITBUCKET_CREDENTIAL_KEYS) delete out[k];
  return out;
}

export function readBitbucketCredentials(env = process.env) {
  const single = val(env.WORCA_BB_TOKEN) || null;
  const tokens = tokenMode(single, val(env.WORCA_BB_READ_TOKEN) || null, val(env.WORCA_BB_WRITE_TOKEN) || null);
  const email = val(env.WORCA_BB_EMAIL) || null;
  return { ...tokens, email, kind: tokens.mode === 'none' ? null : email ? 'api-token' : 'access-token' };
}

export const BB_GIT_USER = Object.freeze({ 'api-token': 'x-bitbucket-api-token-auth', 'access-token': 'x-token-auth' });
export const BB_GIT_CREDENTIAL_HELPER =
  '!f() { test "$1" = get || exit 0; echo "username=$WORCA_BB_GIT_USER"; echo "password=$WORCA_BB_GIT_TOKEN"; }; f';
export const BB_HELPER_KEY = 'credential.https://bitbucket.org.helper';

export function withBitbucketToken(base, token, kind = 'access-token') {
  const env = stripBitbucketCredentials(base);
  if (!token) return env;
  return {
    ...withGitConfig(env, [[BB_HELPER_KEY, ''], [BB_HELPER_KEY, BB_GIT_CREDENTIAL_HELPER]]),
    WORCA_BB_GIT_TOKEN: token,
    WORCA_BB_GIT_USER: BB_GIT_USER[kind] || BB_GIT_USER['access-token'],
  };
}

export function bitbucketEnv(role, base = process.env) {
  const c = readBitbucketCredentials(base);
  return withBitbucketToken(stripAzureCredentials(stripGithubCredentials(base)), role === 'write' ? c.write : c.read, c.kind || undefined);
}

export function bitbucketAuthHeader(role, env = process.env) {
  const c = readBitbucketCredentials(env);
  const t = role === 'write' ? c.write : c.read;
  if (!t) return null;
  return c.email ? { authorization: `Basic ${Buffer.from(`${c.email}:${t}`).toString('base64')}` } : { authorization: `Bearer ${t}` };
}
