import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { openBranchWorktree, removeBranchWorktree, releaseBranchWorktree, enforceBranchWorktreeCap, sweepBranchWorktrees, branchCheckoutName } from '../src/core/terminal/worktrees.mjs';
import { listBranchWorktrees, insertBranchWorktree, deleteBranchWorktree } from '../src/core/terminal/store.mjs';
import { checkoutRun } from '../src/core/checkout.mjs';
import { archivePipeline } from '../src/core/pipeline-delete.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { isRegistered, moveAway, worktreeOutOfReach } from './helpers/own-worktree.mjs';

useTempHome(after);
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const repo = realpathSync(tmpDir('term-wt-'));
after(() => rmSync(repo, { recursive: true, force: true }));
git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
writeFileSync(join(repo, 'a.txt'), 'a\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
git(repo, 'branch', 'feat/x'); git(repo, 'branch', 'feat/y'); git(repo, 'branch', 'Feature/ABC-1.2');
const PK = 'repo-0000aaaa';
const projectDirOf = async () => repo;

test('branchCheckoutName is path-safe and distinct per branch', () => {
  assert.match(branchCheckoutName('feat/x'), /^feat-x-[0-9a-f]{6}$/);
  assert.notEqual(branchCheckoutName('feat/x'), branchCheckoutName('feat-x'));
});

test('a free branch is attached; opening again reuses the folder', async () => {
  const a = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/x', by: 'ada' });
  assert.equal(a.detached, false);
  assert.equal(git(a.dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'feat/x');
  const again = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/x' });
  assert.equal(again.dir, a.dir);
  assert.equal(again.reused, true);
});

test('a branch named with capitals and dots attaches as itself', async () => {
  const w = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'Feature/ABC-1.2' });
  assert.equal(w.detached, false);
  assert.equal(git(w.dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'Feature/ABC-1.2');
  assert.equal(git(repo, 'branch', '--list', 'feature/abc-1-2').stdout.trim(), '', 'no sanitized twin was created');
});

test('a branch terminal whose folder was deleted by hand opens again, and the person\'s own worktree out of reach stays', async () => {
  const own = worktreeOutOfReach(repo, 'their-branch');
  const x = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/x' });
  rmSync(x.dir, { recursive: true, force: true });
  const again = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/x' });
  assert.deepEqual([again.dir, again.detached, again.warning], [x.dir, false, null]);
  assert.equal(git(again.dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'feat/x', 'on its branch, as before');
  own.assertKept('a branch terminal');
  git(repo, 'worktree', 'remove', '--force', own.dir);
});

test('a run\'s branch opens attached once its checkout was deleted by hand', async () => {
  git(repo, 'branch', 'feat/tried');
  const { id } = await seedPipeline(repo, { status: 'done', branch: { source: 'main', feature: 'feat/tried', runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  const { members: [m] } = await checkoutRun({ id });
  rmSync(m.worktreeDir, { recursive: true, force: true });
  const w = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/tried' });
  assert.deepEqual([w.detached, w.warning], [false, null]);
  await removeBranchWorktree(w.dir, { force: true, projectDirOf });
});

test('a branch that the person\'s own worktree out of reach holds opens detached, and theirs stays', async () => {
  const own = worktreeOutOfReach(repo, 'feat/unseen');
  const w = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/unseen' });
  assert.deepEqual([w.detached, /detached copy/.test(w.warning)], [true, true]);
  own.assertKept('a branch terminal on their branch');
  await removeBranchWorktree(w.dir, { force: true, projectDirOf });
  git(repo, 'worktree', 'remove', '--force', own.dir);
});

test('so does one held by the checkout of an archived run that the person moved away', async () => {
  git(repo, 'branch', 'feat/moved');
  const { id, key } = await seedPipeline(repo, { status: 'done', branch: { source: 'main', feature: 'feat/moved', runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  const { members: [m] } = await checkoutRun({ id });
  moveAway(m.worktreeDir);
  await archivePipeline({ key, id });
  const w = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/moved' });
  assert.deepEqual([w.detached, isRegistered(repo, m.worktreeDir)], [true, true]);
  assert.ok(w.warning.includes(`${m.worktreeDir}, a folder that cannot be found now`), w.warning);
  await removeBranchWorktree(w.dir, { force: true, projectDirOf });
});

test('the branch held by the person\'s own checkout opens detached, with a warning', async () => {
  const m = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'main' });
  assert.equal(m.detached, true);
  assert.match(m.warning, /detached copy/);
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'main', 'the person\'s checkout is untouched');
});

test('unknown or unsafe branches are refused', async () => {
  await assert.rejects(openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'nope' }), { code: 'NO_BRANCH' });
  await assert.rejects(openBranchWorktree({ projectKey: PK, projectDir: repo, branch: '-x' }), { code: 'BAD_BRANCH' });
});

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

test('new files that a setting of git hides keep the folder, as other changes do', async () => {
  git(repo, 'branch', 'feat/hidden');
  const w = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/hidden' });
  git(repo, 'config', 'status.showUntrackedFiles', 'no');
  try {
    writeFileSync(join(w.dir, 'mine.txt'), 'unsaved\n');
    assert.equal(git(w.dir, 'status', '--porcelain').stdout, '');
    assert.deepEqual(await releaseBranchWorktree(w.dir, { keep: 'never', projectDirOf }), { removed: false, reason: 'dirty' });
    assert.ok(existsSync(join(w.dir, 'mine.txt')));
    rmSync(join(w.dir, 'mine.txt'));
    assert.deepEqual(await releaseBranchWorktree(w.dir, { keep: 'never', projectDirOf }), { removed: true });
  } finally { git(repo, 'config', '--unset', 'status.showUntrackedFiles'); }
});

test('a folder in it that git may not open: only force removes it, and until then it is a whole checkout', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  git(repo, 'branch', 'feat/shut');
  const w = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/shut' });
  const shut = join(w.dir, 'notes');
  mkdirSync(shut); writeFileSync(join(shut, 'only-copy.txt'), 'mine\n'); chmodSync(shut, 0);
  try {
    assert.deepEqual(await releaseBranchWorktree(w.dir, { keep: 'never', projectDirOf }), { removed: false, reason: 'dirty' });
    assert.deepEqual([isRegistered(repo, w.dir), git(w.dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim()], [true, 'feat/shut']);
  } finally { chmodSync(shut, 0o755); }
  assert.equal((await removeBranchWorktree(w.dir, { projectDirOf, force: true })).removed, true);
  assert.equal(existsSync(w.dir), false);
});

test('force removes a dirty folder; the cap evicts the least recently used clean one', async () => {
  const y = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/y' });
  writeFileSync(join(y.dir, 'wip.txt'), 'x\n');
  assert.deepEqual(await removeBranchWorktree(y.dir, { projectDirOf }), { removed: false, reason: 'dirty' });
  assert.deepEqual(await removeBranchWorktree(y.dir, { force: true, projectDirOf }), { removed: true });
  const before = listBranchWorktrees().length;
  const { evicted } = await enforceBranchWorktreeCap({ max: before - 1, busyDirs: new Set(), projectDirOf });
  assert.equal(evicted.length, 1);
  assert.equal(listBranchWorktrees().length, before - 1);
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

test('closing and quickly reopening a branch terminal never removes the new terminal\'s folder', async () => {
  git(repo, 'branch', 'feat/z');
  const z = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/z' });
  const busy = new Set();
  const released = releaseBranchWorktree(z.dir, { keep: 'never', busyDirs: () => busy, projectDirOf });
  const again = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/z' });
  busy.add(again.dir);
  await released;
  assert.ok(existsSync(again.dir), 'the reopened terminal\'s folder is there');
  assert.equal(git(again.dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'feat/z');
  assert.ok(listBranchWorktrees().some((w) => w.dir === again.dir), 'and still recorded');
});

test('a folder that became busy while the release checked it is kept (busyDirs read again before git)', async () => {
  const z = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/z' });
  let busyNow = false;
  const released = releaseBranchWorktree(z.dir, { keep: 'never', busyDirs: () => new Set(busyNow ? [z.dir] : []), projectDirOf });
  busyNow = true;
  assert.deepEqual(await released, { removed: false, reason: 'in-use' });
  assert.ok(existsSync(z.dir));
});

test('the cap and the sweep keep a folder in which a terminal opened while they checked it', async () => {
  git(repo, 'branch', 'feat/late');
  const other = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/x' });
  const { dir } = await openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/late' });
  const others = listBranchWorktrees().map((w) => w.dir).filter((d) => d !== dir);
  assert.ok(others.includes(other.dir));
  for (const clean of [(o) => enforceBranchWorktreeCap({ max: 1, ...o }), (o) => sweepBranchWorktrees({ keep: 'never', maxCheckouts: 0, ...o })]) {
    const busy = new Set(others);
    await clean({ busyDirs: () => new Set(busy), projectDirOf: async () => { busy.add(dir); return repo; } });
    assert.deepEqual([busy.has(dir), existsSync(dir)], [true, true]);
  }
});

test('a branch opened while git removes its folder gets a new folder, not the one that goes', async () => {
  git(repo, 'branch', 'feat/again');
  const open = () => openBranchWorktree({ projectKey: PK, projectDir: repo, branch: 'feat/again' });
  const { dir } = await open();
  let opening;
  assert.deepEqual(await removeBranchWorktree(dir, { projectDirOf, isBusy: () => { opening = open(); return false; } }), { removed: true });
  const again = await opening;
  assert.deepEqual([again.dir, again.reused, existsSync(dir)], [dir, false, true]);
});

test('the look for commits that a removal would lose runs no command that the checkout\'s git config names', { skip: process.platform === 'win32' }, async () => {
  const own = realpathSync(templateRepo('term-planted', { branch: 'main', user: true }));
  const { dir } = await openBranchWorktree({ projectKey: 'planted-0000aaaa', projectDir: own, branch: 'main' });
  const ran = join(own, 'ran');
  writeFileSync(join(own, '.git', 'refs', 'heads', 'missing'), `${'1'.repeat(40)}\n`);
  for (const [k, v] of [['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['protocol.ext.allow', 'always'], ['remote.origin.url', `ext::touch ${ran}`]]) git(own, 'config', k, v);
  git(dir, 'rev-list', '-1', '--branches');
  assert.ok(existsSync(ran), 'git alone runs the command');
  rmSync(ran);
  assert.deepEqual(await releaseBranchWorktree(dir, { keep: 'never', projectDirOf: async () => own }), { removed: false, reason: 'unpushed-commits' });
  assert.equal(existsSync(ran), false);
  deleteBranchWorktree(dir);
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
