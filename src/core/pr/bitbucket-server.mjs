import { readBitbucketServerCredentials, bitbucketServerHosts, isBitbucketServerHost } from '../bitbucket-server-credentials.mjs';
import { parseBitbucketServerPrUrl, bitbucketServerPrUrl } from '../../shared/bitbucket-server-remote.mjs';
import { readLimitKey, _testing as limitsTesting } from '../host-rate-limit.mjs';
import { createRestClient, fail, lookupFailure, optional, REST_TIMEOUT_MS, watchFailure } from './rest.mjs';

export const BITBUCKET_SERVER_TIMEOUT_MS = REST_TIMEOUT_MS;
const STATE = { OPEN: 'OPEN', MERGED: 'MERGED', DECLINED: 'CLOSED' };
const enc = encodeURIComponent;
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

export function forkRefusal(baseRepo) {
  return `Bitbucket Server pull requests between repositories (forks) are not supported yet; push to ${baseRepo?.name || 'the base remote'}.`;
}

// Why: A remote's `slug` is host/owner/repo: read first, it would break every REST path.
const coordsOf = (p) => ({ host: p?.host, key: p?.key || p?.owner, slug: p?.repo || p?.slug });
const apiRepo = (c, tail = '') => `https://${c.host}/rest/api/1.0/projects/${enc(c.key)}/repos/${enc(c.slug)}${tail}`;

const MEMO_MAX = 500;
const mergeMemo = new Map();
const remember = (map, key, value) => { if (map.size >= MEMO_MAX) map.clear(); map.set(key, value); return value; };
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

let _fetch = (...a) => globalThis.fetch(...a);
export const _testing = {
  setFetch(fn) { _fetch = fn; mergeMemo.clear(); limitsTesting.suspendUnlessDir(); },
  reset() { _fetch = (...a) => globalThis.fetch(...a); mergeMemo.clear(); limitsTesting.resume(); },
};

function onHostList(url, env) {
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch { throw fail('network', 'Bitbucket Server: invalid API URL'); }
  if (!isBitbucketServerHost(hostname, env)) {
    throw fail('auth', `Bitbucket Server: ${hostname} is not in WORCA_BB_SERVER_HOSTS (every caller is allow-list gated)`);
  }
}

const OK = [200, 201, 204];
const client = createRestClient({
  label: 'Bitbucket Server',
  noCredential: 'no Bitbucket Server token: set WORCA_BB_SERVER_TOKEN where worca runs',
  check: onHostList,
  limitKey: (url) => readLimitKey(new URL(url).hostname),
  headers: ({ auth, body }) => ({
    accept: 'application/json',
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    authorization: `Bearer ${auth}`,
  }),
  send: async (url, init) => ({ res: await _fetch(url, init), at: url }),
  refusal: (status) => (status === 401 || status === 403 ? `Bitbucket Server refused the token (${status})` : null),
  ok: (res) => OK.includes(res.status),
  limitText: 'Bitbucket Server 429: rate limit reached',
  errorText(status, json) {
    const msg = Array.isArray(json?.errors) ? json.errors.map((e) => e.message).filter(Boolean).join('; ') : '';
    return `Bitbucket Server ${status}${msg ? `: ${msg}` : ''}`;
  },
});
const request = (url, { token, ...options }) => client.request(url, { ...options, auth: token });

const toPr = (coords, pr) => ({
  state: STATE[pr?.state] || null,
  url: bitbucketServerPrUrl(coords, pr?.id),
  number: Number.isInteger(pr?.id) ? pr.id : null,
  isDraft: pr?.draft === true,
  mergeable: 'UNKNOWN',
});

const headRef = (head) => `refs/heads/${head}`;

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const ownSource = (p, c) => {
  const r = p?.fromRef?.repository;
  return !r || (same(r.slug, c.slug) && (!r.project || same(r.project.key, c.key)));
};

const personalRepo = (c) => typeof c?.key === 'string' && c.key.startsWith('~');

async function branchPrs(coords, head, state, req) {
  const out = [];
  let start = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = `state=${state}&at=${enc(headRef(head))}&direction=OUTGOING&order=NEWEST&limit=${PAGE_SIZE}&start=${start}`;
    const { json } = await request(apiRepo(coords, `/pull-requests?${q}`), req);
    if (!Array.isArray(json?.values)) throw fail('failed', 'malformed Bitbucket Server pull request listing');
    out.push(...json.values);
    if (json.isLastPage === true) break;
    const next = Number.isSafeInteger(json.nextPageStart) ? json.nextPageStart : start + json.values.length;
    if (next <= start) break;
    start = next;
  }
  return out;
}

async function findOpenFor(head, base, coords, token, env) {
  const list = await branchPrs(coords, head, 'OPEN', { token, env, gate: false });
  const hit = list.find((p) => p?.fromRef?.id === headRef(head) && ownSource(p, coords) && (!base || p?.toRef?.id === headRef(base)));
  return hit ? toPr(coords, hit) : null;
}

export async function available({ env = process.env } = {}) {
  const c = readBitbucketServerCredentials(env);
  return c.mode !== 'none' && bitbucketServerHosts(env).size > 0
    ? { ok: true }
    : { ok: false, reason: 'Bitbucket Server is not configured: set WORCA_BB_SERVER_HOSTS (the server host) and WORCA_BB_SERVER_TOKEN where worca runs' };
}

export async function createPr({ base, head, title, body = '', baseRepo, pushRepo = null, draft = false, env = process.env }) {
  const coords = coordsOf(baseRepo);
  if (!coords.host || !coords.key || !coords.slug || !isBitbucketServerHost(coords.host, env)) {
    return { ok: false, kind: 'failed', error: 'the base remote is not a Bitbucket Server repository' };
  }
  if (personalRepo(coords)) {
    return { ok: false, kind: 'unsupported', error: 'Bitbucket Server personal repositories (~<name>) are not supported for pull requests: use a project repository' };
  }
  if (pushRepo) {
    const pc = coordsOf(pushRepo);
    if (pc.host !== coords.host
      || String(pc.key).toLowerCase() !== String(coords.key).toLowerCase()
      || String(pc.slug).toLowerCase() !== String(coords.slug).toLowerCase()) {
      return { ok: false, kind: 'unsupported', error: forkRefusal(baseRepo) };
    }
  }
  const token = readBitbucketServerCredentials(env).write;
  try {
    const found = await findOpenFor(head, base, coords, token, env);
    if (found) return { ok: true, url: found.url, number: found.number, existed: true };
    const payload = {
      title: title || head, description: body || title || head,
      fromRef: { id: headRef(head), repository: { slug: coords.slug, project: { key: coords.key } } },
      toRef: { id: headRef(base), repository: { slug: coords.slug, project: { key: coords.key } } },
      ...(draft === true ? { draft: true } : {}),
    };
    const { json } = await request(apiRepo(coords, '/pull-requests'), { method: 'POST', body: payload, token, env });
    if (!Number.isInteger(json?.id)) return { ok: false, kind: 'failed', error: 'Bitbucket Server answered without a pull request id' };
    return { ok: true, url: bitbucketServerPrUrl(coords, json.id), number: json.id, existed: false };
  } catch (e) {
    if (e?.status === 400 || e?.status === 409) {
      const dup = await findOpenFor(head, base, coords, token, env).catch(() => null);
      if (dup) return { ok: true, url: dup.url, number: dup.number, existed: true };
    }
    return { ok: false, kind: e?.kind === 'auth' ? 'auth' : 'failed', error: e?.message || String(e) };
  }
}

async function mergeableOf(c, number, headSha, baseSha, token, env) {
  if (!Number.isSafeInteger(number) || number <= 0) return 'UNKNOWN';
  if (!SHA_RE.test(String(headSha || '')) || !SHA_RE.test(String(baseSha || ''))) return 'UNKNOWN';
  const key = `${c.host}/${c.key}/${c.slug}#${number}@${headSha}..${baseSha}`.toLowerCase();
  if (mergeMemo.has(key)) return mergeMemo.get(key);
  try {
    const { json } = await request(apiRepo(c, `/pull-requests/${number}/merge`), { token, env });
    if (json?.conflicted === true || json?.outcome === 'CONFLICTED') return remember(mergeMemo, key, 'CONFLICTING');
    return json?.outcome === 'CLEAN' ? remember(mergeMemo, key, 'MERGEABLE') : 'UNKNOWN';
  } catch (e) {
    if (e?.status === 429) throw e;
    return 'UNKNOWN';
  }
}

export async function viewPr({ prUrl, withMergeable = false, env = process.env, strict = false } = {}) {
  const p = parseBitbucketServerPrUrl(prUrl);
  if (!p) return null;
  try {
    const token = readBitbucketServerCredentials(env).read;
    const { json } = await request(`${apiRepo(p, `/pull-requests/${p.number}`)}`, { token, env });
    const pr = toPr(p, json);
    if (!pr.state || pr.number == null) throw fail('failed', 'malformed Bitbucket Server pull request');
    return withMergeable && pr.state === 'OPEN'
      ? { ...pr, mergeable: await mergeableOf(p, pr.number, json.fromRef?.latestCommit, json.toRef?.latestCommit, token, env) } : pr;
  } catch (e) { return lookupFailure(e, strict); }
}

export async function findPrForBranch({ head, baseRepo, includeClosed = false, withMergeable = false, env = process.env, strict = false } = {}) {
  const coords = coordsOf(baseRepo);
  if (!head || !coords.host || !coords.key || !coords.slug) return null;
  if (personalRepo(coords)) return null;
  try {
    const token = readBitbucketServerCredentials(env).read;
    const want = includeClosed ? ['OPEN', 'MERGED', 'DECLINED'] : ['OPEN', 'MERGED'];
    const list = (await branchPrs(coords, head, 'ALL', { token, env }))
      .filter((p) => p?.fromRef?.id === headRef(head) && ownSource(p, coords) && want.includes(p?.state));
    const pick = (st) => list.find((p) => p?.state === st);
    const hit = pick('OPEN') || pick('MERGED') || (includeClosed && pick('DECLINED')) || null;
    if (!hit) return null;
    const pr = toPr(coords, hit);
    return withMergeable && pr.state === 'OPEN'
      ? { ...pr, mergeable: await mergeableOf(coords, pr.number, hit.fromRef?.latestCommit, hit.toRef?.latestCommit, token, env) } : pr;
  } catch (e) { return lookupFailure(e, strict); }
}

const STATUS_STATE = { SUCCESSFUL: 'SUCCESS', FAILED: 'FAILURE', INPROGRESS: 'PENDING' };
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
async function buildStatusesAt(host, sha, token, env) {
  const all = [];
  let start = 0; const seen = new Set();
  for (let guard = 0; guard < 100 && all.length < 10_000; guard++) {
    if (seen.has(start)) break; seen.add(start);
    const { json } = await request(`https://${host}/rest/build-status/latest/commits/${sha}?start=${start}`, { token, env });
    const values = Array.isArray(json?.values) ? json.values : [];
    all.push(...values);
    if (json?.isLastPage !== false) break;
    const next = Number.isSafeInteger(json?.nextPageStart) && json.nextPageStart >= 0 ? json.nextPageStart : start + values.length;
    if (next === start) break;
    start = next;
  }
  const newest = new Map();
  for (const s of all) {
    const id = s?.key || s?.name;
    if (!id) continue;
    const prev = newest.get(id);
    if (!prev || (s.dateAdded || 0) >= (prev.dateAdded || 0)) newest.set(id, s);
  }
  return [...newest.values()];
}
function statusContexts(statuses, headSha) {
  return (statuses || []).map((s) => ({ __typename: 'StatusContext', type: 'status', context: s.name || s.key || 'build',
    state: STATUS_STATE[s.state] || 'PENDING', description: s.description || null, targetUrl: s.url || null,
    isRequired: false, headSha }));
}
const failedContext = (c) => c.state === 'FAILURE' || c.state === 'ERROR';
const NO_BASE = Object.freeze({ baseFailing: [], basePassing: [], basePending: [], baseSettled: true });
function baseResultsOf(statuses) {
  const sets = { failing: new Set(), passing: new Set(), pending: new Set() };
  for (const s of statuses || []) {
    const st = STATUS_STATE[s.state] || 'PENDING';
    sets[st === 'PENDING' ? 'pending' : st === 'SUCCESS' ? 'passing' : 'failing'].add(s.name || s.key || 'build');
  }
  return { baseFailing: [...sets.failing], basePassing: [...sets.passing], basePending: [...sets.pending], baseSettled: sets.pending.size === 0 };
}
async function behindOf(coords, baseSha, headSha, token, env) {
  const { json } = await request(`${apiRepo(coords, `/compare/commits?from=${enc(baseSha)}&to=${enc(headSha)}&limit=100`)}`, { token, env });
  return Array.isArray(json?.values) ? json.values.length : 0;
}
const ACTIVITY_PAGES = 5;
async function activitiesOf(coords, number, token, env) {
  const out = [];
  let start = 0; const seen = new Set();
  for (let guard = 0; guard < ACTIVITY_PAGES; guard++) {
    if (seen.has(start)) break; seen.add(start);
    const { json } = await request(`${apiRepo(coords, `/pull-requests/${number}/activities?limit=100&start=${start}`)}`, { token, env });
    const values = Array.isArray(json?.values) ? json.values : [];
    out.push(...values);
    if (json?.isLastPage === true) break;
    const next = Number.isSafeInteger(json?.nextPageStart) && json.nextPageStart >= 0 ? json.nextPageStart : start + values.length;
    if (next === start) break;
    start = next;
  }
  return out;
}
const NO_USER = '(unknown user)';
function commentsOf(acts) {
  const best = new Map();
  const deleted = new Set();
  for (const a of acts || []) {
    const c = a?.comment;
    if (!c || !Number.isSafeInteger(c.id) || a?.action !== 'COMMENTED') continue;
    if (a.commentAction === 'DELETED') { deleted.add(c.id); continue; }
    const user = c.author?.name || a.user?.name || (c.author?.user && c.author.user.name) || null;
    const item = { databaseId: c.id, body: c.text || '', author: { login: user || NO_USER },
      authorAssociation: 'MEMBER',
      createdAt: iso(c.createdDate), updatedAt: iso(c.updatedDate), lastEditedAt: iso(c.updatedDate), isMinimized: false };
    const prev = best.get(c.id);
    if (!prev || (item.updatedAt || '') >= (prev.updatedAt || '')) best.set(c.id, item);
  }
  return [...best.values()].filter((c) => !deleted.has(c.databaseId));
}

async function snapshotFacts(coords, number, env, { comments: withComments = true } = {}) {
  const token = readBitbucketServerCredentials(env).read;
  const { json } = await request(`${apiRepo(coords, `/pull-requests/${number}`)}`, { token, env });
  const state = STATE[json?.state];
  const branch = json?.fromRef?.id ? json.fromRef.id.replace(/^refs\/heads\//, '') : null;
  const base = json?.toRef?.id ? json.toRef.id.replace(/^refs\/heads\//, '') : null;
  const headSha = SHA_RE.test(String(json?.fromRef?.latestCommit || '')) ? json.fromRef.latestCommit : null;
  if (!state || !branch || !base || !headSha || !ownSource(json, coords)) return null;
  const baseSha = SHA_RE.test(String(json?.toRef?.latestCommit || '')) ? json.toRef.latestCommit : null;
  const facts = { url: bitbucketServerPrUrl(coords, json.id), state, branch, headSha, base, baseSha,
    author: { login: json?.author?.user?.name || (json?.author && json.author.id) || null },
    draft: json?.draft === true, mergeable: 'UNKNOWN', behindBy: 0,
    baseFailing: [], basePassing: [], basePending: [], baseSettled: true };
  if (state !== 'OPEN') return { facts, contexts: [], comments: [], closed: true };
  const [statuses, mergeable] = await Promise.all([
    buildStatusesAt(coords.host, headSha, token, env),
    mergeableOf(coords, number, headSha, baseSha, token, env),
  ]);
  const contexts = statusContexts(statuses, headSha);
  const sortFailure = contexts.some(failedContext) && baseSha;
  const [acts, baseRes, behind] = await Promise.all([
    withComments ? activitiesOf(coords, number, token, env) : [],
    sortFailure ? optional(buildStatusesAt(coords.host, baseSha, token, env).then((s) => baseResultsOf(s)), NO_BASE) : NO_BASE,
    sortFailure ? optional(behindOf(coords, baseSha, headSha, token, env), 0) : 0,
  ]);
  return { facts: { ...facts, ...baseRes, behindBy: behind, mergeable }, contexts, comments: commentsOf(acts), closed: false };
}

export async function prWatchSnapshot({ prUrl, env = process.env } = {}) {
  const p = parseBitbucketServerPrUrl(prUrl);
  if (!p) return { ok: false, class: 'failed', error: 'invalid Bitbucket Server pull request URL' };
  try {
    const r = await snapshotFacts(p, p.number, env);
    if (!r) return { ok: false, class: 'failed', error: 'malformed Bitbucket Server pull request (or a pull request from a fork)' };
    return { ok: true, pr: { ...r.facts, contexts: r.contexts, threads: [], comments: r.comments, reviews: [] } };
  } catch (e) { return watchFailure(e); }
}
export async function prCheckFacts({ prUrl, env = process.env } = {}) {
  const p = parseBitbucketServerPrUrl(prUrl);
  if (!p) return null;
  try {
    const r = await snapshotFacts(p, p.number, env, { comments: false });
    if (!r || r.closed) return null;
    return { items: r.contexts, mergeable: r.facts.mergeable, mergeState: null, reviewDecision: null,
      draft: r.facts.draft === true, base: r.facts.base, baseFailing: r.facts.baseFailing };
  } catch { return null; }
}
export function failedBuildLog() { return { ok: false, error: 'PR job logs are not supported on Bitbucket Server' }; }
export function replyToThread() { return { ok: false, error: 'PR threads are not supported on Bitbucket Server' }; }
export function prComment() { return { ok: false, error: 'PR comments are not supported on Bitbucket Server' }; }
