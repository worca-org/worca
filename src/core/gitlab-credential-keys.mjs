// src/core/gitlab-credential-keys.mjs
// The GitLab credential variable names and their strip, in a leaf with no imports: every other credential
// module (github, azure, bitbucket, bitbucket-server) deletes them from its own strip chain, so importing
// them from gitlab-credentials.mjs would form an import cycle. WORCA_GITLAB_GIT_TOKEN is the internal
// per-call variable the git credential helper reads (the WORCA_BB_GIT_TOKEN pattern); it never comes from
// the deployment.

/** Every variable worca reads (or sets for one git call) as its own GitLab credential. Never reaches an agent. */
export const GITLAB_CREDENTIAL_KEYS = Object.freeze([
  'WORCA_GITLAB_TOKEN', 'WORCA_GITLAB_READ_TOKEN', 'WORCA_GITLAB_WRITE_TOKEN', 'WORCA_GITLAB_GIT_TOKEN',
]);

/** Ignoring case: Windows environment names are case-insensitive, and stripping one too many is harmless. */
const isGitlabCredentialKey = (key) => GITLAB_CREDENTIAL_KEYS.includes(String(key).toUpperCase());

/** A copy of `env` without any GitLab credential. Compares ignoring case: a lowercase `worca_gitlab_token`
 *  still reads as the token on Windows, so deleting only the canonical spelling would leak it to a spawn. */
export function stripGitlabCredentials(env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (isGitlabCredentialKey(k)) delete out[k];
  return out;
}

/**
 * The sub-path install base of a self-managed GitLab. Configuration when well-formed, but its
 * userinfo/query/fragment form carries a credential, and no child — agent, script, action or git child — needs a
 * code host's REST base, so it is stripped from every spawn (see stripHostCredentials). Kept here, in the leaf, so
 * the git env builders and git-guard can drop it without importing gitlab-credentials.mjs (an import cycle).
 */
export const GITLAB_API_BASE_KEY = 'WORCA_GITLAB_API_BASE';

/** A copy of `env` without the GitLab API base. Ignoring case, for the same Windows reason. */
export function stripGitlabApiBase(env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (String(k).toUpperCase() === GITLAB_API_BASE_KEY) delete out[k];
  return out;
}
