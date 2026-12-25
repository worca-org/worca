// src/core/pr/gitlab.mjs
// GitLab merge requests over REST v4 (fetch; no CLI). The MR half of Ship-it and Watch PR for a GitLab base remote
// (gitlab.com or a self-managed host in WORCA_GITLAB_HOSTS) — git-info.mjs dispatches here by forge, beside
// pr/bitbucket.mjs, pr/bitbucket-server.mjs and pr/azure.mjs, and every answer keeps those modules' shapes and export
// names. Auth from gitlab-credentials.mjs; the header only ever goes to an allow-listed host's API base.
//
/** @typedef {import('./azure.mjs').PrCreateResult} PrCreateResult */
import { gitlabAuthHeader, isGitlabHostAllowed, readGitlabCredentials, gitlabApiBase, gitlabWebBase } from '../gitlab-credentials.mjs';
import { isBitbucketServerHost } from '../bitbucket-server-credentials.mjs';
import { parseGitlabMrUrl, gitlabMrUrl } from '../../shared/gitlab-remote.mjs';
import { sameRepo } from '../forge.mjs';
import { limitBlocked, noteLimited, isRateLimitText, RateLimitedError, _testing as limitsTesting } from '../host-rate-limit.mjs';

export { parseGitlabMrUrl };

export const GITLAB_TIMEOUT_MS = 20_000;
export const CHIP_TIMEOUT_MS = 10_000;
const STATE = { opened: 'OPEN', merged: 'MERGED', closed: 'CLOSED', locked: 'CLOSED' };
const MAX_REDIRECTS = 3;
const LOG_LINES = 200;
const enc = encodeURIComponent;

let _fetch = (...a) => globalThis.fetch(...a);
export const _testing = {
  // A scripted fetch sees today's calls: no limit window, unless a test names a dir (host-rate-limit useDir).
  setFetch(fn) {
    _fetch = typeof fn === 'function' ? fn : (...a) => globalThis.fetch(...a);
    if (typeof fn === 'function') limitsTesting.suspendUnlessDir();
  },
  reset() { _fetch = (...a) => globalThis.fetch(...a); limitsTesting.resume(); },
};

const fail = (kind, message, extra = {}) => Object.assign(new Error(message), { kind, ...extra });
const watchFailure = (e) => ({ ok: false, class: e?.status === 429 ? 'rate-limit' : e?.kind === 'auth' ? 'auth' : 'failed',
  error: e?.message || String(e) });

/** A failed lookup: null (a failure reads as "no PR"), or with `strict` the classified error. A 404 is always null. */
function lookupFailure(e, strict) {
  if (!strict || e?.status === 404) return null;
  throw e?.kind ? e : fail('failed', e?.message || String(e));
}

/** The MR coordinates of a web URL, read with the instance's web base so a sub-path install stays out of `owner`. */
function parseMr(url, env) {
  if (typeof url !== 'string' || !url.trim()) return null;
  let host;
  try { host = new URL(url.trim()).hostname; } catch { return null; }
  if (!host) return null;
  return parseGitlabMrUrl(url.trim(), gitlabWebBase(host, env));
}

const projectPath = (owner, repo) => enc(`${owner}/${repo}`);
// A project addressed either by its full path or by its numeric id (a fork MR's source project).
const projectRef = (coords) => (Number.isInteger(coords?.id) ? String(coords.id) : projectPath(coords?.owner, coords?.repo));
const projectApi = (coords, env, tail = '') => `${gitlabApiBase(coords.host, env)}/projects/${projectRef(coords)}${tail}`;
const mrApi = (coords, iid, env, tail = '') => projectApi(coords, env, `/merge_requests/${iid}${tail}`);
const limitKeyOf = (url) => ({ host: new URL(url).hostname.toLowerCase(), resource: 'api' });
/** The auth for a read that is part of a write: the read token when set, else the write token — a GitLab personal
 *  access token with the api scope reads what it writes, so a write-token-only deployment can still create and
 *  mark a merge request ready. */
const readWithinWrite = (env) => gitlabAuthHeader('read', env) || gitlabAuthHeader('write', env);
/** A host named in both WORCA_GITLAB_HOSTS and WORCA_BB_SERVER_HOSTS is Bitbucket Server (the older, more specific
 *  product) — the same precedence rule forge.mjs, clone-project.mjs and metrics apply, so REST and git never
 *  disagree on which credential belongs to a host. */
const isGitlabHost = (host, env) => isGitlabHostAllowed(host, env) && !isBitbucketServerHost(host, env);

const underBase = (u, baseUrl) => u.protocol === 'https:' && u.origin === baseUrl.origin
  && (u.pathname === baseUrl.pathname || u.pathname.startsWith(`${baseUrl.pathname}/`));

/**
 * One REST call to an allow-listed GitLab host's API base. Throws Error{kind:'auth'|'network'|'timeout'|'failed'|
 * 'rate-limited', status?, body?}. A GET makes no request while the host's limit window is open (`gate: false` for a
 * read inside a write); a 429, or a 403 saying rate limit, records the window (Retry-After honoured) and throws
 * RateLimitedError keyed { host, resource: 'api' }. Redirects are followed by hand (at most 3): a hop off the API
 * base's origin or path is refused and never carries the header. `text: true` reads the body as text into `text`.
 * `mrProject` names the project a `/merge_requests` call belongs to: on a 403 the transport checks
 * `merge_requests_enabled` before blaming the token.
 */
async function glFetch(role, url, { method = 'GET', body, env = process.env, text = false, mrProject = null,
  auth = gitlabAuthHeader(role, env), timeoutMs = GITLAB_TIMEOUT_MS, gate = true } = {}) {
  if (!auth) throw fail('auth', 'no GitLab credential: set WORCA_GITLAB_TOKEN where worca runs');
  let u;
  try { u = new URL(String(url)); } catch { throw fail('failed', 'not a GitLab API URL'); }
  const host = u.hostname.toLowerCase();
  if (!isGitlabHost(host, env)) {
    throw fail('auth', `GitLab: ${host} is not in WORCA_GITLAB_HOSTS (every caller is allow-list gated)`);
  }
  const baseUrl = new URL(gitlabApiBase(host, env));
  if (!underBase(u, baseUrl)) throw fail('failed', 'not a GitLab API URL');
  if (gate && method === 'GET') {
    const blocked = limitBlocked(limitKeyOf(u.href));
    if (blocked) throw new RateLimitedError({ ...limitKeyOf(u.href), retryAt: blocked.until });
  }
  const signal = AbortSignal.timeout(timeoutMs);
  const accept = text ? '*/*' : 'application/json';
  let res;
  let at = u.href;
  try {
    for (let hop = 0; ; hop++) {
      const own = underBase(new URL(at), baseUrl);
      res = await _fetch(at, {
        method, redirect: 'manual', signal,
        headers: { accept, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(own ? auth : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const loc = res.status >= 300 && res.status < 400 && method === 'GET' ? res.headers?.get?.('location') : null;
      if (!loc) break;
      if (hop >= MAX_REDIRECTS) throw fail('failed', 'GitLab redirected too many times');
      const next = new URL(loc, at);
      if (next.protocol !== 'https:') throw fail('failed', 'GitLab redirected off https');
      if (!underBase(next, baseUrl)) throw fail('failed', `GitLab redirected to ${next.host}`);
      try { await res.body?.cancel?.(); } catch { /* the redirect's own body is never read */ }
      at = next.href;
    }
  } catch (e) {
    if (e?.kind) throw e;
    throw fail(e?.name === 'TimeoutError' ? 'timeout' : 'network', `GitLab unreachable: ${e?.message || e}`);
  }
  if (res.status === 401) throw fail('auth', 'GitLab refused the token (expired, revoked, or missing a scope)', { status: 401 });
  const limited = (message) => {
    const key = limitKeyOf(at);
    const { until } = noteLimited(key, { retryAfter: res.headers?.get?.('retry-after') });
    return new RateLimitedError({ ...key, retryAt: until, message });
  };
  if (text && res.ok) return { status: res.status, text: String(await res.text()) };
  let json = null;
  if (res.status !== 204) { try { json = await res.json(); } catch { json = null; } }
  if (!res.ok) {
    const msg = typeof json?.message === 'string' ? json.message : '';
    const message = `GitLab ${res.status}${msg ? `: ${msg}` : ''}`;
    if (res.status === 429 || (res.status === 403 && isRateLimitText(msg))) throw limited(message);
    // A 401 is always a credential failure. A 403 may be one, or a project with merge requests switched off
    // answering every MR endpoint with 403 — so ask the project before blaming the token.
    const disabled = res.status === 403 && mrProject ? await disabledProjectOf(mrProject, env, auth) : null;
    if (disabled) throw fail('failed', mergeRequestsDisabledMessage(disabled, mrProject, env), { status: res.status, body: json });
    if (res.status === 401 || res.status === 403) {
      throw fail('auth', 'GitLab refused the token (expired, revoked, or missing a scope)', { status: res.status });
    }
    throw fail('failed', message, { status: res.status, body: json });
  }
  return { status: res.status, json };
}

/** The project's web URL as the instance answered it, else the URL derived from the coords (keeps an install prefix). */
function projectWebUrl(project, coords, env) {
  const web = typeof project?.web_url === 'string' ? project.web_url.trim().replace(/\/+$/, '') : '';
  return web || `${gitlabWebBase(coords.host, env)}/${coords.owner}/${coords.repo}`;
}

/** A project with merge requests switched off is not a token problem, and GitLab says so with a 403 on every MR
 *  endpoint — so the refusal names the project and the setting. Neither message ever carries a token. */
const mergeRequestsDisabledMessage = (project, coords, env) =>
  `Merge requests are disabled on this project (${projectWebUrl(project, coords, env)}): enable them under the project's Merge request settings.`;
const cannotCreateMergeRequestMessage = (project, coords, env) =>
  `This token's user cannot create merge requests in this project (${projectWebUrl(project, coords, env)}): check the user's role and the project's Merge request settings.`;

/** The project a 403 belongs to, when it has merge requests switched off; null on any failure of the read — a 401,
 *  a 403, a 404, a 429 or a network error all leave the original token-refused auth error standing, so a 403 is
 *  never turned into something else by a probe that itself failed. The read carries no `mrProject`: it cannot loop. */
async function disabledProjectOf(coords, env, auth) {
  try {
    const { json } = await glFetch('read', projectApi(coords, env), { env, gate: false, auth });
    return json?.merge_requests_enabled === false ? json : null;
  } catch { return null; }
}

const isDraftOf = (mr) => mr?.draft === true || /^Draft:\s/i.test(String(mr?.title || ''));
function mergeableOf(mr) {
  if (mr?.detailed_merge_status === 'mergeable') return 'MERGEABLE';
  if (mr?.detailed_merge_status === 'conflict' || mr?.has_conflicts === true) return 'CONFLICTING';
  return 'UNKNOWN';
}
const iidOf = (mr, coords) => (Number.isInteger(mr?.iid) ? mr.iid : (Number.isInteger(coords?.number) ? coords.number : null));
const toPr = (coords, mr, env) => {
  const number = iidOf(mr, coords);
  return {
    state: STATE[mr?.state] || null,
    url: number != null ? gitlabMrUrl(coords, number, gitlabWebBase(coords.host, env)) : (coords.url || null),
    number,
    isDraft: isDraftOf(mr),
    mergeable: mergeableOf(mr),
    title: typeof mr?.title === 'string' ? mr.title : null,
  };
};

/** An MR whose source project is ours, for `createPr`'s reuse: the fork's project for a fork create, else the target
 *  project (a same-project MR). Lookups of an existing MR (`findPrForBranch`, the metrics listing) do not filter by
 *  source project: the base project's listing already scopes every row to that project, so a fork MR counts too. */
function ownSourceOf(mr, sourceId, targetId) {
  const src = mr?.source_project_id;
  if (!Number.isInteger(src)) return true;
  if (Number.isInteger(sourceId)) return src === sourceId;
  if (Number.isInteger(targetId)) return src === targetId;
  return !Number.isInteger(mr?.target_project_id) || src === mr.target_project_id;
}

/** A best-effort read: the snapshot still answers without it; a 429 is never swallowed. */
const optional = (promise, fallback) => promise.catch((e) => { if (e?.status === 429) throw e; return fallback; });

export function forkRefusal(baseRepo, pushRepo) {
  if (!pushRepo) return null;
  const baseHost = String(baseRepo?.host || '').toLowerCase();
  const pushHost = String(pushRepo?.host || '').toLowerCase();
  if (pushHost && pushHost === baseHost) return null;
  const target = baseRepo?.name || baseRepo?.repo || 'the base remote';
  return `GitLab merge requests cannot cross GitLab instances: the branch is on ${pushHost || 'an unknown host'} and the base repository is on ${baseHost || 'an unknown host'}. Push the branch to ${target} instead.`;
}

/** { ok } | { ok:false, reason } — no network. */
export async function available({ env = process.env } = {}) {
  return readGitlabCredentials(env).mode !== 'none'
    ? { ok: true }
    : { ok: false, reason: 'GitLab is not configured: set WORCA_GITLAB_TOKEN (a personal access token with the api scope) where worca runs' };
}

async function resolveProject(coords, env) {
  // Part of a create (a write): never held; the write token also covers the read when no read token is set.
  const { json } = await glFetch('read', projectApi(coords, env), { env, gate: false, auth: readWithinWrite(env) });
  const id = json?.id;
  if (!Number.isSafeInteger(id)) throw fail('failed', `GitLab answered without a project id for ${coords.owner}/${coords.repo}`);
  return json;
}

/** @returns {Promise<PrCreateResult>} */
export async function createPr({ base, head, title, body = '', baseRepo, pushRepo = null, draft = false, env = process.env }) {
  const host = String(baseRepo?.host || '').toLowerCase();
  if (!host || !isGitlabHost(host, env) || !baseRepo?.owner || !baseRepo?.repo) {
    return { ok: false, kind: 'failed', error: 'the base remote is not a GitLab repository' };
  }
  const fork = !!(pushRepo && !sameRepo(pushRepo, baseRepo));
  if (fork && String(pushRepo.host || '').toLowerCase() !== host) {
    return { ok: false, kind: 'unsupported', error: forkRefusal(baseRepo, pushRepo) };
  }
  if (fork && (!pushRepo.owner || !pushRepo.repo)) {
    return { ok: false, kind: 'failed', error: 'the push remote is not a GitLab repository' };
  }
  const coords = { host, owner: baseRepo.owner, repo: baseRepo.repo };
  const sourceCoords = fork
    ? { host: String(pushRepo.host || '').toLowerCase(), owner: pushRepo.owner, repo: pushRepo.repo }
    : coords;
  let targetId = null;
  let sourceId = null;
  // Part of a create (a write): never held; the write token also covers the read when no read token is set.
  const findOpen = async () => {
    const q = `state=opened&source_branch=${enc(head)}&per_page=100`;
    const { json } = await glFetch('read', projectApi(coords, env, `/merge_requests?${q}`),
      { env, gate: false, auth: readWithinWrite(env), mrProject: coords });
    if (!Array.isArray(json)) throw fail('failed', 'malformed GitLab merge request listing');
    const hit = json.find((mr) => mr && Number.isInteger(mr.iid) && mr.source_branch === head && mr.target_branch === base
      && ownSourceOf(mr, sourceId, targetId));
    return hit ? { url: gitlabMrUrl(coords, hit.iid, gitlabWebBase(coords.host, env)), number: hit.iid } : null;
  };
  try {
    // The TARGET project is read once, before any merge-request call: a project with merge requests switched off
    // answers 403 on every one of them, and that is a setting to name, not a credential failure.
    const target = await resolveProject(coords, env);
    if (target.merge_requests_enabled === false) {
      return { ok: false, kind: 'failed', error: mergeRequestsDisabledMessage(target, coords, env) };
    }
    if (fork) {
      // The gate is the target's: the merge request is opened in it and read from it. The source project is only
      // id-resolved, so a fork whose own merge requests are off still opens one against a target that allows them.
      sourceId = (await resolveProject(sourceCoords, env)).id;
      targetId = target.id;
    }
    // An open MR for this branch pair is reused as-is (GitLab answers a duplicate create with an error).
    const found = await findOpen();
    if (found) return { ok: true, url: found.url, number: found.number, existed: true };
    // After the reuse lookup: an existing merge request is reused even when this user may not open another.
    if (target.can_create_merge_request_in === false) {
      return { ok: false, kind: 'failed', error: cannotCreateMergeRequestMessage(target, coords, env) };
    }
    const baseTitle = title || head;
    const payload = {
      source_branch: head, target_branch: base,
      title: draft === true ? `Draft: ${baseTitle}` : baseTitle,
      description: body,
      ...(fork ? { source_project_id: sourceId, target_project_id: targetId } : {}),
    };
    const postUrl = fork ? `${gitlabApiBase(coords.host, env)}/projects/${targetId}/merge_requests` : projectApi(coords, env, '/merge_requests');
    let json;
    try {
      ({ json } = await glFetch('write', postUrl, { method: 'POST', body: payload, env, mrProject: coords }));
    } catch (e) {
      // A racing create answers 400/409: retry once as the reuse lookup (only the POST retries, never the lookup).
      if (e?.status === 400 || e?.status === 409) {
        const raced = await findOpen().catch(() => null);
        if (raced) return { ok: true, url: raced.url, number: raced.number, existed: true };
      }
      throw e;
    }
    if (!Number.isInteger(json?.iid)) return { ok: false, kind: 'failed', error: 'GitLab answered without a merge request iid' };
    return { ok: true, url: gitlabMrUrl(coords, json.iid, gitlabWebBase(coords.host, env)), number: json.iid, existed: false };
  } catch (e) {
    return { ok: false, kind: e?.kind === 'auth' ? 'auth' : 'failed', error: e?.message || String(e) };
  }
}

/** { state: OPEN|MERGED|CLOSED, url, number (iid), isDraft, mergeable, title } | null — never throws, unless `strict`
 *  (then only a 404 is null and every other failure throws its glFetch error). The single MR read carries
 *  `detailed_merge_status`, so `withMergeable` needs no extra call (accepted for the sibling modules' contract). */
export async function viewPr({ prUrl, withMergeable = false, env = process.env, strict = false } = {}) {
  void withMergeable;
  const p = parseMr(prUrl, env);
  if (!p) return null;
  try {
    const { json } = await glFetch('read', mrApi(p, p.number, env), { env, mrProject: p });
    const pr = toPr(p, json, env);
    if (!pr.state || pr.number == null) throw fail('failed', 'malformed GitLab merge request');
    return pr;
  } catch (e) { return lookupFailure(e, strict); }
}

const timeOf = (mr) => Date.parse(mr?.updated_at || mr?.created_at || '') || 0;
function newestOf(list) {
  let best = null;
  for (const mr of list) if (!best || timeOf(mr) > timeOf(best)) best = mr;
  return best;
}

/** { state, url, number (iid), isDraft, mergeable, title } | null — OPEN first, then MERGED, then (with
 *  `includeClosed`) the newest CLOSED. Every MR the base project's listing returns for the branch counts, a
 *  cross-project (fork) MR included: the listing is scoped to the base project, so every row targets it.
 *  `withMergeable` reads an OPEN MR's own `detailed_merge_status` (one more call; the list row carries none).
 *  Never throws, unless `strict` (see viewPr). */
export async function findPrForBranch({ head, baseRepo, includeClosed = false, withMergeable = false, env = process.env, strict = false } = {}) {
  const host = String(baseRepo?.host || '').toLowerCase();
  if (!head || !host || !isGitlabHost(host, env) || !baseRepo?.owner || !baseRepo?.repo) return null;
  const coords = { host, owner: baseRepo.owner, repo: baseRepo.repo };
  try {
    const q = `state=all&source_branch=${enc(head)}&per_page=100`;
    const { json } = await glFetch('read', projectApi(coords, env, `/merge_requests?${q}`), { env, mrProject: coords });
    if (!Array.isArray(json)) throw fail('failed', 'malformed GitLab merge request listing');
    const raw = json.filter((mr) => mr && Number.isInteger(mr.iid) && mr.source_branch === head);
    const pick = (state) => raw.find((mr) => STATE[mr.state] === state);
    let hit = pick('OPEN') || pick('MERGED');
    if (!hit && includeClosed) hit = newestOf(raw.filter((mr) => STATE[mr.state] === 'CLOSED'));
    if (!hit) return null;
    const pr = toPr(coords, hit, env);
    if (!withMergeable || pr.state !== 'OPEN' || pr.number == null) return pr;
    try {
      const { json: full } = await glFetch('read', mrApi(coords, pr.number, env), { env, mrProject: coords });
      return { ...pr, mergeable: mergeableOf(full) };
    } catch (e) {
      if (e?.status === 429) throw e;    // the watcher backs off on a rate limit
      return { ...pr, mergeable: 'UNKNOWN' };
    }
  } catch (e) { return lookupFailure(e, strict); }
}

/**
 * The MRs (every state) whose source branch is one of `branches`, as raw API objects (team metrics), a cross-project
 * (fork) MR included. GitLab's `source_branch` filter takes one branch, so the project is listed once and the
 * branches are matched locally. Throws glFetch errors (metrics status). `complete` is false when the page cap ran out.
 * @returns {Promise<{ prs: object[], complete: boolean }>}
 */
export async function listPullRequestsForBranches(coords, branches, { maxPages = 5, minTime = null, env = process.env } = {}) {
  const want = new Set((Array.isArray(branches) ? branches : []).filter((b) => typeof b === 'string' && b));
  const prs = [];
  if (!want.size) return { prs, complete: true };
  const c = { host: String(coords?.host || '').toLowerCase(), owner: coords?.owner, repo: coords?.repo };
  let complete = true;
  for (let page = 1; page <= maxPages; page++) {
    const q = `state=all&per_page=100&page=${page}${minTime ? `&updated_after=${enc(minTime)}` : ''}`;
    const { json } = await glFetch('read', projectApi(c, env, `/merge_requests?${q}`), { env, mrProject: c });
    if (!Array.isArray(json)) throw fail('failed', 'malformed GitLab merge request listing');
    prs.push(...json.filter((mr) => mr && typeof mr.source_branch === 'string' && want.has(mr.source_branch)));
    if (json.length < 100) return { prs, complete: true };
    if (page === maxPages) complete = false;
  }
  return { prs, complete };
}

/** When a MERGED MR merged: the MR's own `merged_at` (an ISO string) or null. Never throws, no extra read. */
export async function mergedAt(coords, pr, { env = process.env } = {}) {
  void coords; void env;
  const v = pr?.merged_at;
  return typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null;
}

/** GitLab has no "mark ready" call: strip the `Draft: ` prefix from the title with one PUT. A ready title → no PUT. */
export async function markReady({ prUrl, env = process.env } = {}) {
  const p = parseMr(prUrl, env);
  if (!p) return { ok: false, error: 'invalid GitLab merge request URL' };
  try {
    // Part of a write: never held; the write token also covers the read when no read token is set.
    const { json } = await glFetch('read', mrApi(p, p.number, env), { env, gate: false, auth: readWithinWrite(env), mrProject: p });
    const title = typeof json?.title === 'string' ? json.title : '';
    if (!/^Draft:\s/i.test(title)) return { ok: true };
    await glFetch('write', mrApi(p, p.number, env), { method: 'PUT', body: { title: title.replace(/^Draft:\s*/i, '') }, env, mrProject: p });
    return { ok: true };
  } catch (e) { return { ok: false, error: e?.message || String(e) }; }
}

/** Close an MR (closed without merge), after a PR-level comment saying why. */
export async function closePr({ prUrl, comment = '', env = process.env } = {}) {
  const p = parseMr(prUrl, env);
  if (!p) return { ok: false, error: 'invalid GitLab merge request URL' };
  if (comment) {
    const c = await prComment({ prUrl, body: comment, env });
    if (!c.ok) return { ok: false, error: c.error };
  }
  try {
    await glFetch('write', mrApi(p, p.number, env), { method: 'PUT', body: { state_event: 'close' }, env, mrProject: p });
    return { ok: true };
  } catch (e) { return { ok: false, error: e?.message || String(e) }; }
}

/** A merge-request level comment (a note). */
export async function prComment({ prUrl, body, env = process.env } = {}) {
  const p = parseMr(prUrl, env);
  if (!p) return { ok: false, class: 'failed', error: 'invalid GitLab merge request URL' };
  try {
    await glFetch('write', mrApi(p, p.number, env, '/notes'), { method: 'POST', body: { body: String(body ?? '') }, env, mrProject: p });
    return { ok: true };
  } catch (e) { return watchFailure(e); }
}

/** Reply in a review thread (`threadId` is the discussion id). It stays open for the reviewer to resolve. */
export async function replyToThread({ prUrl, threadId, body, env = process.env } = {}) {
  const p = parseMr(prUrl, env);
  const id = typeof threadId === 'string' ? threadId.trim() : (threadId == null ? '' : String(threadId));
  if (!p || !id) return { ok: false, class: 'failed', error: 'invalid thread reply request' };
  try {
    await glFetch('write', mrApi(p, p.number, env, `/discussions/${enc(id)}/notes`), { method: 'POST', body: { body: String(body ?? '') }, env, mrProject: p });
    return { ok: true };
  } catch (e) { return watchFailure(e); }
}

// ── Watch PR + checks ────────────────────────────────────────────────────────
// The GitLab half of the PR watch adapter. Each answer is the snapshot shape pr-watch.mjs's collectTriggers reads (the
// GitHub field names), so the watcher stays forge-blind. Failures are { ok:false, class:'rate-limit'|'auth'|'failed',
// error }, like the gh and Azure adapters'.

// Every GitLab job status (upstream `AVAILABLE_STATUSES` in app/models/concerns/ci/has_status.rb):
//   created waiting_for_resource preparing waiting_for_callback pending running success failed canceling canceled
//   skipped manual scheduled
// The alive ones (ACTIVE_STATUSES + canceling) stay PENDING, so a still-running job is never reported as a passing
// check. `manual` is a job blocked awaiting a human trigger, not a job still running: GitLab ignores it when judging a
// pipeline (IGNORED_STATUSES) and excludes it from its "alive" statuses. Mapping it to PENDING holds `settled`
// false forever — every other failing check in the MR is dropped and the fix run never fires — so, like `skipped`,
// it counts as settled and passing.
const STATUS_STATE = {
  success: 'SUCCESS', failed: 'FAILURE',
  running: 'PENDING', pending: 'PENDING', created: 'PENDING', waiting_for_resource: 'PENDING',
  waiting_for_callback: 'PENDING', preparing: 'PENDING', scheduled: 'PENDING', canceling: 'PENDING',
  manual: 'SUCCESS',
  canceled: 'ERROR', skipped: 'SUCCESS',
};
/** A status this table does not know counts as PENDING, like the Bitbucket and Azure adapters: an unknown status must
 *  never be reported as passing. The table above names every status GitLab defines, so no real job hits this default. */
const stateOf = (s) => STATUS_STATE[s?.status] || 'PENDING';
const JOB_URL_RE = /\/-\/jobs\/(\d+)(?:[/?#]|$)/;
const statusName = (s) => String(s?.name || s?.context || '');
function jobIdOf(s) {
  const m = JOB_URL_RE.exec(String(s?.target_url || ''));
  return m ? Number(m[1]) : null;
}

/** Commit statuses as contexts: a status linking a CI job is a `check` (its trace is readable); others are `status`es. */
function contextsOf(statuses, headSha) {
  return statuses.map((s) => {
    const state = stateOf(s);
    const name = statusName(s);
    const jobId = jobIdOf(s);
    if (jobId != null) {
      return { type: 'check', databaseId: jobId, name,
        status: state === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED',
        conclusion: state === 'PENDING' ? null : state === 'SUCCESS' ? 'SUCCESS' : 'FAILURE',
        detailsUrl: s.target_url || null };
    }
    return { type: 'status', context: name, state, targetUrl: s.target_url || null, isRequired: false, headSha };
  });
}
const failedContext = (c) => (c.type === 'check' ? c.conclusion === 'FAILURE' : c.state === 'FAILURE' || c.state === 'ERROR');
const NO_BASE = Object.freeze({ failing: [], passing: [], pending: [], settled: true });

/** Every page (up to `maxPages`) of a `?per_page=100` listing endpoint. */
async function pagedGet(p, path, env, maxPages = 5) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const url = projectApi(p, env, `${path}?per_page=100${page > 1 ? `&page=${page}` : ''}`);
    const { json } = await glFetch('read', url, { env });
    if (!Array.isArray(json)) throw fail('failed', 'malformed GitLab listing');
    out.push(...json);
    if (json.length < 100) break;
  }
  return out;
}

/** A branch's head commit sha. */
async function branchTip(p, branch, env) {
  const { json } = await glFetch('read', projectApi(p, env, `/repository/branches/${enc(branch)}`), { env });
  return typeof json?.commit?.id === 'string' && json.commit.id ? json.commit.id : null;
}

async function statusesAt(p, sha, env) {
  return pagedGet(p, `/repository/commits/${enc(sha)}/statuses`, env);
}

/** A fork MR's source branch, pipeline and jobs live in the source project (the MR response carries
 *  source_project_id and target_project_id); the MR itself — discussions, notes, visibility — stays on `p`. */
function sourceProjectOf(p, mr) {
  const src = mr?.source_project_id;
  const tgt = mr?.target_project_id;
  return Number.isInteger(src) && Number.isInteger(tgt) && src !== tgt ? { host: p.host, id: src } : p;
}

/** The base branch head's statuses, by status name; `settled` once none still runs. Best effort. */
async function baseResults(p, baseSha, env) {
  const sets = { failing: new Set(), passing: new Set(), pending: new Set() };
  if (baseSha) {
    for (const s of await optional(statusesAt(p, baseSha, env), [])) {
      const st = stateOf(s);
      const name = statusName(s);
      if (!name) continue;
      sets[st === 'PENDING' ? 'pending' : st === 'SUCCESS' ? 'passing' : 'failing'].add(name);
    }
  }
  return { failing: [...sets.failing], passing: [...sets.passing], pending: [...sets.pending], settled: sets.pending.size === 0 };
}

/** The project's visibility (`private` | `internal` | `public`), read once per poll when threads are read. */
async function projectVisibility(p, env) {
  const { json } = await glFetch('read', projectApi(p, env), { env });
  return typeof json?.visibility === 'string' ? json.visibility.toLowerCase() : null;
}

/** GitLab discussions → review threads. A discussion with no notes (or only system notes) is skipped. */
function threadsOf(discussions, trustOf) {
  const out = [];
  for (const d of discussions) {
    if (!d || d.id == null) continue;
    const notes = (Array.isArray(d.notes) ? d.notes : []).filter((n) => n && n.system !== true);
    if (!notes.length) continue;
    out.push({
      nodeId: String(d.id),
      isResolved: notes.every((n) => n.resolved === true),
      comments: notes.map((n) => ({ databaseId: n.id, body: String(n.body || ''),
        author: { login: n.author?.username || null }, authorAssociation: trustOf(n.author) })),
    });
  }
  return out;
}

/** The MR's own notes that are not part of a discussion; a system note is skipped. */
function commentsOf(notes, trustOf) {
  const out = [];
  for (const n of notes) {
    if (!n || n.system === true || n.discussion_id) continue;
    if (n.id == null) continue;
    out.push({
      databaseId: n.id,
      body: String(n.body || ''),
      author: { login: n.author?.username || null },
      authorAssociation: trustOf(n.author),
      isMinimized: false,
      createdAt: typeof n.created_at === 'string' ? n.created_at : null,
      updatedAt: typeof n.updated_at === 'string' ? n.updated_at : null,
    });
  }
  return out;
}

/** The MR and everything the watch and the checks line read about it. `threads: false` skips discussions and trust. */
async function readPr(p, env, { threads: withThreads = true } = {}) {
  // GitLab returns diverged_commits_count only when asked: include_diverged_commits_count=true makes behindBy real.
  const { json: mr } = await glFetch('read', mrApi(p, p.number, env, '?include_diverged_commits_count=true'), { env, mrProject: p });
  const state = STATE[mr?.state];
  const branch = typeof mr?.source_branch === 'string' && mr.source_branch ? mr.source_branch : null;
  const base = typeof mr?.target_branch === 'string' && mr.target_branch ? mr.target_branch : null;
  if (!state || !branch || !base) return null;
  const iid = Number.isInteger(mr.iid) ? mr.iid : p.number;
  const authorLogin = mr.author?.username || null;
  const behindBy = Number.isInteger(mr.diverged_commits_count) ? mr.diverged_commits_count : 0;
  const headShaOfMr = typeof mr.sha === 'string' ? mr.sha
    : (typeof mr.diff_refs?.head_sha === 'string' ? mr.diff_refs.head_sha : null);
  const baseShaOfMr = typeof mr.diff_refs?.base_sha === 'string' ? mr.diff_refs.base_sha : null;
  const facts = { url: gitlabMrUrl(p, iid, gitlabWebBase(p.host, env)), state, number: iid, isDraft: isDraftOf(mr),
    title: typeof mr.title === 'string' ? mr.title : null, branch, base, author: { login: authorLogin },
    headSha: headShaOfMr, baseSha: baseShaOfMr, mergeable: mergeableOf(mr), behindBy };
  if (state !== 'OPEN') {
    return { pr: mr, facts: { ...facts, baseFailing: [], basePassing: [], basePending: [], baseSettled: true }, closed: true };
  }
  const sourceProject = sourceProjectOf(p, mr);
  const [headTip, baseTip] = await Promise.all([
    optional(branchTip(sourceProject, branch, env), null),
    optional(branchTip(p, base, env), null),
  ]);
  // A deleted source branch (a 404 on its tip) degrades to the MR's own head sha, as the base tip already does.
  const headSha = headTip || headShaOfMr;
  const baseSha = baseTip || baseShaOfMr;
  if (!headSha) return null;
  const [statuses, discussions, notes, visibility] = await Promise.all([
    statusesAt(sourceProject, headSha, env),
    withThreads ? pagedGet(p, `/merge_requests/${p.number}/discussions`, env) : [],
    withThreads ? pagedGet(p, `/merge_requests/${p.number}/notes`, env) : [],
    withThreads ? optional(projectVisibility(p, env), null) : null,
  ]);
  const contexts = contextsOf(statuses, headSha);
  // The base head's results only sort a finished failure: without one the read is skipped to keep the poll small.
  const baseRes = contexts.some(failedContext) ? await baseResults(p, baseSha, env) : NO_BASE;
  const reviewers = new Set((Array.isArray(mr.reviewers) ? mr.reviewers : []).map((x) => x?.username).filter(Boolean));
  const isPrivate = visibility === 'private' || visibility === 'internal';
  const trustOf = (user) => {
    if (user?.bot === true) return 'NONE';
    if (isPrivate) return 'MEMBER';
    const login = typeof user?.username === 'string' ? user.username : null;
    return login && (login === authorLogin || reviewers.has(login)) ? 'MEMBER' : 'NONE';
  };
  return { pr: mr, facts: { ...facts, headSha, baseSha }, closed: false, contexts, baseRes,
    threads: threadsOf(discussions, trustOf), comments: commentsOf(notes, trustOf) };
}

/** { ok, pr } for a watched GitLab MR, in the gh snapshot shape collectTriggers reads. */
export async function prWatchSnapshot({ prUrl, env = process.env } = {}) {
  const p = parseMr(prUrl, env);
  if (!p) return { ok: false, class: 'failed', error: 'invalid GitLab merge request URL' };
  try {
    const r = await readPr(p, env);
    if (!r) return { ok: false, class: 'failed', error: 'malformed GitLab merge request' };
    if (r.closed) return { ok: true, pr: { ...r.facts, contexts: [], threads: [], reviews: [], comments: [] } };
    return { ok: true, pr: { ...r.facts, baseFailing: r.baseRes.failing, basePassing: r.baseRes.passing,
      basePending: r.baseRes.pending, baseSettled: r.baseRes.settled,
      contexts: r.contexts, threads: r.threads, reviews: [], comments: r.comments } };
  } catch (e) { return watchFailure(e); }
}

/** The MR card's raw facts in GitHub's terms: the contexts as items, mergeState and reviewDecision null (GitLab has
 *  no "changes requested"), draft from the MR, base name and the checks failing on the base head. null on failure. */
export async function prCheckFacts({ prUrl, env = process.env } = {}) {
  const p = parseMr(prUrl, env);
  if (!p) return null;
  try {
    const r = await readPr(p, env, { threads: false });
    if (!r || r.closed) return null;
    const items = r.contexts.map((c) => (c.type === 'check'
      ? { __typename: 'CheckRun', name: c.name, status: c.status, conclusion: c.conclusion }
      : { __typename: 'StatusContext', context: c.context, state: c.state }));
    return { items, mergeable: r.facts.mergeable, mergeState: null, reviewDecision: null,
      draft: r.facts.isDraft, base: r.facts.base, baseFailing: r.baseRes.failing };
  } catch { return null; }
}

/** A CI job's trace (`databaseId` = the job id), keeping the last 200 lines. Raw text: the caller redacts and caps. */
export async function failedBuildLog({ prUrl, databaseId, env = process.env } = {}) {
  const p = parseMr(prUrl, env);
  if (!p || !Number.isSafeInteger(databaseId) || databaseId <= 0) return { ok: false, class: 'failed', error: 'invalid build log request' };
  try {
    // A fork MR's pipeline (and its jobs) live in the source project; the job trace is read there.
    const mr = await optional(glFetch('read', mrApi(p, p.number, env), { env, mrProject: p }), { json: null });
    const sp = sourceProjectOf(p, mr.json);
    const { text } = await glFetch('read', projectApi(sp, env, `/jobs/${databaseId}/trace`), { env, text: true });
    return { ok: true, text: String(text).split(/\r?\n/).slice(-LOG_LINES).join('\n') };
  } catch (e) {
    if (e?.status === 404) return { ok: false, class: 'failed', error: `GitLab job #${databaseId} not found` };
    return watchFailure(e);
  }
}

// ── Chat answer chips ───────────────────────────────────────────────────────
const CHIP_STATE = { opened: 'open', merged: 'merged', closed: 'closed', locked: 'closed' };

/** One MR by URL: { kind:'pr', title, state:'open'|'draft'|'merged'|'closed' } | null. Never throws. */
export async function mrSummary({ prUrl, env = process.env, timeoutMs = CHIP_TIMEOUT_MS } = {}) {
  try {
    const p = parseMr(prUrl, env);
    if (!p) return null;
    const { json } = await glFetch('read', mrApi(p, p.number, env), { env, timeoutMs, mrProject: p });
    const state = CHIP_STATE[json?.state];
    if (!state || typeof json?.title !== 'string') return null;
    return { kind: 'pr', title: json.title, state: state === 'open' && isDraftOf(json) ? 'draft' : state };
  } catch { return null; }
}
