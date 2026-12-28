import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { world, g, GITCONFIG } from './helpers/base-world.mjs';
import { getDb } from '../src/core/db.mjs';
import { createRule, getEvent } from '../src/core/automations.mjs';
import { conflictGit } from '../src/core/pr-conflict.mjs';
import { fetchRefs, remoteBranchSha, pushCommitTo } from '../src/core/git-sync.mjs';
import { createPrResolver } from '../src/core/pr-resolve.mjs';

useTempHome(after, 'pr-resolve-push-');
process.env.WORCA_GH_WRITE_TOKEN = 'dummy-write-token';
process.env.GIT_CONFIG_GLOBAL = join(tmpDir('resolve-cfg'), 'cfg');
writeFileSync(process.env.GIT_CONFIG_GLOBAL, GITCONFIG);
const roots = [];
after(async () => Promise.all(roots.map((d) => rm(d, { recursive: true, force: true }))));
beforeEach(() => { getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events'); });

const REPO = 'o/r';
const NUMBER = 7;
const GOOD = 'Resolved f.txt: kept both lines\nTests passed: node --test test/f.test.mjs';

function run(args, { cwd, env = {} }) {
  return new Promise((res) => execFile('git', args, { cwd, env: { ...process.env, ...env } }, (err, stdout, stderr) => res({ ok: !err, code: err ? (err.code ?? 1) : 0, stdout, stderr })));
}

function scenario({ verdict = { cycle: 1, summary: GOOD }, status = 'done', cost = 0 } = {}) {
  getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events');
  const root = tmpDir('resolve-push'); roots.push(root);
  const w = world(root);
  g(w.a, 'checkout', '-q', 'feat'); writeFileSync(join(w.a, 'f.txt'), 'feat\n'); g(w.a, 'commit', '-qam', 'feat edit'); g(w.a, 'push', '-q', 'origin', 'feat');
  g(w.a, 'checkout', '-q', 'dev'); writeFileSync(join(w.a, 'f.txt'), 'dev\n'); g(w.a, 'commit', '-qam', 'dev edit'); g(w.a, 'push', '-q', 'origin', 'dev');
  const origin = join(w.dir, 'origin.git');
  const headSha = g(origin, 'rev-parse', 'refs/heads/feat');
  g(origin, 'update-ref', `refs/pull/${NUMBER}/head`, headSha);
  g(w.b, 'branch', 'feat', g(w.b, 'rev-parse', 'origin/dev'));
  const localFeat = g(w.b, 'rev-parse', 'feat');
  const rule = createRule({ projectKey: 'p1', projectDir: w.b, repo: REPO, event: 'pr.opened', action: 'review', workflowId: 'wf_review',
    options: { comments: true, fixConflicts: true }, now: Date.now() });
  const pr = { state: 'open', merged: false, mergeable: false, html_url: `https://github.com/${REPO}/pull/${NUMBER}`, title: 'T',
    head: { sha: headSha, ref: 'feat', repo: { full_name: REPO } }, base: { ref: 'dev', repo: { full_name: REPO } } };
  const h = { w, origin, rule, pr, headSha, localFeat, comments: [], started: [], calls: [], pipe: { status, cost }, verdict: [verdict], stopped: [], now: Date.now() };
  h.resolver = createPrResolver({
    hostFor: () => ({
      getPr: async () => ({ ok: true, pr: h.pr }),
      comment: async (a) => { h.comments.push(a.body); return { ok: true, json: { id: 100 + h.comments.length } }; },
      permission: async () => ({ ok: true, role: 'write' }),
      review: async () => { h.calls.push('review'); return { ok: true }; },
    }),
    remoteOf: async () => 'origin',
    git: { fetchRefs, remoteBranchSha, pushCommitTo, run: (a, o) => conflictGit(a, { cwd: o?.cwd, env: o?.env }) },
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
  h.command = () => h.resolver.handleCommand({ rule, repo: REPO, number: NUMBER, comment: { id: 1, user: { login: 'carol' } }, via: 'poll' });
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
  return getEvent(id);
}
const remoteFeat = (h) => g(h.origin, 'rev-parse', 'refs/heads/feat');
const lastComment = (h) => h.comments.at(-1) || '';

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
  assert.match(lastComment(h), /Tests: `node --test test\/f\.test\.mjs` passed\./);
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
}

test('head moved: nothing is pushed', async () => {
  const h = scenario();
  const r = await h.command();
  assert.equal(r.status, 'resolving');
  g(h.w.a, 'checkout', '-q', 'feat'); writeFileSync(join(h.w.a, 'late.txt'), 'l\n'); g(h.w.a, 'add', '-A'); g(h.w.a, 'commit', '-qm', 'late'); g(h.w.a, 'push', '-q', 'origin', 'feat');
  const moved = remoteFeat(h);
  await h.mergeInRun();
  await h.resolver.tick();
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
  await h.resolver.tick();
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

test('tests failed, or not reported: nothing is pushed', async () => {
  const failed = scenario({ verdict: { cycle: 1, summary: 'Resolved f.txt: x\nTests failed: npm test' } });
  await nothingPushed(failed, await attempt(failed), 'tests', 'the related tests failed');
  const silent = scenario({ verdict: { cycle: 1, summary: 'Resolved f.txt: x' } });
  await nothingPushed(silent, await attempt(silent), 'tests', 'the run did not say which tests ran');
  const changes = scenario({ verdict: { cycle: 1, summary: GOOD, verdict: 'request_changes' } });
  await nothingPushed(changes, await attempt(changes), 'tests', 'the run');
});

test('no related tests, or tests that could not run: nothing is pushed, the reply says why', async () => {
  const none = scenario({ verdict: { cycle: 1, summary: 'Resolved f.txt: x\nNo related tests: docs only' } });
  await nothingPushed(none, await attempt(none), 'tests', 'the run found no related tests: docs only');
  const could = scenario({ verdict: { cycle: 1, summary: 'Resolved f.txt: x\nTests could not run: npm test: offline' } });
  await nothingPushed(could, await attempt(could), 'tests', 'the related tests could not run: npm test: offline');
});

test('a run that did not finish: nothing is pushed', async () => {
  const h = scenario({ status: 'error' });
  await nothingPushed(h, await attempt(h), 'run-failed', 'the run ended error');
});

test('the cost cap stops the run and pushes nothing', async () => {
  const h = scenario({ status: 'running', cost: 6 });
  const r = await h.command();
  await h.resolver.tick();
  const row = getEvent(r.eventId);
  assert.equal(row.reason, 'cost-cap');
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
