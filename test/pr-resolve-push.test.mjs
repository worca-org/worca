import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { world, g, GITCONFIG } from './helpers/base-world.mjs';
import { getDb } from '../src/core/db.mjs';
import { createRule, getEvent } from '../src/core/automations.mjs';
import { conflictGit, remoteHead, pushTo } from '../src/core/pr-conflict.mjs';
import { fetchRefs } from '../src/core/git-sync.mjs';
import { createPrResolver } from '../src/core/pr-resolve.mjs';

useTempHome(after, 'pr-resolve-push-');
process.env.WORCA_GH_WRITE_TOKEN = 'dummy-write-token';
process.env.TMPDIR = tmpDir('resolve-tmp');
process.env.GIT_CONFIG_GLOBAL = join(tmpDir('resolve-cfg'), 'cfg');
writeFileSync(process.env.GIT_CONFIG_GLOBAL, GITCONFIG);
const roots = [];
after(async () => Promise.all(roots.map((d) => rm(d, { recursive: true, force: true }))));
beforeEach(() => { getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events'); });

const REPO = 'o/r';
const NUMBER = 7;
const GOOD = 'Resolved f.txt: kept both lines';
const FIX_FILE = '.worca/fix.json';

function run(args, { cwd, env = {} }) {
  return new Promise((res) => execFile('git', args, { cwd, env: { ...process.env, ...env } }, (err, stdout, stderr) => res({ ok: !err, code: err ? (err.code ?? 1) : 0, stdout, stderr })));
}

function scenario({ verdict = { cycle: 1, summary: GOOD }, status = 'done', cost = 0, tests = 'true', fixFile = true, option = true, workspace = false } = {}) {
  getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events');
  const root = tmpDir('resolve-push'); roots.push(root);
  const w = world(root);
  g(w.a, 'checkout', '-q', 'feat'); writeFileSync(join(w.a, 'f.txt'), 'feat\n'); g(w.a, 'commit', '-qam', 'feat edit'); g(w.a, 'push', '-q', 'origin', 'feat');
  g(w.a, 'checkout', '-q', 'dev'); writeFileSync(join(w.a, 'f.txt'), 'dev\n');
  if (fixFile) { mkdirSync(join(w.a, '.worca'), { recursive: true }); writeFileSync(join(w.a, FIX_FILE), JSON.stringify({ version: 1, test: tests })); g(w.a, 'add', '-A'); }
  g(w.a, 'commit', '-qam', 'dev edit'); g(w.a, 'push', '-q', 'origin', 'dev');
  const origin = join(w.dir, 'origin.git');
  const headSha = g(origin, 'rev-parse', 'refs/heads/feat');
  g(origin, 'update-ref', `refs/pull/${NUMBER}/head`, headSha);
  g(w.b, 'branch', 'feat', g(w.b, 'rev-parse', 'origin/dev'));
  const localFeat = g(w.b, 'rev-parse', 'feat');
  const rule = createRule({ projectKey: 'p1', projectDir: workspace ? '' : w.b, repo: REPO, event: 'pr.opened', action: 'review', workflowId: 'wf_review',
    options: { comments: true, fixConflicts: true, ...(option ? { fixTestsFile: FIX_FILE } : {}) }, now: Date.now() });
  const pr = { state: 'open', merged: false, mergeable: false, html_url: `https://github.com/${REPO}/pull/${NUMBER}`, title: 'T',
    head: { sha: headSha, ref: 'feat', repo: { full_name: REPO } }, base: { ref: 'dev', repo: { full_name: REPO } } };
  const h = { w, origin, rule: { ...rule, projectDir: w.b }, pr, role: 'write', prCalls: 0, headSha, localFeat, comments: [], started: [], calls: [], pipe: { status, cost }, verdict: [verdict], stopped: [], now: Date.now() };
  h.resolver = createPrResolver({
    hostFor: () => ({
      getPr: async () => { h.prCalls += 1; return h.getPrFake ? h.getPrFake(h.prCalls) : { ok: true, pr: h.pr }; },
      comment: async (a) => { h.comments.push(a.body); return { ok: true, json: { id: 100 + h.comments.length } }; },
      permission: async () => ({ ok: true, role: h.role }),
      review: async () => { h.calls.push('review'); return { ok: true }; },
    }),
    remoteOf: async () => 'origin',
    scopeRule: async (r) => ({ ...r, projectDir: w.b }),
    git: { fetchRefs, remoteHead: (...a) => (h.remoteHead ? h.remoteHead(...a) : remoteHead(...a)), pushTo: (...a) => (h.pushTo ? h.pushTo(...a) : pushTo(...a)), run: (a, o) => conflictGit(a, { cwd: o?.cwd, env: o?.env }) },
    startRun: async (body, opts) => { h.started.push({ body, opts }); h.onStart?.(); return { status: 200, body: { runId: 'run-1', pipelineId: 'pipe-1' } }; },
    pipelineOfRun: () => 'pipe-1',
    pipelineStatus: () => h.pipe.status,
    pipelineArchived: () => h.pipe.archived === true,
    pipelineCost: () => h.pipe.cost,
    stopRun: async (id, why) => { h.stopped.push([id, why]); },
    reviews: async () => h.verdict,
    watchBusy: () => false,
    now: () => h.now,
    log: () => {},
  });
  h.command = () => h.resolver.handleCommand({ rule: h.rule, repo: REPO, number: NUMBER, comment: { id: 1, user: { login: 'carol' } }, via: 'poll' });
  h.mergeInRun = ({ extraCommit = false, markers = false, unrelated = false } = {}) => {
    const row = getDb().prepare("SELECT id FROM automation_events WHERE action = 'resolve'").get();
    const id = row.id;
    g(w.b, 'checkout', '-q', `worca-resolve/${id}`);
    const merged = run(['merge', '--no-ff', '--no-commit', `refs/worca-resolve/${id}/base`], { cwd: w.b });
    return merged.then(() => {
      writeFileSync(join(w.b, 'f.txt'), markers ? '<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n' : 'feat\ndev\n');
      if (unrelated) writeFileSync(join(w.b, 'other.txt'), 'x\n');
      g(w.b, 'add', '-A'); g(w.b, 'commit', '-qm', 'merge');
      if (extraCommit) { writeFileSync(join(w.b, 'more.txt'), 'm\n'); g(w.b, 'add', '-A'); g(w.b, 'commit', '-qm', 'more'); }
      g(w.b, 'checkout', '-q', 'dev');
      return id;
    });
  };
  return h;
}

async function attempt(h, merge = {}) {
  const r = await h.command();
  assert.equal(r.status, 'resolving', JSON.stringify(r));
  const id = await h.mergeInRun(merge);
  await h.resolver.tick();
  await h.resolver.idle();
  return getEvent(id);
}
const remoteFeat = (h) => g(h.origin, 'rev-parse', 'refs/heads/feat');
const lastComment = (h) => h.comments.at(-1) || '';
const settled = async (h) => { await h.resolver.tick(); await h.resolver.idle(); };
function assertClean(h) {
  assert.equal(g(h.w.b, 'for-each-ref', 'refs/worca-resolve'), '');
  assert.equal(g(h.w.b, 'branch', '--list', 'worca-resolve/*'), '');
  assert.equal(g(h.w.b, 'worktree', 'list').split('\n').length, 1);
  assert.deepEqual(readdirSync(tmpdir()).filter((n) => /^worca-fix-(repo|tests|home|tmp)-/.test(n)), []);
}

test('good case: one merge commit by Worca, a fast-forward, one comment with the files and tests', async () => {
  const h = scenario();
  const before = g(h.origin, 'for-each-ref', '--format=%(refname) %(objectname)');
  const row = await attempt(h);
  assert.equal(row.status, 'done');
  const feat = remoteFeat(h);
  assert.deepEqual(g(h.origin, 'rev-list', '--parents', '-n1', feat).split(' ').slice(1), [h.headSha, g(h.origin, 'rev-parse', 'refs/heads/dev')]);
  assert.equal(g(h.origin, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', feat), 'Worca <worca@localhost>|Worca <worca@localhost>');
  assert.equal(g(h.origin, 'log', '-1', '--format=%s', feat), "Merge branch 'dev' into feat");
  assert.equal(g(h.origin, 'merge-base', '--is-ancestor', h.headSha, feat) ?? '', '');
  const strip = (s) => s.split('\n').filter((l) => !l.includes('refs/heads/feat ') && !l.includes('refs/worca-resolve')).join('\n');
  assert.equal(strip(g(h.origin, 'for-each-ref', '--format=%(refname) %(objectname)')), strip(before));
  assert.equal(h.comments.length, 1);
  assert.match(lastComment(h), /Resolved:\n- `f\.txt`: kept both lines/);
  assert.match(lastComment(h), /Tests: `true` passed in \d+m \d+s\./);
  assertClean(h);
  const rec = getDb().prepare('SELECT head_sha, base_sha, push_sha FROM automation_events WHERE id = ?').get(row.id);
  assert.deepEqual([rec.head_sha, rec.base_sha, rec.push_sha], [h.headSha, g(h.origin, 'rev-parse', 'refs/heads/dev'), feat]);
  assert.deepEqual(h.calls, []);
  assert.equal(g(h.w.b, 'rev-parse', 'feat'), h.localFeat);
  assert.equal(h.started[0].body.featureBranch, `worca-resolve/${row.id}`);
  assert.equal(h.started[0].body.noCheckoutSettings, true);
  assert.equal(h.started[0].body.guardrailsId, 'secure');
  assert.deepEqual(h.started[0].opts.mergeIn, { ref: `refs/worca-resolve/${row.id}/base` });
});

async function nothingPushed(h, row, reason, pattern) {
  assert.equal(row.status, 'failed');
  assert.equal(row.reason, reason);
  assert.equal(remoteFeat(h), h.headSha);
  assert.equal(h.comments.length, 1);
  assert.match(lastComment(h), new RegExp(`I didn't push anything: ${pattern}`));
  assertClean(h);
}

test('head moved: nothing is pushed', async () => {
  const h = scenario();
  const r = await h.command();
  assert.equal(r.status, 'resolving');
  g(h.w.a, 'checkout', '-q', 'feat'); writeFileSync(join(h.w.a, 'late.txt'), 'l\n'); g(h.w.a, 'add', '-A'); g(h.w.a, 'commit', '-qm', 'late'); g(h.w.a, 'push', '-q', 'origin', 'feat');
  const moved = remoteFeat(h);
  await h.mergeInRun();
  await settled(h);
  const row = getEvent(r.eventId);
  assert.equal(row.reason, 'moved');
  assert.equal(remoteFeat(h), moved);
});

test('a marker left in a file: nothing is pushed', async () => {
  const h = scenario();
  await nothingPushed(h, await attempt(h, { markers: true }), 'markers', 'conflict markers');
});

test('a merge driver planted in the checkout never runs while verifying', async () => {
  const h = scenario();
  const proof = join(h.w.dir, 'driver-ran');
  await h.command();
  const id = await h.mergeInRun();
  g(h.w.b, 'config', 'merge.evil.driver', `touch ${proof}; false`);
  writeFileSync(join(h.w.b, '.git', 'info', 'attributes'), '* merge=evil\n');
  await settled(h);
  assert.equal(getEvent(id).status, 'done');
  assert.equal(existsSync(proof), false);
});

test('two commits: nothing is pushed', async () => {
  const h = scenario();
  await nothingPushed(h, await attempt(h, { extraCommit: true }), 'commits', 'the run made 2 commits');
});

test('an unrelated file: nothing is pushed', async () => {
  const h = scenario();
  await nothingPushed(h, await attempt(h, { unrelated: true }), 'unrelated', 'the merge changed files');
});

test('the run asking for changes: nothing is pushed', async () => {
  const changes = scenario({ verdict: { cycle: 1, summary: GOOD, verdict: 'request_changes' } });
  await nothingPushed(changes, await attempt(changes), 'run-failed', 'the run');
});

test('the model says the tests failed but the code tests pass: pushed', async () => {
  const h = scenario({ verdict: { cycle: 1, summary: 'Resolved f.txt: x\nTests failed: npm test' } });
  assert.equal((await attempt(h)).status, 'done');
  assert.notEqual(remoteFeat(h), h.headSha);
});

test('code tests fail: nothing is pushed and the reply names the command', async () => {
  const h = scenario({ tests: 'exit 3' });
  await nothingPushed(h, await attempt(h), 'tests-failed', '`exit 3` exited 3');
});

test('the private base ref moved during the run: nothing is pushed', async () => {
  const h = scenario();
  const r = await h.command();
  const id = await h.mergeInRun();
  g(h.w.b, 'update-ref', `refs/worca-resolve/${r.eventId}/base`, h.headSha);
  await settled(h);
  assert.equal(id, r.eventId);
  assert.equal(getEvent(id).reason, 'moved');
  assert.equal(remoteFeat(h), h.headSha);
  assertClean(h);
});

test('no tests file on the rule: refused at start, no run, nothing left', async () => {
  const h = scenario({ option: false });
  const r = await h.command();
  assert.deepEqual([r.status, r.reason], ['refused', 'no-tests']);
  assert.equal(h.started.length, 0);
  assert.match(lastComment(h), /names no tests file/);
  assertClean(h);
});

test('the tests file is not on the base: refused after prepare, nothing left', async () => {
  const h = scenario({ fixFile: false });
  const r = await h.command();
  assert.deepEqual([r.status, r.reason], ['refused', 'no-tests']);
  assert.equal(h.started.length, 0);
  assert.match(lastComment(h), /is not on/);
  assertClean(h);
});

test('a workspace rule: the stored folder is empty and the scoped rule settles it', async () => {
  const h = scenario({ workspace: true });
  const row = await attempt(h);
  assert.equal(row.status, 'done');
  assert.notEqual(remoteFeat(h), h.headSha);
});

function planted(h, over = {}) {
  const id = 'aev_planted';
  getDb().prepare(`INSERT INTO automation_events (id, rule_id, project_key, repo, subject, kind, number, url, title, action, via, status, head_sha, created_at, updated_at, phase, push_sha)
      VALUES (?,?,?,?,?,'pr',?,?,'T','resolve','poll',?,?,?,?,?,?)`).run(id, h.rule.id, 'p1', REPO, `resolve:${REPO}#${NUMBER}:c9`, NUMBER, 'u', over.status || 'resolving',
    h.headSha, new Date(h.now - 3_600_000).toISOString(), new Date(over.updatedAt ?? h.now).toISOString(), over.phase ?? null, over.pushSha ?? null);
  g(h.w.b, "fetch", "-q", "origin", "feat");
  g(h.w.b, 'update-ref', `refs/worca-resolve/${id}/head`, h.headSha);
  g(h.w.b, 'branch', `worca-resolve/${id}`, h.headSha);
  return id;
}

test('a stale checking record: one comment, failed interrupted, cleaned, and a second tick is silent', async () => {
  const h = scenario();
  const id = planted(h, { status: 'checking', updatedAt: h.now - 11 * 60_000 });
  await settled(h);
  assert.deepEqual([getEvent(id).status, getEvent(id).reason], ['failed', 'interrupted']);
  assert.equal(h.comments.length, 1);
  assertClean(h);
  await settled(h);
  assert.equal(h.comments.length, 1);
});

test('restart during the tests: interrupted with one comment', async () => {
  const h = scenario();
  const id = planted(h, { phase: 'testing' });
  await settled(h);
  assert.deepEqual([getEvent(id).status, getEvent(id).reason], ['failed', 'interrupted']);
  assert.equal(h.comments.length, 1);
  assertClean(h);
});

test('restart during the push: a remote head equal to push_sha is done, another is interrupted', async () => {
  const done = scenario();
  const id = planted(done, { phase: 'pushing', pushSha: done.headSha });
  await settled(done);
  assert.equal(getEvent(id).status, 'done');
  assert.equal(done.comments.length, 1);
  assert.match(lastComment(done), /^<!-- worca:automation -->\nMerged `dev`/);
  assertClean(done);
  const other = scenario();
  const id2 = planted(other, { phase: 'pushing', pushSha: 'f'.repeat(40) });
  await settled(other);
  assert.deepEqual([getEvent(id2).status, getEvent(id2).reason], ['failed', 'interrupted']);
  assert.equal(other.comments.length, 1);
});

test('restart during the push: a remote head that holds push_sha plus a later commit is done, not "nothing pushed"', async () => {
  const h = scenario();
  const id = planted(h, { phase: 'pushing', pushSha: h.headSha });
  g(h.w.a, 'checkout', '-q', 'feat');
  g(h.w.a, 'commit', '-q', '--allow-empty', '-m', 'later');
  g(h.w.a, 'push', '-q', 'origin', 'feat');
  await settled(h);
  assert.equal(getEvent(id).status, 'done');
  assert.equal(h.comments.length, 1);
  assert.doesNotMatch(lastComment(h), /didn't push/);
  assert.match(lastComment(h), /moved on since/);
  assertClean(h);
});

test('a branch that points elsewhere after the push is said in the comment', async () => {
  const h = scenario();
  let n = 0;
  h.remoteHead = async (...a) => (++n >= 3 ? { ok: true, sha: 'e'.repeat(40) } : remoteHead(...a));
  assert.equal((await attempt(h)).status, 'done');
  assert.match(lastComment(h), /The branch now points at `eeeeeee`, not at this merge\./);
});

test('a run that did not finish: nothing is pushed', async () => {
  const h = scenario({ status: 'error' });
  await nothingPushed(h, await attempt(h), 'run-failed', 'the run ended error');
});

test('the cost cap stops the run and pushes nothing', async () => {
  const h = scenario({ status: 'running', cost: 6 });
  const r = await h.command();
  await settled(h);
  const row = getEvent(r.eventId);
  assert.equal(row.reason, 'cost-cap');
  assertClean(h);
  assert.deepEqual(h.stopped, [['pipe-1', 'cost-cap']]);
  assert.equal(remoteFeat(h), h.headSha);
});

test('a pipeline that vanished fails the attempt and releases the rule', async () => {
  const h = scenario({ status: null });
  const r = await h.command();
  h.pipe.archived = true;
  await h.resolver.tick();
  assert.equal(getEvent(r.eventId).status, 'failed');
  assert.equal(remoteFeat(h), h.headSha);
});

test('a paused attempt is stopped and failed once it stays paused too long', async () => {
  const h = scenario({ status: 'paused' });
  const r = await h.command();
  await h.resolver.tick();
  assert.equal(getEvent(r.eventId).status, 'resolving');
  h.now += 61 * 60_000;
  await h.resolver.tick();
  assert.equal(getEvent(r.eventId).status, 'failed');
  assert.deepEqual(h.stopped, [['pipe-1', 'paused-too-long']]);
});

test('a legacy ended status is settled, not left resolving', async () => {
  const h = scenario({ status: 'aborted' });
  const r = await h.command();
  await h.resolver.tick();
  assert.equal(getEvent(r.eventId).status, 'failed');
  assert.equal(getEvent(r.eventId).reason, 'run-failed');
});

test('a start whose reservation was released meanwhile stops its run and stays failed', async () => {
  const h = scenario();
  h.onStart = () => getDb().prepare("UPDATE automation_events SET status = 'failed', reason = 'interrupted' WHERE action = 'resolve'").run();
  const r = await h.command();
  assert.equal(r.status, 'failed');
  assert.equal(getEvent(r.eventId).status, 'failed');
  assert.deepEqual(h.stopped, [['pipe-1', 'superseded']]);
});

test('a planted replace ref and hook in the project change nothing: pushed from a fresh repository', async () => {
  const h = scenario();
  const proof = join(h.w.dir, 'hook-ran');
  await h.command();
  const id = await h.mergeInRun();
  const hooks = join(h.w.dir, 'hooks'); mkdirSync(hooks);
  for (const name of ['reference-transaction', 'pre-push', 'post-checkout']) { writeFileSync(join(hooks, name), `#!/bin/sh\necho ${name} "$@" >> "${proof}"\n`, { mode: 0o755 }); }
  const good = g(h.w.b, 'rev-parse', `worca-resolve/${id}:f.txt`);
  const marked = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: h.w.b, input: '<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n', encoding: 'utf8' }).stdout.trim();
  g(h.w.b, 'replace', good, marked);
  g(h.w.b, 'config', 'core.hooksPath', hooks);
  await settled(h);
  assert.equal(getEvent(id).status, 'done');
  assert.equal(existsSync(proof), false);
  assert.equal(g(h.origin, 'show', 'refs/heads/feat:f.txt'), 'feat\ndev');
});

const flipAt = (h, n, flip) => { h.getPrFake = (calls) => { if (calls === n) flip(); return { ok: true, pr: calls >= n && h.closed ? { ...h.pr, state: 'closed' } : h.pr }; }; };

test('the pull request closed right before the push: nothing is pushed', async () => {
  const h = scenario();
  flipAt(h, 3, () => { h.closed = true; });
  await nothingPushed(h, await attempt(h), 'closed', 'the pull request is not open any more');
});

test('the option turned off before the push: rule-off', async () => {
  const h = scenario();
  flipAt(h, 3, () => getDb().prepare('UPDATE automation_rules SET options = ? WHERE id = ?').run(JSON.stringify({ comments: true, fixConflicts: false, fixTestsFile: FIX_FILE }), h.rule.id));
  await nothingPushed(h, await attempt(h), 'rule-off', 'the rule or its option');
});

test('write access lost before the push: not-allowed', async () => {
  const h = scenario();
  flipAt(h, 3, () => { h.role = 'read'; });
  await nothingPushed(h, await attempt(h), 'not-allowed', 'the person who asked has no write access any more');
});

test('a push that failed without a refusal but landed: done', async () => {
  const h = scenario();
  h.pushTo = async (o) => { await pushTo(o); return { ok: false, stderr: 'connection reset' }; };
  const row = await attempt(h);
  assert.equal(row.status, 'done');
  assert.notEqual(remoteFeat(h), h.headSha);
  assert.doesNotMatch(lastComment(h), /didn't push/);
});

test('a push that failed and did not land: I didn\'t push anything: the push failed', async () => {
  const h = scenario();
  h.pushTo = async () => ({ ok: false, stderr: 'connection reset' });
  await nothingPushed(h, await attempt(h), 'push-failed', 'the push failed: connection reset');
});

test('a push that failed and a branch that cannot be read: I can\'t tell, never I didn\'t push anything', async () => {
  const h = scenario();
  let n = 0;
  h.remoteHead = async (o) => (++n >= 3 ? { ok: false, error: 'offline' } : remoteHead(o));
  h.pushTo = async () => ({ ok: false, stderr: 'connection reset' });
  const row = await attempt(h);
  assert.deepEqual([row.status, row.reason], ['failed', 'push-unknown']);
  assert.match(lastComment(h), /I can't tell whether the merge was pushed: offline\./);
  assert.doesNotMatch(lastComment(h), /didn't push/);
});

test('restart during the push: the branch deleted after a merge, refs/pull holds the commit: done', async () => {
  const h = scenario();
  g(h.w.a, 'checkout', '-q', 'feat'); g(h.w.a, 'commit', '-q', '--allow-empty', '-m', 'pushed');
  const sha = g(h.w.a, 'rev-parse', 'HEAD');
  g(h.w.a, 'push', '-q', 'origin', `${sha}:refs/pull/${NUMBER}/head`, '--force');
  const id = planted(h, { phase: 'pushing', pushSha: sha });
  g(h.origin, 'update-ref', '-d', 'refs/heads/feat');
  await settled(h);
  assert.equal(getEvent(id).status, 'done');
  assert.doesNotMatch(lastComment(h), /moved on since/);
});

test('restart during the push with an unreadable remote: resolving, then after one hour failed with I can\'t tell', async () => {
  const h = scenario();
  h.remoteHead = async () => ({ ok: false, error: 'offline' });
  const id = planted(h, { phase: 'pushing', pushSha: h.headSha });
  await settled(h);
  assert.equal(getEvent(id).status, 'resolving');
  assert.equal(h.comments.length, 0);
  h.now += 61 * 60_000;
  await settled(h);
  assert.deepEqual([getEvent(id).status, getEvent(id).reason], ['failed', 'push-unknown']);
  assert.match(lastComment(h), /I can't tell whether the merge was pushed/);
  assert.doesNotMatch(lastComment(h), /didn't push/);
});

test('the private branch held by a worktree is removed on a later tick', async () => {
  const h = scenario({ tests: 'exit 3' });
  const r = await h.command();
  const id = await h.mergeInRun();
  const held = join(h.w.dir, 'held');
  g(h.w.b, 'worktree', 'add', '-q', held, `worca-resolve/${id}`);
  await settled(h);
  assert.equal(getEvent(r.eventId).status, 'failed');
  assert.equal(getEvent(id).phase, 'cleanup');
  assert.equal(g(h.w.b, 'branch', '--list', `worca-resolve/${id}`) === '', false);
  g(h.w.b, 'worktree', 'remove', '--force', held);
  await settled(h);
  assert.equal(g(h.w.b, 'branch', '--list', `worca-resolve/${id}`), '');
  assert.equal(getEvent(id).phase, null);
});
