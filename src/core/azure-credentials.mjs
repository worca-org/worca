import { stripGithubCredentials, tokenMode } from './github-credentials.mjs';
import { withGitConfig } from './git-guard.mjs';

// Why: A token variable missing from the two lists here reaches every agent's environment.
export const AZURE_DEVOPS_CREDENTIAL_KEYS = Object.freeze([
  'WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_ADO_GIT_TOKEN',
]);

export const AZURE_DEVOPS_STRIP_ONLY_KEYS = Object.freeze(['WORCA_ADO_BOARDS_TOKEN']);

const val = (v) => (typeof v === 'string' ? v.trim() : '');

export function stripAzureCredentials(env) {
  const out = { ...env };
  for (const k of [...AZURE_DEVOPS_CREDENTIAL_KEYS, ...AZURE_DEVOPS_STRIP_ONLY_KEYS]) delete out[k];
  return out;
}

export function readAzureCredentials(env = process.env) {
  const single = val(env.WORCA_ADO_TOKEN) || val(env.AZURE_DEVOPS_EXT_PAT) || null;
  return tokenMode(single, val(env.WORCA_ADO_READ_TOKEN) || null, val(env.WORCA_ADO_WRITE_TOKEN) || null);
}

export const ADO_GIT_CREDENTIAL_HELPER =
  '!f() { test "$1" = get || exit 0; echo username=pat; echo "password=$WORCA_ADO_GIT_TOKEN"; }; f';
export const ADO_HELPER_KEYS = Object.freeze(['credential.https://dev.azure.com.helper', 'credential.https://*.visualstudio.com.helper']);

export function withAzureToken(base, token) {
  const env = stripAzureCredentials(base);
  if (!token) return env;
  return { ...withGitConfig(env, ADO_HELPER_KEYS.flatMap((key) => [[key, ''], [key, ADO_GIT_CREDENTIAL_HELPER]])), WORCA_ADO_GIT_TOKEN: token };
}

export function azureEnv(role, base = process.env) {
  const creds = readAzureCredentials(base);
  return withAzureToken(stripGithubCredentials(base), role === 'write' ? creds.write : creds.read);
}

const basic = (t) => (t ? { authorization: `Basic ${Buffer.from(`:${t}`).toString('base64')}` } : null);

export function azureAuthHeader(role, env = process.env) {
  const c = readAzureCredentials(env);
  return basic(role === 'write' ? c.write : c.read);
}

export function azureWorkItemsAuthHeader(env = process.env) {
  return basic(val(env.WORCA_ADO_BOARDS_TOKEN) || readAzureCredentials(env).read);
}
