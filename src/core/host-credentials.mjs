// src/core/host-credentials.mjs
// One host-aware entry point for worca's own git calls against a remote, and one strip for every spawn
// that must never see a code-host or execution-backend credential (agents, scripts, actions).
import { parseRemoteUrl, forgeOf } from './forge.mjs';
import { githubEnv, stripGithubCredentials, readGithubCredentials, asPersonMode } from './github-credentials.mjs';
import { azureEnv, stripAzureCredentials, readAzureCredentials } from './azure-credentials.mjs';
import { bitbucketEnv, stripBitbucketCredentials, readBitbucketCredentials } from './bitbucket-credentials.mjs';
import { bitbucketServerEnv, stripBitbucketServerCredentials, readBitbucketServerCredentials } from './bitbucket-server-credentials.mjs';

/**
 * Tracker tokens worca never hands to a child: the documented {"$env":…} targets of task-source plugin token
 * fields (plugin-config.mjs resolves them in the host at read time, so stripping every spawn is safe).
 * WORCA_JIRA_TOKEN is jira-source's, and WORCA_JIRA_TOKEN_<NAME> gives each further profile (one per Jira site)
 * its own variable. Strip-only: worca itself never reads them.
 */
export const TRACKER_STRIP_ONLY_KEYS = Object.freeze(['WORCA_JIRA_TOKEN']);
export const TRACKER_STRIP_ONLY_PREFIXES = Object.freeze(['WORCA_JIRA_TOKEN_']);

/** Ignoring case: Windows environment names are case-insensitive, and stripping one too many is harmless. */
export function isTrackerTokenKey(key) {
  const k = String(key).toUpperCase();
  return TRACKER_STRIP_ONLY_KEYS.includes(k) || TRACKER_STRIP_ONLY_PREFIXES.some((p) => k.startsWith(p) && k.length > p.length);
}

// Execution backends' own keys (exec-env/registry.mjs registers each backend's `secretEnv`). Only worca itself
// talks to a backend — the server, and the `worca` CLI the person runs — so no agent, script, action or git
// child gets them. The person's own terminal pane gets them back (terminal/context.mjs pickBackendSecrets).
const BACKEND_SECRET_ENV = [];
export function registerHostSecretEnv(re) {
  if (re instanceof RegExp && !BACKEND_SECRET_ENV.some((r) => String(r) === String(re))) BACKEND_SECRET_ENV.push(re);
}
export const isBackendSecret = (k) => BACKEND_SECRET_ENV.some((re) => re.test(k));

const FORGE_STRIPS = { github: stripGithubCredentials, azure: stripAzureCredentials, bitbucket: stripBitbucketCredentials, 'bitbucket-server': stripBitbucketServerCredentials };

/**
 * A copy of `env` without the credentials of any forge but `forge` (a forge.mjs `forgeOf` id), the tracker tokens and
 * the execution backends' keys. For what a forge's own `…Env` answered, where only the one token this call may use is
 * left: on a raw env every token of that forge would stay. The one list of them all, so a new forge or a new kind of
 * secret is one edit here.
 */
export function stripAllForgesExcept(forge, env) {
  let out = { ...env };
  for (const [id, strip] of Object.entries(FORGE_STRIPS)) if (id !== forge) out = strip(out);
  for (const k of Object.keys(out)) if (isTrackerTokenKey(k) || isBackendSecret(k)) delete out[k];
  return out;
}
/** A copy of `env` without any code-host, tracker or execution-backend credential. */
export function stripHostCredentials(env) {
  return stripAllForgesExcept(null, env);
}
/** The backend-secret keys of `env` (string values only), e.g. { E2B_API_KEY, E2B_API_URL }. */
export function pickBackendSecrets(env) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) if (typeof v === 'string' && isBackendSecret(k)) out[k] = v;
  return out;
}

/**
 * True when a remote's host can change which credential a git call gets, so it is worth a
 * `git remote get-url`: GitHub App mode (the mint is per repo), an Azure DevOps or Bitbucket credential (only those
 * Azure hosts may get it), or — for pushes — WORCA_GH_AS_PERSON (it must apply to github.com only).
 * Otherwise the host-blind GitHub env is exactly right and no subprocess is spent.
 */
export function hostLookupNeeded({ push = false, env = process.env } = {}) {
  return readGithubCredentials(env).mode === 'app'
    || readAzureCredentials(env).mode !== 'none'
    || readBitbucketCredentials(env).mode !== 'none'
    || readBitbucketServerCredentials(env).mode !== 'none'
    || (push && asPersonMode(env) !== null);
}

/**
 * The env for a git call against `remoteUrl`: GitHub creds for github.com (App mode mints for that repo),
 * the ADO PAT for Azure DevOps, the Bitbucket token for bitbucket.org, every host credential stripped otherwise. Never throws.
 * `base` is forwarded to the GitHub env only when the caller gave one (keeps injected seams' arguments stable).
 * @returns {Promise<{env: object, error: string|null}>}
 */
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
    default: return { env: stripHostCredentials(env0), error: null };
  }
}

/**
 * Today's host-blind GitHub env (the closed-gate path of pushEnv/metricsGitEnv), with every other forge's keys removed.
 * With the gate closed none of them is configured, so this only drops the strip-only Boards token, which a project's
 * pre-push/post-checkout hook could otherwise read (s4, D21); likewise the tracker tokens and the backends' keys.
 * @returns {Promise<{env: object, error: string|null}>}
 */
export async function githubOnlyEnv(role, opts = {}) {
  const r = await githubEnv(role, opts);
  return { ...r, env: stripAllForgesExcept('github', r.env) };
}
