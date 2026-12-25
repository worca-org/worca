// src/core/forge.mjs
// Which code host a remote / PR URL belongs to, and the one remote-URL parser every caller shares
// (Ship-it, sync, clone, metrics; the workspace map shares the Azure fold via src/shared/azure-remote.mjs).
import { isAzureHost, parseAzurePath, parseAzurePrUrl, parseAzureWorkItemUrl } from '../shared/azure-remote.mjs';
import { parseBitbucketIssueUrl, parseBitbucketPrUrl } from '../shared/bitbucket-remote.mjs';
import { parseBitbucketServerPrUrl } from '../shared/bitbucket-server-remote.mjs';
import { isBitbucketServerHost } from './bitbucket-server-credentials.mjs';
import { isGitlabHostAllowed, gitlabWebBase, gitlabWebPrefix } from './gitlab-credentials.mjs';
import { parseGitlabMrUrl, parseGitlabProjectPath } from '../shared/gitlab-remote.mjs';

export const FORGE_LABEL = Object.freeze({ github: 'GitHub', azure: 'Azure DevOps', bitbucket: 'Bitbucket', 'bitbucket-server': 'Bitbucket Server', gitlab: 'GitLab' });

export function parseGithubPrUrl(value) {
  if (typeof value !== 'string') return null;
  const m = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/pull\/([1-9]\d*)$/.exec(value);
  if (!m) return null;
  const [, owner, repo, raw] = m;
  if (!owner || !repo || owner.includes('@')) return null;
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) return null;
  return { owner, repo, number, url: `https://github.com/${owner}/${repo}/pull/${number}` };
}

/** A github.com issue web URL (…/issues/<n>, then optionally /, ?… or #…) → { host, owner, repo, number } | null. */
export function parseGithubIssueUrl(value) {
  if (typeof value !== 'string') return null;
  const m = /^https:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)\/issues\/([1-9]\d*)(?:[/?#].*)?$/i.exec(value.trim());
  if (!m) return null;
  const [, owner, repo, raw] = m;
  if (owner.includes('@')) return null;
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) return null;
  return { host: 'github.com', owner, repo, number };
}

/**
 * What an issue / pull request / work item web link points at, for a chat's scope (src/core/ask/scope-links.mjs):
 *   { kind:'repo', host, owner, repo }                            GitHub issue or PR, Azure PR, Bitbucket PR or issue, GitLab merge request
 *   { kind:'azure-project', host:'dev.azure.com', org, project }  Azure work item (it names no repository)
 *   null                                                          anything else (a GitLab issue included)
 * A repo target compares with sameRepo(parseRemoteUrl(origin), target). Pure; never throws.
 */
export function linkTargetOf(url, env = process.env) {
  try {
    if (typeof url !== 'string') return null;
    const text = url.trim();
    const pr = /^https:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/i.exec(text);
    if (pr) {
      return !pr[1].includes('@') && posInt(pr[3]) ? { kind: 'repo', host: 'github.com', owner: pr[1], repo: pr[2] } : null;
    }
    const issue = parseGithubIssueUrl(text);
    if (issue) return { kind: 'repo', host: issue.host, owner: issue.owner, repo: issue.repo };
    const az = parseAzurePrUrl(text);
    if (az) return { kind: 'repo', host: az.host, owner: az.owner, repo: az.repo };
    const wi = parseAzureWorkItemUrl(text);
    if (wi) return { kind: 'azure-project', host: wi.host, org: wi.org, project: wi.project };
    const bb = parseBitbucketPrUrl(text) || parseBitbucketIssueUrl(text);
    if (bb) return { kind: 'repo', host: bb.host, owner: bb.owner, repo: bb.repo };
    const gl = gitlabMrCoords(text, env);
    if (gl) return { kind: 'repo', host: gl.host, owner: gl.owner, repo: gl.repo };
    return null;
  } catch { return null; }
}

/**
 * Parse a git remote URL into { host, owner, repo } or null when it is not a
 * hosted owner/repo URL (local paths, file://, bare hosts). Accepts
 *   https://github.com/owner/repo.git   https://user@host/owner/repo
 *   ssh://git@github.com/owner/repo.git ssh://git@host:2222/owner/repo
 *   git@github.com:owner/repo.git       (scp-style, cf. marketplaces.mjs:31)
 *   git@github.com:/owner/repo.git      host:owner/repo
 *   git://host/owner/repo.git
 * Trailing `.git` / `/` are dropped; owner/repo are the LAST two path segments, except on a GitLab
 * host, where the whole namespace is kept and a configured install prefix is dropped first.
 * GitHub's SSH-over-443 alias host (`ssh.github.com`) is folded into `github.com`:
 * it names the same repository, and gh's --repo form only knows the real host. Bitbucket's `altssh.bitbucket.org`
 * folds into `bitbucket.org` the same way.
 * Azure DevOps remotes (every spelling) fold to { host:'dev.azure.com', org, project,
 * owner:'org/project', repo } via src/shared/azure-remote.mjs.
 * Pure; never throws.
 */
const HOST_ALIASES = { 'ssh.github.com': 'github.com', 'altssh.bitbucket.org': 'bitbucket.org' };

export function parseRemoteUrl(url, env = process.env) {
  const s = String(url || '').trim();
  if (!s) return null;
  let host = '';
  let pathPart = '';
  let m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(s);
  if (m) {
    host = m[1]; pathPart = m[2];
  } else if ((m = /^(?:([^@/\s]+)@)?([^:/\s]+):(.+)$/.exec(s))) {
    // scp-style [user@]host:path. Without a user@ prefix a leading `/` is
    // indistinguishable from a Windows drive path (C:/repos/x) → not hosted.
    if (!m[1] && m[3].startsWith('/')) return null;
    host = m[2]; pathPart = m[3];
  } else {
    return null;
  }
  const segs = pathPart.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  const h = host.toLowerCase();
  // Azure DevOps before the generic rule: org (and project) live in the path, not the last two segments.
  if (isAzureHost(h)) return parseAzurePath(h, segs);
  // GitLab before the generic rule: the whole namespace is the owner, and a self-managed install served
  // under a sub-path carries that install prefix, which is not part of the repository identity.
  // A host allow-listed as Bitbucket Server too keeps the generic parse (Bitbucket Server wins).
  if (isGitlabHostAllowed(h, env) && !isBitbucketServerHost(h, env)) {
    const prefix = gitlabWebPrefix(h, env);          // [] at the root
    const rest = prefix.length > 0 && prefix.every((seg, i) => segs[i] === seg)
      ? segs.slice(prefix.length)
      : segs;
    return parseGitlabProjectPath(h, rest);
  }
  if (segs.length < 2) return null;
  const owner = segs[segs.length - 2];
  const repo = segs[segs.length - 1];
  if (!owner || !repo) return null;
  return { host: HOST_ALIASES[h] || h, owner, repo };
}

/**
 * The host an ssh remote URL connects to — `ssh://[user@]host[:port]/path` (also git+ssh / ssh+git) or scp-style
 * `[user@]host:path` — with `withHost(h)` rebuilding the URL around another host; null for any other form. That
 * host may be an ~/.ssh/config `Host` alias. Pure; never throws.
 */
export function sshUrlHost(url) {
  const s = String(url || '').trim();
  let m = /^((?:git\+)?ssh(?:\+git)?:\/\/(?:[^@/]+@)?)([^/:]+)((?::\d+)?\/.+)$/i.exec(s);
  if (!m) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null;
    m = /^((?:[^@/\s]+@)?)([^:/\s]+)(:.+)$/.exec(s);
    // Without a user@ prefix a leading `/` or `\` is a Windows drive path (C:/repos/x, C:\repos\x).
    if (!m || (!m[1] && /^:[\\/]/.test(m[3]))) return null;
  }
  const [, head, host, tail] = m;
  return { host, withHost: (h) => `${head}${h}${tail}` };
}

/** gh's `[HOST/]OWNER/REPO` form for --repo; the host is omitted for github.com. */
export function remoteRepoSlug(parsed) {
  if (!parsed || !parsed.owner || !parsed.repo) return null;
  const base = `${parsed.owner}/${parsed.repo}`;
  return parsed.host && parsed.host !== 'github.com' ? `${parsed.host}/${base}` : base;
}

/** True when two parsed remotes name the same repository (GitHub is case-insensitive). */
export function sameRepo(a, b) {
  if (!a || !b || !a.owner || !b.owner || !a.repo || !b.repo) return false;
  return String(a.host || '').toLowerCase() === String(b.host || '').toLowerCase()
    && a.owner.toLowerCase() === b.owner.toLowerCase()
    && a.repo.toLowerCase() === b.repo.toLowerCase();
}

/** 'github' | 'azure' | 'bitbucket' | 'bitbucket-server' | 'gitlab' | null for a parsed remote (or a listRemotes entry). null = plain git. */
export function forgeOf(parsed, env = process.env) {
  if (!parsed) return null;
  if (parsed.host === 'github.com') return 'github';
  if (parsed.host === 'dev.azure.com' && parsed.org) return 'azure';
  if (parsed.host === 'bitbucket.org') return 'bitbucket';
  // A host allow-listed as both GitLab and Bitbucket Server is Bitbucket Server (mirrors parseRemoteUrl).
  if (isGitlabHostAllowed(parsed.host, env) && !isBitbucketServerHost(parsed.host, env)) return 'gitlab';
  if (isBitbucketServerHost(parsed.host, env)) return 'bitbucket-server';
  return null;
}

/** Forges whose PRs worca opens over REST (pr/azure.mjs, pr/bitbucket.mjs, pr/bitbucket-server.mjs, pr/gitlab.mjs): gh body edits and GitHub "Closes" lines skip them. */
export const REST_PR_FORGES = new Set(['azure', 'bitbucket', 'bitbucket-server', 'gitlab']);

/**
 * A GitLab merge-request web URL on an allow-listed host → { host, owner, repo, number } | null.
 * The instance's web base is passed to the shared parser so a sub-path install's prefix is dropped from the
 * namespace; the parser itself ignores a tail after the iid (/diffs, /files), so every module answers alike.
 * A host named in both allow-lists stays Bitbucket Server. Never throws.
 */
function gitlabMrCoords(url, env) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || !u.hostname) return null;
  const host = u.hostname.toLowerCase();
  if (!isGitlabHostAllowed(host, env) || isBitbucketServerHost(host, env)) return null;
  const mr = parseGitlabMrUrl(String(url || '').trim(), gitlabWebBase(host, env));
  return mr ? { host: mr.host, owner: mr.owner, repo: mr.repo, number: mr.number } : null;
}

/** The forge of a persisted pr_url. Also the Watch PR gate (#619, #1792): every forge it names has a watch
 *  client, so a PR URL with a forge can be watched. Order: GitHub, Azure DevOps, Bitbucket Cloud, Bitbucket Server,
 *  then GitLab (a host in both allow-lists stays Bitbucket Server). */
export function forgeOfPrUrl(url, env = process.env) {
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/i.test(String(url || ''))) return 'github';
  if (parseAzurePrUrl(url)) return 'azure';
  if (parseBitbucketPrUrl(url)) return 'bitbucket';
  const server = parseBitbucketServerPrUrl(url);
  if (server && isBitbucketServerHost(server.host, env)) return 'bitbucket-server';
  return gitlabMrCoords(url, env) ? 'gitlab' : null;
}

/** PR number from a GitHub (/pull/N), Azure DevOps (/pullrequest/N), Bitbucket (/pull-requests/N) or GitLab
 *  (/-/merge_requests/N, the iid) URL, else null. */
export function prNumberFromUrl(url, env = process.env) {
  const az = parseAzurePrUrl(url);
  if (az) return az.number;
  const bb = parseBitbucketPrUrl(url);
  if (bb) return bb.number;
  const gl = gitlabMrCoords(url, env);
  if (gl) return gl.number;
  return Number((/\/pull\/(\d+)/.exec(String(url || '')) || [])[1]) || null;
}

const posInt = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

/** A PR web URL → { forge, owner, repo, number, key } (key = lowercase canonical identity; tails, query, case and
 *  the visualstudio.com spelling do not change it) | null for an unsupported host or a bad number. A GitLab
 *  merge request carries the whole namespace as owner and the iid as number. */
export function prIdentity(url, env = process.env) {
  const text = String(url ?? '').trim();
  const gh = /^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(text);
  if (gh) {
    const number = posInt(gh[3]);
    return number ? { forge: 'github', owner: gh[1], repo: gh[2], number, key: `github.com/${gh[1]}/${gh[2]}/pull/${number}`.toLowerCase() } : null;
  }
  const az = parseAzurePrUrl(text);
  if (az) {
    const number = posInt(az.number);
    return number ? { forge: 'azure', owner: `${az.org}/${az.project}`, org: az.org, project: az.project, repo: az.repo, number,
      key: `dev.azure.com/${az.org}/${az.project}/${az.repo}/pullrequest/${number}`.toLowerCase() } : null;
  }
  const bb = parseBitbucketPrUrl(text);
  if (bb) {
    const number = posInt(bb.number);
    return number ? { forge: 'bitbucket', owner: bb.owner, repo: bb.repo, number, key: `bitbucket.org/${bb.owner}/${bb.repo}/pull-requests/${number}`.toLowerCase() } : null;
  }
  const server = parseBitbucketServerPrUrl(text);
  if (server) {
    const number = posInt(server.number);
    return number ? { forge: 'bitbucket-server', host: server.host, owner: server.key, repo: server.slug, number,
      key: `${server.host}/${server.key}/${server.slug}/pull-requests/${number}`.toLowerCase() } : null;
  }
  const gl = gitlabMrCoords(text, env);
  if (gl) {
    const number = posInt(gl.number);
    return number ? { forge: 'gitlab', host: gl.host, owner: gl.owner, repo: gl.repo, number,
      key: `${gl.host}/${gl.owner}/${gl.repo}/merge_requests/${number}`.toLowerCase() } : null;
  }
  return null;
}

/** A user's PR reference: a URL, owner/repo#N (a GitLab namespace may nest: group/sub/project#N — Azure's
 *  org/project/repo#N form also parses as a slug and matches that PR), or N / #N → a PrRef, else null. */
export function parsePrRef(text, env = process.env) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  let m = /^#?(\d+)$/.exec(t);
  if (m) { const number = posInt(m[1]); return number ? { kind: 'number', number } : null; }
  m = /^([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(t);
  if (m) { const number = posInt(m[3]); return number ? { kind: 'slug', owner: m[1], repo: m[2], number } : null; }
  if (/^https?:\/\//i.test(t)) {
    const id = prIdentity(t, env);
    return id ? { kind: 'url', number: id.number, key: id.key, forge: id.forge } : null;
  }
  return null;
}

/** Does a recorded PR ({ url, number? }) match a PrRef? `env` carries the GitLab allow-list for the PR's URL. Never throws. */
export function prRefMatches(ref, pr, env = process.env) {
  try {
    if (!ref || !pr) return false;
    if (ref.kind === 'number') return (pr.number ?? prIdentity(pr.url, env)?.number) === ref.number;
    const id = prIdentity(pr.url, env);
    if (!id) return false;
    if (ref.kind === 'url') return id.key === ref.key;
    if (ref.kind === 'slug') {
      if (id.number !== ref.number || id.repo.toLowerCase() !== ref.repo.toLowerCase()) return false;
      const o = ref.owner.toLowerCase();
      return id.forge === 'azure'
        ? (id.org.toLowerCase() === o || id.project.toLowerCase() === o || `${id.org}/${id.project}`.toLowerCase() === o)
        : id.owner.toLowerCase() === o;
    }
    return false;
  } catch { return false; }
}
