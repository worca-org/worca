// src/core/pr/bitbucket-server.mjs
// Pull requests on a SELF-HOSTED Bitbucket Server / Data Center (REST 1.0; fetch, no CLI), the PR half of Ship-it
// and Watch PR for a Bitbucket Server base remote, beside pr/bitbucket.mjs (Cloud) and pr/azure.mjs. git-info.mjs
// dispatches here by forge ('bitbucket-server', hosts from WORCA_BB_SERVER_HOSTS), and every answer keeps that
// module's shapes and export names.
//
// Auth (bitbucket-server-credentials.mjs): the Bearer HTTP access token from WORCA_BB_SERVER_TOKEN (or split
// _READ_TOKEN/_WRITE_TOKEN); the header only ever goes to an allow-listed Bitbucket Server host. Deliberate scope:
// no fork PRs, no PR watch / checks / comments (those methods answer an explicit "not supported" — a Server PR URL
// never reaches the gh path or a missing method). Server exposes no synchronous mergeability, so mergeable is UNKNOWN.
//
// /** @typedef {import('./azure.mjs').PrCreateResult} PrCreateResult */
import { readBitbucketServerCredentials, bitbucketServerHosts, isBitbucketServerHost } from '../bitbucket-server-credentials.mjs';
import { parseBitbucketServerPrUrl, bitbucketServerPrUrl } from '../../shared/bitbucket-server-remote.mjs';
import { limitBlocked, noteLimited, readLimitKey, RateLimitedError, _testing as limitsTesting } from '../host-rate-limit.mjs';

export { parseBitbucketServerPrUrl };

export const BITBUCKET_SERVER_TIMEOUT_MS = 20_000;
const STATE = { OPEN: 'OPEN', MERGED: 'MERGED', DECLINED: 'CLOSED' };   // SUPERSEDED is a Cloud state, not Server's
const enc = encodeURIComponent;
// A branch lookup reads at most this many pages: `at` + `direction=OUTGOING` already narrow the listing to one
// branch's PRs, so the ceiling only bounds a server that ignores the filter.
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

/** The refusal when a branch would be pushed to another repository than a Bitbucket Server base. */
export function forkRefusal(baseRepo) {
  return `Bitbucket Server pull requests between repositories (forks) are not supported yet — push to ${baseRepo?.name || 'the base remote'}.`;
}

/** A base remote (listRemotes: { host, owner, repo, … }) or a parsed PR URL ({ host, key, slug }) → REST coords.
 *  Prefer `repo` over `slug`: a listRemotes entry's `slug` is the QUALIFIED remote-repo-slug ("host/owner/repo",
 *  remoteRepoSlug) and using it corrupts the REST path; `slug` appears alone only on a parsed PR URL. */
const coordsOf = (p) => ({ host: p?.host, key: p?.key || p?.owner, slug: p?.repo || p?.slug });
const apiRepo = (c, tail = '') => `https://${c.host}/rest/api/1.0/projects/${enc(c.key)}/repos/${enc(c.slug)}${tail}`;

function fail(kind, message, extra = {}) { const e = new Error(message); Object.assign(e, { kind }, extra); return e; }

let _fetch = (...a) => globalThis.fetch(...a);
export const _testing = {
  // A scripted fetch sees today's calls: no limit window, unless a test names a dir (host-rate-limit useDir).
  setFetch(fn) { _fetch = fn; limitsTesting.suspendUnlessDir(); },
  reset() { _fetch = (...a) => globalThis.fetch(...a); limitsTesting.resume(); },
};

/**
 * One REST call. Throws Error{kind:'auth'|'network'|'timeout'|'failed'|'rate-limited', status?, body?}. A GET makes no
 * request while the host's limit window is open (`gate: false` for a read inside a write: writes are never held); a
 * 429 records the window (Retry-After honoured) and throws RateLimitedError. The window is keyed by readLimitKey, the
 * key the PR status store checks before a lookup.
 */
async function request(url, { method = 'GET', body, token, ok = [200, 201, 204], env = process.env, gate = true } = {}) {
  if (!token) throw fail('auth', 'no Bitbucket Server token: set WORCA_BB_SERVER_TOKEN where worca runs');
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch { throw fail('network', 'Bitbucket Server: invalid API URL'); }
  if (!isBitbucketServerHost(hostname, env)) {
    throw fail('auth', `Bitbucket Server: ${hostname} is not in WORCA_BB_SERVER_HOSTS (every caller is allow-list gated)`);
  }
  const limitKey = readLimitKey(hostname);
  if (gate && method === 'GET') {
    const blocked = limitBlocked(limitKey);
    if (blocked) throw new RateLimitedError({ ...limitKey, retryAt: blocked.until });
  }
  let res;
  try {
    res = await _fetch(url, {
      method,
      signal: AbortSignal.timeout(BITBUCKET_SERVER_TIMEOUT_MS),
      headers: {
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        authorization: `Bearer ${token}`,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    throw fail(e?.name === 'TimeoutError' ? 'timeout' : 'network', `Bitbucket Server unreachable: ${e?.message || e}`);
  }
  if (res.status === 401 || res.status === 403) throw fail('auth', `Bitbucket Server refused the token (${res.status})`, { status: res.status });
  if (res.status === 429) {
    const { until } = noteLimited(limitKey, { retryAfter: res.headers?.get?.('retry-after') });
    throw new RateLimitedError({ ...limitKey, retryAt: until, message: 'Bitbucket Server 429: rate limit reached' });
  }
  let json = null;
  if (res.status !== 204) { try { json = await res.json(); } catch { json = null; } }
  if (!ok.includes(res.status)) {
    const msg = Array.isArray(json?.errors) ? json.errors.map((e) => e.message).filter(Boolean).join('; ') : '';
    throw fail('failed', `Bitbucket Server ${res.status}${msg ? `: ${msg}` : ''}`, { status: res.status, body: json });
  }
  return { status: res.status, json };
}

const toPr = (coords, pr) => ({
  state: STATE[pr?.state] || null,
  url: bitbucketServerPrUrl(coords, pr?.id),
  number: Number.isInteger(pr?.id) ? pr.id : null,
  isDraft: pr?.draft === true,
  mergeable: 'UNKNOWN',   // Server exposes no synchronous mergeability on the bare PR object
});

const headRef = (head) => `refs/heads/${head}`;

/** True when the PR's source repository is `c`'s own (a PR row may carry a source ref in another repository — a
 *  fork's PR; forks are refused, so such a row is never ours). Key and slug compare case-insensitively, like the
 *  pushRepo check in createPr. */
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const ownSource = (p, c) => {
  const r = p?.fromRef?.repository;
  return !r || (same(r.slug, c.slug) && (!r.project || same(r.project.key, c.key)));
};

/** A personal repository is named by its owner (~jdoe): SEG in bitbucket-server-remote.mjs and planClone do not take
 *  a leading `~`, so worca could not read the stored PR URL back. Refuse it up front with a clear message. */
const personalRepo = (c) => typeof c?.key === 'string' && c.key.startsWith('~');

/** The PRs whose source is `head` in this repository, newest first. `at` + `direction=OUTGOING` filter server-side
 *  (OUTGOING: the branch is the source, in this repository), so a lookup reads one branch's PRs, not the repository's
 *  history; callers still match fromRef and ownSource client-side. `state` is ONE value (OPEN | DECLINED | MERGED |
 *  ALL — repeated `state=` parameters are not a union). The server may apply a smaller limit than asked, so pages
 *  follow its `nextPageStart` until `isLastPage`, at most MAX_PAGES. Throws request() errors; a listing without
 *  `values` throws 'failed' (a strict lookup must not read it as "no PR"). `req` is request()'s { token, env, gate }. */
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

/** An existing OPEN PR for the same source+destination branch pair, else null. Part of a create (a write): never held. */
async function findOpenFor(head, base, coords, token, env) {
  const list = await branchPrs(coords, head, 'OPEN', { token, env, gate: false });
  const hit = list.find((p) => p?.fromRef?.id === headRef(head) && ownSource(p, coords) && (!base || p?.toRef?.id === headRef(base)));
  return hit ? toPr(coords, hit) : null;
}

/** { ok:true } when a bitbucket-server host is allow-listed with a token, else a reason. */
export async function available({ env = process.env } = {}) {
  const c = readBitbucketServerCredentials(env);
  return c.mode !== 'none' && bitbucketServerHosts(env).size > 0
    ? { ok: true }
    : { ok: false, reason: 'Bitbucket Server is not configured: set WORCA_BB_SERVER_HOSTS (the server host) and WORCA_BB_SERVER_TOKEN where worca runs' };
}

/** @returns {Promise<PrCreateResult>} */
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
    // An open PR for this branch pair is reused as-is (Server answers a duplicate create with an error).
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

/** A failed lookup: null (a failure reads as "no PR"), or with `strict` the classified error. A 404 is always null.
 *  Same contract as pr/bitbucket.mjs and pr/azure.mjs: lookupPrForBranch asks with `strict` so the PR status store
 *  never records a failed read as "no PR". */
function lookupFailure(e, strict) {
  if (!strict || e?.status === 404) return null;
  throw e?.kind ? e : fail('failed', e?.message || String(e));
}

/** { state: OPEN|MERGED|CLOSED, url, number, isDraft, mergeable } | null — never throws, unless `strict` (then only a
 *  404 is null and every other failure throws its request() error). `withMergeable` is accepted but Server exposes no
 *  synchronous mergeability, so mergeable stays UNKNOWN. */
export async function viewPr({ prUrl, withMergeable = false, env = process.env, strict = false } = {}) {
  const p = parseBitbucketServerPrUrl(prUrl);
  if (!p) return null;
  try {
    const token = readBitbucketServerCredentials(env).read;
    const { json } = await request(`${apiRepo(p, `/pull-requests/${p.number}`)}`, { token, env });
    const pr = toPr(p, json);
    if (!pr.state || pr.number == null) throw fail('failed', 'malformed Bitbucket Server pull request');
    return pr;
  } catch (e) { return lookupFailure(e, strict); }
}

/** { state: OPEN|MERGED, url, number, isDraft, mergeable } | null — OPEN first, then MERGED, `includeClosed` adds
 *  DECLINED (CLOSED). Server's `state` query takes ONE value, so this asks `state=ALL` for the branch and matches
 *  client-side (Superseded does not exist on Server). Never throws, unless `strict` (see viewPr). */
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
    return hit ? toPr(coords, hit) : null;
  } catch (e) { return lookupFailure(e, strict); }
}

/** D24: mark a draft PR ready. PUT re-sends title/description/refs/version so the update cannot clear them. */
export async function markReady({ prUrl, env = process.env } = {}) {
  const p = parseBitbucketServerPrUrl(prUrl);
  if (!p) return { ok: false, error: 'invalid Bitbucket Server pull request URL' };
  const token = readBitbucketServerCredentials(env).write;
  try {
    const { json } = await request(`${apiRepo(p, `/pull-requests/${p.number}`)}`, { token, env, gate: false });   // part of a write: never held
    if (json?.draft !== true) return { ok: true };
    const body = {
      title: json.title, description: json.description || '', version: json.version || 0,
      fromRef: json.fromRef, toRef: json.toRef,
      reviewers: Array.isArray(json.reviewers) ? json.reviewers.map((r) => r.user?.name).filter(Boolean).map((name) => ({ user: { name } })) : [],
      draft: false,
    };
    await request(`${apiRepo(p, `/pull-requests/${p.number}`)}`, { method: 'PUT', body, token, env });
    return { ok: true };
  } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
}

/** D24: decline a PR. REST 1.0 takes the version both as a query parameter (default −1, so a body-only decline can be
 *  refused as out of date) and in the body; a `comment` is POSTed as a PR comment first, like the Cloud decline. */
export async function closePr({ prUrl, comment = '', env = process.env } = {}) {
  const p = parseBitbucketServerPrUrl(prUrl);
  if (!p) return { ok: false, error: 'invalid Bitbucket Server pull request URL' };
  const token = readBitbucketServerCredentials(env).write;
  try {
    const { json } = await request(`${apiRepo(p, `/pull-requests/${p.number}`)}`, { token, env, gate: false });   // part of a write: never held
    const version = json?.version || 0;
    if (comment) {
      const c = await request(`${apiRepo(p, `/pull-requests/${p.number}/comments`)}`,
        { method: 'POST', body: { text: comment }, token, env }).catch(() => null);
      if (!c) return { ok: false, error: 'Bitbucket Server refused to post the close comment; the pull request was not closed' };
    }
    await request(`${apiRepo(p, `/pull-requests/${p.number}/decline?version=${version}`)}`,
      { method: 'POST', body: { version }, token, env });
    return { ok: true };
  } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
}

// PR watch / checks / comments are not implemented on Bitbucket Server (deliberate scope). Explicit unsupported
// answers keep the Runs page, the PR card and Watch out of the gh path and out of "missing method" crashes; each is
// the same shape the provider's real answer would carry (see pr/bitbucket.mjs).
/** The PR card's raw facts. null = checks unavailable (prChecks in git-info turns null into an unavailable card). */
export function prCheckFacts() { return null; }
/** @returns {Promise<{ok:false, class:'failed', error}>} — the Watch tab shows the reason. */
export function prWatchSnapshot() { return { ok: false, class: 'failed', error: 'PR Watch is not supported on Bitbucket Server' }; }
/** @returns {Promise<{ok:false, error}>} */
export function failedBuildLog() { return { ok: false, error: 'PR checks are not supported on Bitbucket Server' }; }
/** @returns {Promise<{ok:false, error}>} */
export function requeueEvaluation() { return { ok: false, error: 'PR checks are not supported on Bitbucket Server' }; }
/** @returns {Promise<{ok:false, error}>} */
export function replyToThread() { return { ok: false, error: 'PR threads are not supported on Bitbucket Server' }; }
/** @returns {Promise<{ok:false, error}>} */
export function prComment() { return { ok: false, error: 'PR comments are not supported on Bitbucket Server' }; }
