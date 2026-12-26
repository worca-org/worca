import { azureAuthHeader, azureWorkItemsAuthHeader, readAzureCredentials } from '../azure-credentials.mjs';
import { azurePrUrl, parseAzurePrUrl } from '../../shared/azure-remote.mjs';
import { sameRepo } from '../forge.mjs';
import { _testing as limitsTesting } from '../host-rate-limit.mjs';
import { redactLastLines } from '../ask/redact.mjs';
import { createRestClient, fail, lookupFailure, optional, REST_TIMEOUT_MS, watchFailure } from './rest.mjs';

export const API_VERSION = '7.1';
export const DESCRIPTION_MAX = 4000;
export const AZURE_TIMEOUT_MS = REST_TIMEOUT_MS;
const STATE = { active: 'OPEN', completed: 'MERGED', abandoned: 'CLOSED' };
const MERGE = { succeeded: 'MERGEABLE', conflicts: 'CONFLICTING' };
const enc = encodeURIComponent;

let _fetch = (...a) => globalThis.fetch(...a);
export const _testing = {
  setFetch(fn) {
    _fetch = typeof fn === 'function' ? fn : (...a) => globalThis.fetch(...a);
    if (typeof fn === 'function') limitsTesting.suspendUnlessDir();
  },
  reset() { _fetch = (...a) => globalThis.fetch(...a); limitsTesting.resume(); },
};

const repoApi = (r) => `https://dev.azure.com/${enc(r.org)}/${enc(r.project)}/_apis/git/repositories/${enc(r.repo)}`;
const withVersion = (url, version = API_VERSION) => `${url}${url.includes('?') ? '&' : '?'}api-version=${version}`;

const client = createRestClient({
  label: 'Azure DevOps',
  noCredential: 'no Azure DevOps credential: set WORCA_ADO_TOKEN (Code: Read & Write) where worca runs',
  headers: ({ auth, text }) => ({ accept: text ? 'text/plain' : 'application/json', 'content-type': 'application/json', 'x-tfs-fedauthredirect': 'Suppress', ...auth }),
  send: async (url, init, { version }) => ({ res: await _fetch(withVersion(url, version), init), at: url }),
  refusal: (status) => (status === 401 || status === 203 ? 'Azure DevOps refused the token (expired, revoked, or missing the Code scope)' : null),
  resetHeader: 'x-ratelimit-reset',
  errorText: (status, json) => `Azure DevOps ${status}${json?.message ? `: ${json.message}` : ''}`,
});

export async function adoFetch(role, url, { env = process.env, auth = azureAuthHeader(role, env), ...options } = {}) {
  return client.request(url, { ...options, auth });
}

const toPr = (coords, pr) => ({
  state: STATE[pr?.status] || null,
  url: azurePrUrl(coords, pr.pullRequestId),
  number: Number.isInteger(pr?.pullRequestId) ? pr.pullRequestId : null,
  isDraft: pr?.isDraft === true,
  mergeable: MERGE[pr?.mergeStatus] || 'UNKNOWN',
});

export function fitDescription(body, max = DESCRIPTION_MAX) {
  const text = String(body || '');
  if (text.length <= max) return text;
  const note = '\n\n_(Description shortened to fit Azure DevOps.)_';
  const room = Math.max(0, max - note.length);
  let cut = text.slice(0, room);
  const para = cut.lastIndexOf('\n\n');
  if (para > room / 2) cut = cut.slice(0, para);
  return `${cut.trimEnd()}${note}`;
}

export function forkRefusal(baseRepo) {
  return `Azure DevOps pull requests between repositories (forks) are not supported yet; push to ${baseRepo?.name || 'the base remote'}.`;
}

export async function available({ env = process.env } = {}) {
  return readAzureCredentials(env).mode !== 'none'
    ? { ok: true }
    : { ok: false, reason: 'Azure DevOps is not configured: set WORCA_ADO_TOKEN (a PAT with Code: Read & Write) where worca runs' };
}

async function activePr(baseRepo, head, base, env) {
  const q = `searchCriteria.sourceRefName=${enc(`refs/heads/${head}`)}&searchCriteria.targetRefName=${enc(`refs/heads/${base}`)}&searchCriteria.status=active`;
  const { json } = await adoFetch('read', `${repoApi(baseRepo)}/pullrequests?${q}`, { env, gate: false });
  const pr = Array.isArray(json?.value) ? json.value.find((x) => !x.forkSource) : null;
  return pr ? toPr(baseRepo, pr) : null;
}

export async function createPr({ base, head, title, body = '', baseRepo, pushRepo = null, workItemId = null, draft = false, env = process.env }) {
  if (!baseRepo?.org) return { ok: false, kind: 'failed', error: 'the base remote is not an Azure DevOps repository' };
  if (pushRepo && !sameRepo(pushRepo, baseRepo)) return { ok: false, kind: 'unsupported', error: forkRefusal(baseRepo) };
  const payload = {
    sourceRefName: `refs/heads/${head}`, targetRefName: `refs/heads/${base}`,
    title: title || head, description: fitDescription(body || title || head),
    ...(workItemId ? { workItemRefs: [{ id: String(workItemId) }] } : {}),
    ...(draft === true ? { isDraft: true } : {}),
  };
  try {
    const { json } = await adoFetch('write', `${repoApi(baseRepo)}/pullrequests`, { method: 'POST', body: payload, env });
    if (!Number.isInteger(json?.pullRequestId)) return { ok: false, kind: 'failed', error: 'Azure DevOps answered without a pull request id (no pull request id)' };
    return { ok: true, url: azurePrUrl(baseRepo, json.pullRequestId), number: json.pullRequestId, existed: false };
  } catch (e) {
    if (e.status === 409) {
      const found = await activePr(baseRepo, head, base, env).catch(() => null);
      if (found) return { ok: true, url: found.url, number: found.number, existed: true };
    }
    return { ok: false, kind: e.kind === 'auth' ? 'auth' : 'failed', error: e.message };
  }
}

export async function viewPr({ prUrl, env = process.env, strict = false }) {
  const p = parseAzurePrUrl(prUrl);
  if (!p) return null;
  try {
    const { json } = await adoFetch('read', `https://dev.azure.com/${enc(p.org)}/${enc(p.project)}/_apis/git/pullrequests/${p.number}`, { env });
    const pr = toPr(p, json);
    if (strict && (!pr.state || pr.number == null)) throw fail('failed', 'malformed Azure DevOps pull request');
    return pr;
  } catch (e) { return lookupFailure(e, strict); }
}

export const CHIP_TIMEOUT_MS = 10_000;
const CHIP_STATE = { active: 'open', completed: 'merged', abandoned: 'closed' };

export async function prSummary({ org, project, number, env = process.env, timeoutMs = CHIP_TIMEOUT_MS }) {
  try {
    const { json } = await adoFetch('read', `https://dev.azure.com/${enc(org)}/${enc(project)}/_apis/git/pullrequests/${Number(number)}`, { env, timeoutMs });
    const state = CHIP_STATE[json?.status];
    if (!state || typeof json.title !== 'string') return null;
    return { kind: 'pr', title: json.title, state: state === 'open' && json.isDraft === true ? 'draft' : state };
  } catch { return null; }
}

export async function workItemSummaries({ org, ids, env = process.env, timeoutMs = CHIP_TIMEOUT_MS }) {
  const out = new Map();
  const list = [...new Set(Array.isArray(ids) ? ids : [])].filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200);
  const auth = azureWorkItemsAuthHeader(env);
  if (!org || !list.length || !auth) return out;
  try {
    const url = `https://dev.azure.com/${enc(org)}/_apis/wit/workitems?ids=${list.join(',')}&fields=System.Title,System.State,System.WorkItemType&errorPolicy=omit`;
    const { json } = await adoFetch('read', url, { env, auth, timeoutMs });
    for (const w of Array.isArray(json?.value) ? json.value : []) {
      const f = w && w.fields;
      if (!f || !Number.isInteger(w.id) || typeof f['System.Title'] !== 'string' || typeof f['System.State'] !== 'string') continue;
      out.set(w.id, { kind: 'workitem', title: f['System.Title'], state: f['System.State'], type: typeof f['System.WorkItemType'] === 'string' ? f['System.WorkItemType'] : '' });
    }
  } catch {}
  return out;
}

export async function findPrForBranch({ head, baseRepo, includeClosed = false, env = process.env, strict = false }) {
  if (!head || !baseRepo?.org) return null;
  try {
    const q = `searchCriteria.sourceRefName=${enc(`refs/heads/${head}`)}&searchCriteria.status=all&$top=30`;
    const { json } = await adoFetch('read', `${repoApi(baseRepo)}/pullrequests?${q}`, { env });
    if (!Array.isArray(json?.value)) throw fail('failed', 'malformed Azure DevOps listing');
    const prs = json.value.filter((x) => !x?.forkSource)
      .map((x) => toPr(baseRepo, x));
    const pick = (state) => prs.find((x) => x.state === state);
    return pick('OPEN') || pick('MERGED') || (includeClosed && pick('CLOSED')) || null;
  } catch (e) { return lookupFailure(e, strict); }
}

export async function listPullRequests(coords, { minTime = null, maxPages = 10, top = 100, env = process.env } = {}) {
  const min = minTime ? Date.parse(minTime) : NaN;
  const before = (p) => Number.isFinite(min) && !!p?.creationDate && Date.parse(p.creationDate) < min;
  const out = [];
  for (let page = 0; page < maxPages; page++) {
    const q = ['searchCriteria.status=all', `$top=${top}`, `$skip=${page * top}`,
      ...(minTime ? [`searchCriteria.minTime=${enc(minTime)}`, 'searchCriteria.queryTimeRangeType=created'] : [])].join('&');
    const { json } = await adoFetch('read', `${repoApi(coords)}/pullrequests?${q}`, { env });
    const items = Array.isArray(json?.value) ? json.value : [];
    out.push(...items.filter((p) => !before(p)));
    if (items.length < top) return { prs: out, complete: true };
    if (before(items.at(-1))) return { prs: out, complete: true };
  }
  return { prs: out, complete: false };
}

export function workItemIdFromSourceRef(sourceRef, baseRepo) {
  let ref = null;
  try { ref = typeof sourceRef === 'string' ? JSON.parse(sourceRef) : sourceRef; } catch { return null; }
  const automation = ref?.forge === 'azure' && ref?.kind === 'issue';
  if ((ref?.plugin !== 'azure-boards-source' && !automation) || !baseRepo?.org) return null;
  const m = /^([^/#]+)\/[^#]+#(\d+)$/.exec(String(ref.taskId || ''));
  return m && m[1].toLowerCase() === baseRepo.org.toLowerCase() ? Number(m[2]) : null;
}

const POLICY = Object.freeze({
  build: '0609b952-1397-4640-95ec-e00a01b2c241',
  status: 'cbdc66da-9728-4af8-aada-9a5a32e4a226',
  minReviewers: 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd',
  requiredReviewers: 'fd2167ab-b0be-447a-8ec8-39368250530e',
});
const PREVIEW = '7.1-preview.1';
const UNRESOLVED = new Set(['active', 'pending']);
const STATUS_STATE = { succeeded: 'SUCCESS', failed: 'FAILURE', error: 'ERROR', pending: 'PENDING', notSet: 'EXPECTED', notApplicable: 'NEUTRAL' };
const EVALUATION_STATE = { approved: 'SUCCESS', rejected: 'FAILURE', broken: 'ERROR', queued: 'PENDING', running: 'PENDING' };
const VOTE = { '-10': 'Rejected', '-5': 'Waiting for author' };
const LOG_LINES = 200;

const projectApi = (p) => `https://dev.azure.com/${enc(p.org)}/${enc(p.project)}/_apis`;
const prApi = (p) => `${repoApi(p)}/pullRequests/${p.number}`;
const branchOf = (ref) => (typeof ref === 'string' && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null);
const statusKey = (genre, name) => (genre ? `${genre}/${name}` : String(name || ''));
const member = (identity) => ({ author: { login: identity?.uniqueName || identity?.id || null }, authorAssociation: 'MEMBER' });
const live = (ev) => ev?.configuration && ev.configuration.isEnabled !== false && !ev.configuration.isDeleted && ev.status !== 'notApplicable';

async function listEvaluations(p, projectId, env) {
  const artifactId = enc(`vstfs:///CodeReview/CodeReviewId/${projectId}/${p.number}`);
  const out = [];
  for (let skip = 0; skip < 10_000; skip += 100) {
    const { json } = await adoFetch('read', `${projectApi(p)}/policy/evaluations?artifactId=${artifactId}&$top=100&$skip=${skip}`,
      { env, version: PREVIEW });
    const items = Array.isArray(json?.value) ? json.value : [];
    out.push(...items);
    if (items.length < 100) return out;
  }
  return out;
}

const buildName = (ev) => ev.configuration.settings?.displayName || ev.context?.buildDefinitionName || ev.configuration.type?.displayName || 'Build';

function checksOf(p, evaluations, statuses, headSha) {
  const contexts = []; const covered = new Set();
  for (const ev of evaluations.filter(live)) {
    const cfg = ev.configuration; const isRequired = cfg.isBlocking === true;
    const state = EVALUATION_STATE[ev.status] || 'PENDING';
    if (cfg.type?.id === POLICY.build) {
      const name = buildName(ev); const buildId = ev.context?.buildId;
      if (Number.isSafeInteger(buildId) && buildId > 0) {
        contexts.push({ type: 'check', databaseId: buildId, name, isRequired,
          status: state === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED', conclusion: state === 'PENDING' ? null : state === 'SUCCESS' ? 'SUCCESS' : 'FAILURE',
          detailsUrl: `https://dev.azure.com/${enc(p.org)}/${enc(p.project)}/_build/results?buildId=${buildId}` });
      } else {
        contexts.push({ type: 'status', context: name, state, targetUrl: null, isRequired, headSha });
      }
    } else if (cfg.type?.id === POLICY.status) {
      const key = statusKey(cfg.settings?.statusGenre, cfg.settings?.statusName);
      if (key) covered.add(key);
      contexts.push({ type: 'status', context: key || cfg.type?.displayName || 'Status check', state, targetUrl: null, isRequired, headSha });
    }
  }
  for (const [key, s] of latestStatuses(statuses)) {
    if (covered.has(key)) continue;
    contexts.push({ type: 'status', context: key, state: STATUS_STATE[s.state] || 'EXPECTED', targetUrl: s.targetUrl || null, isRequired: false, headSha });
  }
  return contexts;
}

function latestStatuses(statuses) {
  const latest = new Map();
  for (const s of Array.isArray(statuses) ? statuses : []) {
    const key = statusKey(s?.context?.genre, s?.context?.name);
    if (!key) continue;
    if (!latest.has(key) || Number(s.id) > Number(latest.get(key).id)) latest.set(key, s);
  }
  return latest;
}

async function baseResults(p, { base, baseSha, evaluations, env }) {
  const out = { failing: [], passing: [], pending: [], settled: true };
  if (!base || !baseSha) return out;
  const sets = { failing: new Set(), passing: new Set(), pending: new Set() };
  const defs = new Map();
  for (const ev of evaluations.filter(live)) {
    const id = ev.configuration.type?.id === POLICY.build ? ev.configuration.settings?.buildDefinitionId : null;
    if (Number.isSafeInteger(id) && !defs.has(id)) defs.set(id, buildName(ev));
  }
  const reads = [...defs].map(([id, name]) => optional(adoFetch('read',
    `${projectApi(p)}/build/builds?definitions=${id}&branchName=${enc(`refs/heads/${base}`)}&queryOrder=queueTimeDescending&$top=20`, { env })
    .then(({ json }) => {
      const b = (Array.isArray(json?.value) ? json.value : []).find((x) => x?.sourceVersion === baseSha);
      if (!b) return;
      sets[b.status !== 'completed' ? 'pending' : ['succeeded', 'partiallySucceeded'].includes(b.result) ? 'passing' : 'failing'].add(name);
    }), undefined));
  reads.push(optional(adoFetch('read', `${repoApi(p)}/commits/${enc(baseSha)}/statuses?latestOnly=true`, { env }).then(({ json }) => {
    for (const [key, s] of latestStatuses(json?.value)) {
      const st = STATUS_STATE[s.state] || 'EXPECTED';
      sets[['PENDING', 'EXPECTED'].includes(st) ? 'pending' : ['FAILURE', 'ERROR'].includes(st) ? 'failing' : 'passing'].add(key);
    }
  }), undefined));
  await Promise.all(reads);
  return { failing: [...sets.failing], passing: [...sets.passing], pending: [...sets.pending], settled: sets.pending.size === 0 };
}

async function baseTip(p, base, fallback, env) {
  const { json } = await adoFetch('read', `${repoApi(p)}/refs?filter=${enc(`heads/${base}`)}`, { env });
  return (Array.isArray(json?.value) ? json.value : []).find((r) => r?.name === `refs/heads/${base}`)?.objectId || fallback;
}

async function behindBy(p, baseSha, headSha, env) {
  const q = `baseVersion=${enc(baseSha)}&baseVersionType=commit&targetVersion=${enc(headSha)}&targetVersionType=commit&$top=1`;
  const { json } = await adoFetch('read', `${repoApi(p)}/diffs/commits?${q}`, { env });
  return Number(json?.behindCount) || 0;
}

async function readPr(p, env, { threads: withThreads = true } = {}) {
  const { json: pr } = await adoFetch('read', prApi(p), { env });
  const state = STATE[pr?.status]; const branch = branchOf(pr?.sourceRefName); const base = branchOf(pr?.targetRefName);
  const headSha = pr?.lastMergeSourceCommit?.commitId; const projectId = pr?.repository?.project?.id;
  if (!state || !branch || typeof headSha !== 'string' || !projectId) return null;
  const facts = { url: azurePrUrl(p, p.number), state, branch, headSha, base, author: { login: pr.createdBy?.uniqueName || pr.createdBy?.id || null } };
  if (state !== 'OPEN') return { pr, facts, closed: true };
  const [threadList, statusList, evaluations, baseSha] = await Promise.all([
    withThreads ? adoFetch('read', `${prApi(p)}/threads`, { env }).then((r) => r.json?.value) : [],
    adoFetch('read', `${prApi(p)}/statuses`, { env }).then((r) => r.json?.value),
    listEvaluations(p, projectId, env),
    base ? optional(baseTip(p, base, pr.lastMergeTargetCommit?.commitId || null, env), pr.lastMergeTargetCommit?.commitId || null) : null,
  ]);
  if (!Array.isArray(threadList) || !Array.isArray(statusList)) throw fail('failed', 'malformed Azure DevOps listing');
  const [baseRes, behind] = await Promise.all([
    baseResults(p, { base, baseSha, evaluations, env }),
    baseSha ? optional(behindBy(p, baseSha, headSha, env), 0) : 0,
  ]);
  return { pr, facts: { ...facts, baseSha }, threadList, evaluations, baseRes, behind,
    contexts: checksOf(p, evaluations, statusList, headSha) };
}

export async function prWatchSnapshot({ prUrl, env = process.env } = {}) {
  const p = parseAzurePrUrl(prUrl);
  if (!p) return { ok: false, class: 'failed', error: 'invalid Azure DevOps pull request URL' };
  try {
    const r = await readPr(p, env);
    if (!r) return { ok: false, class: 'failed', error: 'malformed Azure DevOps pull request' };
    if (r.closed) return { ok: true, pr: { ...r.facts, contexts: [], threads: [], reviews: [] } };
    const threads = r.threadList.filter((t) => t && !t.isDeleted && Number.isSafeInteger(t.id)).map((t) => ({
      nodeId: t.id, isResolved: !UNRESOLVED.has(t.status),
      comments: (t.comments || []).filter((c) => c && !c.isDeleted && c.commentType === 'text' && Number.isSafeInteger(c.id))
        .map((c) => ({ databaseId: `${t.id}.${c.id}`, body: String(c.content || ''), ...member(c.author) })),
    }));
    const reviews = rejecting(r.pr).map((x) => ({ databaseId: `${x.id}:${x.vote}`, state: 'CHANGES_REQUESTED',
      body: `${x.displayName || x.uniqueName || 'A reviewer'} voted "${VOTE[x.vote]}".`, ...member(x) }));
    return { ok: true, pr: { ...r.facts, mergeable: MERGE[r.pr.mergeStatus] || 'UNKNOWN', behindBy: r.behind,
      baseFailing: r.baseRes.failing, basePassing: r.baseRes.passing, basePending: r.baseRes.pending, baseSettled: r.baseRes.settled,
      contexts: r.contexts, threads, reviews } };
  } catch (e) { return watchFailure(e); }
}

const rejecting = (pr) => (Array.isArray(pr?.reviewers) ? pr.reviewers : []).filter((r) => r && !r.isContainer && VOTE[r.vote]);

export async function prCheckFacts({ prUrl, env = process.env } = {}) {
  const p = parseAzurePrUrl(prUrl);
  if (!p) return null;
  try {
    const r = await readPr(p, env, { threads: false });
    if (!r || r.closed) return null;
    const items = r.contexts.map((c) => (c.type === 'check'
      ? { __typename: 'CheckRun', name: c.name, status: c.status, conclusion: c.conclusion }
      : { __typename: 'StatusContext', context: c.context, state: c.state }));
    const blocking = r.evaluations.filter((ev) => live(ev) && ev.configuration.isBlocking === true);
    const reviewerIds = new Set([POLICY.minReviewers, POLICY.requiredReviewers]);
    const checkIds = new Set([POLICY.build, POLICY.status]);
    const reviewDecision = rejecting(r.pr).length ? 'CHANGES_REQUESTED'
      : blocking.some((ev) => reviewerIds.has(ev.configuration.type?.id) && ev.status !== 'approved') ? 'REVIEW_REQUIRED' : null;
    const others = blocking.filter((ev) => !reviewerIds.has(ev.configuration.type?.id) && !checkIds.has(ev.configuration.type?.id));
    const mergeState = others.some((ev) => ev.status !== 'approved') ? 'BLOCKED' : r.pr.mergeStatus === 'succeeded' ? 'CLEAN' : null;
    return { items, mergeable: MERGE[r.pr.mergeStatus] || 'UNKNOWN', mergeState, reviewDecision, draft: r.pr.isDraft === true,
      base: r.facts.base, baseFailing: r.baseRes.failing };
  } catch { return null; }
}

export async function failedBuildLog({ prUrl, databaseId, env = process.env } = {}) {
  const p = parseAzurePrUrl(prUrl);
  if (!p || !Number.isSafeInteger(databaseId) || databaseId <= 0) return { ok: false, class: 'failed', error: 'invalid build log request' };
  try {
    const build = `${projectApi(p)}/build/builds/${databaseId}`;
    const { json } = await adoFetch('read', `${build}/timeline`, { env });
    const failed = (Array.isArray(json?.records) ? json.records : []).filter((r) => r?.type === 'Task' && r.result === 'failed');
    const parts = [];
    for (const r of failed) {
      const issues = (r.issues || []).filter((i) => i?.type === 'error').map((i) => i.message);
      let log = '';
      if (Number.isSafeInteger(r.log?.id)) {
        const { text } = await adoFetch('read', `${build}/logs/${r.log.id}`, { env, text: true });
        // Why: A plain slice can cut off a private key's BEGIN line; the caller's redaction then misses the key.
        log = redactLastLines(text.split(/\r?\n/).map((l) => l.replace(/^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '')), LOG_LINES).join('\n');
      }
      parts.push([`## ${r.name || 'Task'}`, ...issues, log].filter(Boolean).join('\n'));
    }
    return { ok: true, text: parts.join('\n\n') };
  } catch (e) { return watchFailure(e); }
}

export async function replyToThread({ prUrl, threadId, body, env = process.env } = {}) {
  const p = parseAzurePrUrl(prUrl);
  if (!p || !Number.isSafeInteger(Number(threadId))) return { ok: false, class: 'failed', error: 'invalid thread reply request' };
  try {
    await adoFetch('write', `${prApi(p)}/threads/${Number(threadId)}/comments`, { method: 'POST', env,
      body: { content: String(body || ''), parentCommentId: 1, commentType: 1 } });
    return { ok: true };
  } catch (e) { return watchFailure(e); }
}

export async function prComment({ prUrl, body, env = process.env } = {}) {
  const p = parseAzurePrUrl(prUrl);
  if (!p) return { ok: false, class: 'failed', error: 'invalid Azure DevOps pull request URL' };
  try {
    await adoFetch('write', `${prApi(p)}/threads`, { method: 'POST', env,
      body: { comments: [{ parentCommentId: 0, content: String(body || ''), commentType: 1 }], status: 4 } });
    return { ok: true };
  } catch (e) { return watchFailure(e); }
}
