import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { openBranchWorktree, removeBranchWorktree, releaseBranchWorktree, enforceBranchWorktreeCap, sweepBranchWorktrees } from '../src/core/terminal/worktrees.mjs';
import { insertBranchWorktree, deleteBranchWorktree } from '../src/core/terminal/store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const repo = realpathSync(tmpDir('term-wt-'));
after(() => rmSync(repo, { recursive: true, force: true }));
git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
writeFileSync(join(repo, 'a.txt'), 'a\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
git(repo, 'branch', 'feat/x'); git(repo, 'branch', 'feat/y'); git(repo, 'branch', 'Feature/ABC-1.2');
const PK = 'repo-0000aaaa';
const projectDirOf = async () => repo;

test('keep never releases a clean folder, never a dirty one, never a busy one; the branch stays', async () => {
  const y = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/y' });
  writeFileSync(join(y.dir, 'wip.txt'), 'unsaved\n');
  assert.deepEqual(await releaseBranchWorktree(y.dir, { keep: 'never', busyDirs: new Set(), projectDirOf }), { removed: false, reason: 'dirty' });
  assert.ok(existsSync(join(y.dir, 'wip.txt')));
  assert.deepEqual(await releaseBranchWorktree(y.dir, { keep: 'on-success', busyDirs: new Set(), projectDirOf }), { removed: false });
  rmSync(join(y.dir, 'wip.txt'));
  assert.deepEqual(await releaseBranchWorktree(y.dir, { keep: 'never', busyDirs: new Set([y.dir]), projectDirOf }), { removed: false });
  assert.deepEqual(await releaseBranchWorktree(y.dir, { keep: 'never', busyDirs: new Set(), projectDirOf }), { removed: true });
  assert.equal(existsSync(y.dir), false);
  assert.match(git(repo, 'branch', '--list', 'feat/y').stdout, /feat\/y/, 'the branch is never deleted');
});

test('a detached copy holding commits no branch reaches is never auto-removed (data loss guard)', async () => {
  const m = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'main' });
  assert.equal(m.detached, true);
  writeFileSync(join(m.dir, 'orphan.txt'), 'only-here\n');
  git(m.dir, 'add', '-A'); git(m.dir, 'commit', '-qm', 'orphan commit');
  assert.deepEqual(await releaseBranchWorktree(m.dir, { keep: 'never', busyDirs: new Set(), projectDirOf }), { removed: false, reason: 'unpushed-commits' });
  assert.ok(existsSync(m.dir));
  const { evicted } = await enforceBranchWorktreeCap({ max: 0, busyDirs: new Set(), projectDirOf });
  assert.ok(!evicted.includes(m.dir));
  assert.ok(existsSync(m.dir));
  assert.deepEqual(await removeBranchWorktree(m.dir, { projectDirOf }), { removed: false, reason: 'unpushed-commits' });
  assert.deepEqual(await removeBranchWorktree(m.dir, { force: true, projectDirOf }), { removed: true });
  assert.equal(existsSync(m.dir), false);
});

test('the project\'s own folder is never removed, even if a row ever named it: release, cap, sweep and force all refuse', async () => {
  insertBranchWorktree({ dir: repo, projectKey: PK, branch: 'main', detached: false });
  try {
    assert.deepEqual(await releaseBranchWorktree(repo, { keep: 'never', busyDirs: new Set(), projectDirOf }), { removed: false, reason: 'project-dir' });
    assert.ok(!(await enforceBranchWorktreeCap({ max: 0, busyDirs: new Set(), projectDirOf })).evicted.includes(repo));
    await sweepBranchWorktrees({ keep: 'never', maxCheckouts: 0, busyDirs: new Set(), projectDirOf });
    assert.deepEqual(await removeBranchWorktree(repo, { force: true, projectDirOf }), { removed: false, reason: 'project-dir' });
    const typed = join(dirname(repo), basename(repo).toUpperCase());
    if (existsSync(typed)) assert.deepEqual(await removeBranchWorktree(repo, { force: true, projectDirOf: async () => typed }), { removed: false, reason: 'project-dir' }, 'the project is typed in another spelling');
    assert.ok(existsSync(join(repo, 'a.txt')), 'the checkout and its files are there');
    assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'main');
  } finally {
    deleteBranchWorktree(repo);
  }
});
