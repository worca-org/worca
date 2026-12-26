export const AZURE_HOST = 'dev.azure.com';
const SSH_HOSTS = new Set(['ssh.dev.azure.com', 'vs-ssh.visualstudio.com']);
const VS_RE = /^([a-z0-9][a-z0-9-]*)\.visualstudio\.com$/;

const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };

export function isAzureHost(host) {
  const h = String(host || '').toLowerCase();
  return h === AZURE_HOST || SSH_HOSTS.has(h) || VS_RE.test(h);
}

function build(org, project, repo) {
  const [o, p, r] = [org, project, repo].map((x) => (typeof x === 'string' ? dec(x).trim() : ''));
  if (!o || !p || !r) return null;
  return { host: AZURE_HOST, org: o, project: p, owner: `${o}/${p}`, repo: r };
}

export function parseAzurePath(host, segs) {
  const h = String(host || '').toLowerCase();
  const s = Array.isArray(segs) ? segs.filter(Boolean) : [];
  if (SSH_HOSTS.has(h)) {
    if (s.length !== 4 || s[0].toLowerCase() !== 'v3') return null;
    return build(s[1], s[2], s[3]);
  }
  let org;
  let rest = s;
  if (h === AZURE_HOST) { org = rest[0]; rest = rest.slice(1); } else {
    const m = VS_RE.exec(h);
    if (!m) return null;
    org = m[1];
    if (rest[0]?.toLowerCase() === 'defaultcollection') rest = rest.slice(1);
  }
  const i = rest.indexOf('_git');
  if (i === 0 && rest.length === 2) return build(org, rest[1], rest[1]);
  if (i === 1 && rest.length === 3) return build(org, rest[0], rest[2]);
  return null;
}

export function azurePrUrl({ org, project, repo }, id) {
  const e = encodeURIComponent;
  return `https://dev.azure.com/${e(org)}/${e(project)}/_git/${e(repo)}/pullrequest/${Number(id)}`;
}

export function parseAzurePrUrl(url) {
  const m = /^https:\/\/(?:[^@/]+@)?([^/:]+)\/(.+?)\/pullrequest\/(\d+)\/?(?:[?#].*)?$/i.exec(String(url || '').trim());
  if (!m || !isAzureHost(m[1])) return null;
  const id = parseAzurePath(m[1], m[2].split('/'));
  return id ? { ...id, number: Number(m[3]) } : null;
}

export function parseAzureWorkItemUrl(url) {
  if (typeof url !== 'string') return null;
  const m = /^https:\/\/([^/@:?#]+)\/([^?#]+?)\/_workitems\/edit\/([1-9]\d*)\/?(?:[?#].*)?$/i.exec(url.trim());
  if (!m) return null;
  const h = m[1].toLowerCase();
  let segs = m[2].split('/');
  let org;
  if (h === AZURE_HOST) { org = segs[0]; segs = segs.slice(1); } else {
    const vs = VS_RE.exec(h);
    if (!vs) return null;
    org = vs[1];
    if (segs[0]?.toLowerCase() === 'defaultcollection') segs = segs.slice(1);
  }
  if (segs.length !== 1) return null;
  const [o, p] = [org, segs[0]].map((x) => (typeof x === 'string' ? dec(x).trim() : ''));
  const number = Number(m[3]);
  if (!o || !p || !Number.isSafeInteger(number)) return null;
  return { host: AZURE_HOST, org: o, project: p, number };
}
