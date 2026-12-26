import { parseAzurePrUrl } from './azure-remote.mjs';

export const REFS_MAX = 50;

const NUM = '[1-9]\\d{0,8}';
const OWNER = '[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}';
const REPO = '[A-Za-z0-9._-]{1,100}';
const PIPELINE_ID = '[0-9a-f]{8}';
const LIVE_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ORG_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,49}$/;
const GH_URL_RE = new RegExp(`^https://(?:www\\.)?github\\.com/(${OWNER})/(${REPO})/(pull|issues)/(${NUM})(?:[/?#].*)?$`);
const ADO_WI_RE = new RegExp(`^https://(?:[^@/?#]+@)?([^/:?#]+)/((?:[^/?#]+/){0,3})_workitems/edit/(${NUM})/?(?:[?#].*)?$`, 'i');
const VS_HOST_RE = /^([a-z0-9][a-z0-9-]*)\.visualstudio\.com$/i;
const PIPELINE_RE = new RegExp(`^${PIPELINE_ID}$`);
const LIVE_RE = new RegExp(`^${LIVE_ID}$`);
const CHAT_RE = /^ask_[0-9a-f]{8}$/;
const TEXT_RE = new RegExp([
  `(?<gh>(?<![\\w./@-])(?<owner>${OWNER})/(?<repo>${REPO})#(?<num>${NUM})(?![\\w#-]))`,
  '(?<chat>(?<![\\w-])ask_[0-9a-f]{8}(?![\\w-]))',
  `(?<run>(?<![\\w./#:@-])${PIPELINE_ID}(?![\\w-]|[./:][\\w]))`,
].join('|'), 'g');
const KEY_RES = {
  gh: new RegExp(`^gh:(${OWNER})/(${REPO})#(${NUM})$`),
  adopr: new RegExp(`^adopr:([^/#\\s]{1,200})/([^/#\\s]{1,200})#(${NUM})$`),
  adowi: new RegExp(`^adowi:([^/#\\s]{1,200})#(${NUM})$`),
  run: new RegExp(`^run:(${PIPELINE_ID}|${LIVE_ID})$`),
  chat: /^chat:(ask_[0-9a-f]{8})$/,
};

const dec = (x) => { try { return decodeURIComponent(x); } catch { return null; } };
const enc = encodeURIComponent;
const okProject = (p) => typeof p === 'string' && p.length > 0 && p.length <= 64
  && [...p].every((c) => c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127 && c !== '/' && c !== '\\');

function gh(owner, repo, number, type = null) {
  return { kind: 'gh', key: `gh:${owner}/${repo}#${number}`, owner, repo, number, type, label: `${owner}/${repo}#${number}`,
    url: `https://github.com/${owner}/${repo}/${type === 'pr' ? 'pull' : 'issues'}/${number}` };
}

function adoWorkItem(href) {
  const m = ADO_WI_RE.exec(href);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const segs = m[2].split('/').filter(Boolean).map(dec);
  if (segs.some((s) => s == null)) return null;
  let org;
  if (host === 'dev.azure.com') org = segs.shift();
  else {
    const vs = VS_HOST_RE.exec(host);
    if (!vs) return null;
    org = vs[1];
    if (segs[0] && segs[0].toLowerCase() === 'defaultcollection') segs.shift();
  }
  if (!org || !ORG_RE.test(org) || segs.length > 1 || (segs[0] && !okProject(segs[0]))) return null;
  const number = Number(m[3]);
  return { kind: 'adowi', key: `adowi:${enc(org)}#${number}`, org, number, label: `AB#${number}`, url: href };
}

function hashRef(href) {
  const m = /^#(history|running|chat)\/(.+)$/.exec(href);
  if (!m) return null;
  const segs = m[2].split('/');
  if (m[1] === 'chat') return segs.length === 1 && CHAT_RE.test(segs[0]) ? { kind: 'chat', key: `chat:${segs[0]}`, id: segs[0], url: href } : null;
  const at = m[1] === 'running' ? 0 : segs[0] === 'workspaces' ? 2 : 1;
  const id = segs[at] || '';
  const tail = segs.slice(at + 1);
  if (tail.length && !(tail[0] === 'details' && tail.length <= 2)) return null;
  if (m[1] === 'running' ? !LIVE_RE.test(id) : !(PIPELINE_RE.test(id) && segs.slice(0, at).every(Boolean))) return null;
  return { kind: 'run', key: `run:${id}`, id, url: href };
}

export function refFromHref(href) {
  const s = String(href || '').trim();
  if (s.startsWith('#')) return hashRef(s);
  const g = GH_URL_RE.exec(s);
  if (g) return { ...gh(g[1], g[2], Number(g[4]), g[3] === 'pull' ? 'pr' : 'issue'), url: s };
  const pr = /\/pullrequest\//i.test(s) ? parseAzurePrUrl(s) : null;
  if (pr) {
    if (!ORG_RE.test(pr.org) || !okProject(pr.project) || !Number.isSafeInteger(pr.number) || pr.number < 1 || pr.number > 999_999_999) return null;
    return { kind: 'adopr', key: `adopr:${enc(pr.org)}/${enc(pr.project)}#${pr.number}`, org: pr.org, project: pr.project, repo: pr.repo,
      number: pr.number, label: `${pr.repo}!${pr.number}`, url: s };
  }
  return adoWorkItem(s);
}

export function refsInText(text) {
  const out = [];
  for (const m of String(text || '').matchAll(TEXT_RE)) {
    const g = m.groups;
    const ref = g.gh ? gh(g.owner, g.repo, Number(g.num))
      : g.chat ? { kind: 'chat', key: `chat:${g.chat}`, id: g.chat, url: `#chat/${g.chat}` }
        : { kind: 'run', key: `run:${g.run}`, id: g.run, url: null, candidate: true };
    out.push({ start: m.index, end: m.index + m[0].length, ref });
  }
  return out;
}

export function parseRefKey(key) {
  if (typeof key !== 'string' || key.length > 300) return null;
  const kind = key.slice(0, key.indexOf(':'));
  const re = Object.hasOwn(KEY_RES, kind) ? KEY_RES[kind] : null;
  const m = re ? re.exec(key) : null;
  if (!m) return null;
  if (kind === 'gh') return { kind, key, owner: m[1], repo: m[2], number: Number(m[3]) };
  if (kind === 'run' || kind === 'chat') return { kind, key, id: m[1] };
  const org = dec(m[1]);
  if (!org || !ORG_RE.test(org)) return null;
  if (kind === 'adowi') return { kind, key, org, number: Number(m[2]) };
  const project = dec(m[2]);
  return okProject(project) ? { kind, key, org, project, number: Number(m[3]) } : null;
}
