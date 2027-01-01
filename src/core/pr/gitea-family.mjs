import { giteaApiOrigin, giteaPrUrl, parseGiteaPrUrl } from '../../shared/gitea-remote.mjs';
import { sameRepo } from '../forge.mjs';
import { notIdentified } from '../gitea-hosts.mjs';
import { readLimitKey, _testing as limitsTesting } from '../host-rate-limit.mjs';
import { redactLastLines } from '../ask/redact.mjs';
import { createRestClient, fail, lookupFailure, optional, watchFailure } from './rest.mjs';

const PAGE = 50;
const LOG_LINES = 200;
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const WIP_RE = /^\s*(?:WIP:|\[WIP\])\s*/i;
const STATUS_STATE = { success: 'SUCCESS', failure: 'FAILURE', error: 'ERROR', pending: 'PENDING', warning: 'SUCCESS', skipped: 'SKIPPED' };
const GREEN = new Set(['SUCCESS', 'SKIPPED']);
const RUN_URL_RE = /\/actions\/runs\/(\d+)\/jobs\/(\d+)(?:[/?#]|$)/;
const NO_USER = '(unknown user)';
const NO_BASE = Object.freeze({ failing: [], passing: [], pending: [], settled: true });
const enc = encodeURIComponent;
const iso = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

export const FLAVOUR = Object.freeze({
  gitea: Object.freeze({ runNumber: (r) => r?.id, jobFailed: (j) => j?.conclusion === 'failure',
    stepFailed: (s) => s?.conclusion === 'failure', replyInReview: false }),
  forgejo: Object.freeze({ runNumber: (r) => r?.index_in_repo, jobFailed: (j) => j?.status === 'failure',
    stepFailed: (s) => s?.status === 'failure', replyInReview: true }),
});

export function makeFamilyPr({ forge, label, flavour, hosts, authHeader, configured, configureHint, tokenName, identified = () => true }) {
  let _fetch = (...a) => globalThis.fetch(...a);
  const _testing = {
    setFetch(fn) { _fetch = typeof fn === 'function' ? fn : (...a) => globalThis.fetch(...a); if (typeof fn === 'function') limitsTesting.suspendUnlessDir(); },
    reset() { _fetch = (...a) => globalThis.fetch(...a); limitsTesting.resume(); },
    apiFetch: (...a) => apiFetch(...a),
  };

  const parse = (url, env) => parseGiteaPrUrl(url, hosts(env));
  const isHost = (r, env) => !!r?.host && hosts(env).includes(String(r.host).toLowerCase());
  const repoApi = (r) => `${giteaApiOrigin(r.host)}/repos/${enc(r.owner)}/${enc(r.repo)}`;
  const prApi = (p) => `${repoApi(p)}/pulls/${p.number}`;
  const issueApi = (p) => `${repoApi(p)}/issues/${p.number}`;
  const fullName = (r) => `${r.owner}/${r.repo}`.toLowerCase();
  const ownHead = (pr, r) => String(pr?.head?.repo?.full_name || '').toLowerCase() === fullName(r);
  const stateOf = (pr) => (pr?.merged === true ? 'MERGED' : pr?.state === 'open' ? 'OPEN' : pr?.state === 'closed' ? 'CLOSED' : null);
  const mergeableOf = (pr) => (pr?.mergeable === true ? 'MERGEABLE' : pr?.mergeable === false ? 'CONFLICTING' : 'UNKNOWN');
  const toPr = (coords, pr) => ({
    state: stateOf(pr), url: giteaPrUrl(coords, pr?.number), number: Number.isInteger(pr?.number) ? pr.number : null,
    isDraft: pr?.draft === true, mergeable: stateOf(pr) === 'OPEN' ? mergeableOf(pr) : 'UNKNOWN',
  });

  const clientFor = (host) => createRestClient({
    label: `${label} ${host}`,
    noCredential: `no ${label} credential for ${host}: ${configureHint}`,
    check: (url) => { if (!String(url).startsWith(`${giteaApiOrigin(host)}/`)) throw fail('failed', `not a ${label} API URL on ${host}`); },
    limitKey: () => readLimitKey(host),
    headers: ({ auth, text, body }) => ({ accept: text ? '*/*' : 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...auth }),
    send: async (url, init) => ({ res: await _fetch(url, { ...init, redirect: 'error' }), at: url }),
    refusal: (status) => (status === 401 ? `${label} ${host} refused the token (expired, revoked, or missing a scope)` : null),
    errorText: (status, json) => `${label} ${status}${typeof json?.message === 'string' && json.message ? `: ${json.message}` : ''}`,
  });

  async function apiFetch(role, host, url, { env = process.env, ...options } = {}) {
    const name = String(host).toLowerCase();
    if (!hosts(env).includes(name)) throw fail('failed', `${host} is not a ${label} host worca knows`);
    if (!identified(host)) throw fail('failed', notIdentified(host));
    return clientFor(name).request(url, { ...options, env, auth: authHeader(role, host, env) });
  }

  async function listAll(host, url, { env, maxPages = 10, key = null } = {}) {
    const values = [];
    for (let page = 1; page <= maxPages; page++) {
      const { json, headers } = await apiFetch('read', host, `${url}${url.includes('?') ? '&' : '?'}limit=${PAGE}&page=${page}`, { env });
      const items = key ? json?.[key] : json;
      values.push(...(Array.isArray(items) ? items : []));
      if (!Array.isArray(items) || items.length === 0) return { values, complete: true };
      const total = Number(headers?.get?.('x-total-count'));
      if (Number.isFinite(total) && total > 0 ? values.length >= total : items.length < PAGE) return { values, complete: true };
    }
    return { values, complete: false };
  }

  function forkRefusal(baseRepo) {
    return `${label} pull requests between repositories (forks) are not supported yet — push to ${baseRepo?.name || 'the base remote'}.`;
  }

  async function available({ host = null, env = process.env } = {}) {
    if (host) {
      if (!identified(host)) return { ok: false, reason: notIdentified(host) };
      return authHeader('read', host, env) ? { ok: true }
        : { ok: false, reason: `${label} host ${host} has no token: set ${tokenName(host)} where worca runs` };
    }
    return configured(env) ? { ok: true } : { ok: false, reason: `${label} is not configured: ${configureHint}` };
  }

  async function prsByHead(coords, head, env, maxPages) {
    const r = await listAll(coords.host, `${repoApi(coords)}/pulls?state=all&sort=recentupdate&head=${enc(head)}`, { env, maxPages });
    return { prs: r.values.filter((x) => x?.head?.ref === head && ownHead(x, coords)), complete: r.complete };
  }

  const branchPath = (name) => String(name).split('/').map(enc).join('/');

  async function openPr(baseRepo, head, base, env) {
    if (!base.includes('/')) {
      try {
        const { json } = await apiFetch('read', baseRepo.host, `${repoApi(baseRepo)}/pulls/${enc(base)}/${branchPath(head)}`, { env });
        if (json && ownHead(json, baseRepo) && stateOf(json) === 'OPEN') return toPr(baseRepo, json);
      } catch (e) { if (e?.status === 404) return null; throw e; }
    }
    const { prs } = await prsByHead(baseRepo, head, env, 4);
    const hit = prs.find((x) => stateOf(x) === 'OPEN' && x.base?.ref === base);
    return hit ? toPr(baseRepo, hit) : null;
  }

  async function createPr({ base, head, title, body = '', baseRepo, pushRepo = null, draft = false, env = process.env }) {
    if (!isHost(baseRepo, env) || !baseRepo.owner || !baseRepo.repo) {
      return { ok: false, kind: 'failed', error: `the base remote is not a ${label} repository` };
    }
    if (pushRepo && !sameRepo(pushRepo, baseRepo)) return { ok: false, kind: 'unsupported', error: forkRefusal(baseRepo) };
    try {
      const found = await openPr(baseRepo, head, base, env);
      if (found) return { ok: true, url: found.url, number: found.number, existed: true };
      const payload = { head, base, title: `${draft === true ? 'WIP: ' : ''}${title || head}`, body: body || '' };
      const { json } = await apiFetch('write', baseRepo.host, `${repoApi(baseRepo)}/pulls`, { method: 'POST', body: payload, env });
      if (!Number.isInteger(json?.number)) return { ok: false, kind: 'failed', error: `${label} answered without a pull request number` };
      return { ok: true, url: giteaPrUrl(baseRepo, json.number), number: json.number, existed: false };
    } catch (e) {
      // Why: The lookup by branch pair can answer 404 for a pair that has an open PR.
      if (e.status === 409) {
        const found = await prsByHead(baseRepo, head, env, 4).then(({ prs }) => prs.find((x) => stateOf(x) === 'OPEN' && x.base?.ref === base)).catch(() => null);
        if (found) return { ok: true, url: giteaPrUrl(baseRepo, found.number), number: found.number, existed: true };
      }
      return { ok: false, kind: e.kind === 'auth' ? 'auth' : 'failed', error: e.message };
    }
  }

  async function viewPr({ prUrl, env = process.env, strict = false }) {
    const p = parse(prUrl, env);
    if (!p) return null;
    try {
      const { json } = await apiFetch('read', p.host, prApi(p), { env });
      const pr = toPr(p, json);
      if (!pr.state || pr.number == null) throw fail('failed', `malformed ${label} pull request`);
      return pr;
    } catch (e) { return lookupFailure(e, strict); }
  }

  async function findPrForBranch({ head, baseRepo, includeClosed = false, env = process.env, strict = false }) {
    if (!head || !isHost(baseRepo, env) || !baseRepo.owner || !baseRepo.repo) return null;
    try {
      const { prs } = await prsByHead(baseRepo, head, env, 4);
      const pick = (state) => prs.find((x) => stateOf(x) === state);
      const hit = pick('OPEN') || pick('MERGED') || (includeClosed && pick('CLOSED')) || null;
      return hit ? toPr(baseRepo, hit) : null;
    } catch (e) { return lookupFailure(e, strict); }
  }

  async function listPullRequestsForBranches(coords, branches, { maxPages = 5, env = process.env } = {}) {
    const want = new Set(branches.filter((b) => typeof b === 'string' && b));
    const r = await listAll(coords.host, `${repoApi(coords)}/pulls?state=all&sort=recentupdate`, { env, maxPages });
    return { prs: r.values.filter((x) => want.has(x?.head?.ref) && ownHead(x, coords)), complete: r.complete };
  }

  async function mergedAt(coords, pr, { env = process.env } = {}) {
    if (iso(pr?.merged_at)) return pr.merged_at;
    const sha = pr?.merge_commit_sha;
    if (SHA_RE.test(String(sha || ''))) {
      try {
        const { json } = await apiFetch('read', coords.host, `${repoApi(coords)}/git/commits/${enc(sha)}`, { env });
        if (iso(json?.commit?.committer?.date)) return json.commit.committer.date;
      } catch {}
    }
    return iso(pr?.updated_at);
  }

  async function markReady({ prUrl, env = process.env } = {}) {
    const p = parse(prUrl, env);
    if (!p) return { ok: false, error: `invalid ${label} pull request URL` };
    try {
      const { json } = await apiFetch('read', p.host, prApi(p), { env });
      if (json?.draft !== true) return { ok: true };
      const title = String(json.title || '').replace(WIP_RE, '');
      if (!title || title === json.title) return { ok: false, error: `${label} marks this draft with a prefix worca does not know; mark it ready on ${p.host}` };
      await apiFetch('write', p.host, prApi(p), { method: 'PATCH', env, body: { title } });
      return { ok: true };
    } catch (e) { return watchFailure(e); }
  }

  async function closePr({ prUrl, comment = '', env = process.env } = {}) {
    const p = parse(prUrl, env);
    if (!p) return { ok: false, error: `invalid ${label} pull request URL` };
    if (comment) { const c = await prComment({ prUrl, body: comment, env }); if (!c.ok) return c; }
    try { await apiFetch('write', p.host, prApi(p), { method: 'PATCH', env, body: { state: 'closed' } }); return { ok: true }; }
    catch (e) { return watchFailure(e); }
  }

  async function prComment({ prUrl, body, env = process.env } = {}) {
    const p = parse(prUrl, env);
    if (!p) return { ok: false, class: 'failed', error: `invalid ${label} pull request URL` };
    try { await apiFetch('write', p.host, `${issueApi(p)}/comments`, { method: 'POST', env, body: { body } }); return { ok: true }; }
    catch (e) { return watchFailure(e); }
  }

  const runOf = (p, s) => {
    const u = String(s?.target_url || '').toLowerCase();
    const m = RUN_URL_RE.exec(u);
    return m && (u.startsWith(`/${fullName(p)}/`) || u.startsWith(`https://${p.host}/${fullName(p)}/`)) ? Number(m[1]) : null;
  };
  function latestByContext(statuses) {
    const out = new Map();
    for (const s of statuses) { const k = String(s.context); if (!out.has(k) || Number(s.id) > Number(out.get(k).id)) out.set(k, s); }
    return [...out.values()];
  }
  async function statusesAt(p, sha, env) {
    const { values } = await listAll(p.host, `${repoApi(p)}/commits/${enc(sha)}/statuses`, { env, maxPages: 3 });
    return latestByContext(values.filter((s) => s && typeof s.context === 'string'));
  }
  function contextsOf(p, statuses, headSha) {
    return statuses.map((s) => {
      const state = STATUS_STATE[s.status] || 'PENDING';
      const n = runOf(p, s);
      if (n != null) {
        return { type: 'check', databaseId: n, name: s.context, isRequired: false, runId: null,
          status: state === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED',
          conclusion: state === 'PENDING' ? null : GREEN.has(state) ? state : 'FAILURE', detailsUrl: s.target_url };
      }
      return { type: 'status', context: s.context, state, targetUrl: s.target_url || null, isRequired: false, headSha };
    });
  }
  const failedContext = (c) => (c.type === 'check' ? c.conclusion === 'FAILURE' : c.state === 'FAILURE' || c.state === 'ERROR');

  async function baseResults(p, baseSha, env) {
    const sets = { failing: new Set(), passing: new Set(), pending: new Set() };
    if (baseSha) {
      for (const s of await optional(statusesAt(p, baseSha, env), [])) {
        const st = STATUS_STATE[s.status] || 'PENDING';
        sets[st === 'PENDING' ? 'pending' : GREEN.has(st) ? 'passing' : 'failing'].add(s.context);
      }
    }
    return { failing: [...sets.failing], passing: [...sets.passing], pending: [...sets.pending], settled: sets.pending.size === 0 };
  }

  async function behindBy(p, baseSha, headSha, env) {
    const { json } = await apiFetch('read', p.host, `${repoApi(p)}/compare/${enc(headSha)}...${enc(baseSha)}`, { env });
    return Number.isInteger(json?.total_commits) ? json.total_commits : 0;
  }

  async function reviewComments(p, reviews, env) {
    const out = [];
    for (const rv of reviews.filter((r) => Number.isSafeInteger(r?.id) && r.comments_count > 0)) {
      const { json } = await apiFetch('read', p.host, `${prApi(p)}/reviews/${rv.id}/comments`, { env });
      for (const c of Array.isArray(json) ? json : []) if (Number.isSafeInteger(c?.id)) out.push({ ...c, reviewId: rv.id });
    }
    return out.sort((a, b) => a.id - b.id);
  }

  async function threadsOf(p, reviews, env, trustOf) {
    const [inline, { values: issueComments }] = await Promise.all([reviewComments(p, reviews, env), listAll(p.host, `${issueApi(p)}/comments`, { env })]);
    const comment = (c) => ({ databaseId: c.id, body: String(c.body || ''), author: { login: c.user?.login || NO_USER }, authorAssociation: trustOf(c.user) });
    const threads = new Map();
    for (const c of inline) {
      const key = `${c.path}@${c.position}/${c.original_position}`;
      if (!threads.has(key)) threads.set(key, { nodeId: c.id, isResolved: c.resolver != null, comments: [] });
      threads.get(key).comments.push(comment(c));
    }
    const comments = issueComments.filter((c) => Number.isSafeInteger(c?.id)).map((c) => ({ ...comment(c), createdAt: c.created_at,
      lastEditedAt: c.updated_at && c.updated_at !== c.created_at ? c.updated_at : null, updatedAt: c.updated_at || c.created_at, isMinimized: false }));
    return { threads: [...threads.values()], comments };
  }

  async function readPr(p, env) {
    const { json: pr } = await apiFetch('read', p.host, prApi(p), { env });
    const state = stateOf(pr); const branch = pr?.head?.ref; const base = pr?.base?.ref;
    if (!state || typeof branch !== 'string' || typeof base !== 'string' || !ownHead(pr, p)) return null;
    const facts = { url: giteaPrUrl(p, p.number), state, branch, base, author: { login: pr.user?.login || null } };
    const headSha = SHA_RE.test(String(pr.head?.sha || '')) ? pr.head.sha : null;
    if (state !== 'OPEN') return { pr, facts: { ...facts, headSha }, closed: true };
    if (!headSha) return null;
    const baseSha = SHA_RE.test(String(pr.base?.sha || '')) ? pr.base.sha : null;
    const [statuses, { values: reviews }] = await Promise.all([statusesAt(p, headSha, env), listAll(p.host, `${prApi(p)}/reviews`, { env })]);
    const contexts = contextsOf(p, statuses, headSha);
    const [baseRes, behind] = contexts.some(failedContext)
      ? await Promise.all([baseResults(p, baseSha, env), baseSha ? optional(behindBy(p, baseSha, headSha, env), 0) : 0])
      : [NO_BASE, 0];
    return { pr, facts: { ...facts, headSha, baseSha }, reviews, mergeable: mergeableOf(pr), baseRes, behind, contexts };
  }

  const latestReviews = (reviews) => {
    const by = new Map();
    for (const r of reviews) if (r?.user?.login && r.dismissed !== true && ['APPROVED', 'REQUEST_CHANGES'].includes(r.state)) by.set(r.user.login, r);
    return [...by.values()];
  };

  // Why: Anyone can comment on a public repository, and a trusted comment starts a run.
  async function writersOf(p, env) {
    const { json } = await optional(apiFetch('read', p.host, `${repoApi(p)}/assignees`, { env }), { json: [] });
    return (Array.isArray(json) ? json : []).map((u) => u?.login).filter(Boolean);
  }

  async function prWatchSnapshot({ prUrl, env = process.env } = {}) {
    const p = parse(prUrl, env);
    if (!p) return { ok: false, class: 'failed', error: `invalid ${label} pull request URL` };
    try {
      const r = await readPr(p, env);
      if (!r) return { ok: false, class: 'failed', error: `malformed ${label} pull request (or a pull request from a fork)` };
      if (r.closed) return { ok: true, pr: { ...r.facts, contexts: [], threads: [], reviews: [] } };
      const priv = r.pr.base?.repo?.private === true;
      const insiders = new Set([r.facts.author.login, ...(priv ? [] : await writersOf(p, env))].filter(Boolean));
      const trustOf = (user) => (priv || insiders.has(user?.login) ? 'MEMBER' : 'NONE');
      const reviews = latestReviews(r.reviews).filter((x) => x.state === 'REQUEST_CHANGES')
        .map((x) => ({ databaseId: x.id, state: 'CHANGES_REQUESTED', body: String(x.body || `${x.user.login} requested changes.`),
          author: { login: x.user.login }, authorAssociation: trustOf(x.user) }));
      const { threads, comments } = await threadsOf(p, r.reviews, env, trustOf);
      return { ok: true, pr: { ...r.facts, mergeable: r.mergeable, behindBy: r.behind,
        baseFailing: r.baseRes.failing, basePassing: r.baseRes.passing, basePending: r.baseRes.pending, baseSettled: r.baseRes.settled,
        contexts: r.contexts, threads, comments, reviews } };
    } catch (e) { return watchFailure(e); }
  }

  async function prCheckFacts({ prUrl, env = process.env } = {}) {
    const p = parse(prUrl, env);
    if (!p) return null;
    try {
      const r = await readPr(p, env);
      if (!r || r.closed) return null;
      const items = r.contexts.map((c) => (c.type === 'check'
        ? { __typename: 'CheckRun', name: c.name, status: c.status, conclusion: c.conclusion }
        : { __typename: 'StatusContext', context: c.context, state: c.state }));
      const latest = latestReviews(r.reviews);
      const decision = latest.some((x) => x.state === 'REQUEST_CHANGES') ? 'CHANGES_REQUESTED' : latest.some((x) => x.state === 'APPROVED') ? 'APPROVED' : null;
      return { items, mergeable: r.mergeable, mergeState: null, reviewDecision: decision, draft: r.pr.draft === true, base: r.facts.base, baseFailing: r.baseRes.failing };
    } catch { return null; }
  }

  async function failedBuildLog({ prUrl, databaseId, env = process.env } = {}) {
    const p = parse(prUrl, env);
    if (!p || !Number.isSafeInteger(databaseId) || databaseId <= 0) return { ok: false, class: 'failed', error: 'invalid build log request' };
    try {
      const { values: runs } = await listAll(p.host, `${repoApi(p)}/actions/runs`, { env, maxPages: 3, key: 'workflow_runs' });
      const run = runs.find((r) => flavour.runNumber(r) === databaseId);
      if (!run) return { ok: false, class: 'failed', error: `${label} Actions run #${databaseId} not found` };
      const { json } = await apiFetch('read', p.host, `${repoApi(p)}/actions/runs/${run.id}/jobs`, { env });
      const jobs = (Array.isArray(json) ? json : Array.isArray(json?.jobs) ? json.jobs : []).filter((j) => flavour.jobFailed(j) && Number.isSafeInteger(j?.id));
      const parts = [];
      for (const j of jobs) {
        const detail = Array.isArray(j.steps) ? j : (await apiFetch('read', p.host, `${repoApi(p)}/actions/jobs/${j.id}`, { env })).json;
        const step = (Array.isArray(detail?.steps) ? detail.steps : []).find((s) => flavour.stepFailed(s));
        const { text } = await apiFetch('read', p.host, `${repoApi(p)}/actions/jobs/${j.id}/logs`, { env, text: true });
        parts.push([`## ${j.name || 'Job'}${step?.name ? ` › ${step.name}` : ''}`, redactLastLines(text.split(/\r?\n/), LOG_LINES).join('\n')].filter(Boolean).join('\n'));
      }
      return { ok: true, text: parts.join('\n\n') };
    } catch (e) { return watchFailure(e); }
  }

  async function requeueEvaluation() {
    return { ok: false, class: 'failed', error: `${label} checks cannot be re-run from worca` };
  }

  async function replyToThread({ prUrl, threadId, body, env = process.env } = {}) {
    const p = parse(prUrl, env);
    const id = String(threadId ?? '');
    if (!p || !/^[1-9]\d*$/.test(id)) return { ok: false, class: 'failed', error: 'invalid thread reply request' };
    try {
      const { values: reviews } = await listAll(p.host, `${prApi(p)}/reviews`, { env });
      const root = (await reviewComments(p, reviews, env)).find((c) => c.id === Number(id));
      if (!root) return { ok: false, class: 'failed', error: `${label} review comment ${id} not found` };
      const at = { path: root.path, body, ...(root.position > 0 ? { new_position: root.position } : { old_position: root.original_position }) };
      if (flavour.replyInReview) await apiFetch('write', p.host, `${prApi(p)}/reviews/${root.reviewId}/comments`, { method: 'POST', env, body: at });
      else await apiFetch('write', p.host, `${prApi(p)}/reviews`, { method: 'POST', env, body: { event: 'COMMENT', body: '', comments: [at] } });
      return { ok: true };
    } catch (e) { return watchFailure(e); }
  }

  return { forge, label, available, createPr, viewPr, findPrForBranch, listPullRequestsForBranches, mergedAt, markReady, closePr,
    prComment, prWatchSnapshot, prCheckFacts, failedBuildLog, requeueEvaluation, replyToThread, forkRefusal, apiFetch, _testing };
}
