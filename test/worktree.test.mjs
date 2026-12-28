import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { existsSync, realpathSync } from 'node:fs';

import { sanitizeBranchName, listLocalBranches, createWorktree, removeWorktree, deleteBranchIfAt, createDetachedWorktree } from '../src/core/worktree.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { isRegistered, moveAway, worktreeOutOfReach } from './helpers/own-worktree.mjs';

const created = [];
async function freshRepo({ initialBranch = 'main' } = {}) {
  const dir = templateRepo('wt', { branch: initialBranch, user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  return dir;
}
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

test('createWorktree refuses an option-like sourceBranch', async () => {
  const repo = await freshRepo();
  await assert.rejects(
    () => createWorktree({ projectDir: repo, pipelineId: 'inj', sourceBranch: '--force', featureBranch: 'worca-cc/x' }),
    /not a valid ref/,
  );
  assert.ok(!existsSync(join(repo, '.worca-cc', 'worktrees', 'inj')));
});

test('a worktree of the person whose folder is out of reach keeps its branch, its commits and its registration', async () => {
  const cases = [
    { name: 'removeWorktree with the branch it holds', branch: 'worca-cc/held', run: async (repo) => {
      const res = await removeWorktree({ projectDir: repo, branch: 'worca-cc/held', force: true });
      assert.equal(res.ok, false);
      assert.match(res.steps.find((s) => s.step === 'branch-delete').stderr, /worca-cc\/held/, 'git names the branch it refuses');
    } },
    { name: 'removeWorktree of another checkout', branch: 'theirs', run: async (repo) => {
      const wt = await createWorktree({ projectDir: repo, pipelineId: 'mine', sourceBranch: 'main', featureBranch: 'worca-cc/mine' });
      const res = await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, branch: wt.branch, force: true });
      assert.equal(res.ok, true, JSON.stringify(res.steps));
      assert.equal(isRegistered(repo, wt.worktreeDir), false);
    } },
    { name: 'deleteBranchIfAt of the branch it holds', branch: 'worca-cc/at-tip', run: async (repo, own) => {
      const res = await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/at-tip', sha: own.tip });
      assert.deepEqual([res.deleted, res.reason], [false, 'checked-out']);
    } },
    { name: 'createWorktree on another branch that exists', branch: 'theirs', run: async (repo) => {
      spawnSync('git', ['-C', repo, 'branch', 'worca-cc/reused']);
      const wt = await createWorktree({ projectDir: repo, pipelineId: 'reuse', sourceBranch: 'main', featureBranch: 'worca-cc/reused' });
      assert.equal(wt.reusedExisting, true);
    } },
    { name: 'createDetachedWorktree', branch: 'theirs', run: async (repo) => {
      await createDetachedWorktree({ projectDir: repo, worktreeDir: join(repo, '.wt-look'), ref: 'main' });
    } },
  ];
  await checkRows(cases.map(({ name, branch, run }) => ({ name, run: async () => {
    const repo = await freshRepo();
    const own = worktreeOutOfReach(repo, branch);
    await run(repo, own);
    own.assertKept(name);
  } })));

  const repo = await freshRepo();
  const again = (pipelineId) => createWorktree({ projectDir: repo, pipelineId, sourceBranch: 'main', featureBranch: 'worca-cc/mine' });
  const { worktreeDir } = await again('first');
  spawnSync('git', ['-C', repo, 'worktree', 'lock', worktreeDir]);
  moveAway(worktreeDir);
  await assert.rejects(again('second'), /already checked out/);
  assert.equal(isRegistered(repo, worktreeDir), true, 'one the person locked, also where Worca made it');
  spawnSync('git', ['-C', repo, 'worktree', 'unlock', worktreeDir]);
  await again('second');
  assert.equal(isRegistered(repo, worktreeDir), false);
});

const revParse = (dir, ref) => spawnSync('git', ['-C', dir, 'rev-parse', ref]).stdout.toString().trim();

test('deleteBranchIfAt: keeps a branch that moved past its start commit, and one that a run still needs', async () => {
  const repo = await freshRepo();
  const sha = revParse(repo, 'main');
  const wt = join(repo, '.wt-moved');
  spawnSync('git', ['-C', repo, 'worktree', 'add', '-b', 'worca-cc/moved-1', '--', wt, 'main']);
  await writeFile(join(wt, 'x.txt'), 'x\n');
  spawnSync('git', ['-C', wt, 'add', '-A']);
  spawnSync('git', ['-C', wt, 'commit', '-qm', 'agent']);
  spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', wt]);
  const res = await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/moved-1', sha });
  assert.equal(res.deleted, false);
  assert.equal(res.reason, 'moved');
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/moved-1'));
  const at = { projectDir: repo, branch: 'worca-cc/moved-1', sha: revParse(repo, 'refs/heads/worca-cc/moved-1') };
  assert.deepEqual(await deleteBranchIfAt({ ...at, keep: async () => 'a paused run' }), { deleted: false, reason: 'needed', why: 'a paused run' });
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/moved-1'));
  assert.deepEqual(await deleteBranchIfAt({ ...at, keep: async () => null }), { deleted: true });
});

test('deleteBranchIfAt: keeps a branch that a rebase or a bisect goes back to, in a worktree and in the project folder itself', async () => {
  const start = {
    'a rebase': (g) => { g('commit', '-q', '--allow-empty', '-m', 'one'); g('rebase', '-q', '--exec', 'false', 'HEAD~1'); },
    'a bisect': (g) => { g('bisect', 'start'); g('checkout', '-q', '--detach'); },
    'a rebase that moves it along': (g) => {
      g('commit', '-q', '--allow-empty', '-m', 'one'); g('switch', '-q', '-c', 'above'); g('commit', '-q', '--allow-empty', '-m', 'two');
      g('rebase', '-q', '--update-refs', '--exec', 'false', 'HEAD~2');
    },
  };
  await checkRows(Object.keys(start).flatMap((what) => [false, true].map((linked) => ({ name: `${what} in ${linked ? 'a worktree' : 'the project folder'}`, run: async () => {
    const repo = realpathSync(await freshRepo());
    const dir = linked ? join(repo, '.wt-busy') : repo;
    if (linked) spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'worca-cc/busy', dir]); else spawnSync('git', ['-C', repo, 'switch', '-q', '-c', 'worca-cc/busy']);
    start[what]((...a) => spawnSync('git', ['-C', dir, ...a]));
    assert.equal(spawnSync('git', ['-C', dir, 'branch', '--show-current']).stdout.toString().trim(), '', 'precondition: git lists it as detached');
    const res = await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/busy', sha: revParse(repo, 'refs/heads/worca-cc/busy') });
    assert.deepEqual([res.deleted, res.reason, res.holder], [false, 'checked-out', dir]);
    assert.ok((await listLocalBranches(repo)).includes('worca-cc/busy'));
  } }))));
});

test('sanitizeBranchName: every output passes git check-ref-format --branch', () => {
  const rows = ['feature//x', '//a', 'a//b///c', 'x/', '-x', '..', 'a..b', 'a/.b', 'x.lock', 'a.lock/b', '@', '@{u}', 'HEAD',
    'a b/c', 'café/über', 'a'.repeat(79) + '/x', 'a'.repeat(78) + '//x', 'a/'.repeat(60), 'a/-b', 'a/b-', '_a', 'a/-/b', '', '!!!'];
  for (const raw of rows) {
    const out = sanitizeBranchName(raw);
    assert.ok(out.length <= 80, raw);
    assert.equal(sanitizeBranchName(out), out, `idempotent: ${raw}`);
    if (out) assert.equal(spawnSync('git', ['check-ref-format', '--branch', out]).status, 0, `${raw} -> ${out}`);
  }
});

