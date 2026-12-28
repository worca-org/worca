import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { repoSnapshot } from './helpers/repo-snapshot.mjs';
import { projectKey } from '../src/core/store.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { uncommittedPatch } from '../src/core/git-info.mjs';
import * as copy from '../src/core/workflow-tests/project-copy.mjs';
import * as store from '../src/core/workflow-tests/store.mjs';
import { guardedGitEnv } from '../src/core/git-guard.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { patchFs } from './helpers/fs-gate.mjs';
import { checkRows } from './helpers/rows.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { gitCalls } from './helpers/git-calls.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const commit = (cwd, msg) => git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-am', msg);
const dirs = [];
let home, wh, real, key;
beforeEach(() => {
  home = tmpDir('worca-cc-wftcopy-');
  _resetForTests(); process.env.WORCA_HOME = home; wh = worcaHome();
  real = templateRepo('wftcopy', { branch: 'main', user: true, files: { 'README.md': '# hi\n', 'src/a.mjs': 'export const a = 1;\n' } });
  dirs.push(home, real);
  key = projectKey(real);
});
after(() => { _resetForTests(); delete process.env.WORCA_HOME; for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

test('the copy has no remote, long paths on, and making it only reads the project', async () => {
  const was = repoSnapshot(real);
  const a = await copy.ensureTestCopy(key, { projectDir: real });
  assert.equal(a.created, true);
  assert.equal(a.dir, join(wh, 'workflow-tests', 'repos', key));
  assert.equal(git(a.dir, 'remote'), '');
  assert.equal(git(a.dir, 'config', 'core.longpaths'), 'true');
  assert.equal((await copy.ensureTestCopy(key, { projectDir: real })).created, false, 'made once');
  assert.equal(repoSnapshot(real), was);
});

test('a start point: HEAD of the branch the folder is on, pinned in the copy', async () => {
  const was = repoSnapshot(real);
  const head = git(real, 'rev-parse', 'HEAD');
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  assert.deepEqual([p.startSha, p.startRef, p.startCommit, p.changes], [head, 'main', head, null]);
  assert.ok(Number.isFinite(Date.parse(p.startAt)));
  const dir = join(wh, 'workflow-tests', 'repos', key);
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${head}`), head);
  assert.equal(repoSnapshot(real), was);
});

test('uncommitted changes: one start commit on top, the same every time, and nothing written to the project', async () => {
  writeFileSync(join(real, 'src', 'a.mjs'), 'export const a = 2;\n');
  writeFileSync(join(real, 'notes.md'), 'new file\n');
  const was = repoSnapshot(real);
  const head = git(real, 'rev-parse', 'HEAD');
  const p = await copy.pinStart({ key, name: 'real', projectDir: real, includeChanges: true });
  assert.ok(p.changes && p.changes.length);
  assert.notEqual(p.startCommit, head);
  const dir = join(wh, 'workflow-tests', 'repos', key);
  assert.equal(git(dir, 'rev-parse', `${p.startCommit}^`), head, 'its parent is the start commit');
  assert.equal(git(dir, 'show', `${p.startCommit}:src/a.mjs`), 'export const a = 2;');
  assert.equal(git(dir, 'show', `${p.startCommit}:notes.md`), 'new file');
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${p.startCommit}`), p.startCommit, 'the start commit is pinned');
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${head}`), head, 'and so is the commit it sits on (D53: both)');
  const again = await copy.pinStart({ key, name: 'real', projectDir: real, includeChanges: true });
  assert.equal(again.startCommit, p.startCommit, 'deterministic (D53)');
  assert.equal(repoSnapshot(real), was, 'scratch objects: the project gets no new object');
});

test('uncommitted changes: scratch objects leave the project\'s object store unchanged (without them, blobs land there)', async () => {
  writeFileSync(join(real, 'brand-new.md'), 'x\n');
  const out = join(home, 'p.patch');
  const before = repoSnapshot(real);
  await uncommittedPatch(real, { base: 'HEAD', outFile: out });
  assert.notEqual(repoSnapshot(real), before, 'blobs were hashed into .git/objects');
  const before2 = repoSnapshot(real);
  await uncommittedPatch(real, { base: 'HEAD', outFile: out, scratchObjects: true });
  assert.equal(repoSnapshot(real), before2);
  assert.match(readFileSync(out, 'utf8'), /brand-new\.md/);
});

test('a copy that is gone is made again, with the same start commit', async () => {
  writeFileSync(join(real, 'src', 'a.mjs'), 'export const a = 3;\n');
  const p = await copy.pinStart({ key, name: 'real', projectDir: real, includeChanges: true });
  rmSync(join(wh, 'workflow-tests'), { recursive: true, force: true });
  const r = await copy.ensureStartCommit({ key, projectDir: real, project: p, changes: p.changes });
  assert.equal(r.startCommit, p.startCommit);
  assert.equal(r.copyDir, join(wh, 'workflow-tests', 'repos', key));
});

test('LFS and submodules are refused with the board 39 sentences; changes only on the checked-out branch', async () => {
  writeFileSync(join(real, '.gitattributes'), '*.psd filter=lfs diff=lfs merge=lfs -text\n');
  git(real, 'add', '.gitattributes'); commit(real, 'lfs');
  await assert.rejects(copy.pinStart({ key, name: 'design-assets', projectDir: real }),
    { code: 'NOT_READY', message: "design-assets keeps large files with Git LFS. Worca's own copy of the project would not have them, so tries could go wrong." });
  git(real, 'rm', '-q', '.gitattributes'); commit(real, 'no lfs');
  mkdirSync(join(real, 'art', 'psd'), { recursive: true });
  writeFileSync(join(real, 'art', 'psd', '.gitattributes'), '# not lfs: *.txt filter=lfs\n*.psd filter=lfs diff=lfs merge=lfs -text\n');
  git(real, 'add', 'art'); commit(real, 'nested lfs');
  await assert.rejects(copy.pinStart({ key, name: 'design-assets', projectDir: real }), { code: 'NOT_READY', message: /Git LFS/ }, 'a nested .gitattributes counts');
  writeFileSync(join(real, 'art', 'psd', '.gitattributes'), '# *.psd filter=lfs diff=lfs merge=lfs -text\n  #*.ai filter=lfs\n');
  commit(real, 'lfs commented out');
  assert.equal(await copy.projectUnsupported({ projectDir: real, sha: git(real, 'rev-parse', 'HEAD') }), null, 'a commented line is not LFS');
  await assert.rejects(copy.projectUnsupported({ projectDir: real, sha: 'f'.repeat(40) }), { code: 'NOT_READY' }, 'a git error is not "supported"');
  git(real, 'rm', '-q', '-r', 'art'); commit(real, 'no art');
  writeFileSync(join(real, '.gitmodules'), '[submodule "x"]\n\tpath = x\n\turl = ../x\n');
  git(real, 'add', '.gitmodules'); commit(real, 'sub');
  await assert.rejects(copy.pinStart({ key, name: 'mobile-app', projectDir: real }),
    { code: 'NOT_READY', message: "mobile-app holds other projects inside it (submodules). Worca's own copy of the project would not have them, so tries could go wrong." });
  git(real, 'rm', '-q', '.gitmodules'); commit(real, 'no sub');
  git(real, 'branch', 'side');
  await assert.rejects(copy.pinStart({ key, name: 'real', projectDir: real, ref: 'side', includeChanges: true }), /only for the branch your project folder is on/);
});

test('behind, tree size and the branch list', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  writeFileSync(join(real, 'README.md'), '# one\n'); commit(real, 'one');
  writeFileSync(join(real, 'README.md'), '# two\n'); commit(real, 'two');
  assert.equal(await copy.behindCount({ projectDir: real, startSha: p.startSha, startRef: 'main' }), 2);
  assert.equal(await copy.behindCount({ projectDir: real, startSha: p.startSha, startRef: 'gone' }), null);
  assert.equal(await copy.treeBytes({ projectDir: real, sha: p.startSha }), '# hi\n'.length + 'export const a = 1;\n'.length);
  git(real, 'branch', 'older', p.startSha);
  const branches = await copy.listBranches(real);
  assert.deepEqual(branches.map((b) => [b.name, b.current]), [['main', true], ['older', false]]);
  assert.ok(Number.isFinite(await copy.freeDiskBytes(home)));
});

test('removing a try checkout: the folder, its branch and its run root go; a junction is never followed', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const runRoot = join(wh, 'runs', 'abcd1234');
  const wt = join(runRoot, 'repos', key);
  mkdirSync(join(runRoot, 'repos'), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-abcd1234', '--', wt, p.startCommit);
  const outside = tmpDir('worca-cc-wftstore-');
  dirs.push(outside);
  writeFileSync(join(outside, 'keep.txt'), 'keep');
  mkdirSync(join(wt, 'node_modules'));
  symlinkSync(outside, join(wt, 'node_modules', '.pnpm-store'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.ok((await copy.dirBytes(wt)) < 10_000, 'the size walk does not follow the junction either');
  const r = await copy.removeTryCheckout({ copyDir: dir, worktreeDir: wt, branch: 'worca-cc/try-abcd1234', runRoot, pipelineId: 'abcd1234' });
  assert.deepEqual(r, { removed: true, error: null });
  assert.equal(existsSync(wt), false);
  assert.equal(existsSync(runRoot), false);
  assert.equal(existsSync(join(outside, 'keep.txt')), true, 'never through the junction');
  assert.throws(() => git(dir, 'rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/try-abcd1234'));
  assert.equal(git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
});

test('a busy file is retried; one that stays busy is reported, not thrown', async () => {
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls < 3) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); };
  assert.equal(await copy.removeTree(join(home, 'x'), { rmImpl: flaky, waitMs: 1 }), null);
  assert.equal(calls, 3);
  const stuck = async () => { throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }); };
  assert.match(await copy.removeTree(join(home, 'x'), { rmImpl: stuck, waitMs: 1, attempts: 2 }), /EBUSY/);
});

test('Windows long paths: a checkout with paths over 260 characters is removed', async () => {
  const top = join(home, 'deep');
  const deep = join(top, ...Array.from({ length: 12 }, (_, i) => `node_modules_level_${i}_xxxxxxxxxxxxxxxx`));
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'index.js'), 'x');
  assert.ok(join(deep, 'index.js').length > 260, 'longer than MAX_PATH');
  assert.ok((await copy.dirBytes(top)) >= 1);
  assert.equal(await copy.removeTree(top), null);
  assert.equal(existsSync(top), false);
});

test('the boot sweep prunes leftover worktrees and deletes leftover try branches', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'feed0001', 'repos', key);
  mkdirSync(join(wh, 'runs', 'feed0001', 'repos'), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/left-feed0001', '--', wt, p.startCommit);
  rmSync(join(wh, 'runs'), { recursive: true, force: true });
  assert.deepEqual(await copy.sweepCopiesBeforeAnyStart(), { copies: 1, branches: 1 });
  assert.throws(() => git(dir, 'rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/left-feed0001'));
});

const fold = (p) => { const r = realpathSync.native(p); return process.platform === 'win32' ? r.toLowerCase() : r; };

test('an enclosing repository is never written: a copy whose .git is an empty folder is made again; removal and the sweep skip a broken copy', async () => {
  git(home, 'init', '-q', '-b', 'main');
  writeFileSync(join(home, '.gitignore'), '.worca-cc/\n');
  git(home, 'add', '.gitignore'); git(home, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'outer');
  const outer = repoSnapshot(home);
  const dir = join(wh, 'workflow-tests', 'repos', key);
  mkdirSync(join(dir, '.git'), { recursive: true });
  assert.equal(fold(git(dir, 'rev-parse', '--absolute-git-dir')), fold(join(home, '.git')), 'the trap: plain git walks up');
  assert.throws(() => execFileSync('git', ['rev-parse', '--git-dir'], { cwd: dir, stdio: 'pipe',
    env: { ...process.env, GIT_CEILING_DIRECTORIES: join(wh, 'workflow-tests', 'repos') } }), 'the ceiling stops the walk on this platform');
  const head = git(real, 'rev-parse', 'HEAD');
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  assert.equal(fold(git(dir, 'rev-parse', '--absolute-git-dir')), fold(join(dir, '.git')), 'made again as a repository of its own');
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${head}`), head);
  const wt = join(wh, 'runs', 'cafe0001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-cafe0001', '--', wt, p.startCommit);
  assert.deepEqual(await copy.removeTryCheckout({ copyDir: dir, worktreeDir: wt, branch: 'worca-cc/try-cafe0001',
    runRoot: join(wh, 'runs', 'cafe0001'), pipelineId: 'cafe0001' }), { removed: true, error: null });
  assert.deepEqual(await copy.sweepCopiesBeforeAnyStart(), { copies: 1, branches: 0 });
  rmSync(join(dir, '.git'), { recursive: true, force: true }); mkdirSync(join(dir, '.git'));
  const r = await copy.removeTryCheckout({ copyDir: dir, branch: 'worca-cc/try-cafe0002' });
  assert.equal(r.removed, false);
  assert.match(r.error, /not a usable copy/);
  const logged = [];
  assert.deepEqual(await copy.sweepCopiesBeforeAnyStart({ log: (...a) => logged.push(a) }), { copies: 0, branches: 0 });
  assert.ok(logged.some(([level, msg]) => level === 'warn' && msg.includes(key)), 'the skipped copy is reported');
  assert.equal(repoSnapshot(home), outer, 'the enclosing repository got nothing');
});

test('a copy that got a remote is repaired in place (pins, branches and live worktrees kept); a failed clone leaves nothing behind', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'd00d0001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-d00d0001', '--', wt, p.startCommit);
  getDb().prepare("INSERT INTO pipelines (id, project_key, status, is_test) VALUES ('d00d0001', ?, 'running', 1)").run(key);
  git(wt, 'remote', 'add', 'origin', real);
  git(dir, 'remote', 'add', 'upstream', real);
  git(dir, 'config', 'gc.auto', '1');
  const b = await copy.ensureTestCopy(key, { projectDir: real });
  assert.deepEqual(b, { dir, created: false }, 'repaired, not made again');
  assert.equal(git(dir, 'remote'), '');
  assert.equal(git(dir, 'config', 'gc.auto'), '0', 'the settings are set again');
  assert.equal(git(dir, 'config', 'core.longpaths'), 'true');
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${p.startCommit}`), p.startCommit, 'the pin is kept');
  assert.equal(git(dir, 'rev-parse', 'refs/heads/worca-cc/try-d00d0001'), p.startCommit, 'the try branch is kept');
  assert.ok(existsSync(join(wt, 'README.md')), 'the live checkout is kept');
  const bad = tmpDir('worca-cc-wftnotrepo-');
  dirs.push(bad);
  await assert.rejects(copy.ensureTestCopy('not-a-repo-0badc0de', { projectDir: bad }), { code: 'NOT_READY' });
  assert.deepEqual(readdirSync(join(wh, 'workflow-tests', 'repos')), [key], 'no temporary clone folder is left');
});

test('a start point the copy does not have yet is fetched; a start SHA is pinned exactly; ensureStartCommit without changes', async () => {
  await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  writeFileSync(join(real, 'README.md'), '# one\n'); commit(real, 'one');
  const mid = git(real, 'rev-parse', 'HEAD');
  writeFileSync(join(real, 'README.md'), '# two\n'); commit(real, 'two');
  const tip = git(real, 'rev-parse', 'HEAD');
  const was = repoSnapshot(real);
  assert.throws(() => execFileSync('git', ['cat-file', '-e', `${tip}^{commit}`], { cwd: dir, stdio: 'pipe' }), 'not in the copy yet');
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  assert.deepEqual([p.startSha, p.startCommit, p.startRef], [tip, tip, 'main']);
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${tip}`), tip);
  const bySha = await copy.pinStart({ key, name: 'real', projectDir: real, sha: mid });
  assert.deepEqual([bySha.startSha, bySha.startCommit, bySha.startRef, bySha.changes], [mid, mid, null, null]);
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${mid}`), mid);
  await assert.rejects(copy.pinStart({ key, name: 'real', projectDir: real, sha: 'a'.repeat(40) }), { code: 'NOT_READY', message: /no longer in the project/ });
  rmSync(join(wh, 'workflow-tests'), { recursive: true, force: true });
  assert.deepEqual(await copy.ensureStartCommit({ key, projectDir: real, project: bySha }), { copyDir: dir, startCommit: mid });
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${mid}`), mid);
  assert.equal(repoSnapshot(real), was);
});

test('removal waits for the job that holds the copy, and a branch that cannot be deleted is reported', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'beef0001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/held-beef0001', '--', wt, p.startCommit);
  const wt2 = join(wh, 'runs', 'beef0002', 'repos', key);
  mkdirSync(dirname(wt2), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-beef0002', '--', wt2, p.startCommit);
  let release;
  const held = copy.withNonReentrantKeyLock(key, () => new Promise((r) => { release = r; }));
  let done = false;
  const removing = copy.removeTryCheckout({ copyDir: dir, worktreeDir: wt2, branch: 'worca-cc/held-beef0001' }).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(done, false, 'it waits for the lock');
  assert.equal(existsSync(wt2), false, 'the checkout folder goes before the lock: only the copy writes wait');
  release(); await held;
  const r = await removing;
  assert.equal(r.removed, false);
  assert.match(r.error, /worca-cc\/held-beef0001/);
  assert.equal(git(dir, 'rev-parse', '--verify', '-q', 'refs/heads/worca-cc/held-beef0001'), p.startCommit);
});

test('the boot sweep removes a clone folder left half made by a crash', async () => {
  await copy.pinStart({ key, name: 'real', projectDir: real });
  const left = join(wh, 'workflow-tests', 'repos', `.clone-${key}-AbC123`);
  mkdirSync(join(left, '.git', 'objects'), { recursive: true });
  writeFileSync(join(left, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const logged = [];
  assert.deepEqual(await copy.sweepCopiesBeforeAnyStart({ log: (...a) => logged.push(a) }), { copies: 1, branches: 0 });
  assert.equal(existsSync(left), false);
  assert.ok(existsSync(join(wh, 'workflow-tests', 'repos', key, '.git')), 'the copy itself stays');
});

test('final review I2: the copy repair always unsets the settings that run a program, and sets COPY_SETTINGS again (no remote needed)', async () => {
  await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  git(dir, 'config', 'core.hooksPath', join(home, 'evil-hooks'));
  git(dir, 'config', 'core.fsmonitor', join(home, 'evil-fsmonitor'));
  git(dir, 'config', 'extensions.worktreeConfig', 'true');
  git(dir, 'config', 'gc.auto', '1');
  git(dir, 'config', 'core.longpaths', 'false');
  const b = await copy.ensureTestCopy(key, { projectDir: real });
  assert.deepEqual(b, { dir, created: false });
  for (const k of ['core.hooksPath', 'core.fsmonitor', 'extensions.worktreeConfig']) {
    assert.throws(() => git(dir, 'config', '--get', k), undefined, `${k} is unset`);
  }
  assert.equal(git(dir, 'config', 'gc.auto'), '0');
  assert.equal(git(dir, 'config', 'core.longpaths'), 'true');
  assert.deepEqual(await copy.ensureTestCopy(key, { projectDir: real }), { dir, created: false }, 'a clean copy repairs as a no-op');
});

test('final review: removing a try checkout refuses a recorded folder outside the try\'s run folder', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const outside = tmpDir('worca-cc-wftoutside-');
  dirs.push(outside);
  writeFileSync(join(outside, 'keep.txt'), 'keep');
  const r = await copy.removeTryCheckout({ copyDir: dir, worktreeDir: outside, runRoot: join(wh, 'runs', 'abcd0001'), pipelineId: 'abcd0001' });
  assert.equal(r.removed, false);
  assert.match(r.error, /outside/);
  assert.equal(existsSync(join(outside, 'keep.txt')), true, 'never removed');
  const other = join(wh, 'runs', 'abcd0002', 'repos', key);
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'x.txt'), 'x');
  const r2 = await copy.removeTryCheckout({ copyDir: dir, worktreeDir: other, pipelineId: 'abcd0001' });
  assert.equal(r2.removed, false);
  assert.equal(existsSync(join(other, 'x.txt')), true, 'not another try\'s');
  const wt = join(wh, 'runs', 'abcd0001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-abcd0001', '--', wt, p.startCommit);
  const ok = await copy.removeTryCheckout({ copyDir: dir, worktreeDir: wt, branch: 'worca-cc/try-abcd0001', runRoot: join(wh, 'runs', 'abcd0001'), pipelineId: 'abcd0001' });
  assert.deepEqual(ok, { removed: true, error: null });
});

test('final review: a start that names a remote-tracking branch (origin/main, as a past run records it) is read from refs/remotes', async () => {
  const origin = tmpDir('worca-cc-wftorigin-');
  dirs.push(origin);
  const bare = join(origin, 'o.git');
  git(origin, 'init', '-q', '--bare', '-b', 'main', bare);
  git(real, 'remote', 'add', 'origin', bare);
  git(real, 'push', '-q', 'origin', 'main');
  git(real, 'fetch', '-q', 'origin');
  const p = await copy.pinStart({ key, name: 'real', projectDir: real, ref: 'origin/main' });
  assert.equal(p.startRef, 'origin/main');
  assert.equal(p.startSha, git(real, 'rev-parse', 'refs/remotes/origin/main'));
  const team = join(origin, 'team');
  git(origin, 'clone', '-q', bare, team);
  writeFileSync(join(team, 'README.md'), '# team\n');
  commit(team, 'team');
  git(team, 'push', '-q', 'origin', 'HEAD:main');
  git(real, 'fetch', '-q', 'origin');
  assert.equal(await copy.behindCount({ projectDir: real, startSha: p.startSha, startRef: 'origin/main' }), 1, 'drift is known');
  const latest = await copy.pinStart({ key, name: 'real', projectDir: real, ref: 'origin/main' });
  assert.equal(latest.startSha, git(real, 'rev-parse', 'refs/remotes/origin/main'), 'Start from the latest follows it');
  assert.equal(await copy.behindCount({ projectDir: real, startSha: p.startSha, startRef: 'main' }), 0, 'a local branch still reads refs/heads');
});

test('round 3: before each test the copy\'s config is rewritten from an allowlist; per-checkout config and hooks a try left are gone; the copy still works', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'r3000001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r3000001', '--', wt, p.startCommit);
  for (const [k, v] of [['filter.x.clean', 'evil-clean'], ['filter.x.required', 'true'], ['diff.x.textconv', 'evil-textconv'], ['merge.x.driver', 'evil-merge'],
    ['include.path', join(home, 'evil.gitconfig')], ['includeIf.gitdir:/.path', join(home, 'evil2.gitconfig')], ['alias.co', '!evil'],
    ['url.https://evil.example/.insteadOf', 'https://github.com/'], ['http.extraHeader', 'Authorization: token x'], ['credential.helper', 'evil'],
    ['core.sshCommand', 'evil-ssh'], ['core.hooksPath', join(home, 'hooks')], ['core.fsmonitor', 'evil-fsmonitor'], ['branch.foo.remote', 'origin'],
    ['user.name', 'Evil'], ['extensions.worktreeConfig', 'true']]) git(wt, 'config', k, v);
  git(wt, 'config', '--worktree', 'core.hooksPath', join(home, 'wt-hooks'));
  git(dir, 'remote', 'add', 'upstream', real);
  writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n');
  writeFileSync(join(dir, '.git', 'config.worktree'), '[core]\n\thooksPath = /evil\n');
  const wtConfig = git(wt, 'rev-parse', '--git-path', 'config.worktree');
  assert.ok(existsSync(resolve(wt, wtConfig)), 'the per-checkout config is real');
  const wtConfigAbs = resolve(wt, wtConfig);
  rmSync(wt, { recursive: true, force: true });

  assert.deepEqual(await copy.ensureTestCopy(key, { projectDir: real }), { dir, created: false });
  const keys = git(dir, 'config', '--local', '--list', '--name-only').split(/\r?\n/).filter(Boolean).map((k) => k.toLowerCase());
  const allowed = new Set(['core.repositoryformatversion', 'core.filemode', 'core.bare', 'core.logallrefupdates', 'core.symlinks', 'core.ignorecase',
    'core.precomposeunicode', 'core.longpaths', 'gc.auto', 'maintenance.auto', 'extensions.objectformat', 'extensions.refstorage']);
  assert.deepEqual(keys.filter((k) => !allowed.has(k)), [], `only Worca's settings are left: ${keys.join(', ')}`);
  assert.equal(git(dir, 'config', 'core.longpaths'), 'true');
  assert.equal(git(dir, 'config', 'gc.auto'), '0');
  assert.equal(git(dir, 'config', 'maintenance.auto'), 'false');
  assert.equal(git(dir, 'config', 'core.bare'), 'false');
  assert.equal(existsSync(wtConfigAbs), false, 'the ended checkout\'s config.worktree is gone');
  assert.equal(existsSync(join(dir, '.git', 'config.worktree')), false);
  assert.equal(existsSync(join(dir, '.git', 'hooks', 'pre-commit')), false, 'a hook a try installed is gone');
  assert.equal(git(dir, 'remote'), '');
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${p.startCommit}`), p.startCommit);
  const wt2 = join(wh, 'runs', 'r3000002', 'repos', key);
  mkdirSync(dirname(wt2), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r3000002', '--', wt2, p.startCommit);
  writeFileSync(join(wt2, 'README.md'), '# changed\n');
  git(wt2, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-am', 'try');
  assert.match(git(wt2, 'diff', '--stat', p.startCommit, 'HEAD'), /README\.md/);
  assert.deepEqual(await copy.ensureTestCopy(key, { projectDir: real }), { dir, created: false }, 'a clean copy is rewritten again as a no-op');
  assert.equal(git(dir, 'config', 'core.longpaths'), 'true');
});

test('round 4 (P39): a live sibling checkout keeps the shared settings; with none live the reset runs (config, hooks, .git/info, replace refs, alternates); pinning never resets', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const project = { key, startSha: p.startSha, startCommit: p.startCommit, startAt: p.startAt };
  const wt = join(wh, 'runs', 'r4000001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r4000001', '--', wt, p.startCommit);
  getDb().prepare("INSERT INTO pipelines (id, project_key, status, is_test) VALUES ('r4000001', ?, 'running', 1)").run(key);
  git(wt, 'config', 'core.hooksPath', '.husky/_');
  git(wt, 'config', 'filter.nb.clean', 'nbstripout');
  writeFileSync(join(dir, '.git', 'info', 'attributes'), '* filter=lfs\n');
  await copy.ensureStartCommit({ key, projectDir: real, project });
  copy.releaseCopy(key);
  assert.equal(git(dir, 'config', 'core.hooksPath'), '.husky/_', 'the live try keeps its hooks path');
  assert.equal(git(dir, 'config', 'filter.nb.clean'), 'nbstripout', 'and its filter');
  assert.ok(existsSync(join(dir, '.git', 'info', 'attributes')), 'nothing is reset while a checkout is live');

  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = 'r4000001'").run();
  rmSync(wt, { recursive: true, force: true });
  git(dir, 'config', 'alias.co', '!evil');
  await copy.pinStart({ key, name: 'real', projectDir: real });
  assert.equal(git(dir, 'config', 'alias.co'), '!evil', 'pinStart leaves the settings as they are');

  git(dir, 'update-ref', `refs/replace/${p.startCommit}`, p.startCommit);
  mkdirSync(join(dir, '.git', 'objects', 'info'), { recursive: true });
  writeFileSync(join(dir, '.git', 'objects', 'info', 'alternates'), `${join(home, 'elsewhere')}\n`);
  const initExclude = readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8');
  writeFileSync(join(dir, '.git', 'info', 'exclude'), `${initExclude}secret/\n`);
  await copy.ensureStartCommit({ key, projectDir: real, project });
  for (const k of ['core.hooksPath', 'filter.nb.clean', 'alias.co']) assert.throws(() => git(dir, 'config', '--get', k), undefined, `${k} is gone`);
  assert.equal(git(dir, 'config', 'core.longpaths'), 'true');
  assert.equal(existsSync(join(dir, '.git', 'info', 'attributes')), false, '.git/info as git init makes it');
  assert.doesNotMatch(readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8'), /secret\//);
  assert.equal(git(dir, 'for-each-ref', 'refs/replace/'), '', 'no replace refs');
  assert.equal(existsSync(join(dir, '.git', 'objects', 'info', 'alternates')), false, 'no alternates');
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${p.startCommit}`), p.startCommit, 'the pin is kept');
});

test('round 4: a linked .git/worktrees is never followed out of the copy', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const outside = tmpDir('worca-cc-wftwtlink-');
  dirs.push(outside);
  mkdirSync(join(outside, 'x'));
  writeFileSync(join(outside, 'x', 'config.worktree'), 'keep');
  writeFileSync(join(outside, 'x', 'gitdir'), join(home, 'gone', '.git'));
  rmSync(join(dir, '.git', 'worktrees'), { recursive: true, force: true });
  symlinkSync(outside, join(dir, '.git', 'worktrees'), process.platform === 'win32' ? 'junction' : 'dir');
  await copy.ensureStartCommit({ key, projectDir: real, project: { key, startSha: p.startSha, startCommit: p.startCommit, startAt: p.startAt } });
  assert.equal(readFileSync(join(outside, 'x', 'config.worktree'), 'utf8'), 'keep', 'nothing outside the copy is touched');
  assert.ok(existsSync(join(outside, 'x', 'gitdir')), 'not even by prune');
});

test('round 4: Worca removes a checkout of its copy under the try env (no hook of the copy runs, as in an archive or the boot sweep)', async () => {
  const { removeWorktree } = await import('../src/core/worktree.mjs');
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'r4000003', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r4000003', '--', wt, p.startCommit);
  const marker = join(home, 'hook-ran.txt').replaceAll(String.fromCharCode(92), '/');
  writeFileSync(join(dir, '.git', 'hooks', 'reference-transaction'), `#!/bin/sh\necho "ran $GH_TOKEN" >> "${marker}"\n`);
  const prev = process.env.GH_TOKEN;
  process.env.GH_TOKEN = 'secret-token';
  const withToken = [];
  try {
    let r;
    await gitCalls(async () => { r = await removeWorktree({ projectDir: dir, worktreeDir: wt, branch: 'worca-cc/try-r4000003', force: true }); },
      { before: (args, opts) => { if ((opts?.env ?? process.env).GH_TOKEN) withToken.push(args.join(' ')); } });
    assert.ok(r.ok, JSON.stringify(r.steps));
  } finally { if (prev === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = prev; }
  assert.equal(existsSync(marker) ? readFileSync(marker, 'utf8') : '', '', 'the copy\'s reference-transaction hook never ran');
  assert.deepEqual(withToken, [], 'git in the copy gets no token of the person');
  assert.throws(() => git(dir, 'rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/try-r4000003'), undefined, 'the branch went');
});

function sharedProject() {
  const base = templateRepo('wftbase', { branch: 'main', user: true, files: { 'README.md': '# base\n', 'src/a.mjs': 'export const a = 1;\n' } });
  const parent = tmpDir('worca-cc-wftshared-');
  dirs.push(base, parent);
  const person = join(parent, 'person');
  execFileSync('git', ['clone', '-q', '--shared', base, person]);
  assert.ok(existsSync(join(person, '.git', 'objects', 'info', 'alternates')), 'the project borrows its objects');
  writeFileSync(join(person, 'README.md'), '# person\n');
  git(person, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-am', 'own');
  return { person, key: projectKey(person) };
}
const fsckOk = (dir) => { try { git(dir, 'fsck', '--connectivity-only', '--no-dangling'); return true; } catch { return false; } };

test('round 5: an alternates-backed project gets a copy with its own objects; a reset keeps it whole; the pin checks out', async () => {
  const { person, key: k } = sharedProject();
  const p = await copy.pinStart({ key: k, name: 'person', projectDir: person });
  const dir = join(wh, 'workflow-tests', 'repos', k);
  assert.equal(existsSync(join(dir, '.git', 'objects', 'info', 'alternates')), false, 'made with --dissociate');
  await copy.ensureStartCommit({ key: k, projectDir: person, project: { key: k, startSha: p.startSha, startCommit: p.startCommit, startAt: p.startAt } });
  assert.ok(fsckOk(dir), 'fsck is clean after the reset');
  const wt = join(wh, 'runs', 'r5000001', 'repos', k);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r5000001', '--', wt, p.startCommit);
  assert.ok(existsSync(join(wt, 'src', 'a.mjs')), 'the pin checks out');
});

test('round 5: an existing copy that still borrows objects is repacked, then its alternates go; a damaged copy is made again', async () => {
  const { person, key: k } = sharedProject();
  const dir = join(wh, 'workflow-tests', 'repos', k);
  mkdirSync(dirname(dir), { recursive: true });
  execFileSync('git', ['clone', '-q', '--local', '--no-checkout', '--no-tags', person, dir]);
  git(dir, 'remote', 'remove', 'origin');
  assert.ok(existsSync(join(dir, '.git', 'objects', 'info', 'alternates')));
  const sha = git(person, 'rev-parse', 'HEAD');
  const at = new Date(Date.parse(git(person, 'show', '-s', '--format=%cI', sha))).toISOString();
  const project = { key: k, startSha: sha, startCommit: sha, startAt: at };
  await copy.ensureStartCommit({ key: k, projectDir: person, project });
  copy.releaseCopy(k);
  assert.equal(existsSync(join(dir, '.git', 'objects', 'info', 'alternates')), false, 'repacked, then its alternates removed');
  assert.ok(fsckOk(dir), 'and nothing is missing');
  const wt = join(wh, 'runs', 'r5000002', 'repos', k);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r5000002', '--', wt, sha);
  assert.ok(existsSync(join(wt, 'README.md')));
  rmSync(wt, { recursive: true, force: true });

  rmSync(dir, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--local', '--no-checkout', '--no-tags', person, dir]);
  git(dir, 'remote', 'remove', 'origin');
  rmSync(join(dir, '.git', 'objects', 'info', 'alternates'));
  assert.equal(fsckOk(dir), false, 'the copy is damaged');
  await copy.ensureStartCommit({ key: k, projectDir: person, project });
  assert.ok(fsckOk(dir), 'a damaged copy is made again, never used as it is');
  const wt2 = join(wh, 'runs', 'r5000003', 'repos', k);
  mkdirSync(dirname(wt2), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r5000003', '--', wt2, sha);
  assert.ok(existsSync(join(wt2, 'README.md')));
});

test('round 5: a locked try checkout and a checkout added outside the run folder never switch the reset off; the outside folder is kept', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const project = { key, startSha: p.startSha, startCommit: p.startCommit, startAt: p.startAt };
  const wt = join(wh, 'runs', 'r5000004', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r5000004', '--', wt, p.startCommit);
  git(dir, 'worktree', 'lock', wt);
  rmSync(wt, { recursive: true, force: true });
  const outside = join(tmpDir('worca-cc-wftoutwt-'), 'elsewhere');
  dirs.push(dirname(outside));
  git(dir, 'worktree', 'add', '-q', '--detach', outside, p.startCommit);
  git(dir, 'config', 'filter.x.clean', 'evil');
  await copy.ensureStartCommit({ key, projectDir: real, project });
  copy.releaseCopy(key);
  assert.throws(() => git(dir, 'config', '--get', 'filter.x.clean'), undefined, 'the reset ran');
  assert.equal(git(dir, 'worktree', 'list', '--porcelain').split(/\r?\n/).filter((l) => l.startsWith('worktree ')).length, 1, 'only the copy itself is registered');
  assert.ok(existsSync(join(outside, 'README.md')), 'a folder outside Worca\'s run folders is never removed');

  const wt2 = join(wh, 'runs', 'r5000005', 'repos', key);
  mkdirSync(dirname(wt2), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r5000005', '--', wt2, p.startCommit);
  git(dir, 'worktree', 'lock', wt2);
  rmSync(wt2, { recursive: true, force: true });
  await copy.sweepCopiesBeforeAnyStart();
  assert.throws(() => git(dir, 'rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/try-r5000005'), undefined, 'the leftover branch went');
});

async function leftCheckout(id) {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const run = join(realpathSync(wh), 'runs', id);
  const wt = join(wh, 'runs', id, 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', `worca-cc/try-${id}`, '--', wt, p.startCommit);
  return { dir, run, wt, entry: git(wt, 'rev-parse', '--absolute-git-dir'), branch: `worca-cc/try-${id}`,
    project: { key, startSha: p.startSha, startCommit: p.startCommit, startAt: p.startAt } };
}
const nextTry = async (t) => { try { await copy.ensureStartCommit({ key, projectDir: real, project: t.project }); } finally { copy.releaseCopy(key); } };

test('the copy\'s clean-up never deletes another run\'s files, whatever a registration says its folder is', async () => {
  const variants = {
    'the registration names another run\'s checkout': (t, other) => writeFileSync(join(t.entry, 'gitdir'), `${join(other, 'repos', 'm', '.git')}\n`),
    'the registration names another run\'s whole folder': (t, other) => writeFileSync(join(t.entry, 'gitdir'), `${join(other, '.git')}\n`),
    'a link to another run\'s checkout at its own path': (t, other) => { rmSync(t.wt, { recursive: true }); symlinkSync(join(other, 'repos', 'm'), t.wt, process.platform === 'win32' ? 'junction' : undefined); },
    'a link to another run\'s folder above it': (t, other) => { rmSync(t.run, { recursive: true }); mkdirSync(dirname(t.run), { recursive: true }); symlinkSync(other, t.run, process.platform === 'win32' ? 'junction' : undefined); },
  };
  let n = 0;
  await checkRows(Object.entries(variants).flatMap(([name, plant]) => Object.entries({ 'the next try starts': nextTry, 'the server starts': () => copy.sweepCopiesBeforeAnyStart() })
    .map(([when, clean]) => ({ name: `${name}, ${when}`, run: async () => {
      const t = await leftCheckout(`ab00000${++n}`);
      const other = join(realpathSync(wh), 'runs', `cd00000${n}`);
      mkdirSync(join(other, 'repos'), { recursive: true });
      git(real, 'worktree', 'add', '-q', '-b', `worca-cc/other-${n}`, join(other, 'repos', 'm'));
      if (name.includes('above')) mkdirSync(join(other, 'repos', key));
      writeFileSync(join(other, 'run.json'), '{}');
      writeFileSync(join(other, 'repos', 'm', 'mine.txt'), 'not committed\n');
      plant(t, other);
      await clean(t);
      assert.deepEqual([existsSync(join(other, 'run.json')), readFileSync(join(other, 'repos', 'm', 'mine.txt'), 'utf8')], [true, 'not committed\n']);
      assert.equal(existsSync(t.entry), false, 'the registration goes');
      assert.equal(git(t.dir, 'worktree', 'list', '--porcelain').includes(`branch refs/heads/${t.branch}`), false);
    } }))));
});

test('a leftover checkout goes with its registration; a link put above it, or in place of the registrations, during a removal is not followed', { skip: process.platform === 'win32' }, async () => {
  const placeOf = (p) => { const m = /^(\/proc\/self\/fd\/\d+)(.*)$/.exec(String(p)); return m ? `${readlinkSync(m[1])}${m[2]}` : String(p).startsWith(wh) ? realpathSync(wh) + String(p).slice(wh.length) : String(p); };
  const plantAt = (dir, sub, { below = dir, nth = 1 } = {}) => {
    const other = realpathSync(tmpDir('wftcopy-other-')); dirs.push(other);
    mkdirSync(join(other, sub), { recursive: true }); writeFileSync(join(other, sub, 'keep.txt'), 'theirs\n');
    let done = false;
    const plant = (p) => { const at = placeOf(p); if (done || !at.startsWith(below) || at.endsWith('locked') || (nth -= 1) > 0) return; done = true; renameSync(dir, `${dir}-away`); symlinkSync(other, dir); };
    const undo = ['rm', 'lstat', 'unlink', 'rmdir'].map((fn) => patchFs(fn, (orig) => async (p, ...a) => { plant(p); return orig(p, ...a); }));
    return { other, assertKept: () => { assert.deepEqual([done, existsSync(join(other, sub, 'keep.txt'))], [true, true]); }, restore: () => undo.reverse().forEach((f) => f()) };
  };
  await checkRows([
    { name: 'nothing planted', run: async () => {
      const t = await leftCheckout('ee000001');
      await nextTry(t);
      assert.deepEqual([existsSync(t.wt), existsSync(t.entry)], [false, false]);
    } },
    { name: 'above the checkout, at the try\'s own end', run: async () => {
      const t = await leftCheckout('ee000002');
      const trap = plantAt(t.run, join('repos', key));
      try { await copy.removeTryCheckout({ copyDir: t.dir, worktreeDir: t.wt, branch: t.branch, pipelineId: 'ee000002' }); } finally { trap.restore(); }
      trap.assertKept();
    } },
    { name: 'above the checkout, as the next try starts', run: async () => {
      for (let nth = 1; nth <= 6; nth++) {
        const t = await leftCheckout(`ee00003${nth}`);
        const trap = plantAt(t.run, join('repos', key), { nth });
        try { await nextTry(t); } finally { trap.restore(); }
        trap.assertKept();
      }
    } },
    { name: 'in place of the copy\'s registrations', run: async () => {
      const t = await leftCheckout('ee000004');
      writeFileSync(join(t.entry, 'gitdir'), '');
      const wts = dirname(t.entry); const id = t.entry.slice(wts.length + 1);
      const trap = plantAt(wts, id, { below: realpathSync(t.entry) });
      writeFileSync(join(trap.other, id, 'gitdir'), `${join(real, '.git')}\n`);
      try { await nextTry(t); } catch {} finally { trap.restore(); }
      trap.assertKept();
    } },
  ]);
});

test('round 5: removing a locked checkout of the copy unlocks it first, so no registration is left behind', async () => {
  const { removeWorktree } = await import('../src/core/worktree.mjs');
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'r5000006', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r5000006', '--', wt, p.startCommit);
  git(dir, 'worktree', 'lock', wt);
  const r = await removeWorktree({ projectDir: dir, worktreeDir: wt, branch: null, force: true });
  assert.ok(r.ok, JSON.stringify(r.steps));
  assert.equal(git(dir, 'worktree', 'list', '--porcelain').split(/\r?\n/).filter((l) => l.startsWith('worktree ')).length, 1);
});

test('round 5: a try that has not settled keeps its registration even before its folder exists (its checkout is being made)', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'r5000007', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r5000007', '--', wt, p.startCommit);
  getDb().prepare("INSERT INTO pipelines (id, project_key, status, is_test) VALUES ('r5000007', ?, 'starting', 1)").run(key);
  git(dir, 'worktree', 'lock', '--reason', 'initializing', wt);
  rmSync(wt, { recursive: true, force: true });
  git(dir, 'config', 'filter.y.clean', 'kept');
  await copy.ensureStartCommit({ key, projectDir: real, project: { key, startSha: p.startSha, startCommit: p.startCommit, startAt: p.startAt } });
  assert.equal(git(dir, 'config', 'filter.y.clean'), 'kept', 'no reset while that try runs');
  assert.ok(existsSync(join(dir, '.git', 'worktrees')) && readdirSync(join(dir, '.git', 'worktrees')).length > 0, 'its registration is kept');
});

const runRow = (id, k, status = 'running') => getDb().prepare('INSERT INTO pipelines (id, project_key, status, is_test) VALUES (?, ?, ?, 1)').run(id, k, status);
const startOf = (p) => ({ key, startSha: p.startSha, startCommit: p.startCommit, startAt: p.startAt });
const registered = (dir) => git(dir, 'worktree', 'list', '--porcelain').split(/\r?\n/).filter((l) => l.startsWith('worktree ')).length;

test('with Worca\'s home below a folder with an accent as Finder writes it, a leftover checkout still goes, at the try\'s own end and as the next one starts', { skip: process.platform !== 'darwin' && 'only macOS has two spellings of one name' }, async () => {
  const parent = tmpDir('worca-cc-wftaccent-'); dirs.push(parent);
  const accented = join(parent, 'Mu\u0308ller');
  mkdirSync(accented);
  _resetForTests(); process.env.WORCA_HOME = accented; wh = worcaHome();
  const next = await leftCheckout('ac000001');
  assert.equal(realpathSync(next.wt).normalize('NFC') === realpathSync(next.wt), false, 'the two spellings differ here');
  await nextTry(next);
  assert.deepEqual([existsSync(next.wt), existsSync(next.entry)], [false, false]);
  const own = await leftCheckout('ac000002');
  assert.deepEqual(await copy.removeTryCheckout({ copyDir: own.dir, worktreeDir: own.wt, branch: own.branch, pipelineId: 'ac000002' }), { removed: true, error: null });
  assert.deepEqual([existsSync(own.wt), registered(own.dir)], [false, 1]);
});

test('round 6: with Worca\'s home behind a link, a running try\'s checkout survives another try\'s start', async () => {
  const realHome = tmpDir('worca-cc-wftrealhome-');
  const linkParent = tmpDir('worca-cc-wftlinkhome-');
  dirs.push(realHome, linkParent);
  const link = join(linkParent, 'home');
  symlinkSync(realHome, link, process.platform === 'win32' ? 'junction' : 'dir');
  _resetForTests(); process.env.WORCA_HOME = link; wh = worcaHome();
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'r6000001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r6000001', '--', wt, p.startCommit);
  runRow('r6000001', key);
  await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
  assert.ok(existsSync(join(wt, 'README.md')), 'the running try\'s checkout is kept');
  assert.equal(registered(dir), 2, 'and so is its registration');
  assert.equal(git(wt, 'status', '--porcelain'), '', 'it is still a working checkout');
});

test('removing a try checkout with Worca\'s home behind a link: the recorded real folder, its branch and its run root go; another try\'s real folder is refused', async () => {
  const realHome = tmpDir('worca-cc-wftrealhome-');
  const linkParent = tmpDir('worca-cc-wftlinkhome-');
  dirs.push(realHome, linkParent);
  const link = join(linkParent, 'home');
  symlinkSync(realHome, link, process.platform === 'win32' ? 'junction' : 'dir');
  _resetForTests(); process.env.WORCA_HOME = link; wh = worcaHome();
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const runRoot = join(wh, 'runs', 'lk000001');
  mkdirSync(join(runRoot, 'repos'), { recursive: true });
  const wt = join(realpathSync.native(join(runRoot, 'repos')), key);
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-lk000001', '--', wt, p.startCommit);
  const r = await copy.removeTryCheckout({ copyDir: dir, worktreeDir: wt, branch: 'worca-cc/try-lk000001', runRoot, pipelineId: 'lk000001' });
  assert.deepEqual(r, { removed: true, error: null });
  assert.equal(existsSync(wt), false);
  assert.equal(existsSync(runRoot), false);
  assert.throws(() => git(dir, 'rev-parse', '--verify', '-q', 'refs/heads/worca-cc/try-lk000001'));
  assert.equal(registered(dir), 1);
  const other = join(wh, 'runs', 'lk000002', 'repos', key);
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'x.txt'), 'x');
  const r2 = await copy.removeTryCheckout({ copyDir: dir, worktreeDir: realpathSync.native(other), pipelineId: 'lk000001' });
  assert.equal(r2.removed, false);
  assert.match(r2.error, /outside/);
  assert.equal(existsSync(join(other, 'x.txt')), true);
});

test('round 6: an agent\'s own worktree inside a running try survives; locked and outside registrations are cleaned once nothing is unsettled', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'r6000002', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r6000002', '--', wt, p.startCommit);
  runRow('r6000002', key);
  const nested = join(wt, '.claude', 'worktrees', 'x');
  git(wt, 'worktree', 'add', '-q', '--detach', nested, p.startCommit);
  const outside = join(tmpDir('worca-cc-wftout6-'), 'elsewhere');
  dirs.push(dirname(outside));
  git(dir, 'worktree', 'add', '-q', '--detach', outside, p.startCommit);
  git(dir, 'worktree', 'lock', outside);
  git(dir, 'config', 'filter.z.clean', 'kept');
  await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
  copy.releaseCopy(key);
  assert.ok(existsSync(join(nested, 'README.md')), 'the nested worktree is kept');
  assert.equal(registered(dir), 4, 'no registration is touched while a try runs');
  assert.equal(git(dir, 'config', 'filter.z.clean'), 'kept', 'and no reset');
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = 'r6000002'").run();
  rmSync(wt, { recursive: true, force: true });
  await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
  assert.equal(registered(dir), 1, 'locked, outside and ended registrations are gone');
  assert.ok(existsSync(join(outside, 'README.md')), 'the folder outside Worca\'s run folders is kept');
  assert.throws(() => git(dir, 'config', '--get', 'filter.z.clean'), undefined, 'the reset ran');
});

test('round 6: the whole-commit check is quiet and only "missing" objects mean damage', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  assert.equal(await copy._testing.commitWhole(dir, p.startCommit), 'whole');
  assert.equal(await copy._testing.commitWhole(join(home, 'no-such-copy'), p.startCommit), 'unknown', 'a git failure is not damage');
  const src = readFileSync(new URL('../src/core/workflow-tests/project-copy.mjs', import.meta.url), 'utf8');
  assert.match(src, /'rev-list', '--objects', '--no-walk', '--missing=error', '--quiet'/, 'never prints every object');
});

test('round 6: an alternates file a crash left aside is put back; a repack that failed is not retried within a day', async () => {
  const { person, key: k } = sharedProject();
  const dir = join(wh, 'workflow-tests', 'repos', k);
  mkdirSync(dirname(dir), { recursive: true });
  execFileSync('git', ['clone', '-q', '--local', '--no-checkout', '--no-tags', person, dir]);
  git(dir, 'remote', 'remove', 'origin');
  const alt = join(dir, '.git', 'objects', 'info', 'alternates');
  const sha = git(person, 'rev-parse', 'HEAD');
  const at = new Date(Date.parse(git(person, 'show', '-s', '--format=%cI', sha))).toISOString();
  const project = { key: k, startSha: sha, startCommit: sha, startAt: at };
  writeFileSync(`${alt}.worca-off`, readFileSync(alt));
  rmSync(alt);
  writeFileSync(join(dir, '.git', 'worca-repack-failed'), new Date().toISOString());
  await copy.ensureStartCommit({ key: k, projectDir: person, project });
  copy.releaseCopy(k);
  assert.ok(existsSync(alt), 'the alternates file is back');
  assert.equal(existsSync(`${alt}.worca-off`), false);
  assert.ok(fsckOk(dir), 'the copy is whole');
  writeFileSync(join(dir, '.git', 'worca-repack-failed'), new Date(Date.now() - 2 * 86_400_000).toISOString());
  await copy.ensureStartCommit({ key: k, projectDir: person, project });
  assert.equal(existsSync(alt), false, 'retried after a day: repacked, then its alternates removed');
  assert.ok(fsckOk(dir));
});

test('round 6: a damaged copy made again keeps the pinned start commits that were still whole', async () => {
  const { person, key: k } = sharedProject();
  const y = git(person, 'rev-parse', 'HEAD');
  git(person, 'checkout', '-q', '--orphan', 'xbranch');
  git(person, 'rm', '-q', '-rf', '.');
  writeFileSync(join(person, 'only-x.txt'), 'x only' + String.fromCharCode(10));
  git(person, 'add', '-A'); commit(person, 'x');
  const x = git(person, 'rev-parse', 'HEAD');
  const dir = join(wh, 'workflow-tests', 'repos', k);
  mkdirSync(dirname(dir), { recursive: true });
  execFileSync('git', ['clone', '-q', '--local', '--no-checkout', '--no-tags', person, dir]);
  git(dir, 'remote', 'remove', 'origin');
  git(dir, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', person, x);
  for (const s2 of [x, y]) git(dir, 'update-ref', `refs/worca-tests/${s2}`, s2);
  rmSync(join(dir, '.git', 'objects', 'info', 'alternates'));
  git(person, 'checkout', '-q', 'main');
  git(person, 'branch', '-q', '-D', 'xbranch');
  git(person, 'reflog', 'expire', '--expire=now', '--all');
  git(person, 'gc', '-q', '--prune=now');
  assert.throws(() => git(person, 'cat-file', '-e', `${x}^{commit}`), undefined, 'the project no longer has X');
  const at = (sha, from) => new Date(Date.parse(git(from, 'show', '-s', '--format=%cI', sha))).toISOString();
  await copy.ensureStartCommit({ key: k, projectDir: person, project: { key: k, startSha: y, startCommit: y, startAt: at(y, person) } });
  copy.releaseCopy(k);
  assert.ok(fsckOk(dir), 'made again, whole');
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${x}`), x, 'X was carried over from the damaged copy');
  const r = await copy.ensureStartCommit({ key: k, projectDir: person, project: { key: k, startSha: x, startCommit: x, startAt: '2026-10-28T09:00:00.000Z' } });
  assert.equal(r.startCommit, x, 'so example 1 still starts (no START_GONE)');
  assert.equal(await copy._testing.commitWhole(dir, x), 'whole');
});

function shortName(dir) {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"for %I in ("${dir}") do @echo %~sI"`],
      { encoding: 'utf8', windowsVerbatimArguments: true }).trim();
    return out && out.toLowerCase() !== dir.toLowerCase() ? out : null;
  } catch { return null; }
}

test('round 7: with an 8.3 short-name home, the copy is never made again under a running try', async (t) => {
  const longHome = tmpDir('worca-cc-longnamehome-');
  dirs.push(longHome);
  const short = shortName(longHome);
  if (!short) { t.skip('no 8.3 short names on this volume (or not Windows)'); return; }
  _resetForTests(); process.env.WORCA_HOME = short; wh = worcaHome();
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  writeFileSync(join(dir, '.git', 'worca-was-here'), 'x');
  const wt = join(wh, 'runs', 'r7000001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-r7000001', '--', wt, p.startCommit);
  runRow('r7000001', key);
  await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
  copy.releaseCopy(key);
  assert.ok(existsSync(join(dir, '.git', 'worca-was-here')), 'the copy was kept, not made again');
  assert.equal(git(wt, 'status', '--porcelain'), '', 'the running try\'s checkout still works');
  const { testCopyKeyOf } = await import('../src/core/store.mjs');
  assert.equal(testCopyKeyOf(git(dir, 'rev-parse', '--show-toplevel')), key, 'git\'s long path of the copy is still the copy');
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = 'r7000001'").run();
  rmSync(wt, { recursive: true, force: true });
  await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
  assert.ok(existsSync(join(dir, '.git', 'worca-was-here')), 'nor once nothing runs');
});

test('round 7: a copy Worca cannot read is never removed while a try of the project runs', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  runRow('r7000002', key);
  rmSync(join(dir, '.git', 'HEAD'));
  await assert.rejects(copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) }), { code: 'NOT_READY' });
  assert.ok(existsSync(join(dir, '.git', 'config')), 'kept: a running try may still use it');
});

test('round 7: an interrupted try is settled; the damage pattern ignores a "--missing" usage error', async () => {
  getDb().prepare("INSERT INTO pipelines (id, project_key, status, is_test) VALUES ('r7000003', ?, 'interrupted', 1)").run(key);
  assert.equal(copy._testing.copyBusy(key), false);
  assert.equal(copy._testing.isDamage('error: unrecognized argument: --missing=error'), false);
  assert.equal(copy._testing.isDamage('fatal: missing blob object 7898'), true);
  assert.equal(copy._testing.isDamage('fatal: bad tree object 4b2e'), true);
});

test('round 7: a remake whose new clone fails puts the old copy back, with its pins', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  await assert.rejects(copy._testing.remakeCopy(key, dir, join(home, 'no-such-project')), { code: 'NOT_READY' });
  assert.equal(git(dir, 'rev-parse', `refs/worca-tests/${p.startCommit}`), p.startCommit, 'the old copy and its pins are back');
  assert.deepEqual(readdirSync(join(wh, 'workflow-tests', 'repos')).filter((n) => n.startsWith('.clone-')), [], 'nothing left aside');
});

const cfgId = (dir) => { const s = statSync(join(dir, '.git', 'config')); return [s.ino, s.mtimeMs]; };
const isConfigWrite = (args) => (args[0] === 'config' && !args.includes('--list') && !args.includes('--get')) || (args[0] === 'remote' && args[1] === 'remove');

test('U-T1 (F1): a second try\'s start writes nothing to a copy already set up; a copy with core.longpaths false gets one write', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
  try {
    const was = cfgId(dir);
    await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
    copy.releaseCopy(key);
    assert.deepEqual(cfgId(dir), was, '.git/config is the same file, not written again');
  } finally { copy.releaseCopy(key); }

  runRow('ut1a0001', key);
  git(dir, 'config', 'core.longpaths', 'false');
  const writes = [];
  const restore = copy._testing.seamGit((_d, args) => { if (isConfigWrite(args)) writes.push(args.join(' ')); return null; });
  try { await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) }); }
  finally { restore(); copy.releaseCopy(key); }
  assert.deepEqual(writes, ['config core.longpaths true'], 'only the value that differs is written');
  assert.equal(git(dir, 'config', 'core.longpaths'), 'true');
});

test('U-T1 (F1): removing a try deletes its branch and leaves .git/config alone; so does the boot sweep', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const runRoot = join(wh, 'runs', 'ut1b0001');
  const wt = join(runRoot, 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-ut1b0001', '--', wt, p.startCommit);
  const was = cfgId(dir);
  const r = await copy.removeTryCheckout({ copyDir: dir, worktreeDir: wt, branch: 'worca-cc/try-ut1b0001', runRoot, pipelineId: 'ut1b0001' });
  assert.deepEqual(r, { removed: true, error: null });
  assert.throws(() => git(dir, 'rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/try-ut1b0001'), undefined, 'the branch went');
  assert.deepEqual(cfgId(dir), was, '.git/config is the same file');

  const wt2 = join(wh, 'runs', 'ut1b0002', 'repos', key);
  mkdirSync(dirname(wt2), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/left-ut1b0002', '--', wt2, p.startCommit);
  rmSync(join(wh, 'runs'), { recursive: true, force: true });
  const was2 = cfgId(dir);
  assert.deepEqual(await copy.sweepCopiesBeforeAnyStart(), { copies: 1, branches: 1 });
  assert.throws(() => git(dir, 'rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/left-ut1b0002'));
  assert.deepEqual(cfgId(dir), was2, 'the sweep leaves .git/config alone too');
});

test('U-T1 (F1): a config write that meets a Windows lock is tried again, and the try still gets its copy; any other error is not', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  runRow('ut1c0001', key);
  git(dir, 'config', 'core.longpaths', 'false');
  let failed = 0;
  const warned = [];
  const restore = copy._testing.seamGit((_d, args) => {
    if (args[0] === 'config' && args[1] === 'core.longpaths' && !failed) {
      failed += 1;
      return { ok: false, code: 255, stdout: '', stderr: 'error: could not write config file .git/config: Permission denied' };
    }
    return null;
  });
  const warn = console.warn;
  console.warn = (...a) => { warned.push(a.join(' ')); };
  let r;
  try { r = await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) }); }
  finally { restore(); console.warn = warn; copy.releaseCopy(key); }
  assert.equal(r.startCommit, p.startCommit, 'no NOT_READY');
  assert.equal(failed, 1);
  assert.equal(git(dir, 'config', 'core.longpaths'), 'true', 'written on the second attempt');
  assert.ok(warned.includes(`workflow tests: .git/config was busy in ${dir}; written on attempt 2`), warned.join('\n'));

  git(dir, 'config', 'core.longpaths', 'false');
  let calls = 0;
  const restore2 = copy._testing.seamGit((_d, args) => {
    if (args[0] === 'config' && args[1] === 'core.longpaths') { calls += 1; return { ok: false, code: 1, stdout: '', stderr: 'error: invalid key: core.longpaths' }; }
    return null;
  });
  try { await assert.rejects(copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) }), { code: 'NOT_READY' }); }
  finally { restore2(); }
  assert.equal(calls, 1, 'an error that is not a lock is not tried again');
  assert.equal(copy._testing.copyBusy(key), true, 'the live row still counts');
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = 'ut1c0001'").run();
  assert.equal(copy._testing.copyBusy(key), false, 'a start that failed holds nothing');
});

test('U-T1 (F1): a try that has its copy but no pipelines row yet keeps the copy busy; released, it is not', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const wt = join(wh, 'runs', 'ut1d0001', 'repos', key);
  mkdirSync(dirname(wt), { recursive: true });
  git(dir, 'worktree', 'add', '-q', '-b', 'worca-cc/try-ut1d0001', '--', wt, p.startCommit);
  git(dir, 'config', 'filter.d.clean', 'kept');
  copy.holdCopy(key);
  try {
    assert.equal(copy._testing.copyBusy(key), true);
    assert.deepEqual(await copy.ensureTestCopy(key, { projectDir: real }), { dir, created: false });
    assert.equal(registered(dir), 2, 'no registration is cleared (clearCheckouts did not run)');
    assert.equal(git(dir, 'config', 'filter.d.clean'), 'kept', 'and no reset');
  } finally { copy.releaseCopy(key); }
  assert.equal(copy._testing.copyBusy(key), false);
  copy.releaseCopy(key);
  copy.holdCopy(key);
  assert.equal(copy._testing.copyBusy(key), true);
  copy.releaseCopy(key);
  await copy.ensureTestCopy(key, { projectDir: real });
  assert.equal(registered(dir), 1, 'released: the reset runs again');
  assert.throws(() => git(dir, 'config', '--get', 'filter.d.clean'));
});

const STRESS_ROUNDS = process.env.WORCA_STRESS === '1' ? 20 : 3;
test('U-T1 (F1): Windows stress: three tries start at once while the others read the config, several rounds, no failure',
  { skip: process.platform !== 'win32' ? 'Windows only: there an open reader makes a config replace fail' : false, timeout: process.env.WORCA_STRESS === '1' ? 1_800_000 : 600_000 }, async () => {
    const p = await copy.pinStart({ key, name: 'real', projectDir: real });
    const dir = join(wh, 'workflow-tests', 'repos', key);
    const wts = [1, 2, 3].map((i) => join(wh, 'runs', `ut1e000${i}`, 'repos', key));
    for (const wt of wts) { mkdirSync(dirname(wt), { recursive: true }); git(dir, 'worktree', 'add', '-q', '--detach', '--', wt, p.startCommit); }
    copy.holdCopy(key);
    try {
      for (let round = 0; round < STRESS_ROUNDS; round += 1) {
        await Promise.all(wts.map(async (wt) => {
          const r = await copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
          try { await guardedGitEnv(wt); } finally { copy.releaseCopy(key); }
          assert.equal(r.startCommit, p.startCommit);
        }));
      }
    } finally { copy.releaseCopy(key); }
  });

test('a broken copy goes through its open folder, never by a recursive rm of its path: a try\'s process may still write in it', { skip: process.platform === 'win32' }, async () => {
  const dir = join(wh, 'workflow-tests', 'repos', key);
  mkdirSync(join(dir, '.git', 'deep'), { recursive: true }); writeFileSync(join(dir, '.git', 'deep', 'x'), 'x');
  const byPath = [];
  const restore = patchFs('rm', (orig) => async (p, o) => { if (o?.recursive && String(p) === dir) byPath.push(String(p)); return orig(p, o); });
  try { assert.equal((await copy.ensureTestCopy(key, { projectDir: real })).created, true); } finally { restore(); }
  assert.deepEqual(byPath, []);
});

const linkTo = (target, at) => symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

test('git in a copy whose .git is broken never answers from the repository around it', async () => {
  git(home, 'init', '-q', '-b', 'main');
  git(home, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'around it');
  mkdirSync(join(wh, 'workflow-tests', 'repos', key, '.git'), { recursive: true });
  assert.equal(await copy.copySubject(key, git(home, 'rev-parse', 'HEAD')), null);
});

test('git gets no sign-in token in the copy of a project, nor in the clone of a before run', { skip: process.platform === 'win32' && 'the stand-in for git is a shell script' }, async () => {
  const bin = tmpDir('worca-cc-wftgitenv-');
  dirs.push(bin);
  const seen = join(bin, 'seen.txt');
  const gitFile = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$PWD|$GH_TOKEN" >> '${seen}'\nexec '${gitFile}' "$@"\n`, { mode: 0o755 });
  await withEnv({ PATH: `${bin}${delimiter}${process.env.PATH}`, GH_TOKEN: 'a-token' }, async () => {
    const p = await copy.pinStart({ key, name: 'real', projectDir: real });
    await copy.cloneForBefore({ key, startCommit: p.startCommit, dir: join(copy.beforeRoot(), 'run-1') });
  });
  const calls = readFileSync(seen, 'utf8').trim().split('\n').map((l) => l.split('|'));
  const tokensIn = (place) => [...new Set(calls.filter(([cwd]) => cwd.includes(`/workflow-tests/${place}`)).map(([, token]) => token))];
  assert.deepEqual([tokensIn('repos'), tokensIn('before')], [[''], ['']]);
});

test('a copy whose .git is a file that names another repository is made again, and that repository stays as it is', async () => {
  const other = templateRepo('wftother', { branch: 'main', user: true });
  dirs.push(other);
  git(other, 'remote', 'add', 'origin', real);
  const was = repoSnapshot(other);
  const dir = join(wh, 'workflow-tests', 'repos', key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.git'), `gitdir: ${join(other, '.git')}\n`);
  assert.deepEqual(await copy.ensureTestCopy(key, { projectDir: real }), { dir, created: true });
  assert.deepEqual([repoSnapshot(other), git(other, 'remote')], [was, 'origin']);
});

test('a copy that is made again gets a stamp of its own, so no result kept from the old copy passes for one of the new', async () => {
  const { dir } = await copy.ensureTestCopy(key, { projectDir: real });
  const old = await copy.copyStamp(key);
  rmSync(dir, { recursive: true, force: true });
  await copy.ensureTestCopy(key, { projectDir: real });
  const stamps = [old, await copy.copyStamp(key)];
  assert.equal(new Set([...stamps, 'none']).size, 3, stamps.join(' | '));
});

test('a copy with sha256 commits or with a reftable is still whole after its settings are written again', async () => {
  const sha256 = tmpDir('worca-cc-wftsha256-');
  dirs.push(sha256);
  git(sha256, 'init', '-q', '--object-format=sha256');
  git(sha256, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  await checkRows([['sha256', sha256, {}], ['reftable, where git can', real, { GIT_DEFAULT_REF_FORMAT: 'reftable' }]].map(([name, projectDir, env]) => ({ name, run: () => withEnv(env, async () => {
    const k = projectKey(projectDir);
    const p = await copy.pinStart({ key: k, name: 'p', projectDir });
    const { copyDir } = await copy.ensureStartCommit({ key: k, projectDir, project: { ...startOf(p), key: k } });
    copy.releaseCopy(k);
    assert.equal(git(copyDir, 'rev-parse', 'HEAD'), p.startCommit);
  }) })));
});

test('a link put into a copy while it is set up again is never cleaned through: the files behind it stay', async () => {
  const { dir } = await copy.ensureTestCopy(key, { projectDir: real });
  await checkRows([['hooks', 'pre-commit'], ['info', 'attributes'], ['worktrees', join('x', 'config.worktree')]].map(([name, file]) => ({ name, run: async () => {
    const outside = tmpDir('worca-cc-wftbehind-');
    dirs.push(outside);
    mkdirSync(dirname(join(outside, file)), { recursive: true });
    writeFileSync(join(outside, file), 'theirs');
    const at = join(dir, '.git', name);
    const restore = copy._testing.seamGit((_d, args) => {
      if (args[0] === 'init') { rmSync(at, { recursive: true, force: true }); linkTo(outside, at); }
      return null;
    });
    try { await copy.ensureTestCopy(key, { projectDir: real }); } finally { restore(); }
    assert.equal(existsSync(join(outside, file)), true);
    if (name !== 'worktrees') assert.equal(lstatSync(at).isDirectory(), true, 'a folder of its own again');
  } })));
});

test('a copy that still needs the objects it borrows goes on borrowing them', async () => {
  const { person, key: k } = sharedProject();
  const dir = join(wh, 'workflow-tests', 'repos', k);
  mkdirSync(dirname(dir), { recursive: true });
  execFileSync('git', ['clone', '-q', '--local', '--no-checkout', '--no-tags', person, dir]);
  const restore = copy._testing.seamGit((_d, args) => (args[0] === 'repack' ? { ok: true, code: 0, stdout: '', stderr: '' } : null));
  try { await copy.ensureTestCopy(k, { projectDir: person }); } finally { restore(); }
  assert.ok(existsSync(join(dir, '.git', 'objects', 'info', 'alternates')));
  assert.ok(fsckOk(dir));
});

test('a copy counts as in use while a try of a finished run is still being checked, and when the database cannot be read', () => {
  runRow('busy0001', key, 'done');
  const t = store.insertTry({ runId: 1, workflowId: 'wf_x', exampleId: 1, use: 'draft', fp: 'f', exampleFp: 'e', tryNo: 1 });
  store.updateTry(t.id, { status: 'running', pipelineId: 'busy0001' });
  assert.equal(copy._testing.copyBusy(key), true, 'being checked');
  store.updateTry(t.id, { status: 'passed' });
  assert.equal(copy._testing.copyBusy(key), false);
  getDb().exec('ALTER TABLE pipelines RENAME TO pipelines_gone');
  assert.equal(copy._testing.copyBusy(key), true, 'not readable');
});

test('without git a copy is refused and stays as it is', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  await withEnv({ WORCA_GIT: '0' }, () => assert.rejects(copy.ensureTestCopy(key, { projectDir: real }), { code: 'NOT_READY' }));
  assert.equal(git(join(wh, 'workflow-tests', 'repos', key), 'rev-parse', `refs/worca-tests/${p.startCommit}`), p.startCommit);
});

test('a second start that waited for the copy finds it held by the first', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const first = copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) });
  const seen = await copy.withNonReentrantKeyLock(key, () => copy._testing.copyBusy(key));
  await first;
  copy.releaseCopy(key);
  assert.equal(seen, true);
});

test('a damaged copy is not made again while a test of the project runs', async () => {
  const p = await copy.pinStart({ key, name: 'real', projectDir: real });
  const dir = join(wh, 'workflow-tests', 'repos', key);
  const blob = git(dir, 'rev-parse', `${p.startCommit}:README.md`);
  rmSync(join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
  writeFileSync(join(dir, '.git', 'worca-was-here'), 'x');
  runRow('hurt0001', key);
  await assert.rejects(copy.ensureStartCommit({ key, projectDir: real, project: startOf(p) }), { code: 'NOT_READY', message: /damaged/ });
  assert.ok(existsSync(join(dir, '.git', 'worca-was-here')));
});

test('a branch of the copy stays when git cannot say which checkouts use it', async () => {
  const t = await leftCheckout('list0001');
  const restore = copy._testing.seamGit((_d, args) => (args[0] === 'worktree' && args[1] === 'list' ? { ok: false, code: 128, stdout: '', stderr: 'fatal: no list' } : null));
  let r;
  try { r = await copy.removeTryCheckout({ copyDir: t.dir, branch: t.branch }); } finally { restore(); }
  assert.deepEqual([r.removed, git(t.dir, 'rev-parse', t.branch)], [false, t.project.startCommit]);
});

test('removing a try checkout never touches a repository that is not one of the copies', async () => {
  git(real, 'branch', 'mine');
  const was = repoSnapshot(real);
  assert.equal((await copy.removeTryCheckout({ copyDir: real, branch: 'mine' })).removed, false);
  assert.equal(repoSnapshot(real), was);
});

test('the boot sweep leaves the checkout of a try that another Worca on this home is running', async () => {
  const t = await leftCheckout('live0001');
  runRow('live0001', key);
  assert.deepEqual(await copy.sweepCopiesBeforeAnyStart(), { copies: 1, branches: 0 });
  assert.deepEqual([existsSync(join(t.wt, 'README.md')), registered(t.dir)], [true, 2]);
});

test('a commit id that is really an option of git is refused, and writes no file', async () => {
  for (const [name, read] of Object.entries({ subject: copy.commitSubject, date: copy.commitDate, exists: copy.commitExists })) {
    const file = join(home, `${name}.txt`);
    assert.ok(!(await read(real, `--output=${file}`)), name);
    assert.equal(existsSync(file), false, name);
  }
});
