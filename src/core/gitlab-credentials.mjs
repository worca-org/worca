// src/core/gitlab-credentials.mjs
// GitLab credentials for worca's OWN calls (git clone/fetch/push, MR REST), the sibling of
// bitbucket-server-credentials.mjs. One token family (WORCA_GITLAB_TOKEN, or _READ_TOKEN / _WRITE_TOKEN
// split) scoped per call; never reaches an agent. gitlab.com is the fixed public host; a self-managed
// instance is reached by a HOST ALLOWLIST (WORCA_GITLAB_HOSTS), and WORCA_GITLAB_API_BASE refines the
// REST/web base for an instance served under a sub-path. API_BASE never allow-lists a host by itself; it is
// configuration when well-formed, but its userinfo/query/fragment form can carry a credential, so it is
// dropped from every spawn — agent, script, action and git child (no child needs a code host's REST base).
import { isGitlabHost } from '../shared/gitlab-remote.mjs';
import { hasTokenShape, GITLAB_TOKEN_FAMILIES } from './mcp-secrets.mjs';
import { GITLAB_CREDENTIAL_KEYS, stripGitlabCredentials, GITLAB_API_BASE_KEY, stripGitlabApiBase } from './gitlab-credential-keys.mjs';
import { stripGithubCredentials } from './github-credentials.mjs';
import { stripAzureCredentials } from './azure-credentials.mjs';
import { stripBitbucketCredentials } from './bitbucket-credentials.mjs';
import { stripBitbucketServerCredentials } from './bitbucket-server-credentials.mjs';

export { GITLAB_CREDENTIAL_KEYS, stripGitlabCredentials, GITLAB_API_BASE_KEY, stripGitlabApiBase };
export const GITLAB_HOSTS_KEY = 'WORCA_GITLAB_HOSTS';

const val = (v) => (typeof v === 'string' ? v.trim() : '');

/** The self-managed GitLab hosts (WORCA_GITLAB_HOSTS; comma, semicolon or whitespace separated). Never throws. */
export function gitlabHosts(env = process.env) {
  const raw = val(env && env[GITLAB_HOSTS_KEY]);
  return new Set(String(raw).split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean));
}

/** True for gitlab.com or a host named in WORCA_GITLAB_HOSTS — the complete "is this a GitLab host" test. */
export function isGitlabHostAllowed(host, env = process.env) {
  return typeof host === 'string' && (isGitlabHost(host) || gitlabHosts(env).has(host.toLowerCase()));
}

/**
 * The REST base for `host`, no trailing '/': WORCA_GITLAB_API_BASE when it is set and names `host` (its
 * token-shaped path segments are dropped; a trailing '/api/v4' is kept, any other value gains it), else
 * https://<host>/api/v4.
 * A refused setting keeps its INSTALL PATH and drops only the offending component: the scheme is rebuilt as
 * https, the port/userinfo/query/fragment is dropped, and the pathname survives. That keeps a repository's
 * identity (namespace, metrics slug, clone allow-list key) the same whether the operator's base was accepted or
 * refused, so the metrics sink never splits. A token-shaped path SEGMENT is dropped and the rest of the path kept
 * (https://<host>/glpat-XXX/gitlab/api/v4 → https://<host>/gitlab/api/v4), so the credential cannot become a clone
 * URL while the install path survives. Only when every segment is token-shaped (no install path to recover) does
 * the base fall back to the host root. Never throws on a malformed value; the fallback is used.
 */
export function gitlabApiBase(host, env = process.env) {
  const h = String(host || '').toLowerCase();
  const fallback = `https://${h}/api/v4`;
  const raw = val(env && env[GITLAB_API_BASE_KEY]);
  if (!raw) return fallback;
  let u;
  try { u = new URL(raw); } catch { return fallback; }
  if (!u.hostname || u.hostname.toLowerCase() !== h) return fallback;
  // A token in the path is a credential (it would be copied into the canonical clone URL, the clone card and
  // .git/config), but only the offending SEGMENTS are removed: the rest of the path is the install prefix, and
  // dropping it would split a repository's identity from the accepted-base one. When every segment is
  // token-shaped there is no install path to recover, so the host root is the only safe answer.
  const segs = u.pathname.split('/').filter(Boolean);
  const kept = segs.filter((seg) => !hasTokenShape(seg));
  if (segs.length && !kept.length) return fallback;
  // Everything else is dropped per component while the kept path is used: the base is always https (the
  // host-only helper key `credential.https://<host>.helper` never matches a ported URL, and a plaintext base
  // would never match it either), and it never carries userinfo, a query or a fragment.
  const pathname = kept.length ? `/${kept.join('/')}` : '';
  const base = `https://${u.hostname}${pathname}`.replace(/\/+$/, '');
  return /\/api\/v4$/.test(base) ? base : `${base}/api/v4`;
}

/** The web base for `host`, no trailing '/': the API base minus a trailing '/api/v4' (so https://<host> or https://<host>/<prefix>). */
export function gitlabWebBase(host, env = process.env) {
  return gitlabApiBase(host, env).replace(/\/api\/v4$/, '');
}

/** The web base's path segments beyond the origin: [] at the root, ['gitlab'] for https://<host>/gitlab. */
export function gitlabWebPrefix(host, env = process.env) {
  try { return new URL(gitlabWebBase(host, env)).pathname.split('/').filter(Boolean); } catch { return []; }
}

/**
 * The sanitised form of a raw API-base value, or null when it is absent or malformed. Rebuilt through
 * `gitlabApiBase` (host read from the value itself), so no userinfo, query, fragment, port or token-shaped
 * segment survives. This is the value an engine adapter may put back into its process env after
 * `stripHostCredentials` (host-credentials.mjs) removed the raw key: an Ask chat's MCP child needs the install
 * prefix to derive the same namespace the server does, and only its credential-free form may ride.
 */
export function sanitisedGitlabApiBase(raw) {
  const v = val(raw);
  if (!v) return null;
  let host;
  try { host = new URL(v).hostname.toLowerCase(); } catch { return null; }
  if (!host) return null;
  return gitlabApiBase(host, { [GITLAB_API_BASE_KEY]: v });
}

/**
 * { mode: 'none'|'single'|'split', read, write } — the same role rules as readBitbucketServerCredentials:
 * a single WORCA_GITLAB_TOKEN covers both roles; _READ_TOKEN / _WRITE_TOKEN split them.
 */
export function readGitlabCredentials(env = process.env) {
  const e = env ?? {};
  const single = val(e.WORCA_GITLAB_TOKEN) || null;
  const r = val(e.WORCA_GITLAB_READ_TOKEN) || null;
  const w = val(e.WORCA_GITLAB_WRITE_TOKEN) || null;
  const mode = r || w ? 'split' : single ? 'single' : 'none';
  return { mode, read: r || single, write: w || single };
}

/**
 * The `worca doctor` line: which of the three token variables are set and which self-managed hosts
 * WORCA_GITLAB_HOSTS allow-lists. Presence only — a line never carries a token value or fragment, never looks
 * at the internal WORCA_GITLAB_GIT_TOKEN or at WORCA_GITLAB_API_BASE, and reads `env` at call time. Hosts
 * are plain names, non-secret by design (they ride every child's env), so listing them is the point.
 */
export function gitlabDoctorLine(env = process.env) {
  const e = env ?? {};
  const names = ['WORCA_GITLAB_TOKEN', 'WORCA_GITLAB_READ_TOKEN', 'WORCA_GITLAB_WRITE_TOKEN'];
  const set = names.filter((k) => val(e[k]));
  const hosts = [...gitlabHosts(e)].sort().join(', ');
  let tokens;
  if (!set.length) tokens = 'no token set (set WORCA_GITLAB_TOKEN, or WORCA_GITLAB_READ_TOKEN / WORCA_GITLAB_WRITE_TOKEN)';
  else tokens = `${set.length === 1 ? 'token' : 'tokens'} set (${set.join(', ')})`;
  // readGitlabCredentials answers 'split' when either split token is set, so a lone one leaves a role with no
  // token and every write beginning with a read fails — say which half is missing.
  if (!val(e.WORCA_GITLAB_TOKEN) && set.length === 1) {
    const missing = set[0] === 'WORCA_GITLAB_READ_TOKEN' ? 'WORCA_GITLAB_WRITE_TOKEN' : 'WORCA_GITLAB_READ_TOKEN';
    tokens += `; split mode is incomplete: ${missing} is not set`;
  }
  return `GitLab: ${tokens}; self-managed hosts: ${hosts || 'none (gitlab.com only)'}`;
}

const tokenOf = (c, role) => (role === 'write' ? c.write : c.read);

// git asks this helper for https://<host> only (credential.<url>.helper is matched per host by git's urlmatch;
// the key is scoped to exactly the host, never a wildcard, so it cannot answer for another origin).
const GITLAB_GIT_CREDENTIAL_HELPER =
  '!f() { test "$1" = get || exit 0; echo username=oauth2; echo "password=$WORCA_GITLAB_GIT_TOKEN"; }; f';

/** `base` minus every GitLab credential and the API base, plus the host-scoped helper for `token` (layered after
 *  existing GIT_CONFIG_* entries; an empty value first clears the machine's own helpers for the host).
 *  No token → just the stripped env. */
export function withGitlabToken(base, token, host) {
  const env = stripGitlabApiBase(stripGitlabCredentials(base));
  if (!token || !host) return env;
  const n = Number.parseInt(env.GIT_CONFIG_COUNT, 10);
  let i = Number.isInteger(n) && n > 0 ? n : 0;
  const key = `credential.https://${host}.helper`;
  env[`GIT_CONFIG_KEY_${i}`] = key; env[`GIT_CONFIG_VALUE_${i}`] = ''; i++;
  env[`GIT_CONFIG_KEY_${i}`] = key; env[`GIT_CONFIG_VALUE_${i}`] = GITLAB_GIT_CREDENTIAL_HELPER; i++;
  env.GIT_CONFIG_COUNT = String(i);
  env.WORCA_GITLAB_GIT_TOKEN = token;
  return env;
}

/** The env for one git call that needs `role` on the GitLab `host`: every host credential stripped (so no
 *  GitHub/Azure/Bitbucket token could leak to this host), the role's token as the host-scoped helper. */
export function gitlabEnv(role, host, base = process.env) {
  const c = readGitlabCredentials(base);
  const env = stripBitbucketServerCredentials(stripBitbucketCredentials(stripAzureCredentials(stripGithubCredentials(base))));
  return withGitlabToken(env, tokenOf(c, role), host);
}

// GitLab's PRIVATE-TOKEN header resolves only PAT-backed tokens (PersonalAccessToken rows: `glpat-` and the
// service-account `glsoat-`). The other families in the shared GITLAB_TOKEN_FAMILIES source are not REST access
// tokens at all — a deploy token (`gldt-`) needs `Deploy-Token` (not sent here), a job token (`glcbt-`) `JOB-TOKEN`,
// and runner/trigger/feed/OAuth-app secrets are not API credentials — so they fail under PRIVATE-TOKEN just as they
// did under Bearer; only a genuine OAuth token is a Bearer. The header choice is still driven by the shared family
// source so a new PAT-like family is routed without a second prefix list.
const GITLAB_TOKEN_PREFIX_RE = new RegExp(`^${GITLAB_TOKEN_FAMILIES}-`);

/** Headers for one REST call to a GitLab host: PRIVATE-TOKEN for any GitLab token family (resolved upstream only
 *  for the PAT-backed `glpat-`/`glsoat-`), Bearer for a genuine OAuth token. null when there is no token for `role`. */
export function gitlabAuthHeader(role, env = process.env) {
  const t = tokenOf(readGitlabCredentials(env), role);
  if (!t) return null;
  return GITLAB_TOKEN_PREFIX_RE.test(t) ? { 'PRIVATE-TOKEN': t } : { authorization: `Bearer ${t}` };
}
