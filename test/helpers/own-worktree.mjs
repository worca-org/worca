// test/helpers/own-worktree.mjs
// A person's own worktree of a project, on a branch of theirs with a commit, whose folder is out of reach: a disk that is
// not mounted, or a folder they moved away. Git shows it as "prunable", yet it works again once the folder is back, and
// until then its registration is all that keeps their branch.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from './tmp.mjs';

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** Is a worktree registered at `dir` in `repo`? */
export const isRegistered = (repo, dir) => git(repo, 'worktree', 'list', '--porcelain').split('\n').includes(`worktree ${dir}`);

/** A worktree an agent made at `dir` for work of its own, on a new branch or on `branch` when that exists.
 *  `assertForgotten(why)`: git does not know it any more, so its branch can go. */
export function agentWorktree(repo, dir, branch) {
  const exists = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo }).status === 0;
  git(repo, 'worktree', 'add', '-q', ...(exists ? [dir, branch] : ['-b', branch, dir]));
  const real = realpathSync(dir);
  return {
    dir: real,
    assertForgotten(why = '') {
      assert.equal(existsSync(real), false, `${why}: the folder is gone`);
      assert.equal(isRegistered(repo, real), false, `${why}: git still knows ${real}`);
      if (!exists) git(repo, 'branch', '-D', branch);
    },
  };
}

/** Take the worktree at `dir` out of reach. Returns the function that puts it back. */
export function moveAway(dir) {
  const away = join(realpathSync(tmpDir('away-')), 'folder');
  renameSync(dir, away);
  return () => renameSync(away, dir);
}

/**
 * `assertKept(why)`: the branch still has the commit, git still lists the folder, and the folder works once it is back.
 * @param {string} repo
 * @param {string} branch  a new branch, or one that exists already
 * @param {{before?:(dir:string)=>void}} [opts] `before`: what they did in it before it went out of reach
 */
export function worktreeOutOfReach(repo, branch, { before = () => {} } = {}) {
  const dir = join(realpathSync(tmpDir('own-worktree-')), 'theirs');
  const exists = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo }).status === 0;
  git(repo, 'worktree', 'add', '-q', ...(exists ? [dir, branch] : ['-b', branch, dir]));
  writeFileSync(join(dir, 'theirs.txt'), 'their own work\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'their own work');
  const tip = git(dir, 'rev-parse', 'HEAD');
  before(dir);
  const putBack = moveAway(dir);
  assert.equal(existsSync(dir), false);
  return {
    dir, tip,
    assertKept(why = '') {
      const ref = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo, encoding: 'utf8' });
      assert.equal(ref.stdout.trim(), tip, `${why}: their branch and its commit are kept`);
      assert.ok(isRegistered(repo, dir), `${why}: git still knows their worktree`);
      putBack();
      assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), branch, `${why}: the folder works again once it is back`);
    },
  };
}
