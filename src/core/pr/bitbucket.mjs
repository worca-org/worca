import { bitbucketAuthHeader, readBitbucketCredentials } from '../bitbucket-credentials.mjs';
import { bitbucketPrUrl, parseBitbucketPrUrl } from '../../shared/bitbucket-remote.mjs';
import { sameRepo } from '../forge.mjs';
import { isRateLimitText, _testing as limitsTesting } from '../host-rate-limit.mjs';
import { redactLastLines } from '../ask/redact.mjs';
import { createRestClient, fail, lookupFailure, optional, REST_TIMEOUT_MS, watchFailure } from './rest.mjs';

export const API_ORIGIN = 'https://api.bitbucket.org';
export const BITBUCKET_TIMEOUT_MS = REST_TIMEOUT_MS;
const STATE = { OPEN: 'OPEN', MERGED: 'MERGED', DECLINED: 'CLOSED', SUPERSEDED: 'CLOSED' };
const ALL_STATES = 'state=OPEN&state=MERGED&state=DECLINED&state=SUPERSEDED';
const MAX_REDIRECTS = 3;
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const enc = encodeURIComponent;
const mergeMemo = new Map();
const privacy = new Map();
const MEMO_MAX = 500;
const PRIVACY_TTL_MS = 10 * 60_000;
const remember = (map, key, value) => { if (map.size >= MEMO_MAX) map.clear(); map.set(key, value); return value; };

let _fetch = (...a) => globalThis.fetch(...a);
export const _testing = {
  setFetch(fn) {
    _fetch = typeof fn === 'function' ? fn : (...a) => globalThis.fetch(...a); mergeMemo.clear(); privacy.clear();
    if (typeof fn === 'function') limitsTesting.suspendUnlessDir();
  },
  reset() { _fetch = (...a) => globalThis.fetch(...a); mergeMemo.clear(); privacy.clear(); limitsTesting.resume(); },
};

const repoApi = (r) => `${API_ORIGIN}/2.0/repositories/${enc(r.owner)}/${enc(r.repo)}`;
const prApi = (p) => `${repoApi(p)}/pullrequests/${p.number}`;
const lit = (s) => `"${String(s).replace(/[\\"]/g, (c) => `\\${c}`)}"`;
const fullName = (r) => `${r.owner}/${r.repo}`.toLowerCase();
const ownSource = (pr, r) => String(pr?.source?.repository?.full_name || '').toLowerCase() === fullName(r);

const saidBy = (json) => (typeof json?.error?.message === 'string' ? json.error.message : '');

async function send(url, init, { foreignRedirect = false }) {
  let at = String(url);
  for (let hop = 0; ; hop++) {
    const own = new URL(at).origin === API_ORIGIN;
    const res = await _fetch(at, { ...init, redirect: 'manual', headers: own ? init.headers : { accept: init.headers.accept } });
    const loc = res.status >= 300 && res.status < 400 && init.method === 'GET' ? res.headers?.get?.('location') : null;
    if (!loc) return { res, at };
    if (hop >= MAX_REDIRECTS) throw fail('failed', 'Bitbucket redirected too many times');
    const next = new URL(loc, at);
    if (next.protocol !== 'https:') throw fail('failed', 'Bitbucket redirected off https');
    if (next.origin !== API_ORIGIN && !foreignRedirect) throw fail('failed', `Bitbucket redirected to ${next.host}`);
    try { await res.body?.cancel?.(); } catch {}
    at = next.href;
  }
}

const client = createRestClient({
  label: 'Bitbucket',
  noCredential: 'no Bitbucket credential: set WORCA_BB_TOKEN where worca runs',
  check: (url) => { if (!String(url).startsWith(`${API_ORIGIN}/`)) throw fail('failed', 'not a Bitbucket API URL'); },
  headers: ({ auth, text, body }) => ({ accept: text ? '*/*' : 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...auth }),
  send,
  refusal: (status) => (status === 401 ? 'Bitbucket refused the token (expired, revoked, or missing a scope)' : null),
  isLimit: (status, json) => status === 429 || (status === 403 && isRateLimitText(saidBy(json))),
  resetHeader: 'x-ratelimit-reset',
  errorText: (status, json) => `Bitbucket ${status}${saidBy(json) ? `: ${saidBy(json)}` : ''}`,
});

export async function bbFetch(role, url, { env = process.env, auth = bitbucketAuthHeader(role, env), ...options } = {}) {
  return client.request(url, { ...options, auth });
}

async function listAll(role, url, { env, maxPages = 10 } = {}) {
  const values = [];
  let next = url;
  for (let page = 0; next && page < maxPages; page++) {
    const { json } = await bbFetch(role, next, { env });
    values.push(...(Array.isArray(json?.values) ? json.values : []));
    next = typeof json?.next === 'string' ? json.next : null;
  }
  return { values, complete: !next };
}

const toPr = (coords, pr) => ({
  state: STATE[pr?.state] || null,
  url: bitbucketPrUrl(coords, pr?.id),
  number: Number.isInteger(pr?.id) ? pr.id : null,
  isDraft: pr?.draft === true,
  mergeable: 'UNKNOWN',
});

async function mergeableOf(p, number, src, dst, env) {
  if (!Number.isSafeInteger(number) || number <= 0) return 'UNKNOWN';
  if (!SHA_RE.test(String(src || '')) || !SHA_RE.test(String(dst || ''))) return 'UNKNOWN';
  const key = `${fullName(p)}#${src}..${dst}`.toLowerCase();
  if (mergeMemo.has(key)) return mergeMemo.get(key);
  try {
    const { values, complete } = await listAll('read', `${repoApi(p)}/pullrequests/${number}/conflicts?pagelen=100`, { env, maxPages: 10 });
    if (values.length) return remember(mergeMemo, key, 'CONFLICTING');
    return complete ? remember(mergeMemo, key, 'MERGEABLE') : 'UNKNOWN';
  } catch (e) {
    if (e?.status === 429) throw e;
    return 'UNKNOWN';
  }
}
const commitOf = (side) => side?.commit?.hash;

export function forkRefusal(baseRepo) {
  return `Bitbucket pull requests between repositories (forks) are not supported yet; push to ${baseRepo?.name || 'the base remote'}.`;
}

export async function available({ env = process.env } = {}) {
  return readBitbucketCredentials(env).mode !== 'none'
    ? { ok: true }
    : { ok: false, reason: 'Bitbucket is not configured: set WORCA_BB_TOKEN (an access token, or an Atlassian API token with WORCA_BB_EMAIL) with Repositories and Pull requests: Read & Write, and Pipelines: Read, where worca runs' };
}

async function openPr(baseRepo, head, base, env) {
  const filter = `source.branch.name=${lit(head)} AND destination.branch.name=${lit(base)}`;
  const { json } = await bbFetch('read', `${repoApi(baseRepo)}/pullrequests?state=OPEN&pagelen=50&q=${enc(filter)}`, { env, gate: false });
  const pr = (Array.isArray(json?.values) ? json.values : []).find((x) => ownSource(x, baseRepo));
  return pr ? toPr(baseRepo, pr) : null;
}

export async function createPr({ base, head, title, body = '', baseRepo, pushRepo = null, draft = false, env = process.env }) {
  if (baseRepo?.host !== 'bitbucket.org' || !baseRepo.owner || !baseRepo.repo) {
    return { ok: false, kind: 'failed', error: 'the base remote is not a Bitbucket repository' };
  }
  if (pushRepo && !sameRepo(pushRepo, baseRepo)) return { ok: false, kind: 'unsupported', error: forkRefusal(baseRepo) };
  try {
    const found = await openPr(baseRepo, head, base, env);
    if (found) return { ok: true, url: found.url, number: found.number, existed: true };
    const payload = {
      title: title || head, description: body || title || head,
      source: { branch: { name: head } }, destination: { branch: { name: base } },
      ...(draft === true ? { draft: true } : {}),
    };
    const { json } = await bbFetch('write', `${repoApi(baseRepo)}/pullrequests`, { method: 'POST', body: payload, env });
    if (!Number.isInteger(json?.id)) return { ok: false, kind: 'failed', error: 'Bitbucket answered without a pull request id' };
    return { ok: true, url: bitbucketPrUrl(baseRepo, json.id), number: json.id, existed: false };
  } catch (e) {
    if (e.status === 400 || e.status === 409) {
      const found = await openPr(baseRepo, head, base, env).catch(() => null);
      if (found) return { ok: true, url: found.url, number: found.number, existed: true };
    }
    return { ok: false, kind: e.kind === 'auth' ? 'auth' : 'failed', error: e.message };
  }
}

export async function viewPr({ prUrl, withMergeable = false, env = process.env, strict = false }) {
  const p = parseBitbucketPrUrl(prUrl);
  if (!p) return null;
  try {
    const { json } = await bbFetch('read', prApi(p), { env });
    const pr = toPr(p, json);
    if (!pr.state || pr.number == null) throw fail('failed', 'malformed Bitbucket pull request');
    return withMergeable && pr.state === 'OPEN'
      ? { ...pr, mergeable: await mergeableOf(p, pr.number, commitOf(json.source), commitOf(json.destination), env) } : pr;
  } catch (e) { return lookupFailure(e, strict); }
}

export async function findPrForBranch({ head, baseRepo, includeClosed = false, withMergeable = false, env = process.env, strict = false }) {
  if (!head || !baseRepo?.owner || !baseRepo?.repo) return null;
  try {
    const url = `${repoApi(baseRepo)}/pullrequests?${ALL_STATES}&sort=-created_on&pagelen=30&q=${enc(`source.branch.name=${lit(head)}`)}`;
    const { json } = await bbFetch('read', url, { env });
    if (!Array.isArray(json?.values)) throw fail('failed', 'malformed Bitbucket pull request listing');
    const raw = json.values.filter((x) => ownSource(x, baseRepo));
    const pick = (state) => raw.find((x) => toPr(baseRepo, x).state === state);
    const hit = pick('OPEN') || pick('MERGED') || (includeClosed && pick('CLOSED')) || null;
    if (!hit) return null;
    const pr = toPr(baseRepo, hit);
    return withMergeable && pr.state === 'OPEN'
      ? { ...pr, mergeable: await mergeableOf(baseRepo, pr.number, commitOf(hit.source), commitOf(hit.destination), env) } : pr;
  } catch (e) { return lookupFailure(e, strict); }
}

export async function listPullRequestsForBranches(coords, branches, { maxPages = 5, env = process.env } = {}) {
  const list = [...new Set(branches)].filter((b) => typeof b === 'string' && b);
  const prs = [];
  let complete = true;
  for (let i = 0; i < list.length; i += 10) {
    const filter = list.slice(i, i + 10).map((b) => `source.branch.name=${lit(b)}`).join(' OR ');
    const r = await listAll('read', `${repoApi(coords)}/pullrequests?${ALL_STATES}&pagelen=50&q=${enc(filter)}`, { env, maxPages });
    prs.push(...r.values.filter((x) => ownSource(x, coords)));
    complete &&= r.complete;
  }
  return { prs, complete };
}

const iso = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

export async function mergedAt(coords, pr, { env = process.env } = {}) {
  if (iso(pr?.closed_on)) return pr.closed_on;
  const sha = pr?.merge_commit?.hash;
  if (typeof sha === 'string' && /^[0-9a-f]{7,64}$/i.test(sha)) {
    try {
      const { json } = await bbFetch('read', `${repoApi(coords)}/commit/${enc(sha)}`, { env });
      if (iso(json?.date)) return json.date;
    } catch {}
  }
  return iso(pr?.updated_on);
}

export const HTML_WATCH_MARKER = '<!-- worca:pr-watch -->';
export const BB_WATCH_MARKER = '[//]: # (worca:pr-watch)';
export const toBitbucketMarkdown = (body) => String(body || '')
  .replace(HTML_WATCH_MARKER, BB_WATCH_MARKER)
  .replace(/([^\n])\n(- )/, '$1\n\n$2');
const fromBitbucketMarkdown = (raw) => String(raw || '').replace(BB_WATCH_MARKER, HTML_WATCH_MARKER);

export async function prComment({ prUrl, body, env = process.env } = {}) {
  const p = parseBitbucketPrUrl(prUrl);
  if (!p) return { ok: false, class: 'failed', error: 'invalid Bitbucket pull request URL' };
  try {
    await bbFetch('write', `${prApi(p)}/comments`, { method: 'POST', env, body: { content: { raw: toBitbucketMarkdown(body) } } });
    return { ok: true };
  } catch (e) { return watchFailure(e); }
}

const STATUS_STATE = { SUCCESSFUL: 'SUCCESS', FAILED: 'FAILURE', INPROGRESS: 'PENDING', STOPPED: 'ERROR' };
const PIPELINE_URL_RE = /^https:\/\/bitbucket\.org\/([^/?#]+)\/([^/?#]+)\/(?:addon\/pipelines\/home#!\/|pipelines\/)results\/(\d+)(?:[/?#]|$)/i;
export const PIPELINES_CHECK = 'Bitbucket Pipelines';
const PIPELINE_NAME_RE = /^Pipeline #\d+\b/;
const LOG_LINES = 200;
function pipelineNo(p, s) {
  const m = PIPELINE_URL_RE.exec(String(s?.url || ''));
  return m && `${m[1]}/${m[2]}`.toLowerCase() === fullName(p) ? Number(m[3]) : null;
}
const statusName = (p, s) => (pipelineNo(p, s) != null || PIPELINE_NAME_RE.test(String(s?.name || ''))
  ? PIPELINES_CHECK : String(s?.name || s?.key || ''));
function latestByName(p, statuses) {
  const rank = (s) => [pipelineNo(p, s) ?? -1, Date.parse(s?.updated_on || '') || 0];
  const newer = (a, b) => { const [x, y] = [rank(a), rank(b)]; return x[0] !== y[0] ? x[0] > y[0] : x[1] > y[1]; };
  const out = new Map();
  for (const s of statuses) { const n = statusName(p, s); if (!out.has(n) || newer(s, out.get(n))) out.set(n, s); }
  return [...out.values()];
}

async function branchTip(p, branch, env) {
  const { json } = await bbFetch('read', `${repoApi(p)}/refs/branches?q=${enc(`name=${lit(branch)}`)}`, { env });
  const hit = (Array.isArray(json?.values) ? json.values : []).find((b) => b?.name === branch);
  return typeof hit?.target?.hash === 'string' ? hit.target.hash : null;
}

async function statusesAt(p, sha, env) {
  const { values } = await listAll('read', `${repoApi(p)}/commit/${enc(sha)}/statuses?pagelen=100`, { env, maxPages: 3 });
  return latestByName(p, values.filter((s) => s && typeof s.key === 'string'));
}

function contextsOf(p, statuses, headSha) {
  return statuses.map((s) => {
    const state = STATUS_STATE[s.state] || 'PENDING';
    const n = pipelineNo(p, s);
    if (n != null) {
      return { type: 'check', databaseId: n, name: statusName(p, s), isRequired: false,
        status: state === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED',
        conclusion: state === 'PENDING' ? null : state === 'SUCCESS' ? 'SUCCESS' : 'FAILURE', detailsUrl: s.url };
    }
    return { type: 'status', context: statusName(p, s), state, targetUrl: s.url || null, isRequired: false, headSha };
  });
}
const failedContext = (c) => (c.type === 'check' ? c.conclusion === 'FAILURE' : c.state === 'FAILURE' || c.state === 'ERROR');
const NO_BASE = Object.freeze({ failing: [], passing: [], pending: [], settled: true });

async function baseResults(p, baseSha, env) {
  const sets = { failing: new Set(), passing: new Set(), pending: new Set() };
  if (baseSha) {
    for (const s of await optional(statusesAt(p, baseSha, env), [])) {
      const st = STATUS_STATE[s.state] || 'PENDING';
      sets[st === 'PENDING' ? 'pending' : st === 'SUCCESS' ? 'passing' : 'failing'].add(statusName(p, s));
    }
  }
  return { failing: [...sets.failing], passing: [...sets.passing], pending: [...sets.pending], settled: sets.pending.size === 0 };
}

async function behindBy(p, baseSha, headSha, env) {
  const { json } = await bbFetch('read', `${repoApi(p)}/commits?include=${enc(baseSha)}&exclude=${enc(headSha)}&pagelen=100`, { env });
  return Array.isArray(json?.values) ? json.values.length : 0;
}

async function repoIsPrivate(p, env) {
  const hit = privacy.get(fullName(p));
  if (hit && Date.now() - hit.at < PRIVACY_TTL_MS) return hit.priv;
  const { json } = await bbFetch('read', `${repoApi(p)}?fields=is_private`, { env });
  return remember(privacy, fullName(p), { priv: json?.is_private === true, at: Date.now() }).priv;
}

const NO_USER = '(unknown user)';

function threadsOf(comments, trustOf) {
  const live = comments.filter((c) => c && Number.isSafeInteger(c.id) && c.pending !== true).sort((a, b) => a.id - b.id);
  const byId = new Map(live.map((c) => [c.id, c]));
  const rootOf = (c) => {
    let x = c;
    for (let i = 0; i < 100 && Number.isSafeInteger(x?.parent?.id) && byId.has(x.parent.id); i++) x = byId.get(x.parent.id);
    return x;
  };
  const threads = new Map();
  for (const c of live) {
    const root = rootOf(c);
    if (!threads.has(root.id)) threads.set(root.id, { nodeId: root.id, isResolved: root.resolution != null, comments: [] });
    if (c.deleted === true) continue;
    threads.get(root.id).comments.push({ databaseId: c.id, body: fromBitbucketMarkdown(c.content?.raw),
      author: { login: c.user?.uuid || NO_USER }, authorAssociation: trustOf(c.user) });
  }
  return [...threads.values()];
}

async function readPr(p, env, { threads: withThreads = true } = {}) {
  const { json: pr } = await bbFetch('read', prApi(p), { env });
  const state = STATE[pr?.state]; const branch = pr?.source?.branch?.name; const base = pr?.destination?.branch?.name;
  if (!state || typeof branch !== 'string' || typeof base !== 'string' || !ownSource(pr, p)) return null;
  const facts = { url: bitbucketPrUrl(p, p.number), state, branch, base, author: { login: pr.author?.uuid || null } };
  if (state !== 'OPEN') return { pr, facts: { ...facts, headSha: pr.source?.commit?.hash || null }, closed: true };
  const [headSha, baseSha] = await Promise.all([branchTip(p, branch, env), optional(branchTip(p, base, env), null)]);
  if (!headSha) return null;
  const [statuses, comments, priv, mergeable] = await Promise.all([
    statusesAt(p, headSha, env),
    withThreads ? listAll('read', `${prApi(p)}/comments?pagelen=100`, { env }).then((r) => r.values) : [],
    withThreads ? optional(repoIsPrivate(p, env), false) : false,
    mergeableOf(p, p.number, headSha, baseSha, env),
  ]);
  const contexts = contextsOf(p, statuses, headSha);
  const [baseRes, behind] = contexts.some(failedContext)
    ? await Promise.all([baseResults(p, baseSha, env), baseSha ? optional(behindBy(p, baseSha, headSha, env), 0) : 0])
    : [NO_BASE, 0];
  return { pr, facts: { ...facts, headSha, baseSha }, comments, priv, mergeable, baseRes, behind, contexts };
}

export async function prWatchSnapshot({ prUrl, env = process.env } = {}) {
  const p = parseBitbucketPrUrl(prUrl);
  if (!p) return { ok: false, class: 'failed', error: 'invalid Bitbucket pull request URL' };
  try {
    const r = await readPr(p, env);
    if (!r) return { ok: false, class: 'failed', error: 'malformed Bitbucket pull request (or a pull request from a fork)' };
    if (r.closed) return { ok: true, pr: { ...r.facts, contexts: [], threads: [], reviews: [] } };
    const reviewers = new Set((Array.isArray(r.pr.reviewers) ? r.pr.reviewers : []).map((x) => x?.uuid).filter(Boolean));
    const trustOf = (user) => (user?.type !== 'app_user'
      && (r.priv || (user?.uuid && (user.uuid === r.facts.author.login || reviewers.has(user.uuid)))) ? 'MEMBER' : 'NONE');
    const reviews = (Array.isArray(r.pr.participants) ? r.pr.participants : [])
      .filter((x) => x?.state === 'changes_requested' && x.user?.uuid)
      .map((x) => ({ databaseId: `${x.user.uuid}:changes_requested`, state: 'CHANGES_REQUESTED',
        body: `${x.user.display_name || x.user.nickname || 'A reviewer'} requested changes.`,
        author: { login: x.user.uuid }, authorAssociation: trustOf(x.user) }));
    return { ok: true, pr: { ...r.facts, mergeable: r.mergeable, behindBy: r.behind,
      baseFailing: r.baseRes.failing, basePassing: r.baseRes.passing, basePending: r.baseRes.pending, baseSettled: r.baseRes.settled,
      contexts: r.contexts, threads: threadsOf(r.comments, trustOf), reviews } };
  } catch (e) { return watchFailure(e); }
}

export async function prCheckFacts({ prUrl, env = process.env } = {}) {
  const p = parseBitbucketPrUrl(prUrl);
  if (!p) return null;
  try {
    const r = await readPr(p, env, { threads: false });
    if (!r || r.closed) return null;
    const items = r.contexts.map((c) => (c.type === 'check'
      ? { __typename: 'CheckRun', name: c.name, status: c.status, conclusion: c.conclusion }
      : { __typename: 'StatusContext', context: c.context, state: c.state }));
    const changes = (Array.isArray(r.pr.participants) ? r.pr.participants : []).some((x) => x?.state === 'changes_requested');
    return { items, mergeable: r.mergeable, mergeState: null, reviewDecision: changes ? 'CHANGES_REQUESTED' : null,
      draft: r.pr.draft === true, base: r.facts.base, baseFailing: r.baseRes.failing };
  } catch { return null; }
}

async function pipelineByNumber(p, n, env) {
  try {
    const { json } = await bbFetch('read', `${repoApi(p)}/pipelines/${n}`, { env });
    if (json?.build_number === n && typeof json.uuid === 'string') return json;
  } catch (e) { if (e?.status !== 404 && e?.status !== 400) throw e; }
  const { values } = await listAll('read', `${repoApi(p)}/pipelines/?sort=-created_on&pagelen=100`, { env, maxPages: 3 });
  return values.find((x) => x?.build_number === n && typeof x.uuid === 'string') || null;
}

export async function failedBuildLog({ prUrl, databaseId, env = process.env } = {}) {
  const p = parseBitbucketPrUrl(prUrl);
  if (!p || !Number.isSafeInteger(databaseId) || databaseId <= 0) return { ok: false, class: 'failed', error: 'invalid build log request' };
  try {
    const pipe = await pipelineByNumber(p, databaseId, env);
    if (!pipe) return { ok: false, class: 'failed', error: `Bitbucket pipeline #${databaseId} not found` };
    const steps = (await listAll('read', `${repoApi(p)}/pipelines/${enc(pipe.uuid)}/steps/?pagelen=100`, { env, maxPages: 2 })).values;
    const parts = [];
    for (const s of steps.filter((x) => ['FAILED', 'ERROR'].includes(x?.state?.result?.name) && typeof x.uuid === 'string')) {
      const { text } = await bbFetch('read', `${repoApi(p)}/pipelines/${enc(pipe.uuid)}/steps/${enc(s.uuid)}/log`, { env, text: true, foreignRedirect: true });
      // Why: A plain slice can cut off a private key's BEGIN line; the caller's redaction then misses the key.
      parts.push([`## ${s.name || 'Step'}`, redactLastLines(text.split(/\r?\n/), LOG_LINES).join('\n')].filter(Boolean).join('\n'));
    }
    return { ok: true, text: parts.join('\n\n') };
  } catch (e) { return watchFailure(e); }
}

export async function replyToThread({ prUrl, threadId, body, env = process.env } = {}) {
  const p = parseBitbucketPrUrl(prUrl);
  const id = Number(threadId);
  if (!p || !Number.isSafeInteger(id) || id <= 0) return { ok: false, class: 'failed', error: 'invalid thread reply request' };
  try {
    await bbFetch('write', `${prApi(p)}/comments`, { method: 'POST', env, body: { content: { raw: toBitbucketMarkdown(body) }, parent: { id } } });
    return { ok: true };
  } catch (e) { return watchFailure(e); }
}
