import { parseRemoteUrl, forgeOf, isFamilyForge } from './forge.mjs';
import { githubEnv, stripGithubCredentials, readGithubCredentials, asPersonMode } from './github-credentials.mjs';
import { azureEnv, stripAzureCredentials, readAzureCredentials } from './azure-credentials.mjs';
import { bitbucketEnv, stripBitbucketCredentials, readBitbucketCredentials } from './bitbucket-credentials.mjs';
import { stripFamilyCredentials, familyConfigured } from './gitea-family-credentials.mjs';
import { giteaEnv } from './gitea-credentials.mjs';
import { forgejoEnv } from './forgejo-credentials.mjs';
import { codebergEnv } from './codeberg-credentials.mjs';
import { bitbucketServerEnv, stripBitbucketServerCredentials, readBitbucketServerCredentials } from './bitbucket-server-credentials.mjs';

export const TRACKER_STRIP_ONLY_KEYS = Object.freeze(['WORCA_JIRA_TOKEN']);
export const TRACKER_STRIP_ONLY_PREFIXES = Object.freeze(['WORCA_JIRA_TOKEN_']);

export function isTrackerTokenKey(key) {
  const k = String(key).toUpperCase();
  return TRACKER_STRIP_ONLY_KEYS.includes(k) || TRACKER_STRIP_ONLY_PREFIXES.some((p) => k.startsWith(p) && k.length > p.length);
}

const BACKEND_SECRET_ENV = [];
export function registerHostSecretEnv(re) {
  if (re instanceof RegExp && !BACKEND_SECRET_ENV.some((r) => String(r) === String(re))) BACKEND_SECRET_ENV.push(re);
}
export const isBackendSecret = (k) => BACKEND_SECRET_ENV.some((re) => re.test(k));

const FORGE_STRIPS = { github: stripGithubCredentials, azure: stripAzureCredentials, bitbucket: stripBitbucketCredentials, 'bitbucket-server': stripBitbucketServerCredentials, family: stripFamilyCredentials };

export function stripAllForgesExcept(forge, env) {
  let out = { ...env };
  const kept = isFamilyForge(forge) ? 'family' : forge;
  for (const [id, strip] of Object.entries(FORGE_STRIPS)) if (id !== kept) out = strip(out);
  for (const k of Object.keys(out)) if (isTrackerTokenKey(k) || isBackendSecret(k)) delete out[k];
  return out;
}
export function stripHostCredentials(env) {
  return stripAllForgesExcept(null, env);
}
export function pickBackendSecrets(env) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) if (typeof v === 'string' && isBackendSecret(k)) out[k] = v;
  return out;
}

export function hostLookupNeeded({ push = false, env = process.env } = {}) {
  return readGithubCredentials(env).mode === 'app'
    || readAzureCredentials(env).mode !== 'none'
    || readBitbucketCredentials(env).mode !== 'none'
    || familyConfigured(env)
    || readBitbucketServerCredentials(env).mode !== 'none'
    || (push && asPersonMode(env) !== null);
}

export async function gitEnvFor(role, remoteUrl, { base, githubEnvImpl = githubEnv, ...githubOpts } = {}) {
  const env0 = base || process.env;
  const p = parseRemoteUrl(remoteUrl);
  const forge = forgeOf(p);
  const only = (env) => stripAllForgesExcept(forge, env);
  switch (forge) {
    case 'github': {
      const r = await githubEnvImpl(role, { ...githubOpts, ...(base ? { base } : {}), repo: `${p.owner}/${p.repo}` });
      return { ...r, env: only(r.env) };
    }
    case 'azure': return { env: only(azureEnv(role, env0)), error: null };
    case 'bitbucket': return { env: only(bitbucketEnv(role, env0)), error: null };
    case 'bitbucket-server': return { env: only(bitbucketServerEnv(role, p.host, env0)), error: null };
    case 'gitea': return { env: only(giteaEnv(role, p.host, env0)), error: null };
    case 'forgejo': return { env: only(forgejoEnv(role, p.host, env0)), error: null };
    case 'codeberg': return { env: only(codebergEnv(role, env0)), error: null };
    default: return { env: stripHostCredentials(env0), error: null };
  }
}

export async function githubOnlyEnv(role, opts = {}) {
  const r = await githubEnv(role, opts);
  return { ...r, env: stripAllForgesExcept('github', r.env) };
}
