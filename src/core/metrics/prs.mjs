import { execFile } from 'node:child_process';
import { lstat, readdir, readFile, realpath, mkdir } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { readRegularText } from '../regular-file.mjs';
import { METRICS_DIR, metricsRoot, worktreePath, readableBranchDir, azureMetricsSlug, canonicalMetricsSlug, azureCoordsForSlug, metricsSlugFromUrl } from './sync.mjs';
import { prepare } from '../db.mjs';
import { listPullRequests } from '../pr/azure.mjs';
import { readAzureCredentials } from '../azure-credentials.mjs';
import { azurePrUrl, parseAzurePrUrl } from '../../shared/azure-remote.mjs';
import { mapWithCap } from '../fanout.mjs';
import { NO_ANSWER_MS } from '../git-available.mjs';
import { listPullRequestsForBranches, mergedAt as bitbucketMergedAt } from '../pr/bitbucket.mjs';
import { readBitbucketCredentials } from '../bitbucket-credentials.mjs';
import { bitbucketPrUrl, parseBitbucketPrUrl } from '../../shared/bitbucket-remote.mjs';
import { FAMILY_PR } from '../pr/family.mjs';
import { familyCredentialsOf } from '../gitea-family-credentials.mjs';
import { giteaHosts } from '../gitea-credentials.mjs';
import { forgejoHosts } from '../forgejo-credentials.mjs';
import { giteaPrUrl, parseGiteaPrUrl } from '../../shared/gitea-remote.mjs';
import { parseCodebergPrUrl } from '../../shared/codeberg-remote.mjs';
import { familyForgeOfHost, isFamilyForge } from '../forge.mjs';
import { parseGithubPrUrl } from '../../shared/github-remote.mjs';
import { stripAllForgesExcept } from '../host-credentials.mjs';

export const PR_EVENTS_DIR = 'prs';
export const MAX_EVENT_FILE_BYTES = 64 * 1024;
export const GH_BATCH = 30;
export const MAX_LOOKUPS = 600;
export const OPEN_TTL_MS = 10 * 60_000;
export const NONE_OLD_TTL_MS = 24 * 3_600_000;
export const GH_STATUS_TTL_MS = 5 * 60_000;
const DAY = 86_400_000;
export const AZURE_CONCURRENCY = 4;
export const AZURE_LOOKBACK_MS = 60 * DAY;
export const AZURE_MAX_PAGES = 10;
const AZ_STATE = { active: 'OPEN', completed: 'MERGED', abandoned: 'CLOSED' };
const BB_STATE = { OPEN: 'OPEN', MERGED: 'MERGED', DECLINED: 'CLOSED', SUPERSEDED: 'CLOSED' };
const STATES = new Set(['OPEN', 'MERGED', 'CLOSED']);

function defaultRun(cmd, args, { timeout = 30_000 } = {}) {
  return new Promise((resolve) => {
    try {
      const env = stripAllForgesExcept('github', process.env);
      execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env }, (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || err?.message || ''), code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, missing: err?.code === 'ENOENT', killed: !!(err?.killed || err?.signal) });
      });
    } catch (err) { resolve({ ok: false, stdout: '', stderr: String(err?.message || err), code: -1, missing: err?.code === 'ENOENT' }); }
  });
}

let _run = defaultRun;
let _now = () => Date.now();
let _ghStatus = null;

const isoOrNull = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
const lower = (s) => String(s || '').toLowerCase();
export const isGithubSlug = (slug) => typeof slug === 'string' && /^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(slug);
export const isAzureSlug = (slug) => typeof slug === 'string' && /^dev\.azure\.com\/[^/]+\/[^/]+\/[^/]+$/i.test(slug);
export const isBitbucketSlug = (slug) => typeof slug === 'string' && /^bitbucket\.org\/[^/]+\/[^/]+$/i.test(slug);
const HOST_SLUG_RE = /^([a-z0-9.-]+)\/([^/]+)\/([^/]+)$/i;
export const familyForgeOfSlug = (slug) => { const m = HOST_SLUG_RE.exec(String(slug || '')); return m ? familyForgeOfHost(m[1]) : null; };
export const familyCoordsForSlug = (slug) => { const m = HOST_SLUG_RE.exec(String(slug || '')); return m ? { host: m[1].toLowerCase(), owner: m[2], repo: m[3] } : null; };
export const forgeOfSlug = (slug) => (isGithubSlug(slug) ? 'github' : isAzureSlug(slug) ? 'azure' : isBitbucketSlug(slug) ? 'bitbucket' : familyForgeOfSlug(slug));
export const bitbucketCoordsForSlug = (slug) => {
  const m = /^bitbucket\.org\/([^/]+)\/([^/]+)$/i.exec(String(slug || ''));
  return m ? { host: 'bitbucket.org', owner: m[1].toLowerCase(), repo: m[2].toLowerCase() } : null;
};

export function parsePrUrl(url) {
  const gh = parseGithubPrUrl(url, { lenient: true });
  if (gh) return { repo: `${gh.owner}/${gh.repo}`, number: gh.number };
  const az = parseAzurePrUrl(url);
  if (az) return { repo: azureMetricsSlug(az), number: az.number };
  const bb = parseBitbucketPrUrl(url);
  if (bb) return { repo: metricsSlugFromUrl(`https://bitbucket.org/${bb.owner}/${bb.repo}.git`), number: bb.number };
  const fam = parseCodebergPrUrl(url) || parseGiteaPrUrl(url, forgejoHosts()) || parseGiteaPrUrl(url, giteaHosts());
  if (fam) return { repo: metricsSlugFromUrl(`https://${fam.host}/${fam.owner}/${fam.repo}.git`), number: fam.number };
  return null;
}

export function parsePrEvent(text) {
  let v;
  try { v = JSON.parse(text); } catch { return null; }
  if (!v || typeof v !== 'object' || v.v !== 1 || v.kind !== 'pr') return null;
  if (typeof v.repo !== 'string' || !Number.isInteger(v.number) || typeof v.head !== 'string') return null;
  const state = String(v.state || '').toUpperCase();
  if (!STATES.has(state)) return null;
  return {
    repo: v.repo, number: v.number, url: typeof v.url === 'string' ? v.url : null,
    title: typeof v.title === 'string' ? v.title.slice(0, 200) : null,
    head: v.head, base: typeof v.base === 'string' ? v.base : null, state,
    author: typeof v.author === 'string' && v.author ? v.author.slice(0, 100) : null,
    authorName: typeof v.authorName === 'string' && v.authorName ? v.authorName.slice(0, 200) : null,
    authorKey: typeof v.authorKey === 'string' && /^[0-9a-f]{16}$/.test(v.authorKey) ? v.authorKey : null,
    createdAt: isoOrNull(v.createdAt), mergedAt: isoOrNull(v.mergedAt), closedAt: isoOrNull(v.closedAt),
    updatedAt: isoOrNull(v.updatedAt), via: 'action',
  };
}

export async function readPrEventsFromDir(dir) {
  const out = [];
  for (const p of [join(dir, METRICS_DIR), join(dir, METRICS_DIR, PR_EVENTS_DIR)]) {
    const st = await lstat(p).catch(() => null);
    if (!st || !st.isDirectory()) return out;
  }
  const root = join(dir, METRICS_DIR, PR_EVENTS_DIR);
  const rootReal = await realpath(root).catch(() => null);
  if (!rootReal) return out;
  let ents;
  try { ents = await readdir(root, { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    if (!d.isFile() || !/^\d+\.json$/.test(d.name)) continue;
    const p = join(root, d.name);
    const st = await lstat(p).catch(() => null);
    const real = st ? await realpath(p).catch(() => null) : null;
    if (!st || !st.isFile() || st.size > MAX_EVENT_FILE_BYTES || !real || !real.startsWith(rootReal + sep)) continue;
    const ev = parsePrEvent(await readFile(p, 'utf8').catch(() => ''));
    if (ev) out.push(ev);
  }
  return out;
}

export async function ghStatus() {
  const now = _now();
  if (_ghStatus && now - _ghStatus.at < (_ghStatus.state === 'unanswered' ? NO_ANSWER_MS : GH_STATUS_TTL_MS)) return _ghStatus;
  const r = await _run('gh', ['auth', 'status', '--hostname', 'github.com'], { timeout: 15_000 });
  const state = r.ok ? 'ok' : r.missing ? 'missing' : r.code === -1 ? 'unanswered' : 'unauthenticated';
  const detail = r.ok ? null : r.killed ? '`gh auth status` gave no answer' : String(r.stderr || '').trim().split('\n')[0] || null;
  _ghStatus = { state, detail, at: now };
  return _ghStatus;
}

const gqlString = (s) => JSON.stringify(String(s));
const PR_FIELDS = 'number url title state createdAt mergedAt closedAt headRefName baseRefName';

export function buildBranchQuery(lookups) {
  const parts = lookups.map((l, i) => {
    const [owner, name] = l.repo.split('/');
    return `q${i}: repository(owner: ${gqlString(owner)}, name: ${gqlString(name)}) { pullRequests(headRefName: ${gqlString(l.branch)}, first: 5, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ${PR_FIELDS} } } }`;
  });
  return `query {\n${parts.join('\n')}\n}`;
}

function fromGhNode(repo, n) {
  if (!n || !Number.isInteger(n.number) || !STATES.has(n.state)) return null;
  return { repo, number: n.number, url: n.url || null, title: n.title || null, head: n.headRefName || null, base: n.baseRefName || null, state: n.state, createdAt: isoOrNull(n.createdAt), mergedAt: isoOrNull(n.mergedAt), closedAt: isoOrNull(n.closedAt), via: 'gh' };
}

export async function lookupBranchesViaGh(lookups) {
  const results = new Map();
  let error = null;
  for (let i = 0; i < lookups.length; i += GH_BATCH) {
    const batch = lookups.slice(i, i + GH_BATCH);
    const r = await _run('gh', ['api', 'graphql', '-f', `query=${buildBranchQuery(batch)}`], { timeout: 30_000 });
    let body = null;
    try { body = JSON.parse(r.stdout || 'null'); } catch { body = null; }
    if (!body || typeof body !== 'object' || !body.data) { error ||= String(r.stderr || 'gh api graphql failed').trim().split('\n')[0]; continue; }
    batch.forEach((l, j) => {
      const repoNode = body.data[`q${j}`];
      if (!repoNode) return;
      const nodes = Array.isArray(repoNode.pullRequests?.nodes) ? repoNode.pullRequests.nodes : [];
      results.set(`${lower(l.repo)}#${l.branch}`, nodes.map((n) => fromGhNode(l.repo, n)).filter(Boolean));
    });
  }
  return { results, error };
}

const stripHeads = (ref) => (typeof ref === 'string' ? ref.replace(/^refs\/heads\//, '') : null);
function fromAzurePr(slug, coords, p) {
  const state = AZ_STATE[p?.status];
  if (!state || !Number.isInteger(p.pullRequestId)) return null;
  return { repo: slug, number: p.pullRequestId, url: azurePrUrl(coords, p.pullRequestId), title: p.title || null,
    head: stripHeads(p.sourceRefName), base: stripHeads(p.targetRefName), state,
    createdAt: isoOrNull(p.creationDate), mergedAt: state === 'MERGED' ? isoOrNull(p.closedDate) : null,
    closedAt: isoOrNull(p.closedDate), via: 'azure' };
}

export async function lookupBranchesViaAzure(lookups, { coordsFor = azureCoordsForSlug, now = _now() } = {}) {
  const byRepo = new Map();
  for (const l of lookups) {
    const g = byRepo.get(l.repo) || { slug: l.repo, branches: new Set(), from: Infinity };
    g.branches.add(l.branch);
    g.from = Math.min(g.from, l.endedMs ?? now);
    byRepo.set(l.repo, g);
  }
  const results = new Map();
  const truncated = [];
  let error = null;
  let auth = null;
  await mapWithCap([...byRepo.values()], AZURE_CONCURRENCY, async (g) => {
    let coords;
    let listing;
    try {
      coords = await coordsFor(g.slug);
      if (!coords) { error ||= `no Azure DevOps repository is known for ${g.slug}`; return; }
      listing = await listPullRequests(coords, { minTime: new Date(g.from - AZURE_LOOKBACK_MS).toISOString(), maxPages: AZURE_MAX_PAGES });
    } catch (e) {
      if (e.kind === 'auth') auth = 'unauthenticated';
      error ||= String(e.message || e);
      return;
    }
    let unset = false;
    for (const b of g.branches) {
      const found = listing.prs
        .filter((p) => !p.forkSource && p.sourceRefName === `refs/heads/${b}`)
        .map((p) => fromAzurePr(g.slug, coords, p)).filter(Boolean);
      if (found.length || listing.complete) results.set(`${lower(g.slug)}#${b}`, found);
      else unset = true;
    }
    if (unset) truncated.push(g.slug);
  });
  return { results, error, auth, truncated: truncated.sort() };
}

function fromBitbucketPr(slug, coords, p, merged) {
  const state = BB_STATE[p?.state];
  if (!state || !Number.isInteger(p.id)) return null;
  return { repo: slug, number: p.id, url: bitbucketPrUrl(coords, p.id), title: p.title || null,
    head: p.source?.branch?.name || null, base: p.destination?.branch?.name || null, state,
    createdAt: isoOrNull(p.created_on), mergedAt: state === 'MERGED' ? merged : null,
    closedAt: state === 'OPEN' ? null : isoOrNull(p.closed_on) || merged || isoOrNull(p.updated_on), via: 'bitbucket' };
}

export async function lookupBranchesViaBitbucket(lookups, { coordsFor = bitbucketCoordsForSlug } = {}) {
  const byRepo = new Map();
  for (const l of lookups) {
    const g = byRepo.get(l.repo) || { slug: l.repo, branches: new Set() };
    g.branches.add(l.branch);
    byRepo.set(l.repo, g);
  }
  const results = new Map();
  const truncated = [];
  let error = null;
  let auth = null;
  await mapWithCap([...byRepo.values()], AZURE_CONCURRENCY, async (g) => {
    try {
      const coords = coordsFor(g.slug);
      if (!coords) { error ||= `no Bitbucket repository is known for ${g.slug}`; return; }
      const listing = await listPullRequestsForBranches(coords, [...g.branches]);
      const merged = new Map();
      for (const p of listing.prs) if (p?.state === 'MERGED' && Number.isInteger(p.id)) merged.set(p.id, await bitbucketMergedAt(coords, p));
      let unset = false;
      for (const b of g.branches) {
        const found = listing.prs.filter((p) => p?.source?.branch?.name === b)
          .map((p) => fromBitbucketPr(g.slug, coords, p, merged.get(p.id) ?? null)).filter(Boolean);
        if (found.length || listing.complete) results.set(`${lower(g.slug)}#${b}`, found);
        else unset = true;
      }
      if (unset) truncated.push(g.slug);
    } catch (e) {
      if (e.kind === 'auth') auth = 'unauthenticated';
      error ||= String(e.message || e);
    }
  });
  return { results, error, auth, truncated: truncated.sort() };
}

export function cachePath() { return join(metricsRoot(), 'pr-cache.json'); }

async function loadCache() {
  try {
    const v = JSON.parse(await readFile(cachePath(), 'utf8'));
    return v && v.v === 1 && v.entries && typeof v.entries === 'object' ? v : { v: 1, entries: {} };
  } catch { return { v: 1, entries: {} }; }
}

async function saveCache(cache) {
  try {
    await mkdir(metricsRoot(), { recursive: true });
    await writeFileAtomic(cachePath(), JSON.stringify(cache));
  } catch {}
}

export function cacheFresh(entry, { now = _now(), runEndedMs = null } = {}) {
  if (!entry || !Array.isArray(entry.prs) || !Number.isFinite(entry.checkedAt)) return false;
  if (entry.prs.some((p) => p.state === 'MERGED')) return true;
  const old = runEndedMs != null && now - runEndedMs > 30 * DAY;
  const ttl = entry.prs.length === 0 && old ? NONE_OLD_TTL_MS : entry.prs.every((p) => p.state === 'CLOSED') && entry.prs.length ? NONE_OLD_TTL_MS : OPEN_TTL_MS;
  return now - entry.checkedAt < ttl;
}

function localPrs(ids) {
  const out = new Map();
  if (!ids.length) return out;
  try {
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = prepare(`SELECT id, pr_url, pr_number, pr_state FROM pipelines WHERE pr_url IS NOT NULL AND id IN (${chunk.map(() => '?').join(',')})`).all(...chunk);
      for (const row of rows) {
        const parsed = parsePrUrl(row.pr_url);
        const state = STATES.has(String(row.pr_state || '').toUpperCase()) ? String(row.pr_state).toUpperCase() : 'OPEN';
        out.set(row.id, { repo: parsed?.repo || null, number: row.pr_number ?? parsed?.number ?? null, url: row.pr_url, title: null, state, createdAt: null, mergedAt: null, closedAt: null, via: 'local' });
      }
    }
  } catch {}
  return out;
}

const familyState = (p) => (p?.merged === true ? 'MERGED' : p?.state === 'open' ? 'OPEN' : p?.state === 'closed' ? 'CLOSED' : null);

function fromFamilyPr(slug, coords, forge, p, merged) {
  const state = familyState(p);
  if (!state || !Number.isInteger(p.number)) return null;
  return { repo: slug, number: p.number, url: giteaPrUrl(coords, p.number), title: p.title || null,
    head: p.head?.ref || null, base: p.base?.ref || null, state,
    createdAt: isoOrNull(p.created_at), mergedAt: state === 'MERGED' ? merged : null,
    closedAt: state === 'OPEN' ? null : isoOrNull(p.closed_at) || merged || isoOrNull(p.updated_at), via: forge };
}

export async function lookupBranchesViaFamily(lookups, { coordsFor = familyCoordsForSlug } = {}) {
  const byRepo = new Map();
  for (const l of lookups) {
    const g = byRepo.get(l.repo) || { slug: l.repo, branches: new Set() };
    g.branches.add(l.branch);
    byRepo.set(l.repo, g);
  }
  const results = new Map();
  const hosts = {};
  await mapWithCap([...byRepo.values()], AZURE_CONCURRENCY, async (g) => {
    const coords = coordsFor(g.slug);
    const cred = coords && familyCredentialsOf(coords.host);
    if (!cred) return;
    const h = (hosts[coords.host] ||= { forge: cred.forge, state: 'ok', error: null });
    if (cred.mode === 'none') { h.state = 'missing'; return; }
    try {
      const api = FAMILY_PR[cred.forge];
      const listing = await api.listPullRequestsForBranches(coords, [...g.branches]);
      const merged = new Map();
      for (const p of listing.prs) if (p?.merged === true && Number.isInteger(p.number)) merged.set(p.number, await api.mergedAt(coords, p));
      for (const b of g.branches) {
        const found = listing.prs.filter((p) => p?.head?.ref === b)
          .map((p) => fromFamilyPr(g.slug, coords, cred.forge, p, merged.get(p.number) ?? null)).filter(Boolean);
        if (found.length || listing.complete) results.set(`${lower(g.slug)}#${b}`, found);
      }
    } catch (e) {
      if (e.kind === 'auth') h.state = 'unauthenticated';
      else h.error ||= String(e.message || e);
    }
  });
  return { results, hosts };
}

const RANK = { OPEN: 0, CLOSED: 1, MERGED: 2 };
const VIA_RANK = { local: 1, gh: 2, azure: 2, bitbucket: 2, gitea: 2, forgejo: 2, codeberg: 2, action: 3 };
function better(a, b) {
  if (!a) return b;
  if (RANK[b.state] !== RANK[a.state]) return RANK[b.state] > RANK[a.state] ? b : a;
  return (VIA_RANK[b.via] ?? 0) >= (VIA_RANK[a.via] ?? 0) ? { ...a, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v != null)) } : a;
}

function sanitizeLookup(x) {
  if (!x || typeof x.id !== 'string' || !x.id || x.id.length > 64) return null;
  const repos = Array.isArray(x.repos) ? x.repos.filter((r) => typeof r === 'string' && r && r.length <= 200).slice(0, 20).map(canonicalMetricsSlug) : [];
  const branch = typeof x.branch === 'string' && x.branch && x.branch.length <= 255 ? x.branch : null;
  const pr = x.pr && typeof x.pr === 'object' ? { url: typeof x.pr.url === 'string' ? x.pr.url : null, number: Number.isInteger(x.pr.number) ? x.pr.number : null } : null;
  const endedMs = typeof x.endedAt === 'string' ? Date.parse(x.endedAt) : NaN;
  return { id: x.id, repos, branch, pr, endedMs: Number.isFinite(endedMs) ? endedMs : null };
}

const sinkDir = (sink) => (typeof sink === 'string' ? worktreePath(sink) : readableBranchDir(sink.slug, sink.projectDir ?? null));

export async function resolveRunPrs({ runs = [], sinks = [], useGh = true, useAzure = true, useBitbucket = true, useFamily = true, coordsFor = azureCoordsForSlug } = {}) {
  const now = _now();
  const lookups = runs.map(sanitizeLookup).filter(Boolean).slice(0, MAX_LOOKUPS);
  const status = { gh: 'unused', ghDetail: null, ghError: null, azure: 'unused', azureError: null, azureTruncated: [], bitbucket: 'unused', bitbucketError: null, bitbucketTruncated: [], hosts: {}, actionRepos: [], unsupportedRepos: [], checked: 0 };

  const byBranch = new Map();
  const byNumber = new Map();
  const actionRepos = new Set();
  for (const sink of sinks) {
    let dir;
    try { dir = sinkDir(sink); } catch { continue; }
    for (const ev of await readPrEventsFromDir(dir)) {
      const repo = lower(ev.repo);
      actionRepos.add(repo);
      const bk = `${repo}#${ev.head}`;
      if (!byBranch.has(bk)) byBranch.set(bk, []);
      byBranch.get(bk).push(ev);
      byNumber.set(`${repo}#${ev.number}`, ev);
    }
  }
  status.actionRepos = [...actionRepos];

  const local = localPrs(lookups.map((l) => l.id));

  const cache = await loadCache();
  const need = new Map();
  const unsupported = new Set();
  for (const l of lookups) {
    if (!l.branch) continue;
    for (const repo of l.repos) {
      const key = `${lower(repo)}#${l.branch}`;
      if (byBranch.has(key)) continue;
      const forge = forgeOfSlug(repo);
      if (!forge) { if (!actionRepos.has(lower(repo))) unsupported.add(repo); continue; }
      if (cacheFresh(cache.entries[key], { now, runEndedMs: l.endedMs })) continue;
      const prev = need.get(key);
      if (!prev || (l.endedMs ?? 0) > (prev.endedMs ?? 0)) need.set(key, { repo, branch: l.branch, endedMs: l.endedMs, forge });
    }
  }
  status.unsupportedRepos = [...unsupported];
  const ghNeed = [...need.values()].filter((n) => n.forge === 'github');
  if (useGh && ghNeed.length) {
    const gh = await ghStatus();
    status.gh = gh.state;
    status.ghDetail = gh.detail;
    if (gh.state === 'unanswered') status.ghError = gh.detail;
    if (gh.state === 'ok') {
      const { results, error } = await lookupBranchesViaGh(ghNeed);
      status.ghError = error;
      status.checked += results.size;
      for (const [key, prs] of results) cache.entries[key] = { prs, checkedAt: now };
      if (results.size) await saveCache(cache);
    }
  }
  const azNeed = [...need.values()].filter((n) => n.forge === 'azure');
  if (useAzure && azNeed.length) {
    if (readAzureCredentials().mode === 'none') status.azure = 'missing';
    else {
      const { results, error, auth, truncated } = await lookupBranchesViaAzure(azNeed, { coordsFor, now });
      status.azure = auth || 'ok';
      status.azureError = auth ? null : error;
      status.azureTruncated = truncated;
      status.checked += results.size;
      for (const [key, prs] of results) cache.entries[key] = { prs, checkedAt: now };
      if (results.size) await saveCache(cache);
    }
  }

  const bbNeed = [...need.values()].filter((n) => n.forge === 'bitbucket');
  if (useBitbucket && bbNeed.length) {
    if (readBitbucketCredentials().mode === 'none') status.bitbucket = 'missing';
    else {
      const { results, error, auth, truncated } = await lookupBranchesViaBitbucket(bbNeed);
      status.bitbucket = auth || 'ok';
      status.bitbucketError = auth ? null : error;
      status.bitbucketTruncated = truncated;
      status.checked += results.size;
      for (const [key, prs] of results) cache.entries[key] = { prs, checkedAt: now };
      if (results.size) await saveCache(cache);
    }
  }

  const famNeed = [...need.values()].filter((n) => isFamilyForge(n.forge));
  if (useFamily && famNeed.length) {
    const { results, hosts } = await lookupBranchesViaFamily(famNeed);
    status.hosts = hosts;
    status.checked += results.size;
    for (const [key, prs] of results) cache.entries[key] = { prs, checkedAt: now };
    if (results.size) await saveCache(cache);
  }

  const prs = {};
  for (const l of lookups) {
    const found = new Map();
    let known = false;
    const add = (p) => {
      if (!p) return;
      const k = `${lower(p.repo)}#${p.number ?? p.url}`;
      found.set(k, better(found.get(k), p));
    };
    if (l.pr) {
      const parsed = parsePrUrl(l.pr.url);
      const repo = parsed?.repo || l.repos[0] || null;
      const number = l.pr.number ?? parsed?.number ?? null;
      const ev = repo && number != null ? byNumber.get(`${lower(repo)}#${number}`) : null;
      if (ev) { add(ev); known = true; }
    }
    if (local.has(l.id)) add(local.get(l.id));
    if (l.branch) {
      for (const repo of l.repos) {
        const key = `${lower(repo)}#${l.branch}`;
        const evs = byBranch.get(key);
        const cached = cache.entries[key];
        if (evs) { known = true; evs.forEach(add); }
        else if (cached && Array.isArray(cached.prs)) { known = true; cached.prs.forEach((p) => add({ ...p, via: p.via || 'gh' })); }
      }
    }
    prs[l.id] = found.size ? [...found.values()] : known ? [] : null;
  }
  return { prs, status };
}

export const MAX_LISTED_EVENTS = 5000;

export async function listPrEvents({ sinks = [], repos = [], from = null, to = null } = {}) {
  const now = _now();
  const want = new Set(repos.map(lower));
  const lo = Number.isFinite(from) ? from : -Infinity;
  const hi = Number.isFinite(to) ? to : Infinity;
  const seen = new Set();
  const out = [];
  const actionRepos = new Set();
  for (const sink of sinks) {
    let dir;
    try { dir = sinkDir(sink); } catch { continue; }
    for (const ev of await readPrEventsFromDir(dir)) {
      const repo = lower(ev.repo);
      if (want.size && !want.has(repo)) continue;
      actionRepos.add(repo);
      const key = `${repo}#${ev.number}`;
      if (seen.has(key)) continue;
      const start = Date.parse(ev.createdAt ?? '');
      const end = Date.parse(ev.mergedAt ?? ev.closedAt ?? '') || now;
      if (!Number.isFinite(start) || start >= hi || end < lo) continue;
      seen.add(key);
      out.push(ev);
    }
  }
  out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { prs: out.slice(0, MAX_LISTED_EVENTS), truncated: out.length > MAX_LISTED_EVENTS, actionRepos: [...actionRepos] };
}

export const PR_WORKFLOW_PATH = '.github/workflows/worca-metrics-pr-events.yml';
export const PR_WORKFLOW_TEMPLATE = new URL('./pr-events-workflow.yml', import.meta.url);

export async function prWorkflowText() { return readFile(PR_WORKFLOW_TEMPLATE, 'utf8'); }

export async function installPrWorkflow(projectDir, { force = false } = {}) {
  const text = await prWorkflowText();
  const path = join(projectDir, ...PR_WORKFLOW_PATH.split('/'));
  const current = await readRegularText(path, { follow: true }).catch(() => null);
  if (current === text) return { path, status: 'unchanged' };
  if (current != null && !force) return { path, status: 'differs' };
  await mkdir(join(projectDir, '.github', 'workflows'), { recursive: true });
  await writeFileAtomic(path, text);
  return { path, status: current == null ? 'created' : 'updated' };
}

export const _testing = {
  setRunner(fn) { _run = typeof fn === 'function' ? fn : defaultRun; _ghStatus = null; },
  setNow(fn) { _now = typeof fn === 'function' ? fn : () => Date.now(); },
  reset() { _run = defaultRun; _now = () => Date.now(); _ghStatus = null; },
};
