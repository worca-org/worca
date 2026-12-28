import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _resetForTests } from '../src/core/db.mjs';
import { writeStoreMeta, findPipelineRowById } from '../src/core/artifacts.mjs';
import { _testing as gitSync } from '../src/core/git-sync.mjs';
import { checkRunBase, updateRunBranch, settleResolutions, pushIfPublished } from '../src/core/base-conflicts.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { g, GITCONFIG, world as makeWorld, teammatePush, commitOnFeat, mergeBaseOnFeat } from './helpers/base-world.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let root; const saved = {};
before(async () => {
  root = tmpDir('base-conflicts-');
  for (const k of ['HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'WORCA_HOME']) saved[k] = process.env[k];
  process.env.HOME = root; process.env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig'); process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.WORCA_HOME = join(root, 'home');
  await writeFile(process.env.GIT_CONFIG_GLOBAL, GITCONFIG);
  _resetForTests();
});
after(async () => {
  _resetForTests();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => { gitSync.reset(); gitInfo.reset(); });

const world = () => makeWorld(root);
const brOf = (id) => JSON.parse(findPipelineRowById(id).branch);

async function seedRun(w, branch = {}, state = {}) {
  const { id, key } = await seedPipeline(w.a, { title: 'T', status: 'done', ...state,
    branch: { source: 'dev', feature: 'feat', branchKept: true, ...branch } });
  writeStoreMeta(key, 'project', { key, name: 'a', path: w.a });
  return { id, key };
}
function conflictWorld() {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); teammatePush(w, 'f.txt', 'upstream\n');
  return w;
}

test('updateRunBranch: clean -> merge commit, record up-to-date, ff push when published; never --force', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); g(w.a, 'push', '-q', 'origin', 'feat'); teammatePush(w, 'g.txt', 'u\n');
  const { id } = await seedRun(w, { published: { remote: 'origin', sha: g(w.a, 'rev-parse', 'feat'), at: 'x' } });
  const r = await updateRunBranch({ id, by: 'ann' });
  assert.equal(r.via, 'commit-tree');
  assert.equal(r.push.pushed, true);
  assert.equal(g(w.a, 'rev-parse', 'origin/feat'), r.to);
  const br = brOf(id);
  assert.equal(br.baseCheck.status, 'up-to-date');
  assert.equal(br.published.sha, r.to);
  gitInfo.setRunner((cmd, args, opts) => (args[0] === 'for-each-ref' ? { ok: false, stdout: '', stderr: '', code: -1 } : gitInfo.defaultRun(cmd, args, opts)));
  assert.equal((await pushIfPublished(id, { projectKey: 'k', projectDir: w.a, br })).pushed, false, 'git said nothing about the branch');
  assert.equal(br.tipSha, r.to, 'Archive can tell that the run left the branch there');
  gitInfo.reset();
  const own = world(); commitOnFeat(own, 'f.txt', 'feature\n'); teammatePush(own, 'g.txt', 'u\n');
  const kept = await updateRunBranch({ id: (await seedRun(own)).id });
  assert.deepEqual([kept.push, g(own.a, 'rev-parse', 'feat'), g(own.a, 'ls-remote', 'origin', 'refs/heads/feat')],
    [{ pushed: false, reason: 'unpublished' }, kept.to, ''], 'a branch nobody published stays on this machine');
});

test('an update from the base that cannot be done leaves the branch, the remote and the record as they were', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); g(w.a, 'push', '-q', 'origin', 'feat'); teammatePush(w, 'g.txt', 'u\n');
  const pushed = g(w.a, 'rev-parse', 'feat');
  const open = join(w.dir, 'open');
  const holding = (code) => { let asked = 0; return () => { if (++asked === 2) throw Object.assign(new Error('taken during the check'), { code }); }; };
  const rows = [
    ['NOT_FINISHED', { opts: { isFinishing: () => true } }],
    ['RESOLVING', { opts: { isActive: (runId) => runId === 'resolver' }, branch: { baseResolve: { via: 'pipeline', runId: 'resolver', at: 'x', files: ['f.txt'], fileCount: 1 } } }],
    ['TAKEN', { opts: { assertFree: holding('TAKEN') } }],
    ['DIRTY', { before: () => { g(w.a, 'worktree', 'add', '-q', open, 'feat'); writeFileSync(join(open, 'f.txt'), 'not saved in git\n'); },
      after: () => { assert.equal(readFileSync(join(open, 'f.txt'), 'utf8'), 'not saved in git\n'); g(w.a, 'worktree', 'remove', '--force', open); } }],
    ['MOVED', { text: 'newer', before: () => gitSync.setRunner((args, opts) => {
      if (args[0] === 'update-ref') { gitSync.reset(); commitOnFeat(w, 'f.txt', 'newer\n'); }
      return gitSync.defaultRun(args, opts);
    }) }],
    ['CONFLICTS', { text: 'newer', check: 'conflicts', before: () => { teammatePush(w, 'f.txt', 'theirs\n'); g(w.a, 'fetch', '-q', 'origin'); } }],
  ];
  for (const [code, { opts = {}, branch = {}, text = 'feature', check, before: prepare = () => {}, after: also = () => {} }] of rows) {
    gitSync.reset();
    const { id } = await seedRun(w, { published: { remote: 'origin', sha: pushed, at: 'x' }, ...branch });
    const record = brOf(id);
    prepare();
    const refused = await updateRunBranch({ id, ...opts }).then(() => 'updated', (e) => e.code);
    const { baseCheck, ...left } = brOf(id);
    assert.deepEqual([refused, g(w.a, 'log', '-1', '--format=%s', 'feat'), g(w.a, 'show', 'feat:f.txt'), g(w.dir, '-C', 'origin.git', 'rev-parse', 'feat'), left, baseCheck?.status],
      [code, 'feat f.txt', text, pushed, record, check], code);
    also();
  }
});

test('settleResolutions: a solved conflict is pushed once the run that solves it ended; markers committed in a terminal are caught, the mark stays, nothing is pushed', async () => {
  const w = conflictWorld();
  g(w.a, 'push', '-q', 'origin', 'feat');
  const pushed = g(w.a, 'rev-parse', 'feat');
  const { id, key } = await seedRun(w, { published: { remote: 'origin', sha: pushed, at: 'x' },
    baseResolve: { via: 'terminal', at: 'x', files: ['f.txt'], fileCount: 1 } });
  mergeBaseOnFeat(w, { markers: true });
  const { members } = await checkRunBase(id);
  assert.equal(members[0].baseCheck.status, 'up-to-date');
  const s = await settleResolutions(id, members);
  assert.equal(s[key].baseCheck.status, 'conflicts');
  assert.equal(s[key].baseCheck.kind, 'markers');
  assert.deepEqual(s[key].baseCheck.files, ['f.txt']);
  assert.equal(s[key].push, null);
  const br = brOf(id);
  assert.equal(br.baseCheck.kind, 'markers');
  assert.ok(br.baseResolve, 'the mark stays');
  assert.equal(g(w.a, 'rev-parse', 'origin/feat'), pushed, 'nothing was pushed');

  {
    const w = conflictWorld();
    g(w.a, 'push', '-q', 'origin', 'feat');
    const pushed = g(w.a, 'rev-parse', 'feat');
    const mark = { via: 'pipeline', runId: 'resolver', at: 'x', files: ['f.txt'], fileCount: 1 };
    const { id, key } = await seedRun(w, { published: { remote: 'origin', sha: pushed, at: 'x' }, baseResolve: mark });
    mergeBaseOnFeat(w);
    const tip = g(w.a, 'rev-parse', 'feat');
    const { members } = await checkRunBase(id);
    const remoteTip = () => g(w.dir, '-C', 'origin.git', 'rev-parse', 'feat');
    assert.deepEqual([await settleResolutions(id, members, { isActive: () => true }), brOf(id).baseResolve, remoteTip()], [{}, mark, pushed]);
    const { [key]: { push } } = await settleResolutions(id, members, { isActive: () => false });
    assert.deepEqual([push, brOf(id).baseResolve, brOf(id).published.sha, remoteTip()], [{ pushed: true, remote: 'origin', sha: tip }, undefined, tip, tip]);

    const newer = { status: 'conflicts', at: new Date(Date.now() + 60_000).toISOString(), files: ['f.txt'], fileCount: 1 };
    const late = await seedRun(w, { baseCheck: newer });
    const r = await checkRunBase(late.id);
    assert.deepEqual([r.members[0].baseCheck, r.members[0].tree, brOf(late.id).baseCheck], [newer, null, newer]);
  }
});
