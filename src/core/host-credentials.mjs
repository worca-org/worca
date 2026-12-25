// src/core/host-credentials.mjs
// One host-aware entry point for worca's own git calls against a remote, and one strip for every spawn
// that must never see a code-host or execution-backend credential (agents, scripts, actions).
import { parseRemoteUrl, forgeOf } from './forge.mjs';
import { githubEnv, stripGithubCredentials, readGithubCredentials, asPersonMode } from './github-credentials.mjs';
import { azureEnv, stripAzureCredentials, readAzureCredentials } from './azure-credentials.mjs';
import { bitbucketEnv, stripBitbucketCredentials, readBitbucketCredentials } from './bitbucket-credentials.mjs';
import { bitbucketServerEnv, stripBitbucketServerCredentials, readBitbucketServerCredentials } from './bitbucket-server-credentials.mjs';
import { gitlabEnv, stripGitlabCredentials, stripGitlabApiBase, readGitlabCredentials } from './gitlab-credentials.mjs';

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

export function stripTrackerTokens(env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (isTrackerTokenKey(k)) delete out[k];
  return out;
}

// Execution backends' own keys (exec-env/registry.mjs registers each backend's `secretEnv`). Only worca itself
// talks to a backend — the server, and the `worca` CLI the person runs — so no agent, script, action or git
// child gets them. The person's own terminal pane gets them back (terminal/context.mjs pickBackendSecrets).
const BACKEND_SECRET_ENV = [];
export function registerHostSecretEnv(re) {
  if (re instanceof RegExp && !BACKEND_SECRET_ENV.some((r) => String(r) === String(re))) BACKEND_SECRET_ENV.push(re);
}
export const isBackendSecret = (k) => BACKEND_SECRET_ENV.some((re) => re.test(k));
/** A copy of `env` without any execution-backend secret. The host-credential branches that build their own env
 *  (GitLab, and any added later) must apply it, so a git child never carries the key that provisions a sandbox. */
export function stripBackendSecrets(env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (isBackendSecret(k)) delete out[k];
  return out;
}
export function stripHostCredentials(env) {
  const out = stripBackendSecrets(stripTrackerTokens(stripGitlabCredentials(stripBitbucketServerCredentials(stripBitbucketCredentials(stripAzureCredentials(stripGithubCredentials(env)))))));
  // WORCA_GITLAB_API_BASE is configuration when well-formed, but its userinfo/query/fragment form carries a
  // credential (gitlabApiBase refuses it as such), and no child needs a code host's REST base. Drop it from
  // every spawn so a credential-bearing form can never be read by an agent, script, action or git child.
  return stripGitlabApiBase(out);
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
    || readGitlabCredentials(env).mode !== 'none'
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
  // Classify the host from the SAME environment the credential comes from, so an injected base's allow-list is
  // honoured (parseRemoteUrl / forgeOf read WORCA_GITLAB_HOSTS and WORCA_BB_SERVER_HOSTS). A partial injected base
  // (credentials only) still falls back to the process allow-lists, as it did before.
  const classEnv = base ? { ...process.env, ...base } : env0;
  const p = parseRemoteUrl(remoteUrl, classEnv);
  switch (forgeOf(p, classEnv)) {
    case 'github': {
      const r = await githubEnvImpl(role, { ...githubOpts, ...(base ? { base } : {}), repo: `${p.owner}/${p.repo}` });
      // The forge branches build their own env without stripHostCredentials (that would strip the credential they
      // just attached), so each drops the API base explicitly — no git child, for any host, carries it.
      return { ...r, env: stripGitlabApiBase(stripTrackerTokens(stripBitbucketServerCredentials(stripBitbucketCredentials(stripAzureCredentials(r.env))))) };
    }
    case 'azure': return { env: stripGitlabApiBase(stripTrackerTokens(stripBitbucketServerCredentials(stripBitbucketCredentials(azureEnv(role, env0))))), error: null };
    case 'bitbucket': return { env: stripGitlabApiBase(stripTrackerTokens(stripBitbucketServerCredentials(bitbucketEnv(role, env0)))), error: null };
    case 'bitbucket-server': return { env: stripGitlabApiBase(stripTrackerTokens(bitbucketServerEnv(role, p.host, env0))), error: null };
    // gitlabEnv strips every code-host credential and the API base but not the execution-backend keys; the
    // checkpoint's `default:` (stripHostCredentials) did, so this branch strips them too — the two must agree.
    case 'gitlab': return { env: stripTrackerTokens(stripBackendSecrets(gitlabEnv(role, p.host, env0))), error: null };
    default: return { env: stripHostCredentials(env0), error: null };
  }
}

/**
 * Today's host-blind GitHub env (the closed-gate path of pushEnv/metricsGitEnv), with every Azure key removed.
 * With the gate closed no Azure credential is configured, so this only drops the strip-only Boards token,
 * which a project's pre-push/post-checkout hook could otherwise read (s4, D21); likewise the tracker tokens.
 * @returns {Promise<{env: object, error: string|null}>}
 */
export async function githubOnlyEnv(role, opts = {}) {
  const r = await githubEnv(role, opts);
  return { ...r, env: stripGitlabApiBase(stripTrackerTokens(stripBitbucketServerCredentials(stripBitbucketCredentials(stripAzureCredentials(r.env))))) };
}
