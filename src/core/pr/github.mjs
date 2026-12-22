// src/core/pr/github.mjs
// GitHub PR adapter over the GitHub CLI (gh), the sibling of pr/azure.mjs, pr/bitbucket.mjs and pr/bitbucket-server.mjs.
// github.com and every host without an adapter of its own go through it. git-info.mjs makes the one instance
// (createGithubPr) and hands it its runner and limit gate, so a scripted runner sees every gh call here too. Nothing
// here may import git-info back: that would be a cycle.
// The first part is pure: how checks, verdicts and CI logs read. The REST hosts answer through it as well.
import { githubEnv } from '../github-credentials.mjs';
import { redactBrokerTokens } from '../redact.mjs';
import { redactAskText } from '../ask/redact.mjs';
import { parseGithubPrUrl } from '../../shared/github-remote.mjs';

/** "owner/name" of a github.com PR URL, or null. */
export const ownerRepoOfPrUrl = (url) => { const p = parseGithubPrUrl(url, { lenient: true }); return p && `${p.owner}/${p.repo}`; };

/** "owner/name" from gh's `[HOST/]OWNER/REPO`, or null. */
export const ownerRepo = (repo) => (repo ? String(repo).split('/').slice(-2).join('/') : null);

/** gh's PR selector for a head branch: `owner:branch` for a cross-repo head, else bare. */
export function prHeadRef(head, headOwner) {
  return headOwner ? `${headOwner}:${head}` : head;
}

/** Normalize gh's `mergeable` / `mergeStateStatus` to MERGEABLE | CONFLICTING | UNKNOWN. */
export function normalizeMergeable(raw) {
  const s = String(raw || '').toUpperCase();
  if (s === 'MERGEABLE' || s === 'CLEAN') return 'MERGEABLE';
  if (s === 'CONFLICTING' || s === 'DIRTY') return 'CONFLICTING';
  return 'UNKNOWN';
}

/** The list's CI verdict for one open PR, from `gh pr view --json` output. */
export function prVerdictOf(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;   // a catch-all stub's list JSON is no verdict
  const c = rollupChecks(obj.statusCheckRollup || []);
  return { draft: !!obj.isDraft, reviewDecision: obj.reviewDecision || null, mergeable: normalizeMergeable(obj.mergeable),
    checks: { state: c.state, total: c.total, failed: c.failed, pending: c.pending } };
}

const CHECK_FAILED = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);

const workflowOf = (c) => c?.workflowName || c?.checkSuite?.workflowRun?.workflow?.name || '';
const cancelled = (c) => String(c?.conclusion || '').toUpperCase() === 'CANCELLED';
const checkStamp = (c) => Date.parse(c.startedAt || c.completedAt || c.createdAt || '');

/**
 * Drops the CANCELLED runs a later run of the same check superseded, as GitHub's merge box hides them. A check's
 * identity is its workflow and name for a CheckRun (the name alone when the item names no workflow) and its context
 * for a StatusContext. A CANCELLED entry is dropped when another entry of the identity is not CANCELLED and did not
 * start before it; when either lacks a timestamp (a queued run has none yet), any such entry is enough. Nothing
 * else is ever dropped, so a failure always counts, even when another run of the same name passed (a workflow run
 * for both `push` and `pull_request`, or two apps posting one name). A lone CANCELLED run stays. Entries without a
 * name pass through; order is kept.
 */
export function latestChecks(items) {
  const list = Array.isArray(items) ? items : [];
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

/**
 * Fold gh's `statusCheckRollup` (CheckRun and StatusContext items) into one PR-level answer:
 * `failing` when any check failed, else `pending` while any still runs, else `passing`;
 * `none` when the PR has no checks that ran. Skipped checks are counted apart (`skipped`, not in
 * `total`), as GitHub lists them; neutral and stale checks count as passed. A failed check whose name
 * also fails on the base branch head (`baseFailing`) is not the PR's: it counts as `inherited`, not `failed`.
 */
export function rollupChecks(items, { baseFailing = [] } = {}) {
  const out = { state: 'none', total: 0, failed: 0, pending: 0, skipped: 0, inherited: 0 };
  const inherited = new Set(baseFailing);
  for (const c of latestChecks(items)) {
    const status = c?.__typename === 'StatusContext'
      ? String(c.state || '').toUpperCase()                     // SUCCESS | PENDING | EXPECTED | FAILURE | ERROR
      : String(c?.status || '').toUpperCase() === 'COMPLETED' ? String(c.conclusion || '').toUpperCase() : 'PENDING';
    if (status === 'SKIPPED') { out.skipped += 1; continue; }
    out.total += 1;
    if (CHECK_FAILED.has(status)) out[inherited.has(c.name || c.context) ? 'inherited' : 'failed'] += 1;
    else if (status === 'PENDING' || status === 'EXPECTED') out.pending += 1;
  }
  if (out.failed) out.state = 'failing';
  else if (out.pending) out.state = 'pending';
  else if (out.total) out.state = 'passing';
  return out;
}

const checksLabel = (c, base) => {
  const n = c.inherited || 0;
  const main = c.state === 'failing' ? `${c.failed} of ${c.total} check${c.total === 1 ? '' : 's'} failed`
    : c.state === 'pending' ? `Checks running · ${c.total - c.pending} of ${c.total} done`
      : c.state === 'passing' ? (n ? `${c.total - n} of ${c.total} checks passed` : c.total === 1 ? 'Check passed' : `All ${c.total} checks passed`) : '';
  const withSkipped = main && c.skipped ? `${main}, ${c.skipped} skipped` : main;
  return withSkipped && n ? `${withSkipped} · ${n} also failing on ${base || 'the base branch'}` : withSkipped;
};

/**
 * The PR's one-line verdict, in the order GitHub's merge box weighs it: draft, conflicts, changes
 * requested, failing or running checks, review required, behind the base, blocked by branch rules,
 * then ready to merge. `detail` is the checks line when the verdict is about something else; `base`
 * names the base branch in it ("· 2 also failing on dev").
 * tone: ok | run (checks running) | wait (on a person or the base) | bad | none. GitHub computes mergeStateStatus lazily; UNKNOWN falls back to the checks.
 */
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

/** The base branch head's checks by name: `failing` (completed, not passing: a PR failing the same
 *  check inherited it), `passing`, `pending` (still running), and `settled` when nothing runs. Only the
 *  first 100 contexts (best effort). */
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
/** The longest suffix of `text` that fits in `max` UTF-8 bytes: a log's failure is at its end. */
export function tailBytes(text, max) {
  const buf = Buffer.from(String(text || ''));
  return buf.length <= max ? buf.toString() : buf.subarray(buf.length - max).toString().replace(/^\ufffd+/, '');
}
/** The end of a CI log as it goes into a fix run's prompt and its record: every credential shape a step may print is
 *  masked, the broker's spawn tokens included. A log has no size limit, so only its last part is read; that part is
 *  larger than what is kept, starts at a line (else at a word) and is redacted before the last cut, so no credential is
 *  split at the edge of what is kept. */
export function ciLogTail(text) {
  let part = tailBytes(text, 4 * PR_WATCH_LOG_BYTES);
  if (part.length < text.length) {
    const spare = part.slice(0, -PR_WATCH_LOG_BYTES);
    const line = spare.indexOf('\n');
    part = part.slice((line >= 0 ? line : spare.search(/\s/)) + 1);
    // A private key whose first line was left out: give it one, or its body would be no key block to the redactor.
    const end = part.search(/-----END [A-Z ]*PRIVATE KEY-----/);
    const begin = part.search(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
    if (end >= 0 && (begin < 0 || begin > end)) part = `-----BEGIN PRIVATE KEY-----\n${part}`;
  }
  return tailBytes(redactAskText(redactBrokerTokens(part)), PR_WATCH_LOG_BYTES);
}
/** What explains a failed job: without the runner's setup (through "Complete job name:") and the
 *  post-job cleanup, which gh prints whole when it cannot map steps. */
function jobPart(text) {
  let lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('Complete job name: '));
  if (start >= 0) lines = lines.slice(start + 1);
  const post = lines.findIndex((l) => l === 'Post job cleanup.');
  if (post >= 0) lines = lines.slice(0, post);
  return lines.join('\n').trim();
}

// The PR fields a branch lookup reads. `isDraft` and `mergeable` ride the same call, so the
// Runs list's PR glyph (draft, conflicts) costs no extra gh call per PR.
const PR_FIELDS = 'number,state,url,isDraft,mergeable';
// A recorded PR read for a caller that wants the verdict: one view answers both.
const PR_WITH_VERDICT_FIELDS = `${PR_FIELDS},reviewDecision,statusCheckRollup`;

const normalizePr = (pr) => ({
  state: String(pr?.state || '').toUpperCase(),
  url: String(pr?.url || ''),
  number: Number(pr?.number) || null,
  isDraft: pr?.isDraft === true,
  mergeable: normalizeMergeable(pr?.mergeable),
});

const VERDICT_FIELDS = 'isDraft,reviewDecision,mergeable,statusCheckRollup';

// stderr only: stdout can carry a GraphQL payload whose fields ("author") read like an auth failure.
const ghWatchFailure = (r) => {
  const text = String(r?.stderr || '').toLowerCase();
  if (/rate.?limit|secondary rate|abuse detection/.test(text)) return 'rate-limit';
  if (/\bauth(?:entication|orization)?\b|credential|login|\b40[13]\b|resource not accessible/.test(text)) return 'auth';
  return 'failed';
};
const pageOk = (p) => p && typeof p.hasNextPage === 'boolean'
  && (!p.hasNextPage || (typeof p.endCursor === 'string' && p.endCursor));

// The base branch head's checks: shared by the watch snapshot and the PR card's checks line (prChecks),
// so both tell the PR's own failures from the base's with the same fields.
const BASE_TARGET = 'target{oid ... on Commit{statusCheckRollup{contexts(first:100){nodes{__typename ... on CheckRun{name status conclusion startedAt completedAt checkSuite{workflowRun{workflow{name}}}} ... on StatusContext{context state createdAt}}}}}}';
// `compare` against refs/pull/<n>/head (it lives in the base repository, fork or not): behindBy is how
// many base commits the PR lacks.
const WATCH_QUERY = `query PrWatch($owner:String!,$repo:String!,$number:Int!,$headRef:String!,$contextsCursor:String,$threadsCursor:String,$commentsCursor:String,$reviewsCursor:String,$withContexts:Boolean!,$withThreads:Boolean!,$withComments:Boolean!,$withReviews:Boolean!,$withBase:Boolean!){repository(owner:$owner,name:$repo){pullRequest(number:$number){url state headRefName headRefOid baseRefName baseRefOid mergeable author{login} statusCheckRollup{contexts(first:100,after:$contextsCursor) @include(if:$withContexts){nodes{__typename ... on CheckRun{databaseId name status conclusion startedAt completedAt detailsUrl isRequired(pullRequestNumber:$number) checkSuite{workflowRun{event workflow{name}}}} ... on StatusContext{context state createdAt targetUrl isRequired(pullRequestNumber:$number)}} pageInfo{hasNextPage endCursor}}} reviewThreads(first:100,after:$threadsCursor) @include(if:$withThreads){nodes{id isResolved comments(first:100){nodes{databaseId body author{login} authorAssociation} pageInfo{hasNextPage endCursor}}} pageInfo{hasNextPage endCursor}} issueComments:comments(first:100,after:$commentsCursor) @include(if:$withComments){nodes{databaseId body createdAt lastEditedAt updatedAt isMinimized author{login} authorAssociation} pageInfo{hasNextPage endCursor}} reviews(first:100,after:$reviewsCursor) @include(if:$withReviews){nodes{databaseId body state author{login} authorAssociation} pageInfo{hasNextPage endCursor}} baseRef @include(if:$withBase){compare(headRef:$headRef){behindBy} ${BASE_TARGET}}}}}`;
const BASE_CHECKS_QUERY = `query PrBaseChecks($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){baseRefName baseRef{${BASE_TARGET}}}}}`;
const COMMENTS_QUERY = `query PrWatchComments($threadId:ID!,$commentsCursor:String){node(id:$threadId){... on PullRequestReviewThread{comments(first:100,after:$commentsCursor){nodes{databaseId body author{login} authorAssociation} pageInfo{hasNextPage endCursor}}}}}`;

/**
 * The adapter over gh. `run(cmd, args, opts)` is the plain runner; `ghRead(resource, args, opts)` and
 * `ghWrite(resource, args, opts)` are it behind the host's limit window; `hasGh()` says whether gh is installed;
 * `ghUsable()` answers without asking gh while no REST host is configured (then a missing gh fails by itself).
 */
export function createGithubPr({ run, ghRead, ghWrite, ghUsable, hasGh }) {
  /**
   * Open a PR with `gh pr create`. `repo` ([HOST/]OWNER/REPO) targets the base
   * repository explicitly — gh's non-interactive default prefers a remote named
   * `upstream` over `origin`, so an omitted --repo can land a PR in the wrong repo.
   * `headOwner` (the push remote's owner) selects the cross-repo `owner:branch`
   * head; leave it null when the branch lives in `repo` itself — gh matches PRs by
   * head LABEL, so the form must agree with where the branch actually is.
   * On "already exists", recover the open PR's URL via `gh pr view` with the same
   * selector + repo, else from the URL gh prints on the last stderr line.
   * `draft` adds `--draft` (a new PR only; an existing one is recovered as-is).
   * Returns { ok, url, existed } | { ok:false, error }.
   */
  async function createPr({ projectDir, base, head, title, body = '', repo = null, headOwner = null, draft = false }) {
    const headRef = prHeadRef(head, headOwner);
    const repoArgs = repo ? ['--repo', repo] : [];
    const args = ['pr', 'create', ...repoArgs, '--base', base, '--head', headRef,
      '--title', title || head, '--body', body || title || head, ...(draft === true ? ['--draft'] : [])];
    const cred = await githubEnv('write', { repo: ownerRepo(repo) });
    if (cred.error) return { ok: false, error: cred.error };
    const r = await ghWrite('graphql', args, { cwd: projectDir, env: cred.env });
    if (r.ok) {
      // gh prints the PR URL as the last stdout line.
      const url = (r.stdout.trim().split(/\r?\n/).pop() || '').trim();
      return { ok: true, url, existed: false };
    }
    if (/already exists/i.test(r.stderr || '')) {
      // The person's own pull request, found as them ("push as me" reads, opt-in). Every other read of
      // GitHub (status, checks, chips, the watcher, ghApi) feeds shared views, caches or automations,
      // so it stays on worca's own credential.
      const v = await run('gh', ['pr', 'view', headRef, ...repoArgs, '--json', 'url', '-q', '.url'], { cwd: projectDir, env: (await githubEnv('read', { readAsPerson: true, repo: ownerRepo(repo) })).env });
      if (v.ok && v.stdout.trim()) return { ok: true, url: v.stdout.trim(), existed: true };
      // gh's message ends with the existing PR's URL ("… already exists:\n<url>");
      // use it when the view selector cannot resolve (e.g. a PR opened from another fork).
      const m = /https?:\/\/\S+\/pull\/\d+/.exec(r.stderr || '');
      if (m) return { ok: true, url: m[0], existed: true };
    }
    return { ok: false, error: (r.stderr || '').trim() || `gh exited ${r.code}` };
  }

  /**
   * Read mergeability. A `prUrl` is repo-agnostic (a fork PR lives in the BASE
   * repo, which need not be the cwd's default) and wins; else the head selector
   * (`owner:branch` when `headOwner`) scoped by `repo`. UNKNOWN on any failure.
   */
  async function prMergeable({ projectDir, head, repo = null, headOwner = null, prUrl = null }) {
    if (!(await ghUsable())) return 'UNKNOWN';
    const selector = prUrl || (head ? prHeadRef(head, headOwner) : '');
    if (!selector) return 'UNKNOWN';
    const repoArgs = !prUrl && repo ? ['--repo', repo] : [];
    const r = await ghRead('graphql', ['pr', 'view', selector, ...repoArgs, '--json', 'mergeable', '-q', '.mergeable'], { cwd: projectDir, env: (await githubEnv('read', { repo: prUrl ? ownerRepoOfPrUrl(prUrl) : ownerRepo(repo) })).env });
    if (!r.ok) return 'UNKNOWN';
    return normalizeMergeable(r.stdout.trim());
  }

  /** The names failing on a PR's base branch head and the base branch's name, read with the same fields
   *  as the watch snapshot. { base: null, failing: [] } on any failure: the line then counts every failure. */
  async function baseFailing({ projectDir, prUrl }) {
    const p = parseGithubPrUrl(prUrl, { lenient: true });
    if (!p) return { base: null, failing: [] };
    const q = await watchGraphql(BASE_CHECKS_QUERY, { owner: p.owner, repo: p.repo, number: p.number }, { projectDir, repo: `${p.owner}/${p.repo}` });
    const pr = q.ok ? q.data?.repository?.pullRequest : null;
    return { base: pr?.baseRefName || null, failing: pr ? baseChecks(pr.baseRef).failing : [] };
  }

  /** A github.com PR's checks rollup, mergeability and merge verdict: one gh pr view, plus the base
   *  branch head's failing checks so the line counts them apart. null on any failure. Never throws. */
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
      const checks = rollupChecks(v.statusCheckRollup, { baseFailing: base.failing });
      const mergeable = normalizeMergeable(v.mergeable);
      return { checks, mergeable, base: base.base,
        status: prMergeStatus({ checks, mergeable, mergeState: v.mergeStateStatus, reviewDecision: v.reviewDecision, draft: v.isDraft === true, base: base.base }) };
    } catch { return null; }
  }

  /** The OPEN PR's verdict by one extra `gh pr view` (merged PRs need none). Null on any failure: the chip keeps today's words. */
  async function openPrVerdict(projectDir, url) {
    const v = await ghRead('graphql', ['pr', 'view', url, '--json', VERDICT_FIELDS], { cwd: projectDir, env: (await githubEnv('read', { repo: ownerRepoOfPrUrl(url) })).env });
    if (!v.ok) return null;
    try { return prVerdictOf(JSON.parse(v.stdout || 'null')); } catch { return null; }
  }

  /**
   * Look up an existing PR for `head`, so the History UI can hide the Create-PR
   * button when a PR is already open or merged: { ok:true, pr } | { ok:false,
   * reason, retryAt? }. `pr` is { state, url, number, isDraft, mergeable } with
   * state ∈ { OPEN, MERGED }, or null when there is none. Never throws.
   * `mergeable` is normalized like prMergeable's (MERGEABLE | CONFLICTING | UNKNOWN).
   *
   * With a persisted `prUrl` (spec: later lookups use pr_url) the PR is read
   * directly via `gh pr view <url>` — repo-agnostic, so a cross-repo PR is found
   * even though `gh pr list` in the cwd would search the wrong repository. The
   * view answers a JSON OBJECT (the list answers an array — parsed separately).
   * The branch search runs for rows with no PR yet, when gh cannot read the URL
   * (deleted PR, network, unparseable output), or when the PR behind the URL is
   * CLOSED (unmerged) — a newer PR may exist for the branch. The list keeps the
   * BARE branch: `gh pr list --head owner:branch` matches nothing. It scans the
   * matches and selects by priority OPEN > MERGED, so a newer closed PR never
   * masks an older merged one; a closed-but-not-merged PR is ignored, unless
   * `includeClosed` asks for it as the last resort (the closed PR behind the URL,
   * else the branch's newest closed one): the Runs list draws a PR dropped
   * without merging, where every other caller reads "no PR" and offers Create.
   *
   * "No PR" needs every gh call the answer depends on to succeed: a failed or unparseable list, or a failed read of
   * the recorded PR with no live PR in the list, is a failure; a limit is `rate-limited` with `retryAt`. A failed
   * verdict is not (the PR comes back without `verdict`).
   */
  async function lookup({ projectDir, head, prUrl = null, withVerdict = false, includeClosed = false }) {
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
      // A credential that may read the PR but not its checks fails the whole view: read the PR alone.
      if (withChecks && !v.ok && !v.rateLimited) { withChecks = false; v = await view(PR_FIELDS); }
      if (v.rateLimited) return limited(v);
      let obj = null;
      if (v.ok) { try { obj = JSON.parse(v.stdout || 'null'); } catch { obj = null; } }
      if (obj && typeof obj === 'object' && !Array.isArray(obj) && obj.url) {
        const pr = normalizePr(obj);
        if (pr.state === 'OPEN' && withVerdict) return { ok: true, pr: { ...pr, verdict: withChecks ? prVerdictOf(obj) : null } };
        if (pr.state === 'OPEN' || pr.state === 'MERGED') return { ok: true, pr };
        // CLOSED: fall through to the branch search below; includeClosed's last resort.
        if (pr.state === 'CLOSED') closedAtUrl = pr;
      } else viewFailed = true;
    }
    const r = await ghRead(
      'graphql',
      ['pr', 'list', '--head', head, '--state', 'all', '--json', PR_FIELDS, '--limit', '30'],
      { cwd: projectDir, env: (await githubEnv('read', { repo: null })).env },
    );
    if (r.rateLimited) return limited(r);
    if (!r.ok) return { ok: false, reason: 'gh-failed' };
    let arr;
    try { arr = JSON.parse(r.stdout || '[]'); } catch { arr = null; }
    if (!Array.isArray(arr)) return { ok: false, reason: 'gh-bad-output' };
    const norm = arr.map(normalizePr);
    // Requirement is binary: hide the button if any OPEN or MERGED PR exists.
    const live = norm.find((p) => p.state === 'OPEN') || norm.find((p) => p.state === 'MERGED');
    if (live) return done(live);
    // The recorded PR could not be read, and a cwd branch search cannot prove a cross-repo PR is gone —
    // unless the list itself names the recorded PR, which then is its known state.
    if (viewFailed) {
      closedAtUrl = norm.find((p) => p.url === prUrl) || null;
      if (!closedAtUrl) return { ok: false, reason: 'gh-failed' };
    }
    return { ok: true, pr: includeClosed ? (closedAtUrl || norm.find((p) => p.state === 'CLOSED') || null) : null };
  }

  /** OPEN | MERGED | CLOSED | null — unlike findPrForBranch, CLOSED is reported (keep policy `until-pr`). */
  async function prLifecycleState({ projectDir, prUrl }) {
    if (!(await ghUsable())) return null;
    const v = await ghRead('graphql', ['pr', 'view', prUrl, '--json', 'state'],
      { cwd: projectDir, env: (await githubEnv('read', { repo: ownerRepoOfPrUrl(prUrl) })).env });
    if (!v.ok) return null;
    try { const s = JSON.parse(v.stdout || 'null')?.state; return ['OPEN', 'MERGED', 'CLOSED'].includes(s) ? s : null; } catch { return null; }
  }

  /** The branch a PR merges into (gh's baseRefName), as git-info's prBaseOf answers it. */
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
    // `-f` sends a raw string; `-F` types its value, and only the literals true/false and an integer
    // become a GraphQL Boolean!/Int! (the @include switches and the PR number). Nothing else is typed.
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
    // Each connection pages on its own cursor; a finished one is left out of later pages (@include), so
    // uneven page counts never re-read (and re-collect) a page that was already taken.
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
          // The base ref's live tip: `baseRefOid` is the base as GitHub last synced the PR, and lags a base
          // that moved since (seen live: a stale oid is already in the PR head, so the merge guard proved nothing).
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
        // The event that ran a check run's Actions workflow: pull_request_target runs the base branch's code, which no
        // commit on the PR changes. null for other apps.
        const { checkSuite, ...checkRun } = c;
        contexts.push({ ...checkRun, type: 'check', runEvent: checkSuite?.workflowRun?.event || null, workflowName: checkSuite?.workflowRun?.workflow?.name || null });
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
    // `--log-failed` prefixes every line with "<job>\t<step>\t<timestamp> ": keep only the message.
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

  /** { ok } | { ok:false, reason } — no network. */
  const available = async () => ((await hasGh()) ? { ok: true } : { ok: false, reason: 'GitHub CLI (gh) is not available' });

  // forkRefusal null: GitHub opens a pull request from a fork.
  return { available, forkRefusal: null, createPr, lookup, prMergeable, prLifecycleState, prBaseOf, prChecks,
    prWatchSnapshot, failedBuildLog, replyToThread, prComment };
}
