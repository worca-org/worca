const SEG = '[A-Za-z0-9][A-Za-z0-9._-]*';
const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const HOST_RE = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);
const PR_RE = new RegExp(`^https://([^/?#:]+)/(${SEG})/(${SEG})/pulls/([1-9]\\d{0,9})(?:/(?:files|commits))?/?(?:[?#].*)?$`, 'i');
const ISSUE_RE = new RegExp(`^https://([^/?#:]+)/(${SEG})/(${SEG})/issues/([1-9]\\d{0,9})/?(?:[?#].*)?$`, 'i');

export function parseGiteaHosts(value) {
  const out = [];
  for (const raw of String(value || '').split(',')) {
    const h = raw.trim().toLowerCase();
    if (HOST_RE.test(h) && !out.includes(h)) out.push(h);
  }
  return out;
}

export function isGiteaHost(host, hosts) {
  const h = String(host || '').toLowerCase();
  return !!h && Array.isArray(hosts) && hosts.includes(h);
}

export function giteaApiOrigin(host) {
  return `https://${host}/api/v1`;
}

export function giteaPrUrl({ host, owner, repo }, number) {
  return `https://${host}/${owner}/${repo}/pulls/${Number(number)}`;
}

export function parseGiteaPrUrl(url, hosts) {
  const m = PR_RE.exec(String(url || '').trim());
  if (!m) return null;
  const [, rawHost, owner, repo, raw] = m;
  const host = rawHost.toLowerCase();
  if (!isGiteaHost(host, hosts)) return null;
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) return null;
  return { host, owner, repo, number, url: giteaPrUrl({ host, owner, repo }, number) };
}

export function parseGiteaIssueUrl(url, hosts) {
  const m = ISSUE_RE.exec(String(url || '').trim());
  if (!m) return null;
  const [, rawHost, owner, repo, raw] = m;
  const host = rawHost.toLowerCase();
  if (!isGiteaHost(host, hosts)) return null;
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) return null;
  return { host, owner, repo, number };
}
