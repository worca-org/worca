// test/git-lock.test.mjs
// clearStaleGitLocks: a git killed while holding a lock (SIGKILL skips git's own cleanup)
// leaves index.lock, HEAD.lock or the branch's ref lock behind, and every later add/commit
// in that checkout fails with "File exists". The helper removes a lock only when it is old
// enough that no live git can still own it. Run teardown is the real case, so the
// linked-worktree gitdir and the common dir it shares with every worktree are covered.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, utimes, realpath, rm } from 'node:fs/promises';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { clearStaleGitLocks, onIndexCopy, staleGitLockNote, STALE_INDEX_LOCK_MS } from '../src/core/git-lock.mjs';
import { snapshotWorktreePatch, commitStagedWork } from '../src/core/worktree.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const created = [];
after(async () => { for (const d of created) await rm(d, { recursive: true, force: true }); });

async function tmp() {
  const dir = await realpath(tmpDir('worca-cc-git-lock-'));
  created.push(dir);
  return dir;
}

const g = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

const STALE = STALE_INDEX_LOCK_MS + 60_000;

function freshRepo() {
  const dir = realpathSync(templateRepo('git-lock', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } }));
  created.push(dir);
  return dir;
}

/** A linked worktree on `feature`. Its index and HEAD locks live under <repo>/.git/worktrees/<name>/,
 *  the branch ref and packed-refs locks in the common <repo>/.git that every worktree shares. */
async function linkedWorktree() {
  const repo = await freshRepo();
  const wt = join(await tmp(), 'wt');
  g(repo, ['worktree', 'add', '-q', '-b', 'feature', wt]);
  const admin = join(repo, '.git', 'worktrees', 'wt');
  return {
    repo, wt,
    lock: join(admin, 'index.lock'),
    headLock: join(admin, 'HEAD.lock'),
    refLock: join(repo, '.git', 'refs', 'heads', 'feature.lock'),
    packedLock: join(repo, '.git', 'packed-refs.lock'),
  };
}

async function plantLock(path, ageMs) {
  await writeFile(path, '');
  const t = (Date.now() - ageMs) / 1000;
  await utimes(path, t, t);
}

const treeOf = (dir, ref) => g(dir, ['ls-tree', '-r', '--name-only', ref]).stdout.split('\n').filter(Boolean);

// One repo: nothing to clear before any lock exists, then a fresh lock is planted
// and must survive.
test('nothing to clear: no lock, a fresh lock (kept), not a git checkout', async () => {
  const repo = await freshRepo();
  await checkRows([
    { name: 'no lock, or not a git checkout: nothing to clear', run: async () => {
      assert.deepEqual(await clearStaleGitLocks(repo), []);
      assert.deepEqual(await clearStaleGitLocks(await tmp()), []);
    } },
    { name: 'keeps a fresh index.lock: a live git may still own it', run: async () => {
      const lock = join(repo, '.git', 'index.lock');
      await plantLock(lock, 5_000);
      assert.deepEqual(await clearStaleGitLocks(repo), []);
      assert.equal(existsSync(lock), true);
    } },
  ]);
});

// One linked worktree: snapshot with no lock, then plant a stale lock and snapshot
// again to a second path, then plant what a killed `git commit` leaves and snapshot a third time.
test('snapshotWorktreePatch: no clearedLocks without a lock; past stale locks it saves the work and reports each removal', async () => {
  const { wt, lock, headLock, refLock } = await linkedWorktree();
  await writeFile(join(wt, 'feature.mjs'), 'export {};\n');
  await checkRows([
    { name: 'snapshotWorktreePatch reports no clearedLocks when there was no lock', run: async () => {
      const res = await snapshotWorktreePatch(wt, join(await tmp(), 'retained.patch'));
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal('clearedLocks' in res, false);
    } },
    { name: 'snapshotWorktreePatch saves the work past a stale lock (retained-run discard/delete)', run: async () => {
      await plantLock(lock, STALE);
      const out = join(await tmp(), 'retained.patch');
      const res = await snapshotWorktreePatch(wt, out);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.file, out);
      assert.equal(existsSync(lock), false);
      // the caller turns each one into a run warning / audit line, so the removal leaves a trace
      assert.deepEqual(res.clearedLocks.map((l) => l.path), [lock]);
      assert.ok(res.clearedLocks[0].ageMs >= STALE_INDEX_LOCK_MS);
      assert.match(staleGitLockNote(res.clearedLocks[0]), /removed a stale git index lock \(\d+ min old/);
    } },
    { name: 'a git commit killed while it updated the branch leaves the index, HEAD and ref locks: all are removed and reported', run: async () => {
      for (const p of [lock, headLock, refLock]) await plantLock(p, STALE);
      const out = join(await tmp(), 'retained.patch');
      const res = await snapshotWorktreePatch(wt, out);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.file, out);
      assert.deepEqual([lock, headLock, refLock].filter((p) => existsSync(p)), []);
      assert.deepEqual(res.clearedLocks.map((l) => [l.kind, l.path]), [['index', lock], ['HEAD', headLock], ['branch ref', refLock]]);
    } },
  ]);
});

test('HEAD and branch ref locks in a linked worktree: stale ones are removed and the commit goes through; a fresh ref lock is kept', async () => {
  await checkRows([
    { name: 'every stale lock is removed and returned, each resolved to its own folder, each with its own note', run: async () => {
      const { wt, lock, headLock, refLock, packedLock } = await linkedWorktree();
      for (const p of [lock, headLock, refLock, packedLock]) await plantLock(p, STALE);
      const cleared = await clearStaleGitLocks(wt);
      assert.deepEqual(cleared.map((l) => [l.kind, l.path]),
        [['index', lock], ['HEAD', headLock], ['branch ref', refLock], ['packed-refs', packedLock]]);
      assert.deepEqual([lock, headLock, refLock, packedLock].filter((p) => existsSync(p)), []);
      for (const l of cleared) {
        assert.ok(l.ageMs >= STALE_INDEX_LOCK_MS);
        assert.equal(staleGitLockNote(l),
          `removed a stale git ${l.kind} lock (${Math.round(l.ageMs / 60_000)} min old, left by a killed git process): ${l.path}`);
      }
    } },
    { name: 'a stale HEAD.lock and branch ref lock: the end-of-run commit goes through', run: async () => {
      const { repo, wt, headLock, refLock } = await linkedWorktree();
      await writeFile(join(wt, 'feature.mjs'), 'export {};\n');
      await plantLock(headLock, STALE);
      await plantLock(refLock, STALE);
      const res = await commitStagedWork(wt, { message: 'worca: x', branch: 'feature' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.committed, true);
      assert.deepEqual([headLock, refLock].filter((p) => existsSync(p)), []);
      assert.ok(treeOf(repo, 'feature').includes('feature.mjs'));
    } },
    { name: 'a fresh branch ref lock is kept (another worktree\'s live commit may hold it) and the commit fails as before', run: async () => {
      const { repo, wt, refLock } = await linkedWorktree();
      await writeFile(join(wt, 'feature.mjs'), 'export {};\n');
      await plantLock(refLock, 5_000);
      assert.deepEqual(await clearStaleGitLocks(wt), []);
      const res = await commitStagedWork(wt, { message: 'worca: x', branch: 'feature' });
      assert.equal(res.ok, false);
      assert.equal(res.step, 'commit');
      assert.match(res.message, /feature\.lock/);
      assert.equal(existsSync(refLock), true);
      assert.equal(treeOf(repo, 'feature').includes('feature.mjs'), false);
    } },
    { name: 'a detached HEAD has no branch ref lock to check; its HEAD.lock is still removed', run: async () => {
      const { wt, headLock, refLock } = await linkedWorktree();
      g(wt, ['checkout', '-q', '--detach']);
      await plantLock(headLock, STALE);
      await plantLock(refLock, STALE);
      assert.deepEqual((await clearStaleGitLocks(wt)).map((l) => l.path), [headLock]);
      assert.equal(existsSync(refLock), true);
    } },
  ]);
});

test('onIndexCopy: the changes are saved while the index is held, and it stays as it was', async () => {
  const { wt, lock } = await linkedWorktree();
  const index = lock.slice(0, -'.lock'.length);
  const seed = join(wt, 'seed.txt');
  /** Saves as Discard does. `during` runs right before the save. */
  const save = async (during = () => {}) => {
    const out = join(await tmp(), 'a.patch');
    const now = () => (existsSync(index) ? readFileSync(index) : null);
    const before = now();
    const res = await onIndexCopy(wt, `${out}.index`, async (gitEnv) => { await during(gitEnv); return snapshotWorktreePatch(wt, out, { gitEnv }); });
    assert.deepEqual(now(), before, 'the index');
    assert.equal(existsSync(`${out}.index`), false, 'the copy goes');
    return { ...res, patch: res.file ? readFileSync(res.file, 'utf8') : null };
  };
  await writeFile(join(wt, 'staged.txt'), 'staged\n');
  g(wt, ['add', 'staged.txt']);
  await writeFile(join(wt, 'new.txt'), 'new\n');
  await checkRows([
    { name: 'no other git can stage or commit meanwhile, and the lock goes at the end', run: async () => {
      const { patch } = await save(() => {
        for (const args of [['add', 'new.txt'], ['commit', '-qm', 'staged']]) assert.match(g(wt, args).stderr, /index\.lock': File exists/);
      });
      assert.deepEqual(patch.match(/^\+(?:staged|new)$/gm), ['+new', '+staged']);
      assert.equal(existsSync(lock), false);
      assert.equal(g(wt, ['status', '--porcelain']).stdout, 'A  staged.txt\n?? new.txt\n');
    } },
    { name: 'also when the save throws', run: async () => {
      await assert.rejects(save(() => { throw new Error('no'); }), { message: 'no' });
      assert.equal(existsSync(lock), false);
    } },
    { name: 'also when the server stops in the middle of it, and once it is done a stop leaves the lock of another git alone', run: async () => {
      const copy = join(await tmp(), 'copy');
      /** What the lock and the copy are after a process that runs `then`, which has `onIndexCopy`, `lock` and its `args`. */
      const leftBy = (then) => {
        const child = `import { writeFileSync } from 'node:fs';
          const { onIndexCopy } = await import(${JSON.stringify(new URL('../src/core/git-lock.mjs', import.meta.url).href)});
          const [lock, ...args] = ${JSON.stringify([lock, wt, copy])};
          ${then}`;
        const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', child], { encoding: 'utf8' });
        assert.equal(status, 7, stderr);
        return [lock, copy].map((p) => existsSync(p));
      };
      assert.deepEqual(leftBy('await onIndexCopy(...args, () => process.exit(7));'), [false, false]);
      assert.deepEqual(leftBy("await onIndexCopy(...args, () => ({})); writeFileSync(lock, ''); process.exit(7);"), [true, false]);
      await rm(lock);
    } },
    { name: 'another git holds the index: nothing is saved, and its lock stays', run: async () => {
      await plantLock(lock, 0);
      const res = await save(() => assert.fail('it must not come to this'));
      assert.deepEqual([res.ok, res.message], [false, `another git is at work there, it holds ${lock}`]);
      assert.equal(existsSync(lock), true);
      await rm(lock);
    } },
    { name: 'a lock left by a killed git goes, and is reported', run: async () => {
      await plantLock(lock, STALE);
      const res = await save();
      assert.deepEqual([res.ok, res.clearedLocks.map((l) => l.path)], [true, [lock]]);
    } },
    { name: 'a file that changed, at the same size, in the second the index was written is saved too', run: async () => {
      const second = (p) => Math.floor(statSync(p).mtimeMs / 1000);
      do {
        writeFileSync(seed, 'seed\n');
        assert.equal(g(wt, ['add', 'seed.txt']).status, 0);
        writeFileSync(seed, 'SEED\n');
      } while (second(seed) !== second(index));
      while (second(index) === Math.floor(Date.now() / 1000)) await new Promise((r) => { setTimeout(r, 20); });
      assert.match((await save()).patch, /^\+SEED$/m);
    } },
    { name: 'a split index still finds the file that it shares, though git throws old ones away at once', run: async () => {
      for (const args of [['config', 'splitIndex.sharedIndexExpire', 'now'], ['update-index', '--split-index']]) assert.equal(g(wt, args).status, 0);
      for (let i = 0; i < 30; i++) writeFileSync(join(wt, `many-${i}.txt`), `${i}\n`);
      assert.match((await save()).patch, /many-29\.txt/);
      assert.match(g(wt, ['status', '--porcelain']).stdout, /^A  staged\.txt$/m);
    } },
    ...(process.platform === 'win32' ? [] : [{ name: 'an index that is a link is read through it, and stays one', run: async () => {
      renameSync(index, `${index}.real`);
      symlinkSync(`${index}.real`, index);
      assert.match((await save()).patch, /^\+SEED$/m);
      assert.equal(lstatSync(index).isSymbolicLink(), true);
    } }]),
    { name: 'no index: the changes are saved, and there is none afterwards', run: async () => {
      rmSync(index);
      assert.match((await save()).patch, /^\+SEED$/m);
    } },
    { name: 'no checkout there: git says so', run: async () => {
      const dir = await tmp();
      const res = await onIndexCopy(dir, join(dir, 'copy'), (gitEnv) => snapshotWorktreePatch(dir, join(dir, 'a.patch'), { gitEnv }));
      assert.match(res.message, /^fatal: not a git repository/);
    } },
  ]);
});
