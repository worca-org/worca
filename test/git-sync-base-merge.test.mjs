import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkBaseMerge, mergeBaseInto, startConflictMerge, _testing } from '../src/core/git-sync.mjs';
import { g, GITCONFIG, world as makeWorld, teammatePush, commitOnFeat } from './helpers/base-world.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let root; const saved = {};
before(async () => {
  root = tmpDir('base-merge-');
  for (const k of ['HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) saved[k] = process.env[k];
  process.env.HOME = root; process.env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig'); process.env.GIT_CONFIG_NOSYSTEM = '1';
  await writeFile(process.env.GIT_CONFIG_GLOBAL, GITCONFIG);
});
after(async () => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => _testing.reset());

const world = () => makeWorld(root);

test('mergeBaseInto in a clean checkout merges there; a dirty one is refused', async () => {
  const w = world();
  commitOnFeat(w, 'f.txt', 'feature\n'); teammatePush(w, 'g.txt', 'upstream\n');
  const wt = join(w.dir, 'co');
  const c = await checkBaseMerge(w.a, { base: 'dev', feature: 'feat' });
  _testing.setRunner((args, opts) => { if (args[0] === 'commit-tree') g(w.a, 'worktree', 'add', '-q', wt, 'feat'); return _testing.defaultRun(args, opts); });
  const taken = await mergeBaseInto(w.a, { feature: 'feat', baseSha: c.baseSha, headSha: c.headSha, baseRef: c.baseRef, tree: c.tree });
  assert.deepEqual([taken.ok, taken.kind, g(w.a, 'rev-parse', 'feat')], [false, 'in-use', c.headSha], 'a branch checked out meanwhile does not move under the person');
  _testing.reset();
  writeFileSync(join(wt, 'f.txt'), 'dirty\n');
  let r = await mergeBaseInto(w.a, { feature: 'feat', baseSha: c.baseSha, headSha: c.headSha, baseRef: c.baseRef, tree: c.tree });
  assert.equal(r.kind, 'dirty');
  const over = await startConflictMerge(wt, { feature: 'feat', baseSha: c.baseSha, baseRef: c.baseRef });
  assert.deepEqual([over.ok, over.kind, readFileSync(join(wt, 'f.txt'), 'utf8'), g(wt, 'status', '--porcelain')], [false, 'dirty', 'dirty\n', 'M f.txt'], 'no merge starts over work that is not committed');
  g(wt, 'checkout', '--', 'f.txt');
  _testing.setRunner((args, opts) => (args[0] === 'status' ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : _testing.defaultRun(args, opts)));
  for (const slow of [await mergeBaseInto(w.a, { feature: 'feat', baseSha: c.baseSha, headSha: c.headSha, baseRef: c.baseRef, tree: c.tree }),
    await startConflictMerge(wt, { feature: 'feat', baseSha: c.baseSha, baseRef: c.baseRef })]) {
    assert.deepEqual([slow.ok, slow.kind], [false, 'failed']);
  }
  const silent = (ref) => _testing.setRunner((args, opts) => (args.includes(`${ref}^{commit}`)
    ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : _testing.defaultRun(args, opts)));
  for (const ref of ['refs/heads/feat', 'refs/remotes/origin/dev']) {
    silent(ref);
    const slow = await checkBaseMerge(w.a, { base: 'dev', feature: 'feat' });
    assert.deepEqual([slow.status, slow.kind], ['error', 'failed'], ref);
  }
  silent('HEAD');
  assert.equal((await mergeBaseInto(w.a, { feature: 'feat', baseSha: c.baseSha, headSha: c.headSha, baseRef: c.baseRef, tree: c.tree })).kind, 'failed');
  silent('MERGE_HEAD');
  assert.equal((await startConflictMerge(wt, { feature: 'feat', baseSha: c.baseSha, baseRef: c.baseRef })).kind, 'failed');
  _testing.reset();
  r = await mergeBaseInto(w.a, { feature: 'feat', baseSha: c.baseSha, headSha: c.headSha, baseRef: c.baseRef, tree: c.tree });
  assert.equal(r.ok, true); assert.equal(r.via, 'merge');
  assert.equal(readFileSync(join(wt, 'g.txt'), 'utf8'), 'upstream\n', 'the checkout has the base change');
});

