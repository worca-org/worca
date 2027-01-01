import { isAzureHost, parseAzurePath, parseAzurePrUrl, parseAzureWorkItemUrl } from '../shared/azure-remote.mjs';
import { parseBitbucketIssueUrl, parseBitbucketPrUrl } from '../shared/bitbucket-remote.mjs';
import { isGiteaHost, parseGiteaHosts, parseGiteaIssueUrl, parseGiteaPrUrl } from '../shared/gitea-remote.mjs';
import { isCodebergHost, parseCodebergIssueUrl, parseCodebergPrUrl } from '../shared/codeberg-remote.mjs';
import { flavourOf } from './gitea-flavour.mjs';
import { parseBitbucketServerPrUrl } from '../shared/bitbucket-server-remote.mjs';
import { parseGithubPrUrl } from '../shared/github-remote.mjs';
import { isBitbucketServerHost } from './bitbucket-server-credentials.mjs';
export { parseGithubPrUrl };

export const FORGE_LABEL = Object.freeze({ github: 'GitHub', azure: 'Azure DevOps', bitbucket: 'Bitbucket', 'bitbucket-server': 'Bitbucket Server', gitea: 'Gitea', forgejo: 'Forgejo', codeberg: 'Codeberg' });
export const FAMILY_FORGES = Object.freeze(['gitea', 'forgejo', 'codeberg']);
export const isFamilyForge = (f) => FAMILY_FORGES.includes(f);
const listed = () => parseGiteaHosts(process.env.WORCA_GITEA_HOSTS);
const forgejoHosts = () => listed().filter((h) => flavourOf(h) === 'forgejo');
const giteaHosts = () => listed().filter((h) => flavourOf(h) !== 'forgejo');
function familyPr(url) {
  const cb = parseCodebergPrUrl(url);
  if (cb) return { forge: 'codeberg', ...cb };
  const fj = parseGiteaPrUrl(url, forgejoHosts());
  if (fj) return { forge: 'forgejo', ...fj };
  const gt = parseGiteaPrUrl(url, giteaHosts());
  return gt ? { forge: 'gitea', ...gt } : null;
}
function familyIssue(url) {
  const cb = parseCodebergIssueUrl(url);
  if (cb) return { forge: 'codeberg', ...cb };
  const fj = parseGiteaIssueUrl(url, forgejoHosts());
  if (fj) return { forge: 'forgejo', ...fj };
  const gt = parseGiteaIssueUrl(url, giteaHosts());
  return gt ? { forge: 'gitea', ...gt } : null;
}
export function familyForgeOfHost(host) {
  const h = String(host || '').toLowerCase();
  if (isCodebergHost(h)) return 'codeberg';
  if (isGiteaHost(h, forgejoHosts())) return 'forgejo';
  return isGiteaHost(h, giteaHosts()) ? 'gitea' : null;
}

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

export function linkTargetOf(url) {
  try {
    if (typeof url !== 'string') return null;
    const text = url.trim();
    const pr = /^https:/i.test(text) ? parseGithubPrUrl(text, { lenient: true }) : null;
    if (pr) return { kind: 'repo', host: 'github.com', owner: pr.owner, repo: pr.repo };
    const issue = parseGithubIssueUrl(text);
    if (issue) return { kind: 'repo', host: issue.host, owner: issue.owner, repo: issue.repo };
    const az = parseAzurePrUrl(text);
    if (az) return { kind: 'repo', host: az.host, owner: az.owner, repo: az.repo };
    const wi = parseAzureWorkItemUrl(text);
    if (wi) return { kind: 'azure-project', host: wi.host, org: wi.org, project: wi.project };
    const bb = parseBitbucketPrUrl(text) || parseBitbucketIssueUrl(text);
    if (bb) return { kind: 'repo', host: bb.host, owner: bb.owner, repo: bb.repo };
    const fam = familyPr(text) || familyIssue(text);
    if (fam) return { kind: 'repo', host: fam.host, owner: fam.owner, repo: fam.repo };
    return null;
  } catch { return null; }
}

const HOST_ALIASES = { 'ssh.github.com': 'github.com', 'altssh.bitbucket.org': 'bitbucket.org' };

export function parseRemoteUrl(url) {
  const s = String(url || '').trim();
  if (!s) return null;
  let host = '';
  let pathPart = '';
  let m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(s);
  if (m) {
    host = m[1]; pathPart = m[2];
  } else if ((m = /^(?:([^@/\s]+)@)?([^:/\s]+):(.+)$/.exec(s))) {
    if (!m[1] && m[3].startsWith('/')) return null;
    host = m[2]; pathPart = m[3];
  } else {
    return null;
  }
  const segs = pathPart.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  const h = host.toLowerCase();
  if (isAzureHost(h)) return parseAzurePath(h, segs);
  if (segs.length < 2) return null;
  const owner = segs[segs.length - 2];
  const repo = segs[segs.length - 1];
  if (!owner || !repo) return null;
  return { host: HOST_ALIASES[h] || h, owner, repo };
}

export function sshUrlHost(url) {
  const s = String(url || '').trim();
  let m = /^((?:git\+)?ssh(?:\+git)?:\/\/(?:[^@/]+@)?)([^/:]+)((?::\d+)?\/.+)$/i.exec(s);
  if (!m) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null;
    m = /^((?:[^@/\s]+@)?)([^:/\s]+)(:.+)$/.exec(s);
    if (!m || (!m[1] && /^:[\\/]/.test(m[3]))) return null;
  }
  const [, head, host, tail] = m;
  return { host, withHost: (h) => `${head}${h}${tail}` };
}

export function remoteRepoSlug(parsed) {
  if (!parsed || !parsed.owner || !parsed.repo) return null;
  const base = `${parsed.owner}/${parsed.repo}`;
  return parsed.host && parsed.host !== 'github.com' ? `${parsed.host}/${base}` : base;
}

export function sameRepo(a, b) {
  if (!a || !b || !a.owner || !b.owner || !a.repo || !b.repo) return false;
  return String(a.host || '').toLowerCase() === String(b.host || '').toLowerCase()
    && a.owner.toLowerCase() === b.owner.toLowerCase()
    && a.repo.toLowerCase() === b.repo.toLowerCase();
}

export function sameHost(a, b) {
  if (!a?.host || !b?.host) return true;
  return String(a.host).toLowerCase() === String(b.host).toLowerCase();
}

export function forgeOf(parsed) {
  if (!parsed) return null;
  if (parsed.host === 'github.com') return 'github';
  if (parsed.host === 'dev.azure.com' && parsed.org) return 'azure';
  if (parsed.host === 'bitbucket.org') return 'bitbucket';
  if (isBitbucketServerHost(parsed.host)) return 'bitbucket-server';
  if (isCodebergHost(parsed.host)) return 'codeberg';
  if (isGiteaHost(parsed.host, forgejoHosts())) return 'forgejo';
  if (isGiteaHost(parsed.host, giteaHosts())) return 'gitea';
  return null;
}

export const REST_PR_FORGES = new Set(['azure', 'bitbucket', 'bitbucket-server', ...FAMILY_FORGES]);

export function forgeOfPrUrl(url) {
  if (parseGithubPrUrl(url, { lenient: true })) return 'github';
  if (parseAzurePrUrl(url)) return 'azure';
  if (parseBitbucketPrUrl(url)) return 'bitbucket';
  const server = parseBitbucketServerPrUrl(url);
  if (server && isBitbucketServerHost(server.host)) return 'bitbucket-server';
  return familyPr(url)?.forge || null;
}

export function prNumberFromUrl(url) {
  return prIdentity(url)?.number ?? (Number((/\/pull\/(\d+)/.exec(String(url || '')) || [])[1]) || null);
}

const posInt = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

export function prIdentity(url) {
  const text = String(url ?? '').trim();
  const gh = parseGithubPrUrl(text, { lenient: true });
  if (gh) {
    const { owner, repo, number } = gh;
    return { forge: 'github', owner, repo, number, key: `github.com/${owner}/${repo}/pull/${number}`.toLowerCase() };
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
  const gt = familyPr(text);
  if (gt) {
    const number = posInt(gt.number);
    return number ? { forge: gt.forge, host: gt.host, owner: gt.owner, repo: gt.repo, number, key: `${gt.host}/${gt.owner}/${gt.repo}/pulls/${number}`.toLowerCase() } : null;
  }
  return null;
}

export function parsePrRef(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  let m = /^#?(\d+)$/.exec(t);
  if (m) { const number = posInt(m[1]); return number ? { kind: 'number', number } : null; }
  m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(t);
  if (m) { const number = posInt(m[3]); return number ? { kind: 'slug', owner: m[1], repo: m[2], number } : null; }
  if (/^https?:\/\//i.test(t)) {
    const id = prIdentity(t);
    return id ? { kind: 'url', number: id.number, key: id.key, forge: id.forge } : null;
  }
  return null;
}

export function prRefMatches(ref, pr) {
  try {
    if (!ref || !pr) return false;
    if (ref.kind === 'number') return (pr.number ?? prIdentity(pr.url)?.number) === ref.number;
    const id = prIdentity(pr.url);
    if (!id) return false;
    if (ref.kind === 'url') return id.key === ref.key;
    if (ref.kind === 'slug') {
      if (id.number !== ref.number || id.repo.toLowerCase() !== ref.repo.toLowerCase()) return false;
      const o = ref.owner.toLowerCase();
      return id.forge === 'azure' ? (id.org.toLowerCase() === o || id.project.toLowerCase() === o) : id.owner.toLowerCase() === o;
    }
    return false;
  } catch { return false; }
}
