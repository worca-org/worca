import { githubEnv } from '../github-credentials.mjs';
import { redactBrokerTokens } from '../redact.mjs';
import { redactAskText } from '../ask/redact.mjs';
import { parseGithubPrUrl } from '../../shared/github-remote.mjs';

export const ownerRepoOfPrUrl = (url) => { const p = parseGithubPrUrl(url, { lenient: true }); return p && `${p.owner}/${p.repo}`; };

export const ownerRepo = (repo) => (repo ? String(repo).split('/').slice(-2).join('/') : null);

export function prHeadRef(head, headOwner) {
  return headOwner ? `${headOwner}:${head}` : head;
}

export function normalizeMergeable(raw) {
  const s = String(raw || '').toUpperCase();
  if (s === 'MERGEABLE' || s === 'CLEAN') return 'MERGEABLE';
  if (s === 'CONFLICTING' || s === 'DIRTY') return 'CONFLICTING';
  return 'UNKNOWN';
}

export function prVerdictOf(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const c = rollupChecks(obj.statusCheckRollup || []);
  return { draft: !!obj.isDraft, reviewDecision: obj.reviewDecision || null, mergeable: normalizeMergeable(obj.mergeable),
    checks: { state: c.state, total: c.total, failed: c.failed, pending: c.pending } };
}

const CHECK_FAILED = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);

const workflowOf = (c) => c?.workflowName || c?.checkSuite?.workflowRun?.workflow?.name || '';
const cancelled = (c) => String(c?.conclusion || '').toUpperCase() === 'CANCELLED';
const checkStamp = (c) => Date.parse(c.startedAt || c.completedAt || c.createdAt || '');
const stampMs = (t) => { const ms = typeof t === 'string' && t ? Date.parse(t) : NaN; return Number.isFinite(ms) && ms > 0 ? ms : null; };
function lastRanMs(c, p) {
  const started = stampMs(c.startedAt);
  if (started != null) return Math.max(started, p.createdAtMs);
  if (String(c.status || '').toUpperCase() !== 'COMPLETED') return null;
  return Math.max(stampMs(c.completedAt) ?? 0, p.createdAtMs);
}

const provId = (x) => (typeof x === 'string' ? x : typeof x === 'number' && Number.isFinite(x) ? String(x) : '');

export function checkProvenance(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  if (c.__typename === 'StatusContext' || !(c.__typename === 'CheckRun' || c.type === 'check')) return null;
  const run = c.checkSuite && typeof c.checkSuite === 'object' ? c.checkSuite.workflowRun : null;
  const nested = run && typeof run === 'object' ? run : {};
  const workflowId = provId(c.workflowId ?? nested.workflow?.databaseId);
  const event = typeof (c.runEvent ?? nested.event) === 'string' ? (c.runEvent ?? nested.event) : '';
  const suiteId = provId(c.suiteId ?? c.checkSuite?.databaseId);
  const at = c.runCreatedAt ?? nested.createdAt;
  const createdAtMs = typeof at === 'string' && at ? Date.parse(at) : NaN;
  if (!workflowId || !event || !suiteId || !Number.isFinite(createdAtMs) || createdAtMs <= 0) return null;
  return { workflowId, event, suiteId, createdAtMs };
}

export function latestChecks(items) {
  const all = Array.isArray(items) ? items : [];
  const byIdentity = new Map();
  const prov = new Map();
  for (const c of all) {
    const p = checkProvenance(c);
    if (!p || !c.name) continue;
    prov.set(c, p);
    const key = `${p.workflowId}\u0000${p.event}\u0000${c.name}`;
    if (!byIdentity.has(key)) byIdentity.set(key, []);
    byIdentity.get(key).push(c);
  }
  const replaced = new Set();
  for (const g of byIdentity.values()) {
    if (g.length < 2) continue;
    for (const e of g) {
      const pe = prov.get(e);
      const ran = lastRanMs(e, pe);
      if (ran == null) continue;
      if (g.some((o) => { const po = prov.get(o); return po.suiteId !== pe.suiteId && po.createdAtMs > ran && checkClass(o) !== 'skipped' && !cancelled(o); })) replaced.add(e);
    }
  }
  const list = replaced.size ? all.filter((c) => !replaced.has(c)) : all;
  const groups = new Map();
  for (const c of list) {
    const status = c?.__typename === 'StatusContext' || c?.type === 'status';
    const name = status ? c?.context : c?.name;
    if (!name) continue;
    const key = status ? `s:${name}` : `c:${workflowOf(c)}\u0000${name}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const drop = new Set();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const c of g) {
      if (!cancelled(c)) continue;
      const at = checkStamp(c);
      const later = (o) => !cancelled(o) && (!Number.isFinite(at) || !Number.isFinite(checkStamp(o)) || checkStamp(o) >= at);
      if (g.some(later)) drop.add(c);
    }
  }
  return list.filter((c) => !drop.has(c));
}

function checkClass(c) {
  const status = c?.__typename === 'StatusContext'
    ? String(c.state || '').toUpperCase()
    : String(c?.status || '').toUpperCase() === 'COMPLETED' ? String(c.conclusion || '').toUpperCase() : 'PENDING';
  if (status === 'SKIPPED') return 'skipped';
  if (CHECK_FAILED.has(status)) return 'failed';
  if (status === 'PENDING' || status === 'EXPECTED') return 'pending';
  return 'passed';
}

export function rollupChecks(items, { baseFailing = [] } = {}) {
  const out = { state: 'none', total: 0, failed: 0, pending: 0, skipped: 0, inherited: 0 };
  const inherited = new Set(baseFailing);
  for (const c of latestChecks(items)) {
    const k = checkClass(c);
    if (k === 'skipped') { out.skipped += 1; continue; }
    out.total += 1;
    if (k === 'failed') out[inherited.has(c.name || c.context) ? 'inherited' : 'failed'] += 1;
    else if (k === 'pending') out.pending += 1;
  }
  if (out.failed) out.state = 'failing';
  else if (out.pending) out.state = 'pending';
  else if (out.total) out.state = 'passing';
  return out;
}

const ACTIONS_JOB_RE = /\/actions\/runs\/\d+\/job\/(\d+)(?:[/?#]|$)/;
const isCheckRun = (c) => !!c && typeof c === 'object' && c.__typename !== 'StatusContext' && (c.__typename === 'CheckRun' || c.type === 'check');
const actionsJobId = (c) => (isCheckRun(c) && typeof c.detailsUrl === 'string' ? ACTIONS_JOB_RE.exec(c.detailsUrl)?.[1] || null : null);

export function needsCheckProvenance(items) {
  return provenanceCandidates(items).size > 0;
}

function provenanceCandidates(items) {
  const out = new Set();
  if (!Array.isArray(items)) return out;
  const groups = new Map();
  for (const c of items) {
    const id = actionsJobId(c);
    if (!id || typeof c.workflowName !== 'string' || !c.workflowName || typeof c.name !== 'string' || !c.name) continue;
    const key = `${c.workflowName}\u0000${c.name}`;
    if (!groups.has(key)) groups.set(key, { ids: [], classes: new Set() });
    const g = groups.get(key);
    g.ids.push(id);
    g.classes.add(checkClass(c));
  }
  for (const g of groups.values()) if (g.classes.size > 1) for (const id of g.ids) out.add(id);
  return out;
}

const PROVENANCE_CACHE_MAX = 2000;
const provenanceCache = new Map();
export const clearProvenanceCache = () => provenanceCache.clear();
const completeProvenance = (n) => {
  const run = n?.checkSuite?.workflowRun;
  return !!run && provId(n.checkSuite.databaseId) !== '' && provId(run.workflow?.databaseId) !== ''
    && typeof run.event === 'string' && !!run.event && stampMs(run.createdAt) != null;
};

export function withCheckProvenance(items, byJobId) {
  const list = Array.isArray(items) ? items : [];
  if (!(byJobId instanceof Map) || !byJobId.size) return list.slice();
  return list.map((c) => {
    const id = actionsJobId(c);
    const node = id ? byJobId.get(id) : null;
    if (!node) return c;
    const run = node.checkSuite?.workflowRun;
    return { ...c, suiteId: node.checkSuite?.databaseId ?? null, workflowId: run?.workflow?.databaseId ?? null,
      runEvent: run?.event ?? null, runCreatedAt: run?.createdAt ?? null,
      ...(c.workflowName ? {} : { workflowName: run?.workflow?.name ?? c.workflowName ?? null }) };
  });
}

const checksLabel = (c, base) => {
  const n = c.inherited || 0;
  const main = c.state === 'failing' ? `${c.failed} of ${c.total} check${c.total === 1 ? '' : 's'} failed`
    : c.state === 'pending' ? `Checks running · ${c.total - c.pending} of ${c.total} done`
      : c.state === 'passing' ? (n ? `${c.total - n} of ${c.total} checks passed` : c.total === 1 ? 'Check passed' : `All ${c.total} checks passed`) : '';
  const withSkipped = main && c.skipped ? `${main}, ${c.skipped} skipped` : main;
  return withSkipped && n ? `${withSkipped} · ${n} also failing on ${base || 'the base branch'}` : withSkipped;
};

export function prMergeStatus({ checks, mergeable, mergeState, reviewDecision, draft, base } = {}) {
  const c = checks || { state: 'none', total: 0, failed: 0, pending: 0 };
  const state = String(mergeState || '').toUpperCase();
  const review = String(reviewDecision || '').toUpperCase();
  const detail = checksLabel(c, base);
  const say = (tone, label, withChecks = true) => ({ tone, label, detail: withChecks ? detail : '' });
  if (draft) return say('none', 'Draft');
  if (mergeable === 'CONFLICTING' || state === 'DIRTY') return say('bad', 'Merge conflicts');
  if (review === 'CHANGES_REQUESTED') return say('bad', 'Changes requested');
  if (c.state === 'failing') return say('bad', detail, false);
  if (c.state === 'pending') return say('run', detail, false);
  if (review === 'REVIEW_REQUIRED') return say('wait', 'Review required');
  if (state === 'BEHIND') return say('wait', 'Out of date with the base branch');
  if (state === 'BLOCKED') return say('wait', 'Blocked by branch rules');
  if (['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(state)) return say('ok', 'Ready to merge');
  return detail ? say(c.state === 'passing' ? 'ok' : 'none', detail, false) : say('none', '', false);
}

export function baseChecks(baseRef) {
  const nodes = baseRef?.target?.statusCheckRollup?.contexts?.nodes;
  const out = { failing: [], passing: [], pending: [], settled: true };
  if (!Array.isArray(nodes)) return out;
  const sets = { failing: new Set(), passing: new Set(), pending: new Set() };
  for (const c of latestChecks(nodes)) {
    const name = c?.name || c?.context;
    if (!name) continue;
    const state = c.__typename === 'StatusContext'
      ? (['PENDING', 'EXPECTED'].includes(c.state) ? 'pending' : ['FAILURE', 'ERROR'].includes(c.state) ? 'failing' : 'passing')
      : c.status !== 'COMPLETED' ? 'pending' : ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion) ? 'passing' : 'failing';
    sets[state].add(name);
  }
  return { failing: [...sets.failing], passing: [...sets.passing], pending: [...sets.pending], settled: sets.pending.size === 0 };
}

export const PR_WATCH_LOG_BYTES = 12 * 1024;
export function tailBytes(text, max) {
  const buf = Buffer.from(String(text || ''));
  return buf.length <= max ? buf.toString() : buf.subarray(buf.length - max).toString().replace(/^\ufffd+/, '');
}
export function ciLogTail(text) {
  let part = tailBytes(text, 4 * PR_WATCH_LOG_BYTES);
  if (part.length < text.length) {
    const spare = part.slice(0, -PR_WATCH_LOG_BYTES);
    const line = spare.indexOf('\n');
    part = part.slice((line >= 0 ? line : spare.search(/\s/)) + 1);
    const end = part.search(/-----END [A-Z ]*PRIVATE KEY-----/);
    const begin = part.search(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
    if (end >= 0 && (begin < 0 || begin > end)) part = `-----BEGIN PRIVATE KEY-----\n${part}`;
  }
  return tailBytes(redactAskText(redactBrokerTokens(part)), PR_WATCH_LOG_BYTES);
}
function jobPart(text) {
  let lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('Complete job name: '));
  if (start >= 0) lines = lines.slice(start + 1);
  const post = lines.findIndex((l) => l === 'Post job cleanup.');
  if (post >= 0) lines = lines.slice(0, post);
  return lines.join('\n').trim();
}

const PR_FIELDS = 'number,state,url,isDraft,mergeable';
const PR_WITH_VERDICT_FIELDS = `${PR_FIELDS},reviewDecision,statusCheckRollup`;

const normalizePr = (pr) => ({
  state: String(pr?.state || '').toUpperCase(),
  url: String(pr?.url || ''),
  number: Number(pr?.number) || null,
  isDraft: pr?.isDraft === true,
  mergeable: normalizeMergeable(pr?.mergeable),
});

const VERDICT_FIELDS = 'isDraft,reviewDecision,mergeable,statusCheckRollup';

const ghWatchFailure = (r) => {
  const text = String(r?.stderr || '').toLowerCase();
  if (/rate.?limit|secondary rate|abuse detection/.test(text)) return 'rate-limit';
  if (/\bauth(?:entication|orization)?\b|credential|login|\b40[13]\b|resource not accessible/.test(text)) return 'auth';
  return 'failed';
};
const pageOk = (p) => p && typeof p.hasNextPage === 'boolean'
  && (!p.hasNextPage || (typeof p.endCursor === 'string' && p.endCursor));

const CHECK_SUITE_FIELDS = 'checkSuite{databaseId workflowRun{event createdAt workflow{databaseId name}}}';
const BASE_TARGET = `target{oid ... on Commit{statusCheckRollup{contexts(first:100){nodes{__typename ... on CheckRun{name status conclusion startedAt completedAt ${CHECK_SUITE_FIELDS}} ... on StatusContext{context state createdAt}}}}}}`;
const WATCH_QUERY = `query PrWatch($owner:String!,$repo:String!,$number:Int!,$headRef:String!,$contextsCursor:String,$threadsCursor:String,$commentsCursor:String,$reviewsCursor:String,$withContexts:Boolean!,$withThreads:Boolean!,$withComments:Boolean!,$withReviews:Boolean!,$withBase:Boolean!){repository(owner:$owner,name:$repo){pullRequest(number:$number){url state headRefName headRefOid baseRefName baseRefOid mergeable author{login} statusCheckRollup{contexts(first:100,after:$contextsCursor) @include(if:$withContexts){nodes{__typename ... on CheckRun{databaseId name status conclusion startedAt completedAt detailsUrl isRequired(pullRequestNumber:$number) ${CHECK_SUITE_FIELDS}} ... on StatusContext{context state createdAt targetUrl isRequired(pullRequestNumber:$number)}} pageInfo{hasNextPage endCursor}}} reviewThreads(first:100,after:$threadsCursor) @include(if:$withThreads){nodes{id isResolved comments(first:100){nodes{databaseId body author{login} authorAssociation} pageInfo{hasNextPage endCursor}}} pageInfo{hasNextPage endCursor}} issueComments:comments(first:100,after:$commentsCursor) @include(if:$withComments){nodes{databaseId body createdAt lastEditedAt updatedAt isMinimized author{login} authorAssociation} pageInfo{hasNextPage endCursor}} reviews(first:100,after:$reviewsCursor) @include(if:$withReviews){nodes{databaseId body state author{login} authorAssociation} pageInfo{hasNextPage endCursor}} baseRef @include(if:$withBase){compare(headRef:$headRef){behindBy} ${BASE_TARGET}}}}}`;
const BASE_CHECKS_QUERY = `query PrBaseChecks($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){baseRefName baseRef{${BASE_TARGET}}}}}`;
const PROVENANCE_QUERY = `query PrCheckProvenance($owner:String!,$repo:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$repo){pullRequest(number:$number){commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100,after:$cursor){nodes{... on CheckRun{databaseId ${CHECK_SUITE_FIELDS}}} pageInfo{hasNextPage endCursor}}}}}}}}}`;
const COMMENTS_QUERY = `query PrWatchComments($threadId:ID!,$commentsCursor:String){node(id:$threadId){... on PullRequestReviewThread{comments(first:100,after:$commentsCursor){nodes{databaseId body author{login} authorAssociation} pageInfo{hasNextPage endCursor}}}}}`;

export function createGithubPr({ run, ghRead, ghWrite, ghUsable, hasGh }) {
  async function createPr({ projectDir, base, head, title, body = '', repo = null, headOwner = null, draft = false }) {
    const headRef = prHeadRef(head, headOwner);
    const repoArgs = repo ? ['--repo', repo] : [];
    const args = ['pr', 'create', ...repoArgs, '--base', base, '--head', headRef,
      '--title', title || head, '--body', body || title || head, ...(draft === true ? ['--draft'] : [])];
    const cred = await githubEnv('write', { repo: ownerRepo(repo) });
    if (cred.error) return { ok: false, error: cred.error };
    const r = await ghWrite('graphql', args, { cwd: projectDir, env: cred.env });
    if (r.ok) {
      const url = (r.stdout.trim().split(/\r?\n/).pop() || '').trim();
      return { ok: true, url, existed: false };
    }
    if (/already exists/i.test(r.stderr || '')) {
      const v = await run('gh', ['pr', 'view', headRef, ...repoArgs, '--json', 'url', '-q', '.url'], { cwd: projectDir, env: (await githubEnv('read', { readAsPerson: true, repo: ownerRepo(repo) })).env });
      if (v.ok && v.stdout.trim()) return { ok: true, url: v.stdout.trim(), existed: true };
      const m = /https?:\/\/\S+\/pull\/\d+/.exec(r.stderr || '');
      if (m) return { ok: true, url: m[0], existed: true };
    }
    return { ok: false, error: (r.stderr || '').trim() || `gh exited ${r.code}` };
  }

  async function prMergeable({ projectDir, head, repo = null, headOwner = null, prUrl = null }) {
    if (!(await ghUsable())) return 'UNKNOWN';
    const selector = prUrl || (head ? prHeadRef(head, headOwner) : '');
    if (!selector) return 'UNKNOWN';
    const repoArgs = !prUrl && repo ? ['--repo', repo] : [];
    const r = await ghRead('graphql', ['pr', 'view', selector, ...repoArgs, '--json', 'mergeable', '-q', '.mergeable'], { cwd: projectDir, env: (await githubEnv('read', { repo: prUrl ? ownerRepoOfPrUrl(prUrl) : ownerRepo(repo) })).env });
    if (!r.ok) return 'UNKNOWN';
    return normalizeMergeable(r.stdout.trim());
  }

  async function baseFailing({ projectDir, prUrl }) {
    const p = parseGithubPrUrl(prUrl, { lenient: true });
    if (!p) return { base: null, failing: [] };
    const q = await watchGraphql(BASE_CHECKS_QUERY, { owner: p.owner, repo: p.repo, number: p.number }, { projectDir, repo: `${p.owner}/${p.repo}` });
    const pr = q.ok ? q.data?.repository?.pullRequest : null;
    return { base: pr?.baseRefName || null, failing: pr ? baseChecks(pr.baseRef).failing : [] };
  }

  async function checkProvenanceRead({ projectDir, prUrl }) {
    try {
      const p = parseGithubPrUrl(prUrl, { lenient: true });
      if (!p) return null;
      const out = new Map();
      let cursor = null;
      for (let page = 0; page < 5; page++) {
        const q = await watchGraphql(PROVENANCE_QUERY, { owner: p.owner, repo: p.repo, number: p.number, cursor }, { projectDir, repo: `${p.owner}/${p.repo}` });
        const commits = q.ok ? q.data?.repository?.pullRequest?.commits?.nodes : null;
        const conn = Array.isArray(commits) ? commits[commits.length - 1]?.commit?.statusCheckRollup?.contexts : null;
        if (!conn || !Array.isArray(conn.nodes) || !pageOk(conn.pageInfo)) return page === 0 ? null : out;
        for (const n of conn.nodes) if (n && (typeof n.databaseId === 'number' || typeof n.databaseId === 'string') && n.checkSuite) out.set(String(n.databaseId), n);
        if (!conn.pageInfo.hasNextPage) break;
        cursor = conn.pageInfo.endCursor;
      }
      return out;
    } catch { return null; }
  }

  async function withProvenanceIfNeeded(items, { projectDir, prUrl }) {
    const ids = provenanceCandidates(items);
    if (!ids.size) return items;
    const repo = ownerRepoOfPrUrl(prUrl) || '';
    const known = new Map();
    for (const id of ids) {
      const k = `${repo}#${id}`;
      const n = provenanceCache.get(k);
      if (n) { provenanceCache.delete(k); provenanceCache.set(k, n); known.set(id, n); }
    }
    if (known.size < ids.size) {
      for (const [id, n] of (await checkProvenanceRead({ projectDir, prUrl })) || []) {
        if (!completeProvenance(n)) continue;
        known.set(id, n);
        provenanceCache.set(`${repo}#${id}`, n);
        if (provenanceCache.size > PROVENANCE_CACHE_MAX) provenanceCache.delete(provenanceCache.keys().next().value);
      }
    }
    return withCheckProvenance(items, known);
  }

  async function prChecks({ projectDir, prUrl }) {
    const repo = ownerRepoOfPrUrl(prUrl);
    if (!repo || !(await ghUsable())) return null;
    try {
      const [r, base] = await Promise.all([
        ghRead('graphql', ['pr', 'view', prUrl, '--json', 'mergeable,mergeStateStatus,reviewDecision,isDraft,statusCheckRollup'],
          { cwd: projectDir, env: (await githubEnv('read', { repo })).env }),
        baseFailing({ projectDir, prUrl }).catch(() => ({ base: null, failing: [] })),
      ]);
      if (!r.ok) return null;
      const v = JSON.parse(r.stdout);
      const checks = rollupChecks(await withProvenanceIfNeeded(v.statusCheckRollup || [], { projectDir, prUrl }), { baseFailing: base.failing });
      const mergeable = normalizeMergeable(v.mergeable);
      return { checks, mergeable, base: base.base,
        status: prMergeStatus({ checks, mergeable, mergeState: v.mergeStateStatus, reviewDecision: v.reviewDecision, draft: v.isDraft === true, base: base.base }) };
    } catch { return null; }
  }

  async function openPrVerdict(projectDir, url) {
    const v = await ghRead('graphql', ['pr', 'view', url, '--json', VERDICT_FIELDS], { cwd: projectDir, env: (await githubEnv('read', { repo: ownerRepoOfPrUrl(url) })).env });
    if (!v.ok) return null;
    let obj;
    try { obj = JSON.parse(v.stdout || 'null'); } catch { return null; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return prVerdictOf(obj);
    return prVerdictOf({ ...obj, statusCheckRollup: await withProvenanceIfNeeded(obj.statusCheckRollup || [], { projectDir, prUrl: url }) });
  }

  async function lookup({ projectDir, searchTarget, prUrl = null, withVerdict = false, includeClosed = false }) {
    if (!(await ghUsable())) return { ok: false, reason: 'gh-unavailable' };
    const done = async (pr) => ({ ok: true, pr: withVerdict && pr.state === 'OPEN' ? { ...pr, verdict: await openPrVerdict(projectDir, pr.url) } : pr });
    const limited = (r) => ({ ok: false, reason: 'rate-limited', retryAt: r.rateLimited.until });
    let closedAtUrl = null;
    let viewFailed = false;
    if (prUrl) {
      const env = (await githubEnv('read', { repo: ownerRepoOfPrUrl(prUrl) })).env;
      const view = (fields) => ghRead('graphql', ['pr', 'view', prUrl, '--json', fields], { cwd: projectDir, env });
      let withChecks = withVerdict;
      let v = await view(withChecks ? PR_WITH_VERDICT_FIELDS : PR_FIELDS);
      if (withChecks && !v.ok && !v.rateLimited) { withChecks = false; v = await view(PR_FIELDS); }
      if (v.rateLimited) return limited(v);
      let obj = null;
      if (v.ok) { try { obj = JSON.parse(v.stdout || 'null'); } catch { obj = null; } }
      if (obj && typeof obj === 'object' && !Array.isArray(obj) && obj.url) {
        const pr = normalizePr(obj);
        if (pr.state === 'OPEN' && withVerdict) {
          const verdict = withChecks ? prVerdictOf({ ...obj, statusCheckRollup: await withProvenanceIfNeeded(obj.statusCheckRollup || [], { projectDir, prUrl }) }) : null;
          return { ok: true, pr: { ...pr, verdict } };
        }
        if (pr.state === 'OPEN' || pr.state === 'MERGED') return { ok: true, pr };
        if (pr.state === 'CLOSED') closedAtUrl = pr;
      } else viewFailed = true;
    }
    const { head, owner } = await searchTarget();
    const r = await ghRead(
      'graphql',
      ['pr', 'list', '--head', head, '--state', 'all', '--json', owner ? `${PR_FIELDS},headRepositoryOwner` : PR_FIELDS, '--limit', '30'],
      { cwd: projectDir, env: (await githubEnv('read', { repo: null })).env },
    );
    if (r.rateLimited) return limited(r);
    if (!r.ok) return { ok: false, reason: 'gh-failed' };
    let arr;
    try { arr = JSON.parse(r.stdout || '[]'); } catch { arr = null; }
    if (!Array.isArray(arr)) return { ok: false, reason: 'gh-bad-output' };
    const ownedByUpstream = (p) => String(p?.headRepositoryOwner?.login || '').toLowerCase() === owner.toLowerCase();
    const norm = (owner ? arr.filter(ownedByUpstream) : arr).map(normalizePr);
    const live = norm.find((p) => p.state === 'OPEN') || norm.find((p) => p.state === 'MERGED');
    if (live) return done(live);
    if (viewFailed) {
      closedAtUrl = norm.find((p) => p.url === prUrl) || null;
      if (!closedAtUrl) return { ok: false, reason: 'gh-failed' };
    }
    return { ok: true, pr: includeClosed ? (closedAtUrl || norm.find((p) => p.state === 'CLOSED') || null) : null };
  }

  async function prLifecycleState({ projectDir, prUrl }) {
    if (!(await ghUsable())) return null;
    const v = await ghRead('graphql', ['pr', 'view', prUrl, '--json', 'state'],
      { cwd: projectDir, env: (await githubEnv('read', { repo: ownerRepoOfPrUrl(prUrl) })).env });
    if (!v.ok) return null;
    try { const s = JSON.parse(v.stdout || 'null')?.state; return ['OPEN', 'MERGED', 'CLOSED'].includes(s) ? s : null; } catch { return null; }
  }

  async function prBaseOf({ projectDir, prUrl }) {
    if (!(await ghUsable())) return { ok: false, reason: 'gh-unavailable' };
    const r = await ghRead('graphql', ['pr', 'view', prUrl, '--json', 'baseRefName', '-q', '.baseRefName'],
      { cwd: projectDir || undefined, env: (await githubEnv('read', { repo: ownerRepoOfPrUrl(prUrl) })).env });
    if (r.rateLimited) return { ok: false, reason: 'rate-limited', retryAt: r.rateLimited.until };
    const name = r.ok ? String(r.stdout || '').trim() : '';
    return name ? { ok: true, base: name } : { ok: false, reason: 'failed' };
  }

  async function watchGraphql(query, vars, { projectDir, repo, role = 'read' }) {
    const cred = await githubEnv(role, { repo });
    if (cred.error) return { ok: false, class: 'auth', error: cred.error };
    const args = ['api', 'graphql', '-f', `query=${query}`];
    for (const [k, v] of Object.entries(vars)) {
      if (v == null) continue;
      if (typeof v === 'string') args.push('-f', `${k}=${v}`);
      else if (typeof v === 'boolean') args.push('-F', `${k}=${v ? 'true' : 'false'}`);
      else if (Number.isSafeInteger(v)) args.push('-F', `${k}=${v}`);
      else return { ok: false, class: 'failed', error: `GraphQL variable ${k} has an unsupported type` };
    }
    const r = await (role === 'read' ? ghRead : ghWrite)('graphql', args, { cwd: projectDir, env: cred.env });
    if (!r.ok) return { ok: false, class: ghWatchFailure(r), error: (r.stderr || '').trim() || `gh exited ${r.code}` };
    let body; try { body = JSON.parse(r.stdout); } catch { return { ok: false, class: 'failed', error: 'GitHub returned invalid JSON' }; }
    if (!body || (Array.isArray(body.errors) && body.errors.length)) return { ok: false, class: 'failed', error: 'GitHub GraphQL returned errors' };
    return { ok: true, data: body.data };
  }

  async function prWatchSnapshot({ projectDir, prUrl } = {}) {
    const p = parseGithubPrUrl(prUrl, { lenient: true });
    if (!p) return { ok: false, class: 'failed', error: 'invalid GitHub pull request URL' };
    const repo = `${p.owner}/${p.repo}`;
    const cursor = { contexts: null, threads: null, comments: null, reviews: null };
    const open = { contexts: true, threads: true, comments: true, reviews: true };
    const contexts = []; const threads = []; const comments = []; const reviews = []; let facts = null;
    for (let pages = 0; pages < 100; pages++) {
      const q = await watchGraphql(WATCH_QUERY, { owner: p.owner, repo: p.repo, number: p.number,
        headRef: `refs/pull/${p.number}/head`, contextsCursor: cursor.contexts, threadsCursor: cursor.threads, commentsCursor: cursor.comments, reviewsCursor: cursor.reviews,
        withContexts: open.contexts, withThreads: open.threads, withComments: open.comments, withReviews: open.reviews, withBase: pages === 0 }, { projectDir, repo });
      if (!q.ok) return q;
      const pr = q.data?.repository?.pullRequest;
      if (!pr || typeof pr.state !== 'string' || typeof pr.headRefName !== 'string' || typeof pr.headRefOid !== 'string') return { ok: false, class: 'failed', error: 'malformed GitHub snapshot' };
      if (!facts) {
        const base = baseChecks(pr.baseRef);
        facts = { url: pr.url || p.url, state: pr.state, branch: pr.headRefName, headSha: pr.headRefOid, author: pr.author || null,
          base: pr.baseRefName || null, baseSha: pr.baseRef?.target?.oid || pr.baseRefOid || null, mergeable: normalizeMergeable(pr.mergeable),
          behindBy: Number(pr.baseRef?.compare?.behindBy) || 0,
          baseFailing: base.failing, basePassing: base.passing, basePending: base.pending, baseSettled: base.settled };
      }
      const done = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
      const cc = !open.contexts || pr.statusCheckRollup === null ? done : pr.statusCheckRollup?.contexts;
      const tt = open.threads ? pr.reviewThreads : done; const ii = open.comments && pr.issueComments ? pr.issueComments : done;
      const rr = open.reviews ? pr.reviews : done;
      if (!cc || !Array.isArray(cc.nodes) || !pageOk(cc.pageInfo) || !tt || !Array.isArray(tt.nodes) || !pageOk(tt.pageInfo)
        || !ii || !Array.isArray(ii.nodes) || !pageOk(ii.pageInfo) || !rr || !Array.isArray(rr.nodes) || !pageOk(rr.pageInfo)) return { ok: false, class: 'failed', error: 'malformed GitHub pagination' };
      for (const c of cc.nodes) {
        if (typeof c.isRequired !== 'boolean') return { ok: false, class: 'failed', error: 'GitHub omitted isRequired' };
        if (c.__typename === 'StatusContext') { contexts.push({ ...c, type: 'status', headSha: facts.headSha }); continue; }
        const { checkSuite, ...checkRun } = c;
        contexts.push({ ...checkRun, type: 'check', runEvent: checkSuite?.workflowRun?.event || null, workflowName: checkSuite?.workflowRun?.workflow?.name || null,
          suiteId: checkSuite?.databaseId ?? null, workflowId: checkSuite?.workflowRun?.workflow?.databaseId ?? null,
          runCreatedAt: checkSuite?.workflowRun?.createdAt ?? null });
      }
      for (const t of tt.nodes) {
        if (!t?.id || !t.comments || !Array.isArray(t.comments.nodes) || !pageOk(t.comments.pageInfo)) return { ok: false, class: 'failed', error: 'malformed review thread' };
        threads.push({ nodeId: t.id, isResolved: !!t.isResolved, comments: [...t.comments.nodes], _page: t.comments.pageInfo });
      }
      reviews.push(...rr.nodes);
      for (const t of ii.nodes) if (t?.databaseId != null && t?.body != null) comments.push(t);
      for (const [k, conn] of [['contexts', cc], ['threads', tt], ['comments', ii], ['reviews', rr]]) {
        if (!open[k]) continue;
        open[k] = conn.pageInfo.hasNextPage;
        if (open[k]) cursor[k] = conn.pageInfo.endCursor;
      }
      if (!open.contexts && !open.threads && !open.comments && !open.reviews) break;
      if (pages === 99) return { ok: false, class: 'failed', error: 'GitHub pagination ceiling exceeded' };
    }
    for (const thread of threads) {
      let cursor = thread._page.hasNextPage ? thread._page.endCursor : null;
      for (let pages = 0; cursor && pages < 100; pages++) {
        const q = await watchGraphql(COMMENTS_QUERY, { threadId: thread.nodeId, commentsCursor: cursor }, { projectDir, repo });
        if (!q.ok) return q;
        const c = q.data?.node?.comments;
        if (!c || !Array.isArray(c.nodes) || !pageOk(c.pageInfo)) return { ok: false, class: 'failed', error: 'malformed review comments' };
        thread.comments.push(...c.nodes); cursor = c.pageInfo.hasNextPage ? c.pageInfo.endCursor : null;
        if (pages === 99 && cursor) return { ok: false, class: 'failed', error: 'GitHub pagination ceiling exceeded' };
      }
      delete thread._page;
    }
    return { ok: true, pr: { ...facts, contexts, threads, comments, reviews } };
  }

  async function failedBuildLog({ projectDir, prUrl, databaseId } = {}) {
    const p = parseGithubPrUrl(prUrl, { lenient: true }); if (!p || !databaseId) return { ok: false, class: 'failed', error: 'invalid job log request' };
    const repo = `${p.owner}/${p.repo}`; const cred = await githubEnv('read', { repo });
    if (cred.error) return { ok: false, class: 'auth', error: cred.error };
    const r = await ghRead('core', ['run', 'view', '--job', String(databaseId), '--log-failed', '--repo', repo], { cwd: projectDir, env: cred.env });
    if (!r.ok) return { ok: false, class: ghWatchFailure(r), error: (r.stderr || '').trim() || `gh exited ${r.code}` };
    const text = String(r.stdout || '').replace(/(?<![^\n])[^\t\n]*\t[^\t\n]*\t\uFEFF?(?:\d{4}-\d\d-\d\dT[\d:.]+Z ?)?/g, '');
    return { ok: true, text: ciLogTail(jobPart(text)) };
  }

  async function watchMutation({ projectDir, prUrl, query, vars }) {
    const p = parseGithubPrUrl(prUrl, { lenient: true }); if (!p) return { ok: false, class: 'failed', error: 'invalid GitHub pull request URL' };
    return watchGraphql(query, vars, { projectDir, repo: `${p.owner}/${p.repo}`, role: 'write' });
  }
  async function replyToThread({ projectDir, prUrl, threadId, body } = {}) {
    const r = await watchMutation({ projectDir, prUrl, query: 'mutation($threadId:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId,body:$body}){comment{id}}}', vars: { threadId, body } });
    return r.ok ? { ok: true } : r;
  }
  async function prComment({ projectDir, prUrl, body } = {}) {
    const p = parseGithubPrUrl(prUrl, { lenient: true }); if (!p) return { ok: false, class: 'failed', error: 'invalid GitHub pull request URL' };
    const repo = `${p.owner}/${p.repo}`; const cred = await githubEnv('write', { repo });
    if (cred.error) return { ok: false, class: 'auth', error: cred.error };
    const r = await ghWrite('graphql', ['pr', 'comment', String(p.number), '--repo', repo, '--body', String(body || '')], { cwd: projectDir, env: cred.env });
    return r.ok ? { ok: true } : { ok: false, class: ghWatchFailure(r), error: (r.stderr || '').trim() || `gh exited ${r.code}` };
  }

  const available = async () => ((await hasGh()) ? { ok: true } : { ok: false, reason: 'GitHub CLI (gh) is not available' });

  return { available, forkRefusal: null, createPr, lookup, prMergeable, prLifecycleState, prBaseOf, prChecks,
    prWatchSnapshot, failedBuildLog, replyToThread, prComment };
}
