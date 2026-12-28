import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb, tx } from '../src/core/db.mjs';
import { collectTriggers, reserveBatch, setWatch, getWatch, buildFixTask, updateWatch, attachWatchPipeline, createPrWatcher, MAX_FIX_RUNS, FIX_WORKFLOW_ID, _testing, COMMENT_SETTLE_MS } from '../src/core/pr-watch.mjs';

useTempHome(after, 'pr-watch-');

const URL = 'https://github.com/o/r/pull/1';
const URL2 = 'https://github.com/o/r/pull/2';
let seq = 0;

function seedOrigin(id = `origin${++seq}`) {
  getDb().prepare("INSERT INTO pipelines(id,project_key) VALUES(?,'k')").run(id);
  return id;
}
beforeEach(() => {
  getDb().exec('DELETE FROM pr_watch_runs; DELETE FROM pr_watches');
  _testing.resetRateLimitPause();
});

const failing = (id, extra = {}) => ({ type: 'check', databaseId: id, name: `c${id}`, status: 'COMPLETED', conclusion: 'FAILURE', isRequired: false, ...extra });
const thread = (nodeId, id, extra = {}) => ({ nodeId, isResolved: false, comments: [{ databaseId: id, body: `fix ${id}`, authorAssociation: 'MEMBER', ...extra }] });
const openPr = (over = {}) => ({ url: URL, state: 'OPEN', branch: 'feat/x', headSha: 'R1', author: { login: 'me' }, contexts: [], threads: [], reviews: [], ...over });

function harness({ pr = openPr(), clock = { t: Date.now() }, originOf = (o) => o } = {}) {
  const repo = { hasLocal: true, hasRemote: true, headSha: 'R1', remoteSha: 'R1', ahead: 0, behind: 0 };
  const calls = { fetch: [], pushRemotes: [], contains: [], start: [], reply: [], comment: [], push: [], ff: [], notify: [], snapshot: 0, free: [], attach: [], fix: [], stop: [], audit: [] };
  const live = new Map(); const durable = new Map();
  const io = {
    pr, repo, calls, live, durable, clock,
    replyFails: new Set(), startStatus: 200, liveOnBranch: false, snapshotResult: null,
  };
  const deps = {
    now: () => clock.t,
    newId: () => `run-${++seq}`,
    originOf: (w) => originOf({ pipelineId: w.pipelineId, projectKey: 'k', projectDir: '/repo', branch: 'feat/x', sourceBranch: 'main',
      guardrailsId: 'g1', engine: 'codex', mock: true, tags: ['team:web'], labels: ['urgent'] }),
    host: {
      snapshot: async () => { calls.snapshot++; return io.snapshotResult ? io.snapshotResult() : { ok: true, pr: io.pr }; },
      jobLog: async ({ databaseId }) => ({ ok: true, text: `log ${databaseId}` }),
      reply: async (a) => { calls.reply.push(a.threadId); return io.replyFails.has(a.threadId) ? { ok: false, class: 'failed' } : { ok: true }; },
      comment: async (a) => { calls.comment.push(a.body); return { ok: true }; },
    },
    git: {
      fetch: async ({ remote }) => { calls.fetch.push(remote); return { ok: true }; },
      status: async () => ({ ok: true, checkedOutHere: false, checkedOutElsewhere: [], ...repo }),
      fastForward: async () => { calls.ff.push(1); if (repo.silent) return { ok: false, kind: 'failed', uncompared: true, error: 'git gave no answer' }; if (repo.ahead > 0) return { ok: false, kind: 'diverged' }; repo.headSha = repo.remoteSha; repo.behind = 0; repo.hasLocal = true; return { ok: true }; },
      push: async ({ remote }) => { calls.pushRemotes.push(remote); calls.push.push(repo.headSha); repo.remoteSha = repo.headSha; return { ok: true }; },
      subjects: async ({ from, to }) => { calls.subjects = [from, to]; return io.subjects ? { ok: true, subjects: io.subjects } : { ok: false, subjects: [] }; },
      checkMerge: async (a) => { calls.checkMerge = a; return io.merge || { ok: true, merged: true, markers: [] }; },
      baseContains: async (a) => { calls.contains.push(a); return io.contains ? io.contains(a) : { ok: true, holds: true }; },
    },
    liveOnBranch: async () => io.liveOnBranch,
    freeCheckout: async (a) => { calls.free.push(a); return { released: false }; },
    startRun: async (body, opts) => {
      calls.start.push({ body, opts });
      if (io.startStatus !== 200) return { status: io.startStatus, body: { error: 'no' } };
      const pid = `fix${seq}`; seedOrigin(pid);
      tx(() => attachWatchPipeline(opts.prWatchRunId, pid));
      live.set(opts.runId, { status: 'running', finishing: false });
      live.set(pid, live.get(opts.runId));
      return { status: 200, body: { runId: opts.runId } };
    },
    liveRun: async ({ runId, pipelineId }) => (pipelineId ? live.get(pipelineId) : live.get(runId)) || null,
    pipelineStatus: async (id) => durable.get(id) || null,
    attachPr: async (pid, pr) => { calls.attach.push([pid, pr.url]); },
    notify: (e) => { calls.notify.push(e.kind); (calls.messages ||= []).push(e.message); },
    onFixRun: (e) => calls.fix.push(e),
    audit: (pid, text) => calls.audit.push(text),
    stopFix: async (a) => {
      calls.stop.push(a.pipelineId);
      if (io.stopFails) throw new Error('busy');
      live.set(a.pipelineId, { status: 'stopped', finishing: false });
    },
  };
  return { io, deps, watcher: createPrWatcher(deps) };
}

function finishRun(io, w, commit = 'C1') {
  io.live.set(w.activePipelineId, { status: 'done', finishing: false });
  io.repo.headSha = commit; io.repo.ahead = 1;
}

test('a PR-level comment counts only from a listed reviewer, posted after the watch began', () => {
  const base = { headSha: 'h1', threads: [], reviews: [] };
  const at = '2026-11-21T10:00:00Z';
  const verdict = { databaseId: 51, body: '## AI Review\nplease fix the null check', createdAt: '2026-11-21T10:05:00Z', author: { login: 'review-bot' }, authorAssociation: 'NONE' };
  const opts = { trustedLogins: ['review-bot'], commentsSince: at, now: Date.parse('2026-11-21T11:00:00Z') };
  const t = collectTriggers({ ...base, comments: [verdict] }, [], opts);
  assert.equal(t.fire, true);
  assert.deepEqual(t.handledKeys, ['issue-comment:51@2026-11-21T10:05:00Z'], 'issue comments have their own key space, one per version');
  assert.deepEqual(t.comments.map((c) => c.databaseId), [51]);
  assert.match(buildFixTask({ pr: { url: URL }, triggers: t }), /## AI Review/);
  assert.match(buildFixTask({ pr: { url: URL }, triggers: t }), /> please fix the null check/);
  assert.equal(collectTriggers({ ...base, comments: [verdict] }, ['issue-comment:51@2026-11-21T10:05:00Z'], opts).fire, false, 'handled once');
  assert.equal(collectTriggers({ ...base, comments: [verdict] }, ['comment:51'], opts).fire, true, 'an inline comment with the same id is another comment');
  assert.equal(collectTriggers({ ...base, comments: [{ ...verdict, body: '<!-- worca:pr-watch --> answer' }] }, [], opts).fire, false, 'worca reply marker');
  assert.equal(collectTriggers({ ...base, comments: [{ ...verdict, createdAt: '2026-11-21T09:00:00Z' }] }, [], opts).fire, false, 'before the watch');
  assert.equal(collectTriggers({ ...base, comments: [{ ...verdict, createdAt: '2026-11-21T10:00:00Z' }] }, [], { ...opts, commentsSince: '2026-11-21T10:00:00.700Z' }).fire, true, 'same second');
  assert.equal(collectTriggers({ ...base, comments: [{ ...verdict, createdAt: '2026-11-21T09:59:57Z' }] }, [], opts).fire, true, 'a few seconds of clock skew');
  const edited = { ...verdict, createdAt: '2026-11-21T09:00:00Z', lastEditedAt: '2026-11-21T10:20:00Z', updatedAt: '2026-11-21T10:20:00Z' };
  assert.deepEqual(collectTriggers({ ...base, comments: [edited] }, ['issue-comment:51@2026-11-21T09:00:00Z'], opts).handledKeys, ['issue-comment:51@2026-11-21T10:20:00Z']);
  const fresh = { ...verdict, updatedAt: '2026-11-21T10:59:00Z' };
  assert.equal(collectTriggers({ ...base, comments: [fresh] }, [], opts).fire, false, 'not settled');
  assert.equal(collectTriggers({ ...base, comments: [fresh] }, [], { ...opts, now: Date.parse('2026-11-21T10:59:00Z') + COMMENT_SETTLE_MS }).fire, true, 'settled');
  assert.equal(collectTriggers({ ...base, comments: [{ ...verdict, isMinimized: true }] }, [], opts).fire, false, 'minimized');
  assert.equal(collectTriggers({ ...base, comments: [{ ...verdict, createdAt: undefined }] }, [], opts).fire, false, 'no createdAt');
  for (const who of [{ author: { login: 'me' }, authorAssociation: 'OWNER' }, { author: { login: 'pat' }, authorAssociation: 'MEMBER' }]) {
    assert.equal(collectTriggers({ ...base, author: { login: 'me' }, comments: [{ ...verdict, ...who, body: 'LGTM' }] }, [], opts).fire, false, who.author.login);
  }
  assert.equal(collectTriggers({ ...base, comments: [verdict] }, [], { commentsSince: at }).fire, false, 'unlisted bot');
  for (const listed of ['Review-Bot', 'review-bot[bot]', ' review-bot ']) {
    assert.equal(collectTriggers({ ...base, comments: [verdict] }, [], { ...opts, trustedLogins: [listed] }).fire, true, listed);
  }
  const bot = { databaseId: 52, body: 'bots can review too', author: { login: 'review-bot' }, authorAssociation: 'NONE' };
  const threaded = { ...base, threads: [{ nodeId: 'T1', isResolved: false, comments: [bot] }] };
  assert.equal(collectTriggers(threaded, []).fire, false);
  assert.deepEqual(collectTriggers(threaded, [], { trustedLogins: ['review-bot'] }).handledKeys, ['comment:52']);
  const asked = { ...base, reviews: [{ databaseId: 61, state: 'CHANGES_REQUESTED', body: 'redo', author: { login: 'review-bot' }, authorAssociation: 'NONE' }] };
  assert.equal(collectTriggers(asked, []).fire, false);
  assert.deepEqual(collectTriggers(asked, [], { trustedLogins: ['review-bot'] }).handledKeys, ['review:61']);
});

test('a fix run is paid for only what this pull request broke or a trusted person asked for', () => {
  const none = { fire: false, checksSettled: true, failures: [], threads: [], comments: [], reviews: [], reviewOnlyComment: false, conflict: null,
    handledKeys: [], skipped: [], waitingOnBase: [], notCode: [] };
  const c1 = failing(1); const needed = failing(2, { isRequired: true });
  const firesFor = (...failures) => ({ fire: true, failures, handledKeys: failures.map((c) => `check:${c.name}@R1`) });
  const says = (over = {}) => ({ databaseId: 7, body: 'please fix', authorAssociation: 'OWNER', ...over });
  const review = (over) => ({ ...says(over), state: over?.state || 'CHANGES_REQUESTED' });
  const talk = (over, more = {}) => ({ nodeId: 'T', isResolved: false, comments: [says(over)], ...more });
  const own = '<!-- worca:pr-watch -->\nFixed in abc1234.';
  const rows = [
    ['a check of its own fails', { contexts: [c1] }, firesFor(c1)],
    ['the base fails there too', { contexts: [c1], baseFailing: ['c1'] }, { skipped: ['c1'] }],
    ['one of two fails on the base too', { contexts: [c1, failing(3)], baseFailing: ['c1'] }, { ...firesFor(failing(3)), skipped: ['c1'] }],
    ['the base is not checked yet', { contexts: [c1], baseSettled: false }, { waitingOnBase: ['c1'] }],
    ['the base passed it, others still run there', { contexts: [c1], baseSettled: false, basePassing: ['c1'] }, firesFor(c1)],
    ['the waiting for the base is over', { contexts: [c1], baseSettled: false }, firesFor(c1), { baseWaitOver: true }],
    ['a check still runs', { contexts: [c1, failing(4, { status: 'IN_PROGRESS', conclusion: null })] }, { checksSettled: false }],
    ['only a check nobody requires fails', { contexts: [c1, { ...needed, conclusion: 'SUCCESS' }] }, {}],
    ['a required one fails beside another', { contexts: [c1, needed] }, firesFor(needed)],
    ['a check that runs the code of the base', { contexts: [failing(1, { runEvent: 'pull_request_target' })] }, { notCode: [{ name: 'c1', key: 'check:c1@R1' }] }],
    ['handled on this commit', { contexts: [c1] }, {}, {}, ['check:c1@R1']],
    ['handled on the commit before', { contexts: [c1] }, firesFor(c1), {}, ['check:c1@R0']],
    ['fixed on the base since', { contexts: [c1], basePassing: ['c1'], behindBy: 2, base: 'main', baseSha: 'B1' },
      { fire: true, failures: [c1], conflict: { base: 'main', baseSha: 'B1', why: 'behind', checks: ['c1'] }, handledKeys: ['behind:c1'] }],
    ['a conflict comes first', { contexts: [c1], mergeable: 'CONFLICTING', base: 'main', baseSha: 'B1' },
      { fire: true, checksSettled: false, conflict: { base: 'main', baseSha: 'B1' }, handledKeys: ['conflict:R1@B1'] }],
    ['a member asks in a thread', { threads: [talk()] }, { fire: true, threads: [{ nodeId: 'T', commentIds: [7], comments: [says()] }], handledKeys: ['comment:7'] }],
    ['a thread that is resolved', { threads: [talk({}, { isResolved: true })] }, {}],
    ['a stranger in a thread', { threads: [talk({ authorAssociation: 'NONE' })] }, {}],
    ['the reply of Worca in a thread, sent as the owner', { threads: [talk({ body: own })] }, {}],
    ['a member asks for changes', { reviews: [review()] }, { fire: true, reviews: [review()], reviewOnlyComment: true, handledKeys: ['review:7'] }],
    ['a review that only comments', { reviews: [review({ state: 'COMMENTED' })] }, {}],
    ['a stranger asks for changes', { reviews: [review({ authorAssociation: 'CONTRIBUTOR' })] }, {}],
    ['a review of Worca, sent as the owner', { reviews: [review({ body: own })] }, {}],
  ];
  for (const [name, pr, want, opts = {}, handled = []] of rows) {
    assert.deepEqual(collectTriggers(openPr(pr), handled, opts), { ...none, ...want }, name);
  }
});

test('one fix run batches failures, review threads and change requests, then publishes and replies once', async () => {
  const origin = seedOrigin();
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  const { io, watcher } = harness({ pr: openPr({
    contexts: [failing(11), failing(12)],
    threads: [thread('T1', 21), thread('T2', 22)],
    reviews: [{ databaseId: 31, state: 'CHANGES_REQUESTED', body: 'redo', authorAssociation: 'OWNER' }],
  }) });
  await watcher.tick();
  assert.equal(io.calls.start.length, 1);
  const { body, opts } = io.calls.start[0];
  assert.match(body.prompt, /log 11/); assert.match(body.prompt, /> fix 22/); assert.match(body.prompt, /> redo/);
  const { prompt, ...asked } = body;
  assert.deepEqual(asked, { title: 'Fix PR #1 feedback', projectDir: '/repo', workflowId: FIX_WORKFLOW_ID, humanInLoop: false, guardrailsId: 'g1',
    tags: ['team:web'], labels: ['urgent'], engine: 'codex', mock: true, sourceBranch: 'main', featureBranch: 'feat/x', syncBeforeStart: false });
  assert.deepEqual([opts.startedBy, opts.roundOf.pipelineId, opts.roundOf.kinds], ['pr-watch', origin, ['checks', 'comments', 'changes']]);
  let w = getWatch(URL);
  assert.equal(w.status, 'fixing'); assert.equal(w.fixRuns, 1);
  assert.deepEqual(w.handled.sort(), ['check:c11@R1', 'check:c12@R1', 'comment:21', 'comment:22', 'review:31']);

  await watcher.tick();
  assert.equal(getWatch(URL).status, 'fixing');
  io.live.set(w.activePipelineId, { status: 'done', finishing: true });
  await watcher.tick();
  assert.equal(getWatch(URL).status, 'fixing');
  finishRun(io, w);
  await watcher.tick();
  assert.equal(getWatch(URL).status, 'publishing');
  io.replyFails.add('T2');
  await watcher.tick();
  assert.deepEqual([getWatch(URL).status, io.calls.reply, io.calls.comment], ['publishing', ['T1', 'T2'], []]);
  io.replyFails.clear();
  io.clock.t += 60 * 60_000;
  await watcher.tick();
  w = getWatch(URL);
  assert.deepEqual(io.calls.push, ['C1'], 'one push, also when a reply failed first');
  assert.deepEqual(io.calls.reply, ['T1', 'T2', 'T2'], 'nobody gets the same reply twice');
  assert.equal(io.calls.comment.length, 1);
  assert.match(io.calls.comment[0], /<!-- worca:pr-watch -->/);
  assert.equal(io.calls.attach.length, 1);
  assert.deepEqual([w.status, w.activeRunId, w.pending], ['watching', null, null]);
  assert.deepEqual(io.calls.notify, ['started', 'published']);

  await watcher.tick();
  assert.equal(io.calls.start.length, 1);
});

test('no new commit or a moved remote stops before pushing', async () => {
  const origin = seedOrigin();
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  const { io, watcher } = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
  await watcher.tick();
  io.live.set(getWatch(URL).activePipelineId, { status: 'done', finishing: false });
  await watcher.tick(); await watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).reason], ['needs-person', 'no-change']);
  assert.deepEqual(io.calls.push, []);

  const o2 = seedOrigin();
  setWatch({ prUrl: URL2, pipelineId: o2, enabled: true });
  const h2 = harness({ pr: openPr({ url: URL2, threads: [thread('T9', 9)] }) });
  h2.deps.originOf = (w) => w.prUrl === URL2 ? harness().deps.originOf(w) : null;
  const w2 = createPrWatcher(h2.deps);
  await w2.tickOne(getWatch(URL2));
  finishRun(h2.io, getWatch(URL2)); h2.io.repo.remoteSha = 'OTHER';
  await w2.tickOne(getWatch(URL2)); await w2.tickOne(getWatch(URL2));
  assert.deepEqual([getWatch(URL2).status, getWatch(URL2).reason], ['needs-person', 'remote-moved']);
  assert.deepEqual(h2.io.calls.push, []);
});

test('the third completed run ends in needs-person; a capped watch never starts', async () => {
  const origin = seedOrigin();
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  getDb().prepare('UPDATE pr_watches SET fix_runs=? WHERE pr_url=?').run(MAX_FIX_RUNS - 1, URL);
  const { io, watcher } = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
  await watcher.tick();
  finishRun(io, getWatch(URL));
  await watcher.tick(); await watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).reason, getWatch(URL).fixRuns], ['needs-person', 'cap', 3]);
  assert.deepEqual(io.calls.notify, ['started', 'published', 'needs-person']);

  updateWatch(URL, { status: 'watching', reason: null });
  io.pr = openPr({ threads: [thread('T5', 5)] });
  await watcher.tick();
  assert.equal(io.calls.start.length, 1);
  assert.equal(getWatch(URL).reason, 'cap');

  const again = seedOrigin();
  const { updatedAt, retryState, ...w } = setWatch({ prUrl: URL, pipelineId: again, memberKey: 'm1', pushRemote: 'fork', enabled: true, enabledBy: 'ann' });
  assert.ok(Date.parse(retryState.commentsSince) > Date.now() - 60_000);
  assert.deepEqual(w, { prUrl: URL, pipelineId: again, memberKey: 'm1', pushRemote: 'fork', enabled: true, status: 'watching', reason: null,
    fixRuns: 0, activeRunId: null, activePipelineId: null, handled: [], pending: null, enabledBy: 'ann' });
});

test('crash recovery: starting maps provenance, waits for a live launch, else fails or times out', async () => {
  const origin = seedOrigin();
  const { io, deps } = harness();
  const watcher = createPrWatcher(deps);
  const reserve = (id) => { setWatch({ prUrl: URL, pipelineId: origin, enabled: true }); return reserveBatch(URL, getWatch(URL), { version: 1, handledKeys: [`check:${id}`] }, id); };

  reserve('r-live'); io.live.set('r-live', { status: 'starting', finishing: false });
  assert.equal((await watcher.tick(), getWatch(URL)).status, 'starting');
  io.live.set('r-live', { status: 'error', finishing: false });
  await watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).reason], ['needs-person', 'launch-failed']);

  getDb().exec('DELETE FROM pr_watch_runs; DELETE FROM pr_watches');
  reserve('r-mapped');
  const fix = seedOrigin();
  getDb().prepare('UPDATE pr_watch_runs SET pipeline_id=? WHERE run_id=?').run(fix, 'r-mapped');
  await watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).activePipelineId], ['fixing', fix]);

  getDb().exec('DELETE FROM pr_watch_runs; DELETE FROM pr_watches');
  reserve('r-lost');
  await watcher.tick();
  assert.equal(getWatch(URL).status, 'starting');
  io.clock.t += 11 * 60_000;
  await watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).reason], ['needs-person', 'start-lost']);
  assert.deepEqual([io.calls.start.length, io.calls.snapshot], [0, 0]);
});

test('preflight: exact branch, live work defers, fast-forward when behind, divergence needs a person', async () => {
  const origin = seedOrigin();
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  let h = harness({ pr: openPr({ branch: 'feat/other', threads: [thread('T1', 1)] }) });
  await h.watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).reason], ['needs-person', 'branch-mismatch']);

  setWatch({ prUrl: URL, pipelineId: origin, enabled: false }); setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  h = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
  h.io.liveOnBranch = true;
  await h.watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).reason, h.io.calls.start.length, h.io.calls.free.length], ['watching', 'waiting-run', 0, 0]);

  h.io.liveOnBranch = false; h.io.repo.headSha = 'OLD'; h.io.repo.behind = 2;
  await h.watcher.tick();
  assert.equal(h.io.calls.ff.length, 1);
  assert.equal(h.io.calls.start.length, 1);
  assert.equal(getWatch(URL).pending.startSha, 'R1');
  assert.equal(getWatch(URL).pending.expectedRemoteSha, 'R1');

  getDb().exec('DELETE FROM pr_watch_runs; DELETE FROM pr_watches');
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  h = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
  Object.assign(h.io.repo, { headSha: 'MINE', ahead: 1, behind: 1 });
  await h.watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).reason, h.io.calls.start.length], ['needs-person', 'diverged', 0]);

  getDb().exec('DELETE FROM pr_watch_runs; DELETE FROM pr_watches');
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  h = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
  Object.assign(h.io.repo, { headSha: 'OLD', uncompared: true });
  await h.watcher.tick();
  assert.deepEqual([getWatch(URL).retryState.preflight.count, h.io.calls.start.length], [1, 0], 'git could not compare the branches: no run on a branch that may be old');

  getDb().exec('DELETE FROM pr_watch_runs; DELETE FROM pr_watches');
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  h = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
  Object.assign(h.io.repo, { headSha: 'OLD', behind: 1, silent: true });
  await h.watcher.tick();
  assert.deepEqual([getWatch(URL).status, getWatch(URL).retryState.preflight.count, h.io.calls.start.length], ['watching', 1, 0], 'nor a person called for a git that was only slow');

  for (const open of [{ checkedOutHere: true }, { checkedOutElsewhere: ['/x'] }]) {
    getDb().exec('DELETE FROM pr_watch_runs; DELETE FROM pr_watches');
    setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
    h = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
    Object.assign(h.io.repo, open);
    await h.watcher.tick();
    assert.deepEqual([getWatch(URL).status, getWatch(URL).reason, h.io.calls.start.length], ['needs-person', 'checkout-busy', 0], `no run on a branch somebody has checked out: ${Object.keys(open)}`);
  }
});

test('publishing re-reads the PR first: a PR closed meanwhile ends the watch with no push and no replies', async () => {
  const origin = seedOrigin();
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  const { io, watcher } = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
  await watcher.tick();
  finishRun(io, getWatch(URL));
  await watcher.tick();
  assert.equal(getWatch(URL).status, 'publishing');
  io.pr = openPr({ state: 'MERGED' });
  const before = io.calls.snapshot;
  await watcher.tick();
  const w = getWatch(URL);
  assert.equal(io.calls.snapshot, before + 1);
  assert.deepEqual([w.enabled, w.status, w.reason, w.activeRunId, w.activePipelineId, w.pending], [false, 'ended', 'merged', null, null, null]);
  assert.deepEqual([io.calls.push, io.calls.reply, io.calls.comment], [[], [], []]);
});

test('a PR merged while its fix run sits paused stops the run and ends the watch', async () => {
  const origin = seedOrigin();
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  const { io, watcher } = harness({ pr: openPr({ threads: [thread('T1', 1)] }) });
  await watcher.tick();
  const w = getWatch(URL);
  io.live.set(w.activePipelineId, { status: 'paused', finishing: false });
  await watcher.tick();
  assert.deepEqual([getWatch(URL).status, io.calls.stop], ['fixing', []]);
  io.pr = openPr({ state: 'MERGED' });
  await watcher.tick();
  const end = getWatch(URL);
  assert.deepEqual(io.calls.stop, [w.activePipelineId]);
  assert.deepEqual([end.enabled, end.status, end.reason, end.activeRunId, end.activePipelineId, end.pending], [false, 'ended', 'merged', null, null, null]);
  assert.deepEqual([io.calls.push, io.calls.reply], [[], []]);
  assert.deepEqual(io.calls.fix.at(-1).outcome, { kind: 'ended', reason: 'merged', fixRuns: 1 });
});

const conflicted = (over = {}) => openPr({ mergeable: 'CONFLICTING', base: 'main', baseSha: 'B1', ...over });

test('the watcher merges the base on a conflict, checks the merge, then pushes', async () => {
  const origin = seedOrigin();
  setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
  const { io, deps, watcher } = harness({ pr: conflicted() });
  const fetched = [];
  const fetch = deps.git.fetch; deps.git.fetch = async (a) => { fetched.push(a.remote); return fetch(a); };
  deps.originOf = (w) => ({ pipelineId: w.pipelineId, projectKey: 'k', projectDir: '/repo', branch: 'feat/x', sourceBranch: 'main', baseRemote: 'upstream' });
  await watcher.tick();
  assert.deepEqual(fetched, ['origin', 'upstream'], 'no remote matches the PR: the base comes from the sync remote, fetched by Worca');
  const { body } = io.calls.start[0];
  assert.match(body.prompt, /git merge --no-ff upstream\/main/);
  assert.deepEqual(io.calls.start[0].opts.mergeIn, { ref: 'upstream/main' });
  assert.equal(body.execEnv, 'local', 'a merge run never runs in a cloud sandbox');
  let w = getWatch(URL);
  assert.deepEqual([w.status, w.handled, w.pending.conflict], ['fixing', ['conflict:R1@B1'], { base: 'main', baseSha: 'B1', remote: 'upstream' }]);
  finishRun(io, w, 'M1');
  await watcher.tick(); await watcher.tick();
  assert.deepEqual(io.calls.checkMerge, { projectDir: '/repo', baseSha: 'B1', from: 'R1', to: 'M1' });
  assert.deepEqual(io.calls.push, ['M1']);
  w = getWatch(URL);
  assert.deepEqual([w.status, w.enabled], ['watching', true]);
});

test('a conflict fix that did not merge the base, or left markers, is never pushed', async () => {
  for (const [merge, reason] of [[{ ok: true, merged: false, markers: [] }, 'base-not-merged'],
    [{ ok: true, merged: true, markers: ['a.js:3'] }, 'conflict-markers']]) {
    getDb().exec('DELETE FROM pr_watch_runs; DELETE FROM pr_watches');
    const origin = seedOrigin();
    setWatch({ prUrl: URL, pipelineId: origin, enabled: true });
    const { io, watcher } = harness({ pr: conflicted() });
    io.merge = merge;
    await watcher.tick();
    finishRun(io, getWatch(URL), 'M1');
    await watcher.tick(); await watcher.tick();
    const w = getWatch(URL);
    assert.deepEqual([w.status, w.reason, io.calls.push], ['needs-person', reason, []]);
  }
});

const BASE_SHA = '3e1500c46210427b58ffc001b72a58c6c86cc8c9';
const PR_URL = 'https://github.com/worca-org/worca/pull/1';
const conflictPr = () => openPr({ url: PR_URL, mergeable: 'CONFLICTING', base: 'dev', baseSha: BASE_SHA });

function upstreamWatch({ pr = conflictPr(), sync = 'origin', matched = 'upstream', enabled = true } = {}) {
  const origin = seedOrigin();
  setWatch({ prUrl: PR_URL, pipelineId: origin, enabled });
  const h = harness({ pr });
  h.deps.originOf = (w) => ({ pipelineId: w.pipelineId, projectKey: 'k', projectDir: '/repo', branch: 'feat/x', sourceBranch: 'main', baseRemote: sync });
  h.asked = [];
  h.deps.git.baseRemote = async (a) => { h.asked.push(a); return matched; };
  return h;
}

test('a tick and a Resolve that read the same conflict start one fix run, not two', async () => {
  const { io, watcher } = upstreamWatch();
  const w = getWatch(PR_URL);
  await Promise.all([watcher.tickOne(w), watcher.resolveOnce(w)]);
  assert.equal(io.calls.start.length, 1);
  assert.equal(getWatch(PR_URL).status, 'fixing');
});

