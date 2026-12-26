import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkConflictMerge, refHoldsCommit, _testing as gitInfo } from '../src/core/git-info.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dir = tmpDir('conflict-merge-');
after(() => rmSync(dir, { recursive: true, force: true }));
const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();
const commit = (file, text, msg) => { writeFileSync(join(dir, file), text); git('add', file); git('commit', '-qm', msg); return git('rev-parse', 'HEAD'); };

test('checkConflictMerge: the base must be merged, and no added line may be a conflict marker', async () => {
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  commit('a.txt', 'one\n', 'base');
  git('checkout', '-qb', 'feat');
  const head = commit('a.txt', 'feat\n', 'feat');
  git('checkout', '-q', 'main');
  const base = commit('a.txt', 'main\n', 'main moves');
  git('checkout', '-q', 'feat');

  assert.deepEqual(await checkConflictMerge(dir, { baseSha: base, from: head, to: head }), { ok: true, merged: false, markers: [] });

  try { git('merge', '--no-ff', 'main'); } catch {}
  git('add', 'a.txt'); git('commit', '-qm', 'merge with markers');
  const bad = await checkConflictMerge(dir, { baseSha: base, from: head, to: git('rev-parse', 'HEAD') });
  assert.equal(bad.merged, true);
  assert.deepEqual(bad.markers.map((m) => m.split(':')[0]), ['a.txt', 'a.txt', 'a.txt']);

  const good = commit('a.txt', 'feat and main  \n', 'resolve');
  assert.deepEqual(await checkConflictMerge(dir, { baseSha: base, from: head, to: good }), { ok: true, merged: true, markers: [] });
  assert.equal((await checkConflictMerge(dir, { baseSha: 'nope', from: head, to: good })).ok, false);
});

test('refHoldsCommit: contained or not; a missing ref or commit is not contained; no repository is an error', async () => {
  git('checkout', '-qB', 'rh', 'main');
  const older = git('rev-parse', 'HEAD');
  const tip = commit('rh.txt', '1\n', 'rh tip');
  git('update-ref', 'refs/remotes/up/dev', tip);
  const aside = git('commit-tree', '-m', 'aside', `${older}^{tree}`, '-p', older);
  const ref = 'refs/remotes/up/dev';
  const holds = async (sha, r = ref) => refHoldsCommit(dir, { ref: r, sha });
  assert.deepEqual(await holds(tip), { ok: true, holds: true }, 'equal');
  assert.deepEqual(await holds(older), { ok: true, holds: true }, 'ancestor');
  assert.deepEqual(await holds(aside), { ok: true, holds: false }, 'not contained');
  assert.deepEqual(await holds('a'.repeat(40)), { ok: true, holds: false }, 'never fetched');
  git('branch', 'up/gone', tip);
  assert.deepEqual(await holds(tip, 'refs/remotes/up/gone'), { ok: true, holds: false }, 'a local branch of the same name never answers');
  const bare = tmpDir('conflict-merge-none-');
  try { assert.equal((await refHoldsCommit(bare, { ref, sha: tip })).ok, false); }
  finally { rmSync(bare, { recursive: true, force: true }); }
});

test('refHoldsCommit: a ref or a commit that git would read as an option is refused before git starts, never "not contained"', async () => {
  const sha = 'a'.repeat(40);
  const started = [];
  gitInfo.setRunner((cmd, args) => { started.push(args); return Promise.resolve({ ok: false, stdout: '', stderr: '', code: 1 }); });
  try {
    for (const ask of [{ ref: '--all', sha }, { ref: 'refs/heads/main', sha: '--all' }]) {
      assert.deepEqual(await refHoldsCommit(dir, ask), { ok: false, error: 'not a full ref name and a commit sha' });
    }
  } finally { gitInfo.reset(); }
  assert.deepEqual(started, []);
});
