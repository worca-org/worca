// test/worktree.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { execSync, spawnSync } from 'node:child_process';

import { writeFile as fsWriteFile } from 'node:fs/promises';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { posix } from './helpers/posix-path.mjs';

import {
  checkoutNameIn, memberCheckoutDir,
  sanitizeBranchName,
  branchWithSuffix,
  suggestBranchName,
  listLocalBranches,
  currentBranch,
  resolveDefaultBranch,
  createWorktree,
  boundCheckoutName,
  removeWorktree,
  deleteBranchIfAt,
  isValidSourceRef,
  createDetachedWorktree,
  worktreeHead,
  commitOf,
  isAncestor,
  reusedBranchBase,
  runGitCapture,
  ASK_GIT_ENV,
} from '../src/core/worktree.mjs';
import { forgetGoneWorktrees, forgetHalfMade, gitCommonDir, removingWorktreesIn, worktreePathForBranch } from '../src/core/worktree-registry.mjs';
import { freedBranchDir } from '../src/core/runs/freed-branches.mjs';
import { branchWorktreeRoot } from '../src/core/terminal/paths.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { patchFs, withUnopenable } from './helpers/fs-gate.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { gitCalls } from './helpers/git-calls.mjs';
import { agentWorktree, isRegistered, worktreeOutOfReach, moveAway } from './helpers/own-worktree.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';

const created = [];
async function freshRepo({ initialBranch = 'main' } = {}) {
  const dir = templateRepo('wt', { branch: initialBranch, user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  return dir;
}
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

test('sanitizeBranchName: kebab, strips junk, forbids leading slash', () => {
  assert.equal(sanitizeBranchName('Add Multi Branch!!'), 'add-multi-branch');
  assert.equal(sanitizeBranchName('feat/Foo Bar'), 'feat/foo-bar');
  assert.equal(sanitizeBranchName('   '), '');
  assert.equal(sanitizeBranchName('--bad--'), 'bad');
  assert.equal(sanitizeBranchName('a..b'), 'a-b');
  assert.equal(sanitizeBranchName('weird@{ref}'), 'weird-ref');
  assert.ok(sanitizeBranchName('a'.repeat(120)).length <= 80);
});

test('suggestBranchName: keyword slug (stopwords, filler verbs, title wins, word cap, all-stopword fallback, feature fallback)', async () => {
  await checkRows([
    { name: 'suggestBranchName: keyword slug from prompt, drops stopwords', run: async () => {
      // "with" is filler; dropped. No LLM, fully deterministic, no cost.
      const name = await suggestBranchName({
        prompt: 'Add login screen with Google SSO',
        pipelineId: 'abc12345',
      });
      assert.equal(name, 'worca-cc/add-login-screen-google-sso-abc12345');
    } },
    { name: 'suggestBranchName: keyword slug drops leading filler verbs/articles', run: async () => {
      const name = await suggestBranchName({
        prompt: 'Build a central machine-wide pipeline history store',
        pipelineId: 'deadbeef',
      });
      // build + a dropped; first 6 significant words kept.
      assert.equal(name, 'worca-cc/central-machine-wide-pipeline-history-store-deadbeef');
    } },
    { name: 'suggestBranchName: title wins over prompt when given', run: async () => {
      const name = await suggestBranchName({
        prompt: 'Build a central machine-wide pipeline history store',
        title: 'Central History Store',
        pipelineId: 'abc12345',
      });
      assert.equal(name, 'worca-cc/central-history-store-abc12345');
    } },
    { name: 'suggestBranchName: caps significant words to keep names short', run: async () => {
      const name = await suggestBranchName({
        prompt: 'alpha beta gamma delta epsilon zeta eta theta',
        pipelineId: 'cafef00d',
      });
      assert.equal(name, 'worca-cc/alpha-beta-gamma-delta-epsilon-zeta-cafef00d');
    } },
    { name: 'suggestBranchName: all-stopword prompt falls back to raw slug', run: async () => {
      const name = await suggestBranchName({
        prompt: 'build the a',
        pipelineId: 'abc12345',
      });
      // every word is a stopword -> do not emit an empty core; keep the raw slug.
      assert.equal(name, 'worca-cc/build-the-a-abc12345');
    } },
    { name: 'suggestBranchName: empty prompt and no title -> feature fallback', run: async () => {
      const name = await suggestBranchName({ prompt: '', pipelineId: 'abc12345' });
      assert.equal(name, 'worca-cc/feature-abc12345');
    } },
  ]);
});

test('listLocalBranches / currentBranch on a fresh repo', async () => {
  const repo = await freshRepo();
  await checkRows([
    { name: 'listLocalBranches returns the initial branch', run: async () => {
      const branches = await listLocalBranches(repo);
      assert.ok(branches.includes('main'), `expected main in ${branches.join(',')}`);
    } },
    { name: 'currentBranch returns the HEAD branch name', run: async () => {
      assert.equal(await currentBranch(repo), 'main');
    } },
  ]);
});

test('resolveDefaultBranch picks the actual HEAD even when not "main"', async () => {
  const repo = await freshRepo({ initialBranch: 'master' });
  assert.equal(await resolveDefaultBranch(repo), 'master');
});

test('createWorktree checks out a new branch from source in an isolated dir', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo,
    pipelineId: 'pid1',
    sourceBranch: 'main',
    featureBranch: 'worca-cc/x-pid1',
  });
  assert.match(posix(wt.worktreeDir), /\.worca-cc\/worktrees\/pid1$/);
  assert.equal(wt.branch, 'worca-cc/x-pid1');
  assert.equal(wt.reusedExisting, false);
  const head = spawnSync('git', ['-C', wt.worktreeDir, 'rev-parse', '--abbrev-ref', 'HEAD']);
  assert.equal(head.stdout.toString().trim(), 'worca-cc/x-pid1');
});

test('two worktrees on the same project coexist (concurrent runs)', async () => {
  const repo = await freshRepo();
  const a = await createWorktree({ projectDir: repo, pipelineId: 'a', sourceBranch: 'main', featureBranch: 'worca-cc/a' });
  const b = await createWorktree({ projectDir: repo, pipelineId: 'b', sourceBranch: 'main', featureBranch: 'worca-cc/b' });
  assert.notEqual(a.worktreeDir, b.worktreeDir);
  const list = await listLocalBranches(repo);
  assert.ok(list.includes('worca-cc/a'));
  assert.ok(list.includes('worca-cc/b'));
});

test('createWorktree reuses an existing branch and reports reusedExisting=true', async () => {
  const repo = await freshRepo();
  spawnSync('git', ['-C', repo, 'branch', 'worca-cc/resume']);
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'r1', sourceBranch: 'main', featureBranch: 'worca-cc/resume',
  });
  assert.equal(wt.reusedExisting, true);
});

test('removeWorktree removes the dir + branch', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'gone', sourceBranch: 'main', featureBranch: 'worca-cc/gone' });
  await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, branch: wt.branch, force: true });
  const list = await listLocalBranches(repo);
  assert.ok(!list.includes('worca-cc/gone'));
});

test('createWorktree throws a useful error when sourceBranch does not resolve', async () => {
  const repo = await freshRepo();
  await assert.rejects(
    () => createWorktree({ projectDir: repo, pipelineId: 'oops', sourceBranch: 'no-such-branch', featureBranch: 'worca-cc/x' }),
    /not a valid ref/,
  );
});

test('createWorktree rejects featureBranch equal to sourceBranch (hang guard)', async () => {
  const repo = await freshRepo();
  await assert.rejects(
    () => createWorktree({ projectDir: repo, pipelineId: 'same', sourceBranch: 'main', featureBranch: 'main' }),
    /must differ/,
  );
  // Case variants collapse to the same sanitized name and are rejected too.
  await assert.rejects(
    () => createWorktree({ projectDir: repo, pipelineId: 'same2', sourceBranch: 'Main', featureBranch: 'Main' }),
    /must differ/,
  );
});

// ── M1: sourceBranch validation / argument-injection ──────────────────────────
test('isValidSourceRef accepts a real branch, rejects unknown + leading-dash', async () => {
  const repo = await freshRepo();
  assert.equal(await isValidSourceRef(repo, 'main'), true);
  assert.equal(await isValidSourceRef(repo, 'no-such'), false);
  assert.equal(await isValidSourceRef(repo, '--force'), false);
  assert.equal(await isValidSourceRef(repo, '-q'), false);
  assert.equal(await isValidSourceRef(repo, ''), false);
});

test('createWorktree refuses an option-like sourceBranch (M1 injection)', async () => {
  const repo = await freshRepo();
  await assert.rejects(
    () => createWorktree({ projectDir: repo, pipelineId: 'inj', sourceBranch: '--force', featureBranch: 'worca-cc/x' }),
    /not a valid ref/,
  );
  // git never created a stray worktree dir for the rejected run.
  assert.ok(!existsSync(join(repo, '.worca-cc', 'worktrees', 'inj')));
});

// ── S2: pipelineId path traversal ─────────────────────────────────────────────
test('createWorktree rejects a traversal pipelineId (S2)', async () => {
  const repo = await freshRepo();
  for (const bad of ['../escape', '..', '.', 'a/b', 'a\\b']) {
    await assert.rejects(
      () => createWorktree({ projectDir: repo, pipelineId: bad, sourceBranch: 'main', featureBranch: 'worca-cc/x' }),
      /invalid pipelineId|escapes base/,
      `expected rejection for ${JSON.stringify(bad)}`,
    );
  }
});

// ── M2: branch already checked out in a live worktree ─────────────────────────
test('createWorktree fails actionably when the branch is in use by a live worktree (M2)', async () => {
  const repo = await freshRepo();
  spawnSync('git', ['-C', repo, 'branch', 'worca-cc/dup']);
  const first = await createWorktree({ projectDir: repo, pipelineId: 'one', sourceBranch: 'main', featureBranch: 'worca-cc/dup' });
  assert.equal(first.reusedExisting, true);
  assert.equal(await worktreePathForBranch(repo, 'worca-cc/dup'), first.worktreeDir);
  await assert.rejects(
    () => createWorktree({ projectDir: repo, pipelineId: 'two', sourceBranch: 'main', featureBranch: 'worca-cc/dup' }),
    /already checked out in worktree/,
  );
});

test('createWorktree reuse succeeds again after the folder that held the branch is gone (M2)', async () => {
  const repo = await freshRepo();
  spawnSync('git', ['-C', repo, 'branch', 'worca-cc/resume2']);
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'p1', sourceBranch: 'main', featureBranch: 'worca-cc/resume2' });
  // Simulate a crash that left the dir orphaned, then a resume: with the
  // dir gone the branch is free, so the next reuse attaches cleanly.
  await rm(wt.worktreeDir, { recursive: true, force: true });
  const again = await createWorktree({ projectDir: repo, pipelineId: 'p2', sourceBranch: 'main', featureBranch: 'worca-cc/resume2' });
  assert.equal(again.reusedExisting, true);
});

test('createWorktree on a branch that a person\'s worktree out of reach holds: refused with its folder, and it works again once it is back', async () => {
  await checkRows([false, true].map((rebasing) => ({ name: rebasing ? 'in the middle of a rebase that set their edits aside' : 'plain', run: async () => {
    const repo = await freshRepo();
    const g = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    let own;
    if (!rebasing) own = worktreeOutOfReach(repo, 'feat/theirs');
    else {
      const dir = join(await realpath(tmpDir('wt-rebase-')), 'theirs');
      writeFileSync(join(repo, 'b.txt'), 'b\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'b');
      g(repo, 'worktree', 'add', '-q', '-b', 'feat/theirs', dir);
      writeFileSync(join(dir, 'README.md'), 'theirs\n'); g(dir, 'commit', '-qam', 'theirs');
      writeFileSync(join(repo, 'README.md'), 'ours\n'); g(repo, 'commit', '-qam', 'ours');
      writeFileSync(join(dir, 'b.txt'), 'not committed\n');
      assert.notEqual(g(dir, 'rebase', '-q', '--autostash', 'main').status, 0, 'precondition: it stops on a conflict');
      const putBack = moveAway(dir);
      own = { dir, assertKept() {
        assert.ok(isRegistered(repo, dir)); putBack();
        assert.equal(g(dir, 'rebase', '--abort').status, 0);
        assert.deepEqual([g(dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), readFileSync(join(dir, 'b.txt'), 'utf8')], ['feat/theirs', 'not committed\n']);
      } };
    }
    await assert.rejects(createWorktree({ projectDir: repo, pipelineId: 'takes', sourceBranch: 'main', featureBranch: 'feat/theirs' }),
      (e) => e.message.includes(own.dir) && (rebasing || /cannot be found/.test(e.message)));
    own.assertKept('refused');
  } })));
});

// ── M3: removeWorktree is non-silent + force-correct ──────────────────────────
test('removeWorktree force:true removes an agent-dirtied worktree + reports steps (M3)', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'dirty', sourceBranch: 'main', featureBranch: 'worca-cc/dirty' });
  await fsWriteFile(join(wt.worktreeDir, 'agent-edit.txt'), 'modified by agent\n');
  const res = await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, branch: wt.branch, force: true });
  assert.equal(res.ok, true, JSON.stringify(res.steps));
  assert.ok(!existsSync(wt.worktreeDir), 'dir should be gone');
  assert.ok(!(await listLocalBranches(repo)).includes('worca-cc/dirty'));
  assert.ok(res.steps.some((s) => s.step === 'worktree-remove'));
});

test('removeWorktree deletes the branch of a checkout whose folder is already gone: git still counts it as checked out', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'gone', sourceBranch: 'main', featureBranch: 'worca-cc/gone' });
  rmSync(wt.worktreeDir, { recursive: true, force: true });
  const res = await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, branch: wt.branch, force: true });
  assert.equal(res.ok, true, JSON.stringify(res.steps));
  assert.ok(!(await listLocalBranches(repo)).includes('worca-cc/gone'));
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
});

test('forgetGoneWorktrees: only a folder that is gone, by its path or its branch, however the path is spelled; a locked one never', async () => {
  const repo = await freshRepo();
  const base = await realpath(tmpDir('wt-forget-'));
  const add = (name, at = join(base, 'real')) => { spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', name, join(at, name)]); return join(at, name); };
  const [there, byDir, byLink, locked, theirs] = ['there', 'by-dir', 'by-link', 'locked', 'theirs'].map((name) => add(name));
  const byBranch = add('by-branch', join(realpathSync(repo), '.worca-cc', 'worktrees'));
  symlinkSync(join(base, 'real'), join(base, 'link'), process.platform === 'win32' ? 'junction' : undefined);
  spawnSync('git', ['-C', repo, 'worktree', 'lock', locked]);
  for (const dir of [byDir, byBranch, byLink, locked, theirs]) rmSync(dir, { recursive: true, force: true });

  await forgetGoneWorktrees(repo);
  await forgetGoneWorktrees(repo, { dir: there, branch: 'there' });
  await forgetGoneWorktrees(repo, { dir: join(base, 'real') });
  await forgetGoneWorktrees(repo, { dir: locked, branch: 'locked' });
  const kept = () => [there, byDir, byBranch, byLink, locked, theirs].map((dir) => isRegistered(repo, dir));
  assert.deepEqual(kept(), [true, true, true, true, true, true], 'nothing named, one that is there, a folder above, a locked one');
  assert.ok(existsSync(join(there, 'README.md')));

  await forgetGoneWorktrees(repo, { dir: byDir });
  assert.deepEqual(kept(), [true, false, true, true, true, true]);
  await forgetGoneWorktrees(repo, { branch: 'by-branch' });
  assert.deepEqual(kept(), [true, false, false, true, true, true]);
  await forgetGoneWorktrees(repo, { dir: join(base, 'link', 'by-link') });
  assert.deepEqual(kept(), [true, false, false, false, true, true]);
  await forgetGoneWorktrees(repo, { branch: 'theirs' });
  assert.deepEqual(kept(), [true, false, false, false, true, false]);
});

test('forgetGoneWorktrees by its branch, a worktree in no folder of Worca\'s: only one that was deleted by hand, not one whose disk is away', async () => {
  const g = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const onAnotherDisk = (which) => (at) => patchFs('stat', (real) => async (p, ...a) => {
    const st = await real(p, ...a);
    if (which(String(p), at)) st.dev += 1;
    return st;
  });
  const alone = ({ dir, disk }) => { for (const d of [dir, join(disk, 'other')]) rmSync(d, { recursive: true }); };
  await checkRows([
    { name: 'deleted, beside other folders', gone: true },
    { name: 'in a repository that keeps its refs in one table, where git can', gone: true, before: ({ repo }) => { g(repo, 'refs', 'migrate', '--ref-format=reftable'); } },
    { name: 'locked: git\'s own way to say that its disk comes and goes', make: ({ repo, dir }) => { g(repo, 'worktree', 'lock', dir); } },
    { name: 'in the middle of a rebase: only the entry has their edits', make: ({ dir }) => {
      g(dir, 'commit', '-q', '--allow-empty', '-m', 'one');
      assert.notEqual(g(dir, 'rebase', '-q', '--exec', 'false', 'HEAD~1').status, 0);
    } },
    { name: 'in the middle of a merge', make: ({ dir }) => {
      const other = g(dir, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'other').stdout.trim();
      assert.equal(g(dir, 'merge', '-q', '--no-ff', '--no-commit', other).status, 0);
    } },
    { name: 'a cherry-pick with a conflict', make: ({ dir }) => {
      const pick = (text) => { writeFileSync(join(dir, 'README.md'), text); g(dir, 'commit', '-qam', text); return g(dir, 'rev-parse', 'HEAD').stdout.trim(); };
      const theirs = pick('one\n');
      g(dir, 'reset', '-q', '--hard', 'HEAD~1');
      pick('two\n');
      assert.notEqual(g(dir, 'cherry-pick', theirs).status, 0);
    } },
    { name: 'a commit in a submodule of it: only the entry has that repository', make: async ({ dir }) => {
      assert.equal(g(dir, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', await freshRepo(), 'lib').status, 0);
      g(dir, 'commit', '-qm', 'lib');
      assert.equal(g(join(dir, 'lib'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'only here').status, 0);
    } },
    { name: 'a bisect that has no commit yet', make: ({ dir }) => { assert.equal(g(dir, 'bisect', 'start').status, 0); } },
    { name: 'renamed beside its old place: it still names its entry', away: ({ disk, dir }) => renameSync(dir, join(disk, 'renamed')) },
    { name: 'something is left at its path', away: ({ dir }) => { rmSync(dir, { recursive: true }); mkdirSync(dir); writeFileSync(join(dir, 'server.log'), 'x\n'); } },
    { name: 'renamed, with a .git that is a link', away: ({ disk, dir }) => {
      renameSync(join(dir, '.git'), join(dir, 'git-file'));
      symlinkSync('git-file', join(dir, '.git'));
      renameSync(dir, join(disk, 'renamed'));
    } },
    { name: 'only another disk stands beside it, as where disks go', hold: ({ disk }) => patchFs('lstat', (real) => async (p, ...a) => {
      const st = await real(p, ...a);
      if (String(p) === join(disk, 'other')) st.dev += 1;
      return st;
    }) },
    { name: 'only a hidden file stands beside it, as the one that macOS leaves where a disk goes', away: ({ disk, dir }) => {
      alone({ disk, dir });
      writeFileSync(join(disk, '.DS_Store'), 'x');
    } },
    { name: 'only a link stands beside it, as the one to the start disk in /Volumes', away: ({ disk, dir }) => {
      alone({ disk, dir });
      symlinkSync(realpathSync(tmpDir('wt-start-disk-')), join(disk, 'start disk'), 'junction');
    } },
    { name: 'the repository is on another disk than all that is there, as in a box that shows one project',
      hold: onAnotherDisk((p) => p.endsWith(join('.git', 'worktrees', 'theirs'))) },
    { name: 'the folder it stood in is on another disk than the repository', hold: onAnotherDisk((p, { disk }) => p === disk) },
    { name: 'the folder it stood in is empty, as where a disk goes', away: ({ disk }) => { rmSync(disk, { recursive: true }); mkdirSync(disk); } },
    { name: 'the folder it stood in was moved, and a link to another folder is at its place', away: ({ disk }) => {
      renameSync(disk, `${disk} moved`);
      const another = realpathSync(tmpDir('wt-another-'));
      mkdirSync(join(another, 'other'));
      symlinkSync(another, disk, 'junction');
    } },
    { name: 'the folder it stood in is gone too', away: ({ disk }) => { rmSync(disk, { recursive: true }); } },
    { name: 'the folder it stood in cannot be listed', hold: ({ disk }) => patchFs('readdir', (real) => async (p, ...a) => {
      if (String(p) === disk) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      return real(p, ...a);
    }) },
    { name: 'a file that nobody can look at stands there', hold: ({ dir }) => patchFs('lstat', (real) => async (p, ...a) => {
      if (String(p) === dir) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return real(p, ...a);
    }) },
    { name: 'the only one in a folder of the project', gone: true, inProject: '.worktrees', away: alone },
    { name: 'the only one in a folder of the project, with a hidden file beside it', gone: true, inProject: '.worktrees', away: (at) => {
      alone(at);
      writeFileSync(join(at.disk, '.DS_Store'), 'x');
    } },
    { name: 'the only one in a folder of the project, deleted with the folders above it', gone: true, inProject: join('.claude', 'worktrees'),
      away: ({ disk }) => rmSync(dirname(disk), { recursive: true }) },
    { name: 'a folder of the project that is another disk', inProject: '.worktrees', away: alone, hold: onAnotherDisk((p, { disk }) => p === disk) },
    { name: 'a folder of the project that has only a link in it', inProject: '.worktrees', away: ({ disk, dir }) => {
      alone({ disk, dir });
      symlinkSync(realpathSync(tmpDir('wt-start-disk-')), join(disk, 'start disk'), 'junction');
    } },
    { name: 'the folder of the project it stood in was renamed', inProject: '.worktrees', away: ({ disk }) => renameSync(disk, join(dirname(disk), 'trees')) },
    { name: 'a folder above it was renamed and moved up', inProject: join('.claude', 'worktrees'), away: ({ repo, disk }) => renameSync(disk, join(repo, 'trees')) },
    { name: 'moved up into the project, out of a folder with something else in it', inProject: '.worktrees', away: ({ repo, dir }) => renameSync(dir, join(repo, 'moved')) },
    { name: 'moved up into the project, its .git naming the entry by a relative path', inProject: '.worktrees', away: ({ repo, dir }) => {
      const entry = readFileSync(join(dir, '.git'), 'utf8').slice('gitdir: '.length).trim();
      writeFileSync(join(dir, '.git'), `gitdir: ${relative(dir, realpathSync(entry))}\n`);
      renameSync(dir, join(repo, 'moved'));
    } },
    { name: 'a folder of the project that is a link now, as to a disk that is away', inProject: '.worktrees', away: ({ disk }) => {
      rmSync(disk, { recursive: true });
      symlinkSync(realpathSync(tmpDir('wt-start-disk-')), disk, 'junction');
    } },
    { name: 'the only one in a project that has nothing but hidden files', gone: true, inProject: '.worktrees', away: ({ repo, dir, disk }) => {
      alone({ dir, disk });
      rmSync(join(repo, 'README.md'));
    } },
  ].map(({ name, gone = false, inProject, before = () => {}, make = () => {}, away = ({ dir }) => rmSync(dir, { recursive: true }), hold }) => ({ name, run: async () => {
    const repo = await freshRepo();
    const disk = inProject ? join(realpathSync(repo), inProject) : join(await realpath(tmpDir('wt-theirs-')), 'disk');
    const dir = join(disk, 'theirs');
    mkdirSync(join(disk, 'other'), { recursive: true });
    before({ repo });
    assert.equal(g(repo, 'worktree', 'add', '-q', '-b', 'feat/theirs', dir).status, 0);
    await make({ repo, dir });
    away({ repo, disk, dir });
    const restore = hold?.({ disk, dir });
    try { await forgetGoneWorktrees(repo, { branch: 'feat/theirs', among: [] }); } finally { restore?.(); }
    assert.equal(isRegistered(repo, dir), !gone);
    assert.equal(!!freedBranchDir(join(realpathSync(repo), '.git'), 'feat/theirs'), gone, 'noted for Archive, for they may have moved it');
    if (gone) assert.equal((await createWorktree({ projectDir: repo, pipelineId: 'next', sourceBranch: 'main', featureBranch: 'feat/theirs' })).reusedExisting, true);
  } })));
});

test('forgetGoneWorktrees: an empty folder at the path, folders above it gone too, a rebase it was in the middle of, a disk that cannot answer', async () => {
  const add = (repo, dir, branch) => { assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', branch, dir]).status, 0); return dir; };
  const place = async () => { const repo = await freshRepo(); return { repo, base: await realpath(tmpDir('wt-gone-')), own: join(realpathSync(repo), '.worca-cc', 'worktrees') }; };
  const commit = (cwd, text) => { writeFileSync(join(cwd, 'README.md'), text); execSync('git commit -qam x', { cwd }); };
  await checkRows([
    { name: 'its folder is there and empty: gone at its path, kept by its branch', run: async () => {
      const { repo, own } = await place();
      const dir = add(repo, join(own, 'empty'), 'empty');
      rmSync(dir, { recursive: true });
      mkdirSync(dir);
      await forgetGoneWorktrees(repo, { branch: 'empty' });
      assert.equal(isRegistered(repo, dir), true, 'found by its branch it can be on a disk that is not mounted');
      await forgetGoneWorktrees(repo, { dir });
      assert.equal(isRegistered(repo, dir), false);
      assert.ok(existsSync(dir), 'the folder is not touched');
    } },
    { name: 'the folder above it is gone too, and the caller names it through a link', run: async () => {
      const { repo, base } = await place();
      const dir = add(repo, join(base, 'real', 'runs', 'r1', 'wt'), 'deep');
      symlinkSync(join(base, 'real'), join(base, 'link'), process.platform === 'win32' ? 'junction' : undefined);
      rmSync(join(base, 'real', 'runs'), { recursive: true });
      await forgetGoneWorktrees(repo, { dir: join(base, 'link', 'runs', 'r1', 'wt') });
      assert.equal(isRegistered(repo, dir), false);
    } },
    ...[['rebase', '-q', 'main'], ['rebase', '--apply', '-q', 'main'], ['bisect', 'start']].map((args) => ({ name: `in the middle of a ${args.slice(0, 2).join(' ')} git lists no branch for it, and still keeps the branch`, run: async () => {
      const { repo, own } = await place();
      const dir = add(repo, join(own, 'mid'), 'mid');
      commit(dir, 'theirs\n'); commit(repo, 'ours\n');
      const r = spawnSync('git', ['-C', dir, ...args]);
      if (args[0] === 'rebase') assert.notEqual(r.status, 0, 'precondition: it stops on a conflict');
      else for (const a of [['bad'], ['good', 'HEAD~1']]) spawnSync('git', ['-C', dir, 'bisect', ...a]);
      if (args[0] === 'bisect') spawnSync('git', ['-C', dir, 'checkout', '-q', '--detach']);
      rmSync(dir, { recursive: true });
      assert.equal(await worktreePathForBranch(repo, 'mid'), null);
      assert.notEqual(spawnSync('git', ['-C', repo, 'branch', '-D', 'mid']).status, 0, 'precondition: git keeps the branch');
      await forgetGoneWorktrees(repo, { branch: 'other' });
      assert.equal(isRegistered(repo, dir), true);
      await forgetGoneWorktrees(repo, { branch: 'mid' });
      assert.equal(isRegistered(repo, dir), false);
      assert.equal(spawnSync('git', ['-C', repo, 'branch', '-D', 'mid']).status, 0);
    } })),
    { name: 'a folder that cannot be looked at is not a missing one', run: async () => {
      const { repo, base } = await place();
      const dir = add(repo, join(base, 'sick'), 'sick');
      const restore = patchFs('lstat', (real) => async (p, ...a) => {
        if (String(p).startsWith(dir)) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
        return real(p, ...a);
      });
      try { await forgetGoneWorktrees(repo, { dir, branch: 'sick' }); } finally { restore(); }
      assert.equal(isRegistered(repo, dir), true);
    } },
    { name: 'the disk its folder and Worca\'s runs are on is away', run: () => withEnv({ WORCA_HOME: tmpDir('wt-gone-home-') }, async () => {   // its own: other test files write into the shared one
      const { repo, base } = await place();
      const runs = join(worcaHome(), 'runs');
      mkdirSync(join(base, 'disk', 'runs'), { recursive: true });
      mkdirSync(worcaHome(), { recursive: true });
      symlinkSync(join(base, 'disk', 'runs'), runs, process.platform === 'win32' ? 'junction' : undefined);
      const dir = add(repo, join(base, 'disk', 'runs', 'r1', 'repos', 'm'), 'on-disk');
      renameSync(join(base, 'disk'), join(base, 'away'));
      for (const by of [{ dir }, { branch: 'on-disk' }, { dir, removed: true }]) await forgetGoneWorktrees(repo, by);
      await removingWorktreesIn(join(runs, 'r1'), [repo], async () => {});
      assert.equal(isRegistered(repo, dir), true, 'nothing can be said of what stands there');
      renameSync(join(base, 'away'), join(base, 'disk'));
      rmSync(dir, { recursive: true });
      await forgetGoneWorktrees(repo, { branch: 'on-disk' });
      assert.equal(isRegistered(repo, dir), false, 'the disk is back, the folder is gone');
    }) },
    { name: 'one entry is damaged: the others are looked at', run: async () => {
      const { repo, base } = await place();
      const [bad, dir] = ['aaa', 'zzz'].map((n) => add(repo, join(base, n), n));
      rmSync(join(repo, '.git', 'worktrees', 'aaa', 'gitdir'));
      rmSync(dir, { recursive: true });
      await forgetGoneWorktrees(repo, { dir });
      assert.deepEqual([existsSync(join(repo, '.git', 'worktrees', 'zzz')), existsSync(bad)], [false, true]);
    } },
    { name: 'the repository writes relative worktree paths', run: async () => {
      const { repo, base } = await place();
      execSync('git config worktree.useRelativePaths true', { cwd: repo });
      const dir = add(repo, join(base, 'rel'), 'rel');
      if (!readFileSync(join(repo, '.git', 'worktrees', 'rel', 'gitdir'), 'utf8').startsWith('..')) return;   // a git before 2.48
      rmSync(dir, { recursive: true });
      await forgetGoneWorktrees(repo, { dir });
      assert.equal(existsSync(join(repo, '.git', 'worktrees', 'rel')), false);
    } },
    { name: '.git/worktrees is a link: what it leads to is not touched', run: async () => {
      const { repo, base } = await place();
      const dir = add(repo, join(base, 'x'), 'x');
      rmSync(dir, { recursive: true });
      const wts = join(repo, '.git', 'worktrees');
      renameSync(wts, join(base, 'other'));
      symlinkSync(join(base, 'other'), wts, process.platform === 'win32' ? 'junction' : undefined);
      await forgetGoneWorktrees(repo, { dir });
      assert.deepEqual(readdirSync(join(base, 'other')), ['x']);
    } },
    { name: 'the entry was freed and taken by another worktree since it was listed', run: async () => {
      const { repo, base } = await place();
      const dir = add(repo, join(base, 'one', 'wt'), 'first');
      rmSync(dir, { recursive: true });
      const live = join(base, 'two', 'wt');
      let swapped = false;
      const restore = patchFs('lstat', (real) => async (p, ...a) => {
        const out = await real(p, ...a).then((st) => () => st, (err) => () => { throw err; });
        if (!swapped && String(p).startsWith(dir)) { swapped = true; execSync('git worktree prune --expire now', { cwd: repo }); add(repo, live, 'second'); }
        return out();
      });
      try { await forgetGoneWorktrees(repo, { dir }); } finally { restore(); }
      assert.deepEqual([swapped, readdirSync(join(repo, '.git', 'worktrees'))], [true, ['wt']], 'precondition: the same entry name');
      assert.equal(isRegistered(repo, live), true);
    } },
    { name: 'git was stopped while it made the worktree: its own lock keeps nothing', run: async () => {
      const { repo, base } = await place();
      const dir = add(repo, join(base, 'cut'), 'cut');
      writeFileSync(join(repo, '.git', 'worktrees', 'cut', 'locked'), 'initializing');
      rmSync(join(dir, '.git'));
      await forgetGoneWorktrees(repo, { dir });
      assert.equal(existsSync(join(repo, '.git', 'worktrees', 'cut')), false);
    } },
    { name: 'a folder that is no repository', run: async () => { await forgetGoneWorktrees(tmpDir('wt-none-'), { dir: '/nowhere', branch: 'x' }); } },
  ]);
});

test('removeWorktree: a link put at the checkout\'s path the moment it is gone is never followed', { skip: process.platform === 'win32' }, async () => {
  await checkRows(['after Worca looked', 'before Worca looks'].map((when) => ({ name: when, run: async () => {
    const repo = await freshRepo();
    const wt = await createWorktree({ projectDir: repo, pipelineId: 'planted', sourceBranch: 'main', featureBranch: 'worca-cc/planted' });
    // Another folder the agent may write in, made to look like this worktree: git takes it for the one it knows.
    const other = await realpath(tmpDir('wt-other-'));
    writeFileSync(join(other, 'keep.txt'), 'somebody else\'s\n');
    copyFileSync(join(wt.worktreeDir, '.git'), join(other, '.git'));
    let planted = false;
    const plant = () => { if (!planted && !existsSync(wt.worktreeDir)) { planted = true; symlinkSync(other, wt.worktreeDir); } };
    const restore = patchFs('lstat', (real) => async (p, ...a) => {
      const ours = String(p).startsWith(wt.worktreeDir);
      if (ours && when === 'before Worca looks') plant();
      try { return await real(p, ...a); } finally { if (ours) plant(); }
    });
    let res;
    try { res = await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, branch: wt.branch, force: true }); } finally { restore(); }
    assert.equal(planted, true, 'precondition: the link was put there');
    assert.deepEqual(readdirSync(other).sort(), ['.git', 'keep.txt'], 'what it leads to is left alone');
    assert.equal(isRegistered(repo, wt.worktreeDir), false);
    assert.equal(res.ok, true, JSON.stringify(res.steps));
    assert.ok(!(await listLocalBranches(repo)).includes(wt.branch), 'its branch goes');
  } })));
});

test('removeWorktree: the worktrees an agent made below the checkout go with it, a locked one too, and free their branches', async () => {
  const repo = await freshRepo();
  const g = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); };
  const own = worktreeOutOfReach(repo, 'theirs');
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'outer', sourceBranch: 'main', featureBranch: 'worca-cc/outer' });
  const beside = join(dirname(wt.worktreeDir), `${basename(wt.worktreeDir)}-2`);
  g(wt.worktreeDir, 'worktree', 'add', '-q', '-b', 'agent-task', join(wt.worktreeDir, 'sub', 'task'));
  g(wt.worktreeDir, 'worktree', 'add', '-q', '-b', 'agent-locked', join(wt.worktreeDir, 'sub', 'locked'));
  g(wt.worktreeDir, 'worktree', 'lock', join(wt.worktreeDir, 'sub', 'locked'));
  g(wt.worktreeDir, 'worktree', 'add', '-q', '-b', 'beside', beside);
  // The run's own branch is in an inner one, the checkout itself is detached.
  g(wt.worktreeDir, 'checkout', '-q', '--detach');
  g(wt.worktreeDir, 'worktree', 'add', '-q', join(wt.worktreeDir, 'inner'), 'worca-cc/outer');

  const res = await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, branch: wt.branch, force: true });
  assert.equal(res.ok, true, JSON.stringify(res.steps));
  assert.ok(!(await listLocalBranches(repo)).includes('worca-cc/outer'), 'the run\'s branch goes');
  g(repo, 'branch', '-D', 'agent-task');
  g(repo, 'branch', '-D', 'agent-locked');
  assert.equal(isRegistered(repo, beside), true, 'one beside the checkout stays');
  own.assertKept('one that was gone before');
});

test('removingWorktreesIn: only what went with the folder is forgotten; removeWorktree: a locked checkout that is gone already is too', async () => {
  const repo = await freshRepo();
  const base = await realpath(tmpDir('wt-with-'));
  const add = (dir) => { assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', dir]).status, 0); return dir; };
  const root = join(base, 'root'); mkdirSync(root);
  const stuck = add(join(root, 'stuck')); const goes = add(join(root, 'goes')); const theirs = add(join(base, 'theirs'));
  const said = await removingWorktreesIn(root, [repo, null, repo], async () => {
    rmSync(goes, { recursive: true });
    moveAway(theirs);                        // a person's own, whose disk goes away at the same moment
    return 'what remove answers';
  });
  assert.deepEqual([said, isRegistered(repo, stuck), isRegistered(repo, goes), isRegistered(repo, theirs)],
    ['what remove answers', true, false, true], 'the first could not be removed, the last was never in it');

  const wt = await createWorktree({ projectDir: repo, pipelineId: 'lockgone', sourceBranch: 'main', featureBranch: 'worca-cc/locked' });
  assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'lock', wt.worktreeDir]).status, 0);
  rmSync(wt.worktreeDir, { recursive: true });
  assert.equal((await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, branch: wt.branch, force: true })).ok, true);
  assert.ok(!(await listLocalBranches(repo)).includes('worca-cc/locked'));
});

test('removingWorktreesIn: the worktrees in the folder that an agent deleted itself are forgotten too, and free their branches before the removal', async () => {
  const place = async () => {
    const repo = await freshRepo();
    const root = join(await realpath(tmpDir('wt-tidied-')), 'runs', 'r1');
    const add = (rel, branch) => { const dir = join(root, rel); assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', branch, dir]).status, 0); return dir; };
    const free = (branch) => spawnSync('git', ['-C', repo, 'branch', '-D', branch]).status === 0;
    return { repo, root, add, free };
  };
  await checkRows([
    { name: 'deleted with rm, one of them locked', run: async () => {
      const { repo, root, add, free } = await place();
      const dirs = [add('scratch/task', 'agent-task'), add('repos/m/sub', 'agent-sub'), add('scratch/locked', 'agent-locked')];
      spawnSync('git', ['-C', repo, 'worktree', 'lock', dirs[2]]);
      for (const dir of dirs) rmSync(dir, { recursive: true });
      const freed = await removingWorktreesIn(root, [repo], async () => ['agent-task', 'agent-sub', 'agent-locked'].map(free));
      assert.deepEqual(freed, [true, true, true]);
    } },
    { name: 'the run\'s own checkout that is gone from there: a person may have moved it', run: async () => {
      const { repo, root, add, free } = await place();
      const own = add('repos/m', 'the-run');
      moveAway(own);
      await removingWorktreesIn(root, [repo], async () => {});
      assert.deepEqual([isRegistered(repo, own), free('the-run')], [true, false]);
    } },
    { name: 'the folder itself is gone: an earlier clean-up was stopped after it', run: async () => {
      const { repo, root, add, free } = await place();
      spawnSync('git', ['-C', repo, 'worktree', 'lock', add('scratch/locked', 'agent-locked')]);
      rmSync(root, { recursive: true });
      await removingWorktreesIn(root, [repo], async () => {});
      assert.equal(free('agent-locked'), true);
    } },
    { name: 'the removal throws half way: what went is forgotten all the same', run: async () => {
      const { repo, root, add } = await place();
      const dir = add('scratch/x', 'x');
      await assert.rejects(removingWorktreesIn(root, [repo], async () => { rmSync(dir, { recursive: true }); throw new Error('half way'); }), /half way/);
      assert.equal(isRegistered(repo, dir), false);
    } },
  ]);
});

test('removingWorktreesIn: the run\'s record says which worktree a person may have moved, not its place or the name of the runs folder', async () => {
  const runs = join(worcaHome(), 'runs');
  await checkRows([{ name: 'the runs folder', linked: false }, { name: 'a link to a folder of another name', linked: true }].map(({ name, linked }) => ({ name, run: async () => {
    const repo = await freshRepo();
    mkdirSync(worcaHome(), { recursive: true });
    if (linked) symlinkSync(tmpDir('worca-runs-'), runs, process.platform === 'win32' ? 'junction' : undefined); else mkdirSync(runs, { recursive: true });
    try {
      const id = linked ? 'byrecrd2' : 'byrecrd1';
      const root = join(realpathSync(runs), id);
      const add = (rel, branch) => { const dir = join(root, rel); assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', branch, dir]).status, 0); return dir; };
      const [own, beside, inside] = [add('repos/m', 'the-run'), add('repos/mine', 'agent-beside'), add('repos/m/repos/sub', 'agent-inside')];
      seedPipelineRow({ id, projectKey: 'wt-0000aaaa', status: 'done',
        branch: { source: 'main', feature: 'the-run', worktreeDir: join(runs, id, 'repos', 'm'), checkout: { at: '2026-12-22T00:00:00.000Z', by: 'ada' } } });
      for (const dir of [beside, inside]) rmSync(dir, { recursive: true });
      writeFileSync(join(own, 'new.txt'), 'not committed\n');
      spawnSync('git', ['-C', own, 'add', 'new.txt']);
      const putBack = moveAway(own);
      await removingWorktreesIn(join(runs, id), [repo], async () => rmSync(root, { recursive: true, force: true }));
      assert.deepEqual([own, beside, inside].map((dir) => isRegistered(repo, dir)), [true, false, false]);
      mkdirSync(dirname(own), { recursive: true });
      putBack();
      assert.equal(spawnSync('git', ['-C', own, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).stdout.trim(), 'new.txt', 'what they had staged is there once it is back');
    } finally { rmSync(runs, { recursive: true, force: true }); }
  } })));
});

test('createWorktree on a branch that exists: a leftover registration of its own path never stops it', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'again', sourceBranch: 'main', featureBranch: 'worca-cc/first' });
  rmSync(wt.worktreeDir, { recursive: true, force: true });
  mkdirSync(wt.worktreeDir);
  spawnSync('git', ['-C', repo, 'branch', 'worca-cc/second']);
  const next = await createWorktree({ projectDir: repo, pipelineId: 'again', sourceBranch: 'main', featureBranch: 'worca-cc/second' });
  assert.equal(next.worktreeDir, wt.worktreeDir);
  assert.ok(existsSync(join(next.worktreeDir, 'README.md')));
});

test('removeWorktree non-force surfaces failure on a dirty worktree (M3)', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'dirty2', sourceBranch: 'main', featureBranch: 'worca-cc/dirty2' });
  await fsWriteFile(join(wt.worktreeDir, 'agent-edit.txt'), 'modified\n');
  const res = await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, branch: wt.branch, force: false });
  assert.equal(res.ok, false, 'non-force on a dirty worktree must report failure, not silently no-op');
  assert.ok(existsSync(wt.worktreeDir), 'dir survives the refused non-force removal');
  const removeStep = res.steps.find((s) => s.step === 'worktree-remove');
  assert.ok(removeStep && /modified or untracked|use --force/i.test(removeStep.stderr));
});

// ── Phase 1: baseDir + checkoutName (the detached run-root placement) ─────────
test('createWorktree: baseDir relocates the checkout out of the project entirely', async () => {
  const repo = await freshRepo();
  const base = tmpDir('worca-cc-wt-base-');
  created.push(base);
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'relo1', sourceBranch: 'main', featureBranch: 'worca-cc/relo1',
    baseDir: join(base, 'repos'),
  });
  // No checkoutName -> the name falls back to the pipelineId.
  assert.equal(wt.worktreeDir, join(await realpath(base), 'repos', 'relo1'));
  assert.ok(existsSync(join(wt.worktreeDir, 'README.md')), 'a real checkout landed under baseDir');
  assert.ok(!existsSync(join(repo, '.worca-cc')), 'nothing was created inside the project');
  // The shared object store stays in the real repo: the branch is there, and git
  // reports the out-of-tree checkout in the repo's worktree list.
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/relo1'));
  const head = spawnSync('git', ['-C', wt.worktreeDir, 'rev-parse', '--abbrev-ref', 'HEAD']);
  assert.equal(head.stdout.toString().trim(), 'worca-cc/relo1');
});

test('createWorktree: checkoutName names the dir (projectKey on a detached run)', async () => {
  const repo = await freshRepo();
  const base = tmpDir('worca-cc-wt-base2-');
  created.push(base);
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'pid-shared', sourceBranch: 'main', featureBranch: 'worca-cc/named',
    baseDir: base, checkoutName: 'proj-abcd1234',
  });
  assert.equal(wt.worktreeDir, join(await realpath(base), 'proj-abcd1234'));
});

// #411: git's fsmonitor socket is <common dir>/worktrees/<checkout name>/fsmonitor--daemon.ipc,
// and past AF_UNIX's sun_path its client never connects (every `git status` hangs).
test('boundCheckoutName: keeps a name that fits, shortens only the slug of an over-budget projectKey', () => {
  // The issue's measurement: a 58-byte common dir + `worca-cc-7f029152` puts the socket at 108 bytes.
  const common = `/${'a'.repeat(52)}/.git`;
  assert.equal(common.length, 58);
  const socket = (name) => Buffer.byteLength(`${common}/worktrees/${name}/fsmonitor--daemon.ipc`);
  assert.equal(socket('worca-cc-7f029152'), 108);
  assert.equal(boundCheckoutName('worca-cc-7f029152', '/short/.git', 'darwin'), 'worca-cc-7f029152', 'fits: unchanged');
  // macOS: 103 usable bytes, 2 kept for the counter git appends to a taken admin dir name.
  const mac = boundCheckoutName('worca-cc-7f029152', common, 'darwin');
  assert.equal(mac, 'w-7f029152');
  assert.ok(socket(mac) + 2 <= 103);
  // Linux has 4 more bytes.
  const linux = boundCheckoutName('worca-cc-7f029152', common, 'linux');
  assert.equal(linux, 'worca-7f029152');
  assert.ok(socket(linux) + 2 <= 107);
  // A cut that ends on a separator drops it; no room for any slug keeps the hash alone.
  assert.equal(boundCheckoutName('ab-cd-7f029152', `/${'a'.repeat(50)}/.git`, 'darwin'), 'ab-7f029152');
  assert.equal(boundCheckoutName('worca-cc-7f029152', `/${'a'.repeat(54)}/.git`, 'darwin'), '7f029152');
  // So deep that even the hash alone overflows: shortening cannot help, the name stays readable.
  assert.equal(boundCheckoutName('worca-cc-7f029152', `/${'a'.repeat(55)}/.git`, 'darwin'), 'worca-cc-7f029152');
  // Multi-byte path characters count as the bytes sun_path holds.
  assert.equal(boundCheckoutName('worca-cc-7f029152', `/${'é'.repeat(26)}/.git`, 'darwin'), 'w-7f029152');
  // Never throws, never touches a name it cannot shorten safely: no hash, Windows (named pipes), no common dir.
  assert.equal(boundCheckoutName('20585b7b-long-legacy-name', `/${'a'.repeat(80)}/.git`, 'darwin'), '20585b7b-long-legacy-name');
  assert.equal(boundCheckoutName('worca-cc-7f029152', common, 'win32'), 'worca-cc-7f029152');
  assert.equal(boundCheckoutName('worca-cc-7f029152', null, 'darwin'), 'worca-cc-7f029152');
});

test('createWorktree: a checkoutName that would overflow the fsmonitor socket path is shortened (#411)', { skip: process.platform === 'win32' }, async () => {
  // Under /tmp, not tmpdir(): macOS's tmpdir alone is ~57 bytes, past what any checkout name can fix.
  const root = await realpath(await mkdtemp('/tmp/wtd-'));
  created.push(root);
  const repo = join(root, 'my-awesome-microservice');
  mkdirSync(repo, { recursive: true });
  execSync('git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repo });
  const limit = process.platform === 'linux' ? 107 : 103;
  const base = tmpDir('worca-cc-wt-base4-');
  created.push(base);
  const name = 'my-awesome-microservice-1234abcd';
  assert.ok(Buffer.byteLength(join(repo, '.git', 'worktrees', name, 'fsmonitor--daemon.ipc')) > limit, 'precondition: the projectKey overflows');
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'pid-deep', sourceBranch: 'main', featureBranch: 'worca-cc/deep',
    baseDir: base, checkoutName: name,
  });
  const got = basename(wt.worktreeDir);
  assert.notEqual(got, name);
  assert.match(got, /^[a-z0-9-]*-?1234abcd$/, 'the hash that makes the name unique is kept');
  assert.equal(dirname(wt.worktreeDir), await realpath(base));
  const gitDir = spawnSync('git', ['-C', wt.worktreeDir, 'rev-parse', '--absolute-git-dir']).stdout.toString().trim();
  assert.equal(basename(gitDir), got, 'git named the admin dir after the shortened checkout');
  assert.ok(Buffer.byteLength(join(gitDir, 'fsmonitor--daemon.ipc')) <= limit, 'the socket path fits sun_path');
  // A path derived after the fact (checkout.mjs checkoutPathFor, the mount rescue) names the same folder, without git.
  assert.equal(checkoutNameIn(name, repo), got, 'checkoutNameIn gives the name createWorktree gave');
  assert.equal(checkoutNameIn(name, null), name, 'no project dir: unchanged');
  const members = [{ projectKey: name, projectDir: repo }, { projectKey: 'other-1234abcd', worktreeDir: '/kept/here' }];
  assert.equal(memberCheckoutDir(members, name, base), join(base, got), 'no recorded dir: the shortened name under reposDir');
  assert.equal(memberCheckoutDir(members, 'other-1234abcd', base), '/kept/here', 'a recorded worktreeDir wins');
  assert.equal(memberCheckoutDir(undefined, 'gone-1234abcd', base), join(base, 'gone-1234abcd'), 'no member: the key itself');
});

test('createWorktree: omitting baseDir preserves the legacy default byte-for-byte', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'legacy-default', sourceBranch: 'main', featureBranch: 'worca-cc/ld',
  });
  assert.equal(wt.worktreeDir, join(await realpath(repo), '.worca-cc', 'worktrees', 'legacy-default'));
});

test('createWorktree: rejects a traversal/invalid checkoutName (containment guard)', async () => {
  const repo = await freshRepo();
  const base = tmpDir('worca-cc-wt-base3-');
  created.push(base);
  for (const bad of ['../escape', '..', '.', 'a/b', 'a\\b']) {
    await assert.rejects(
      () => createWorktree({
        projectDir: repo, pipelineId: 'ok', sourceBranch: 'main', featureBranch: 'worca-cc/x',
        baseDir: base, checkoutName: bad,
      }),
      /invalid checkout name|escapes base/,
      `expected rejection for checkoutName ${JSON.stringify(bad)}`,
    );
  }
});

// ── m1: detached HEAD default-branch fallback ─────────────────────────────────
test('resolveDefaultBranch falls back to the HEAD SHA on a detached HEAD with no branches (m1)', async () => {
  const dir = tmpDir('worca-cc-detached-');
  created.push(dir);
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']);
  g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  // Override any machine-global init.defaultBranch=main so the fallback chain
  // actually reaches the SHA branch (m1) instead of returning that config value.
  g(['config', 'init.defaultBranch', '']);
  await writeFile(join(dir, 'a'), 'a'); g(['add', '-A']); g(['commit', '-qm', 'init']);
  const sha = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD']).stdout.toString().trim();
  // Detach + delete every local branch so only the SHA remains.
  g(['checkout', '-q', '--detach', sha]);
  g(['branch', '-D', 'main']);
  const resolved = await resolveDefaultBranch(dir);
  assert.equal(resolved, sha, 'should return the SHA, never the literal "main"');
});

test('createWorktree names an aborted `git worktree add` AbortError (a stop is not a git failure)', async () => {
  const repo = await freshRepo();
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => createWorktree({ projectDir: repo, pipelineId: 'ab1', sourceBranch: 'main', featureBranch: 'worca-cc/ab1', signal: ac.signal }),
    (err) => {
      assert.equal(err.name, 'AbortError');
      assert.match(err.message, /git worktree add failed/);
      return true;
    },
  );
});

// ── P4: the Ask Worca detached-checkout primitives ───────────────────────────
test('createDetachedWorktree: detached HEAD at ref, no branch created, no branch lock, removable', async () => {
  const repo = await freshRepo();
  const g = (args) => spawnSync('git', args, { cwd: repo });
  g(['checkout', '-qb', 'feature']);
  await writeFile(join(repo, 'f.txt'), 'x\n');
  g(['add', '-A']); g(['commit', '-qm', 'feat']);
  g(['checkout', '-q', 'main']);
  const base = tmpDir('worca-cc-dwt-');
  created.push(base);
  const dir = join(base, 'wt_00000001');
  const { commit } = await createDetachedWorktree({ projectDir: repo, worktreeDir: dir, ref: 'feature' });
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.ok(existsSync(join(dir, 'f.txt')), 'feature files checked out');
  assert.notEqual(spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: dir }).status, 0, 'HEAD is detached');
  assert.deepEqual((await listLocalBranches(repo)).sort(), ['feature', 'main'], 'no branch created');
  assert.equal(await worktreePathForBranch(repo, 'feature'), null, 'feature is NOT locked by the detached checkout (M2 untouched)');
  assert.equal(await worktreeHead(dir), commit);
  const res = await removeWorktree({ projectDir: repo, worktreeDir: dir, branch: null, force: true });
  assert.ok(res.ok, JSON.stringify(res.steps));
  assert.ok(!existsSync(dir));
  assert.ok(!String(spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo }).stdout).includes('wt_00000001'), 'registration pruned');
});

test('createDetachedWorktree: unknown ref and option-injection are rejected before git worktree add', async () => {
  const repo = await freshRepo();
  const base = tmpDir('worca-cc-dwt2-');
  created.push(base);
  await assert.rejects(() => createDetachedWorktree({ projectDir: repo, worktreeDir: join(base, 'w1'), ref: 'no-such-ref' }), /not a valid commit-ish/);
  await assert.rejects(() => createDetachedWorktree({ projectDir: repo, worktreeDir: join(base, 'w2'), ref: '--force' }), /not a valid commit-ish/);
  await assert.rejects(() => createDetachedWorktree({ projectDir: repo, worktreeDir: join(base, 'w3') }), /not a valid commit-ish/);
  assert.equal(existsSync(join(base, 'w1')), false, 'nothing was created');
});

// A `git` on PATH that runs the real `worktree add` to completion, drops a marker, then hangs:
// the abort below lands only AFTER git registered the checkout — the loaded-runner race, forced.
async function withHangingWorktreeAdd(fn) {
  const realGit = execSync('command -v git', { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-cc-hang-git-');
  created.push(bin);
  const marker = join(bin, 'added');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
if [ "$1" = worktree ] && [ "$2" = add ]; then
  "${realGit}" "$@" || exit $?
  : > "${marker}"
  exec sleep 30
fi
exec "${realGit}" "$@"
`, { mode: 0o755 });
  const prevPath = process.env.PATH;
  process.env.PATH = `${bin}:${prevPath}`;
  try { return await fn(marker); } finally { process.env.PATH = prevPath; }
}

const POSIX = { skip: process.platform === 'win32' ? 'the fake git is a POSIX shell script' : false };

/** Another project, with work of every kind that is on no branch: `assertKept()` says that none of it changed. */
async function otherProject() {
  const dir = await realpath(await freshRepo());
  const g = (...args) => execSync(`git ${args.join(' ')}`, { cwd: dir, encoding: 'utf8' });
  writeFileSync(join(dir, 'staged.txt'), 'one\n'); g('add', '-A'); g('commit', '-qm', 'one');
  writeFileSync(join(dir, 'staged.txt'), 'staged only\n'); g('add', 'staged.txt');
  writeFileSync(join(dir, 'README.md'), 'not committed\n');
  writeFileSync(join(dir, 'new.txt'), 'not tracked\n');
  const look = () => [g('status', '--porcelain'), g('diff', 'HEAD'), ...readdirSync(dir).filter((n) => n !== '.git').map((n) => `${n}: ${readFileSync(join(dir, n), 'utf8')}`)];
  const before = look();
  return { dir, assertKept: (why) => assert.deepEqual(look(), before, why) };
}

test('a link put at a new checkout before its files are there: the project it leads to keeps its work, and the start fails with the reason', POSIX, async () => {
  const swap = (dir, other) => { renameSync(dir, `${dir}-away`); symlinkSync(other, dir); };
  const refused = (dir) => (e) => e.message.includes(`${dir} was replaced`);
  const dirOf = (repo, id) => join(realpathSync(repo), '.worca-cc', 'worktrees', id);
  await checkRows([
    { name: 'between git\'s two calls, by a process beside them', run: async () => {
      const repo = await freshRepo(); const other = await otherProject(); const dir = dirOf(repo, 'swapped');
      const real = execSync('command -v git', { encoding: 'utf8' }).trim();
      const bin = tmpDir('worca-cc-swap-git-');
      writeFileSync(join(bin, 'git'), `#!/bin/sh
"${real}" "$@"; e=$?
if [ "$1" = worktree ] && [ "$2" = add ]; then mv "${dir}" "${dir}-away"; ln -s "${other.dir}" "${dir}"; fi
exit $e
`, { mode: 0o755 });
      const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
      try { await assert.rejects(createWorktree({ projectDir: repo, pipelineId: 'swapped', sourceBranch: 'main', featureBranch: 'worca-cc/swapped' }), refused(dir)); }
      finally { process.env.PATH = was; }
      other.assertKept();
      assert.equal(isRegistered(repo, dir), false, 'the half-made checkout is forgotten');
      assert.throws(() => lstatSync(dir), { code: 'ENOENT' }, 'and the link goes: a next start on this id finds the place free');
    } },
    { name: 'another checkout of the project moved there', run: async () => {
      const repo = await freshRepo(); const dir = dirOf(repo, 'moved');
      const mine = await createWorktree({ projectDir: repo, pipelineId: 'victim', sourceBranch: 'main', featureBranch: 'worca-cc/victim' });
      writeFileSync(join(mine.worktreeDir, 'README.md'), 'staged only\n'); execSync('git add -A', { cwd: mine.worktreeDir });
      const real = execSync('command -v git', { encoding: 'utf8' }).trim();
      const bin = tmpDir('worca-cc-swap-git-');
      writeFileSync(join(bin, 'git'), `#!/bin/sh
"${real}" "$@"; e=$?
if [ "$1" = worktree ] && [ "$2" = add ]; then mv "${dir}" "${dir}-away"; mv "${mine.worktreeDir}" "${dir}"; cp "${dir}/README.md" "${dir}-seen"; fi
[ "$1" = read-tree ] || [ "$1" = reset ] && echo "$1" >> "${dir}-filled"
exit $e
`, { mode: 0o755 });
      const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
      try { await assert.rejects(createWorktree({ projectDir: repo, pipelineId: 'moved', sourceBranch: 'main', featureBranch: 'worca-cc/moved' }), refused(dir)); }
      finally { process.env.PATH = was; }
      assert.deepEqual([readFileSync(`${dir}-seen`, 'utf8'), existsSync(`${dir}-filled`)], ['staged only\n', false], 'git never filled it');
    } },
    { name: 'right after any look Worca takes at it', run: async () => {
      let swaps = 0;
      for (let nth = 1; nth < 40; nth++) {
        const repo = await freshRepo(); const other = await otherProject(); const dir = dirOf(repo, 'late');
        let seen = 0; let done = false;
        const looked = (p, st) => {
          if (p === dir && !done && ++seen === nth) { done = true; swap(dir, other.dir); }
          return st;
        };
        const undo = [patchFs('lstat', (lstat) => async (p, ...a) => looked(p, await lstat(p, ...a))), patchFs('lstatSync', (lstat) => (p, ...a) => looked(p, lstat(p, ...a)))];
        const err = await createWorktree({ projectDir: repo, pipelineId: 'late', sourceBranch: 'main', featureBranch: 'worca-cc/late' }).then(() => null, (e) => e).finally(() => undo.forEach((f) => f()));
        other.assertKept(`after look ${nth}`);
        if (!done) break;
        if (err) assert.ok(refused(dir)(err), err.message);
        else assert.ok(existsSync(join(`${dir}-away`, 'README.md')), 'only a swap after the files were there may go unseen');
        swaps += 1;
      }
      if (process.platform !== 'linux') assert.ok(swaps > 1, `precondition: ${swaps} swaps`);
    } },
  ]);
});

test('createWorktree: a checkout git cannot fill leaves no folder and no registration, and git is never told to remove it by its path', POSIX, async () => {
  const repo = await freshRepo();
  const blob = execSync('git rev-parse HEAD:README.md', { cwd: repo, encoding: 'utf8' }).trim();
  rmSync(join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  const real = execSync('command -v git', { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-cc-log-git-');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$@" >> "${join(bin, 'log')}"\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
  try { await assert.rejects(createWorktree({ projectDir: repo, pipelineId: 'half', sourceBranch: 'main', featureBranch: 'worca-cc/half' })); }
  finally { process.env.PATH = was; }
  const dir = join(realpathSync(repo), '.worca-cc', 'worktrees', 'half');
  assert.deepEqual([existsSync(dir), isRegistered(repo, dir)], [false, false]);
  assert.deepEqual(readFileSync(join(bin, 'log'), 'utf8').split('\n').filter((l) => /worktree remove/.test(l)), []);
});

test('createWorktree: the files are the ones git itself checks out, and git calls the checkout clean', POSIX, async () => {
  const repo = await freshRepo();
  const g = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  mkdirSync(join(repo, 'deep', 'er'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.crlf text eol=crlf\n');
  writeFileSync(join(repo, 'a.crlf'), 'one\ntwo\n'); writeFileSync(join(repo, 'deep', 'er', 'x'), 'x');
  writeFileSync(join(repo, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 }); symlinkSync('deep/er/x', join(repo, 'link'));
  g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'files');
  const { worktreeDir } = await createWorktree({ projectDir: repo, pipelineId: 'files', sourceBranch: 'main', featureBranch: 'worca-cc/files' });
  const plain = join(await realpath(tmpDir('wt-plain-')), 'wt'); g(repo, 'worktree', 'add', '-q', '--detach', plain, 'main');
  assert.equal(spawnSync('diff', ['-r', '--exclude', '.git', plain, worktreeDir], { encoding: 'utf8' }).stdout, '');
  assert.equal(g(worktreeDir, 'status', '--porcelain'), '');
  assert.equal(readFileSync(join(worktreeDir, 'a.crlf'), 'utf8'), 'one\r\ntwo\r\n');
});
const registeredIn = (repo, name) => String(spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo }).stdout).includes(name);

test('createDetachedWorktree: an already-aborted signal throws AbortError before spawning worktree add', async () => {
  const repo = await freshRepo();
  const base = tmpDir('worca-cc-dwt-pre-');
  created.push(base);
  const dir = join(base, 'wt_pre');
  const ctrl = new AbortController(); ctrl.abort();
  await assert.rejects(() => createDetachedWorktree({ projectDir: repo, worktreeDir: dir, ref: 'main', signal: ctrl.signal }),
    { name: 'AbortError', message: /before it started/ });
  assert.equal(existsSync(dir), false);
  assert.equal(registeredIn(repo, 'wt_pre'), false);
});

test('createDetachedWorktree: an add aborted after git registered the checkout leaves no registration or dir', POSIX, async () => {
  const repo = await freshRepo();
  const base = tmpDir('worca-cc-dwt-mid-');
  created.push(base);
  const dir = join(base, 'wt_mid');
  const ctrl = new AbortController();
  await withHangingWorktreeAdd(async (marker) => {
    const pending = createDetachedWorktree({ projectDir: repo, worktreeDir: dir, ref: 'main', signal: ctrl.signal });
    let settled = false;
    pending.then(() => {}, () => {}).finally(() => { settled = true; });
    while (!existsSync(marker) && !settled) await new Promise((r) => setTimeout(r, 10));
    assert.equal(registeredIn(repo, 'wt_mid'), true, 'git registered the checkout before the abort');
    ctrl.abort();
    await assert.rejects(pending, { name: 'AbortError' });
  });
  assert.equal(existsSync(dir), false, 'the checkout dir is gone');
  assert.equal(registeredIn(repo, 'wt_mid'), false, 'the registration is gone');
});

test('runGitCapture: plain capture, never throws, ASK_GIT_ENV hardening applied', async () => {
  const repo = await freshRepo();
  const ok = await runGitCapture(repo, ['rev-parse', 'HEAD']);
  assert.ok(ok.ok);
  assert.match(ok.stdout.trim(), /^[0-9a-f]{40}$/);
  const bad = await runGitCapture(repo, ['definitely-not-a-subcommand']);
  assert.equal(bad.ok, false);
  assert.ok(bad.stderr.length > 0);
  // the pager/prompt hardening reaches the child (else a credential-prompting
  // fetch hangs to the 120s SIGKILL):
  assert.deepEqual(Object.keys(ASK_GIT_ENV).sort(),
    ['GIT_ASKPASS', 'GIT_PAGER', 'GIT_TERMINAL_PROMPT', 'PAGER', 'SSH_ASKPASS']);
  const pager = await runGitCapture(repo, ['var', 'GIT_PAGER']);
  assert.equal(pager.stdout.trim(), 'cat', 'GIT_PAGER=cat reached the git child');
});

// Mutation-audit: the stale registration, the throw-on-failure and the AbortError stamp.
test('createDetachedWorktree: drops a stale registration first, throws on git failure, stamps abort', async () => {
  const repo = await freshRepo();
  const base = tmpDir('worca-cc-dwt3-');
  created.push(base);
  const dir = join(base, 'wt_0000000a');
  // 1) a stale registration at the SAME path (dir removed behind git's back) —
  //    without dropping it first the re-add fails "already registered".
  await createDetachedWorktree({ projectDir: repo, worktreeDir: dir, ref: 'main' });
  await rm(dir, { recursive: true, force: true });
  assert.ok(String(spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo }).stdout).includes('wt_0000000a'),
    'precondition: registration still present');
  const again = await createDetachedWorktree({ projectDir: repo, worktreeDir: dir, ref: 'main' });
  assert.match(again.commit, /^[0-9a-f]{40}$/, 'the re-add went through');
  // 2) an occupied path is a THROW, never a {commit:null} success.
  await assert.rejects(() => createDetachedWorktree({ projectDir: repo, worktreeDir: dir, ref: 'main' }),
    /git worktree add --detach failed/);
  // 3) an aborted signal is named AbortError (isAbort classifiers depend on it).
  const ac = new AbortController(); ac.abort();
  await assert.rejects(
    () => createDetachedWorktree({ projectDir: repo, worktreeDir: join(base, 'wt_0000000b'), ref: 'main', signal: ac.signal }),
    (err) => { assert.equal(err.name, 'AbortError'); return true; });
});

const revParse = (dir, ref) => spawnSync('git', ['-C', dir, 'rev-parse', ref]).stdout.toString().trim();

test('deleteBranchIfAt: deletes a branch still at its start commit', async () => {
  const repo = await freshRepo();
  const sha = revParse(repo, 'main');
  spawnSync('git', ['-C', repo, 'branch', 'worca-cc/empty-1', sha]);
  const res = await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/empty-1', sha });
  assert.deepEqual(res, { deleted: true });
  assert.ok(!(await listLocalBranches(repo)).includes('worca-cc/empty-1'));
});

test('deleteBranchIfAt: keeps a branch that moved past its start commit', async () => {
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
});

test('deleteBranchIfAt: keeps a branch that is checked out in a live worktree', async () => {
  const repo = await freshRepo();
  const sha = revParse(repo, 'main');
  const wt = join(repo, '.wt-live');
  spawnSync('git', ['-C', repo, 'worktree', 'add', '-b', 'worca-cc/live-1', '--', wt, 'main']);
  const res = await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/live-1', sha });
  assert.deepEqual([res.deleted, res.reason], [false, 'checked-out']);
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/live-1'));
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

test('deleteBranchIfAt: keeps the branch while the repository\'s worktrees, or a file that says what one goes back to, cannot be read', async () => {
  const repo = realpathSync(await freshRepo());
  const dir = join(repo, '.wt-busy');
  spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'worca-cc/busy', dir]);
  for (const args of [['commit', '-q', '--allow-empty', '-m', 'one'], ['rebase', '-q', '--exec', 'false', 'HEAD~1']]) spawnSync('git', ['-C', dir, ...args]);
  const ask = () => deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/busy', sha: revParse(repo, 'refs/heads/worca-cc/busy') });
  const [entry] = readdirSync(join(repo, '.git', 'worktrees'));
  for (const name of ['worktrees', entry, 'gitdir', 'rebase-merge', 'head-name']) {
    const res = await withUnopenable((n) => n === name, ask);
    assert.deepEqual([res.deleted, res.reason], [false, 'unknown-holder'], `${name} cannot be opened`);
  }
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/busy'));
});

test('removingWorktreesIn: the entry of a worktree that is gone cannot be read for a moment: the others are still taken out', async () => {
  const repo = realpathSync(await freshRepo());
  const root = await realpath(tmpDir('wt-entries-'));
  const other = agentWorktree(repo, join(root, 'bb'), 'agent/bb');
  agentWorktree(repo, join(root, 'aa'), 'agent/aa');
  rmSync(join(root, 'aa'), { recursive: true });
  let reads = 0;
  const counted = (at, fn) => { reads = 0; return withUnopenable((n) => n === 'gitdir' && ++reads === at, fn); };
  await counted(Infinity, () => forgetGoneWorktrees(repo, { dir: join(repo, 'none') }));   // reads each entry once, for the list
  await counted(reads + 1, () => removingWorktreesIn(root, [repo], () => rm(other.dir, { recursive: true })));
  other.assertForgotten('it was read');
});

test('a folder that cannot be opened: removeWorktree says so and leaves everything, and a half-made worktree stays registered', async () => {
  const repo = realpathSync(await freshRepo());
  const runs = join(realpathSync(tmpDir('wt-unopened-')), 'runs', 'r1');
  const { worktreeDir, branch } = await createWorktree({ projectDir: repo, pipelineId: 'r1', sourceBranch: 'main', featureBranch: 'worca-cc/unopened', baseDir: join(runs, 'repos'), checkoutName: 'key' });
  writeFileSync(join(worktreeDir, 'work.txt'), 'not committed');
  const res = await withUnopenable((n) => n === 'repos', () => removeWorktree({ projectDir: repo, worktreeDir, branch: null, force: true }));
  assert.deepEqual([res.ok, res.steps[0].stderr], [false, `${join(runs, 'repos')} cannot be opened (EMFILE)`]);
  assert.deepEqual([readFileSync(join(worktreeDir, 'work.txt'), 'utf8'), isRegistered(repo, worktreeDir)], ['not committed', true]);
  const entry = readdirSync(join(repo, '.git', 'worktrees'))[0];
  rmSync(join(repo, '.git', 'worktrees', entry, 'index'));
  await withUnopenable((n) => n === 'repos', () => forgetHalfMade(repo, worktreeDir));
  assert.ok(isRegistered(repo, worktreeDir), 'nobody could look at what stands there');
  assert.ok((await listLocalBranches(repo)).includes(branch));
});

test('deleteBranchIfAt: `keep` has the last word, and the branch\'s settings in the repository go with it', async () => {
  const repo = await freshRepo();
  const sha = revParse(repo, 'main');
  const settings = () => spawnSync('git', ['-C', repo, 'config', '--local', '--get-regexp', '^branch\\.'], { encoding: 'utf8' }).stdout.trim().split('\n');
  for (const name of ['worca-cc/set', 'worca-cc/other']) spawnSync('git', ['-C', repo, 'branch', name]);
  for (const name of ['worca-cc/set', 'worca-cc/other']) spawnSync('git', ['-C', repo, 'config', `branch.${name}.remote`, 'origin']);
  const args = { projectDir: repo, branch: 'worca-cc/set', sha };
  assert.deepEqual(await deleteBranchIfAt({ ...args, keep: async () => 'somebody works on it' }), { deleted: false, reason: 'needed', why: 'somebody works on it' });
  assert.equal(settings().length, 2);
  assert.deepEqual(await deleteBranchIfAt({ ...args, keep: async () => null }), { deleted: true });
  assert.deepEqual(settings(), ['branch.worca-cc/other.remote origin']);
});

test('deleteBranchIfAt: the repository\'s config file is written only for a branch that has settings, whatever its name', async () => {
  const names = ['worca-cc/plain', 'Worca-cc/Mixed.Case', 'worca-cc/caf\u00e9', ...(process.platform === 'win32' ? [] : ['worca-cc/say"hi"'])];
  await checkRows(names.flatMap((branch) => [true, false].map((has) => ({ name: `${branch}, ${has ? 'with' : 'without'} settings`, run: async () => {
    const repo = await freshRepo();
    const g = (...a) => { const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    g('branch', branch); g('config', 'branch.main.remote', 'origin');
    if (has) g('config', `branch.${branch}.remote`, 'origin');
    const inode = () => lstatSync(join(repo, '.git', 'config'), { bigint: true }).ino;
    const before = inode();
    assert.deepEqual(await deleteBranchIfAt({ projectDir: repo, branch, sha: revParse(repo, 'main') }), { deleted: true });
    assert.equal(g('config', '--local', '--get-regexp', '^branch\\.'), 'branch.main.remote origin');
    if (branch === 'worca-cc/plain') assert.equal(inode() === before, !has, 'git puts a new file in the place of the old one');
  } }))));
});

test('deleteBranchIfAt: missing branch, unknown base and option-shaped input are refused, never thrown', async () => {
  const repo = await freshRepo();
  const sha = revParse(repo, 'main');
  assert.equal((await deleteBranchIfAt({ projectDir: repo, branch: 'nope', sha })).reason, 'missing');
  spawnSync('git', ['-C', repo, 'branch', 'worca-cc/b-1']);
  assert.equal((await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/b-1', sha: 'f'.repeat(40) })).reason, 'unknown-base');
  assert.equal((await deleteBranchIfAt({ projectDir: repo, branch: '--force', sha })).reason, 'invalid');
  assert.equal((await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/b-1', sha: '-q' })).reason, 'invalid');
  assert.equal((await deleteBranchIfAt({})).reason, 'invalid');
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/b-1'), 'nothing was deleted');
});

test('reusedBranchBase / isAncestor / commitOf: fork point vs <remote>/<source> first, then local source; null on unrelated or bad input', async () => {
  const repo = await freshRepo();
  const g = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' }).stdout.trim();
  const fork = g('rev-parse', 'HEAD');
  g('checkout', '-q', '-b', 'feat/x'); await writeFile(join(repo, 'x.txt'), 'x\n'); g('add', '-A'); g('commit', '-qm', 'x');
  g('checkout', '-q', 'main'); await writeFile(join(repo, 'm.txt'), 'm\n'); g('add', '-A'); g('commit', '-qm', 'm');
  await checkRows([
    { name: 'local source only', run: async () => {
      assert.deepEqual(await reusedBranchBase(repo, { feature: 'feat/x', source: 'main' }), { sha: fork, against: 'main' });
    } },
    { name: 'remote-tracking ref preferred over the local source', run: async () => {
      g('update-ref', 'refs/remotes/origin/main', fork);
      try {
        assert.deepEqual(await reusedBranchBase(repo, { feature: 'feat/x', source: 'main', remote: 'origin' }), { sha: fork, against: 'origin/main' });
      } finally {
        g('update-ref', '-d', 'refs/remotes/origin/main');   // checkRows runs the later rows even after a failure
      }
    } },
    { name: 'unrelated history / bad input → null', run: async () => {
      g('checkout', '-q', '--orphan', 'island'); g('commit', '-q', '--allow-empty', '-m', 'island'); g('checkout', '-q', 'main');
      assert.equal(await reusedBranchBase(repo, { feature: 'island', source: 'main' }), null);
      assert.equal(await reusedBranchBase(repo, { feature: '', source: 'main' }), null);
      assert.equal(await reusedBranchBase(repo, { feature: 'feat/x', source: '--output=x' }), null);
      assert.equal(await commitOf(repo, '-x'), null);
    } },
    { name: 'isAncestor', run: async () => {
      assert.equal(await isAncestor(repo, fork, 'feat/x'), true);
      assert.equal(await isAncestor(repo, 'feat/x', 'main'), false);
      assert.equal(await isAncestor(repo, 'nope', 'main'), false);
    } },
  ]);
});

// ── defaultBranchRef (Requirements A7, design D8/Q-B) ────────────────────────────────────
import { defaultBranchRef } from '../src/core/worktree.mjs';
import { mkdtempSync as _mk, rmSync as _rm } from 'node:fs';
import { tmpdir as _tmp } from 'node:os';

const _dbrDirs = [];
after(() => { for (const d of _dbrDirs) { try { _rm(d, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ } } });
const _dbrRepo = (branch = 'main') => {
  const dir = _mk(join(_tmp(), 'worca-dbr-')); _dbrDirs.push(dir);
  const g = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  g('init', '-q', '-b', branch); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'commit.gpgsign', 'false');
  g('commit', '-q', '--allow-empty', '-m', 'init');
  return { dir, g };
};

test('defaultBranchRef: origin/HEAD with the local branch present → refs/heads/<b>', async () => {
  const { dir, g } = _dbrRepo('main');
  g('update-ref', 'refs/remotes/origin/main', 'HEAD'); g('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  g('checkout', '-q', '-b', 'feature');
  assert.deepEqual(await defaultBranchRef(dir), { branch: 'main', ref: 'refs/heads/main' });
});

test('defaultBranchRef: origin/HEAD with only the remote branch → refs/remotes/origin/<b>', async () => {
  const { dir, g } = _dbrRepo('main');
  g('update-ref', 'refs/remotes/origin/main', 'HEAD'); g('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  g('checkout', '-q', '-b', 'feature'); g('branch', '-D', 'main');
  assert.deepEqual(await defaultBranchRef(dir), { branch: 'main', ref: 'refs/remotes/origin/main' });
});

test('defaultBranchRef: no origin/HEAD → init.defaultBranch when it exists locally, else the current branch, else null', async () => {
  const { dir, g } = _dbrRepo('trunk');
  g('checkout', '-q', '-b', 'work');
  g('config', 'init.defaultBranch', 'trunk');
  assert.deepEqual(await defaultBranchRef(dir), { branch: 'trunk', ref: 'refs/heads/trunk' });
  g('config', 'init.defaultBranch', 'ghost');                       // configured but absent → current branch
  assert.deepEqual(await defaultBranchRef(dir), { branch: 'work', ref: 'refs/heads/work' });
  g('checkout', '-q', '--detach');                                   // detached HEAD, no usable default → null
  g('config', '--unset', 'init.defaultBranch');
  assert.equal(await defaultBranchRef(dir), null);
  assert.equal(await defaultBranchRef(_mk(join(_tmp(), 'worca-dbr-nogit-'))), null);
  assert.equal(await defaultBranchRef(''), null);
});

test('createDetachedWorktree returns the commit of the ref it checked out (not the live HEAD branch)', async () => {
  const { dir, g } = _dbrRepo('main');
  const main = g('rev-parse', 'HEAD');
  g('checkout', '-q', '-b', 'other'); g('commit', '-q', '--allow-empty', '-m', 'o');
  const wtDir = `${dir}-wt`; _dbrDirs.push(wtDir);
  const r = await createDetachedWorktree({ projectDir: dir, worktreeDir: wtDir, ref: 'main' });
  assert.equal(r.commit, main);
});

test('commitOf / isAncestor / defaultBranchRef take an additive timeout (the brief page bounds its git calls)', async () => {
  const { dir, g } = _dbrRepo('main');
  const head = g('rev-parse', 'HEAD');
  assert.equal(await commitOf(dir, 'refs/heads/main', { timeout: 10_000 }), head);
  assert.equal(await isAncestor(dir, head, 'refs/heads/main', { timeout: 10_000 }), true);
  assert.deepEqual(await defaultBranchRef(dir, { timeout: 10_000 }), { branch: 'main', ref: 'refs/heads/main' });
});

// A slow git (a PATH shim that waits 3 s, then runs the real one) proves the budget is used: with 200 ms the calls give
// up long before git answers, where git()'s 30 s default would wait and return the commit. Racing a real git against
// a 1 ms budget flaked on fast CI runners. POSIX only: on Windows spawn('git') finds git.exe, not a script shim.
test('commitOf / isAncestor / defaultBranchRef give up when git is slower than the timeout', { skip: process.platform === 'win32' }, async () => {
  const { dir, g } = _dbrRepo('main');
  const head = g('rev-parse', 'HEAD');
  const realGit = execSync('command -v git', { encoding: 'utf8' }).trim();
  const shimDir = _mk(join(_tmp(), 'worca-slow-git-')); _dbrDirs.push(shimDir);
  // sleep off the pipes: the timeout kills the shell, not its sleep, which would hold git's stdout open 3 s after the test.
  writeFileSync(join(shimDir, 'git'), `#!/bin/sh\nsleep 3 </dev/null >/dev/null 2>&1\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${shimDir}:${PATH}`;
  try {
    const t0 = Date.now();
    assert.equal(await commitOf(dir, 'refs/heads/main', { timeout: 200 }), null);
    assert.equal(await isAncestor(dir, head, 'refs/heads/main', { timeout: 200 }), false);
    assert.equal(await defaultBranchRef(dir, { timeout: 200 }), null);
    assert.ok(Date.now() - t0 < 2_500, `the calls gave up within their budgets (${Date.now() - t0} ms)`);
  } finally {
    process.env.PATH = PATH;
  }
});

// ── Conflict runs: git's own auto-merge as the diff base ─────────────────────────────────────
import { autoMergeBase, newestBaseIn, diffLineCount, pinDiffBase, dropDiffBaseRefs, DIFF_BASE_REF_PREFIX } from '../src/core/worktree.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';

/** main with base.txt + shared.txt, a `dev` side that moves on and edits shared.txt, a `feat` side that
 *  edits shared.txt the other way: merging dev into feat conflicts on shared.txt only. */
function _mergeRepo() {
  const dir = templateRepo('wt-am', { branch: 'main', user: true, files: { 'shared.txt': 'a\nb\nc\n', 'base.txt': 'x\n' } });
  created.push(dir);
  const g = (...a) => {
    const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
    return { out: r.stdout.trim(), status: r.status, err: r.stderr };
  };
  g('checkout', '-q', '-b', 'dev');
  writeFileSync(join(dir, 'teammate.txt'), Array.from({ length: 50 }, (_, i) => `t${i}`).join('\n') + '\n');
  writeFileSync(join(dir, 'shared.txt'), 'a\nDEV\nc\n');
  g('add', '-A'); g('commit', '-q', '-m', 'dev moves on');
  g('checkout', '-q', '-b', 'feat', 'main');
  writeFileSync(join(dir, 'shared.txt'), 'a\nFEAT\nc\n');
  g('add', '-A'); g('commit', '-q', '-m', 'feat edit');
  return { dir, g, dev: g('rev-parse', 'dev').out, feat: g('rev-parse', 'feat').out };
}

test('autoMergeBase: the tree is merge-tree\'s, parents are ours/theirs, the ref pins it, a second call gives the same sha', async () => {
  const { dir, g, dev, feat } = _mergeRepo();
  const w = await autoMergeBase(dir, { ours: feat, theirs: dev, pipelineId: 'p1', key: 'k' });
  assert.ok(w && /^[0-9a-f]{40,64}$/.test(w.sha));
  assert.equal(w.conflicted, true);
  assert.equal(w.ours, feat); assert.equal(w.theirs, dev);
  const mt = g('merge-tree', '--write-tree', '--no-messages', feat, dev).out.split('\n')[0];
  assert.equal(w.tree, mt);
  assert.equal(g('rev-parse', `${w.sha}^{tree}`).out, mt);
  assert.equal(g('rev-list', '--parents', '-n', '1', w.sha).out, `${w.sha} ${feat} ${dev}`);
  assert.equal(g('rev-parse', `${DIFF_BASE_REF_PREFIX}p1/k`).out, w.sha);
  const again = await autoMergeBase(dir, { ours: feat, theirs: dev, pipelineId: 'p1', key: 'k' });
  assert.equal(again.sha, w.sha);
  // A clean merge (main into dev) reports conflicted:false.
  const clean = await autoMergeBase(dir, { ours: dev, theirs: g('rev-parse', 'main').out, pipelineId: 'p1', key: 'k2' });
  assert.equal(clean.conflicted, false);
});

test('autoMergeBase: git diff W M numstat equals git show --remerge-diff M numstat on a conflicting fixture', async () => {
  const { dir, g, dev, feat } = _mergeRepo();
  g('merge', '-q', '--no-ff', '-m', 'merge dev', 'dev');
  writeFileSync(join(dir, 'shared.txt'), 'a\nFEAT+DEV\nc\n');
  g('add', '-A'); g('commit', '-q', '--no-edit');
  const m = g('rev-parse', 'HEAD').out;
  assert.equal(g('rev-list', '--parents', '-n', '1', m).out, `${m} ${feat} ${dev}`);
  const w = await autoMergeBase(dir, { ours: feat, theirs: dev, pipelineId: 'p2', key: 'k' });
  const ours = g('diff', '--numstat', w.sha, m).out;
  const remerge = g('show', '--remerge-diff', '--numstat', '--format=', m).out;
  assert.ok(ours, 'the resolution shows in the diff');
  assert.equal(ours, remerge);
  assert.doesNotMatch(ours, /teammate\.txt/);
});

test('autoMergeBase refuses a leading \'-\', a bad pipelineId/key and a non-commit side (null, no ref written)', async () => {
  const { dir, g, dev, feat } = _mergeRepo();
  const tree = g('rev-parse', `${feat}^{tree}`).out;
  for (const args of [
    { ours: '-x', theirs: dev, pipelineId: 'p', key: 'k' },
    { ours: feat, theirs: '--all', pipelineId: 'p', key: 'k' },
    { ours: feat, theirs: dev, pipelineId: '../p', key: 'k' },
    { ours: feat, theirs: dev, pipelineId: 'p', key: 'a/b' },
    { ours: feat, theirs: dev, pipelineId: 'p' },
    { ours: tree, theirs: dev, pipelineId: 'p', key: 'k' },
    { ours: 'nope', theirs: dev, pipelineId: 'p', key: 'k' },
  ]) {
    assert.equal(await autoMergeBase(dir, args), null, JSON.stringify(args));
  }
  assert.equal(await autoMergeBase(dir), null);
  assert.equal(g('for-each-ref', '--format=%(refname)', 'refs/worca/').out, '');
});

test('newestBaseIn: the newest base commit in the heads\' history that the start lacks, however it got there', async () => {
  const { dir, g, dev, feat } = _mergeRepo();
  const tip = (ref, sha) => ({ ref, sha });
  // Nothing merged yet: dev's merge base with feat is an ancestor of the start.
  assert.equal(await newestBaseIn(dir, { heads: [feat], start: feat, tips: [tip('dev', dev)] }), null);
  // A merge of an unrelated branch brings no base commit.
  g('checkout', '-q', '-b', 'side', 'main');
  writeFileSync(join(dir, 'side.txt'), 's\n'); g('add', '-A'); g('commit', '-q', '-m', 'side');
  g('checkout', '-q', 'feat');
  g('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  assert.equal(await newestBaseIn(dir, { heads: ['HEAD'], start: feat, tips: [tip('dev', dev)] }), null, 'a merge of an unrelated branch');
  // dev merged, then dev moves on and arrives through another branch: the newest one wins.
  g('merge', '-q', '--no-ff', '-X', 'ours', '-m', 'merge dev', 'dev');
  assert.deepEqual(await newestBaseIn(dir, { heads: ['HEAD'], start: feat, tips: [tip('origin/dev', dev)] }), { onto: dev, ref: 'origin/dev' });
  g('checkout', '-q', 'dev');
  writeFileSync(join(dir, 'later.txt'), 'l\n'); g('add', '-A'); g('commit', '-q', '-m', 'dev later');
  const dev2 = g('rev-parse', 'dev').out;
  g('checkout', '-q', '-b', 'carrier', 'dev');
  writeFileSync(join(dir, 'carrier.txt'), 'c\n'); g('add', '-A'); g('commit', '-q', '-m', 'carrier');
  g('checkout', '-q', 'feat');
  const tips = [tip('dev@start', dev), tip('dev', dev2)];
  assert.deepEqual(await newestBaseIn(dir, { heads: ['HEAD', 'carrier'], start: feat, tips }), { onto: dev2, ref: 'dev' }, 'MERGE_HEAD side');
  g('merge', '-q', '--no-ff', '-X', 'ours', '-m', 'merge carrier', 'carrier');
  assert.deepEqual(await newestBaseIn(dir, { heads: ['HEAD'], start: feat, tips }), { onto: dev2, ref: 'dev' }, 'via another branch');
  // Swapped parents: dev checked out, feat merged into it.
  g('checkout', '-q', '-b', 'swapped', 'dev');
  g('merge', '-q', '--no-ff', '-X', 'ours', '-m', 'swap', feat);
  assert.deepEqual(await newestBaseIn(dir, { heads: ['HEAD'], start: feat, tips }), { onto: dev2, ref: 'dev' }, 'swapped parents');
  for (const bad of [{ heads: ['HEAD'], start: feat, tips: [] }, { heads: ['HEAD'], start: 'nope', tips }, { heads: [], start: feat, tips },
    { heads: ['HEAD'], start: feat, tips: [tip('dev', 'HEAD')] }, {}]) {
    assert.equal(await newestBaseIn(dir, bad), null, JSON.stringify(bad));
  }
});

test('diffLineCount / pinDiffBase', async () => {
  const { dir, g, dev } = _mergeRepo();
  g('checkout', '-q', '-b', 'rb', 'dev');
  writeFileSync(join(dir, 'own.txt'), '1\n2\n'); g('add', '-A'); g('commit', '-q', '-m', 'own');
  const head = g('rev-parse', 'HEAD').out;
  assert.equal(await diffLineCount(dir, dev, head), 2);
  assert.equal(await diffLineCount(dir, 'nope', head), null);
  assert.equal(await pinDiffBase(dir, 'p9', 'k', head), true);
  assert.equal(g('rev-parse', `${DIFF_BASE_REF_PREFIX}p9/k`).out, head);
  assert.equal(await pinDiffBase(dir, '../p', 'k', head), false);
  assert.equal(await pinDiffBase(dir, 'p9', 'k', 'HEAD'), false);
});

test('dropDiffBaseRefs removes only this pipeline\'s refs', async () => {
  const { dir, g, dev, feat } = _mergeRepo();
  for (const [id, key] of [['abc', 'k1'], ['abc', 'k2'], ['abcd', 'k1']]) {
    assert.ok(await autoMergeBase(dir, { ours: feat, theirs: dev, pipelineId: id, key }));
  }
  const refs = () => g('for-each-ref', '--format=%(refname)', 'refs/worca/').out.split('\n').filter(Boolean).sort();
  assert.equal(await dropDiffBaseRefs(dir, 'abc', 'k2'), 1);
  assert.deepEqual(refs(), [`${DIFF_BASE_REF_PREFIX}abc/k1`, `${DIFF_BASE_REF_PREFIX}abcd/k1`]);
  assert.equal(await dropDiffBaseRefs(dir, 'abc'), 1);
  assert.deepEqual(refs(), [`${DIFF_BASE_REF_PREFIX}abcd/k1`]);
  assert.equal(await dropDiffBaseRefs(dir, '../x'), 0);
  assert.equal(await dropDiffBaseRefs(dir, 'abcd'), 1);
  assert.deepEqual(refs(), []);
});

test('sanitizeBranchName: repeated slashes collapse to one', () => {
  assert.equal(sanitizeBranchName('feature//x'), 'feature/x');
  assert.equal(sanitizeBranchName('a//b///c'), 'a/b/c');
});

test('sanitizeBranchName: a cut that lands on a separator trims it', () => {
  for (const sep of ['/', '-', '_']) {
    const out = sanitizeBranchName('a'.repeat(79) + sep + 'bcd');
    assert.equal(out, 'a'.repeat(79), `80th char ${sep}`);
  }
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

test('sanitizeBranchName: valid names pass through unchanged', () => {
  const ok = ['feat/foo-bar', 'worca-cc/add-login-abc12345', 'fix/a_b', 'a/-b', 'release/1-2-3', 'nightly-lint-20260918-091500', 'a'.repeat(80)];
  for (const n of ok) assert.equal(sanitizeBranchName(n), n);
});

test('branchWithSuffix: the base is cut, the suffix never; no doubled separator at the joint', () => {
  assert.equal(branchWithSuffix('nightly-lint', '20260918'), 'nightly-lint-20260918');
  assert.equal(branchWithSuffix('', '20260918'), '20260918');
  assert.equal(branchWithSuffix('!!!', '20260918'), '20260918');
  assert.equal(branchWithSuffix('base', ''), 'base');
  const long = 'a'.repeat(75);
  for (const stamp of ['20261217', '20261217-093015']) {
    const out = branchWithSuffix(long, stamp);
    assert.ok(out.length <= 80);
    assert.ok(out.endsWith(`-${stamp}`));
  }
  assert.equal(branchWithSuffix('a'.repeat(75), '20261217-093015').length, 80);
  // a cut landing on '-' and on '/'
  const dash = branchWithSuffix('a'.repeat(63) + '-' + 'b'.repeat(20), '20261217-093015');
  assert.ok(!dash.includes('--'));
  const slash = branchWithSuffix('a'.repeat(63) + '/' + 'b'.repeat(20), '20261217-093015');
  assert.ok(!slash.includes('/-'));
  for (const o of [dash, slash]) assert.equal(spawnSync('git', ['check-ref-format', '--branch', o]).status, 0);
});

test('branchWithSuffix: two stamps on a 75-character base give two names', () => {
  const base = 'a'.repeat(75);
  assert.notEqual(branchWithSuffix(base, '20261217'), branchWithSuffix(base, '20261217-093015'));
});

test('suggestBranchName: a long title keeps the run id', () => {
  const out = suggestBranchName({ title: 'x'.repeat(100), pipelineId: 'a1b2c3d4e5' });
  assert.ok(out.length <= 80);
  assert.ok(out.endsWith('-a1b2c3d4'));
});

test('removingWorktreesIn: a worktree an agent made in the run folder stays registered while the disk of Worca\'s runs is away', async () => {
  const repo = await freshRepo();
  const base = await realpath(tmpDir('wt-disk-'));
  const runs = join(worcaHome(), 'runs');
  mkdirSync(join(base, 'disk'), { recursive: true }); mkdirSync(worcaHome(), { recursive: true });
  symlinkSync(join(base, 'disk'), runs, process.platform === 'win32' ? 'junction' : undefined);
  try {
    const dir = join(base, 'disk', 'r1', 'repos', 'm', 'sub');
    assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'agent-sub', dir]).status, 0);
    writeFileSync(join(dir, 'README.md'), 'not committed\n');
    renameSync(join(base, 'disk'), join(base, 'away'));
    await removingWorktreesIn(join(base, 'disk', 'r1', 'repos', 'm'), [repo], async () => {});   // the checkout as its record spells it
    assert.equal(isRegistered(repo, dir), true);
    renameSync(join(base, 'away'), join(base, 'disk'));
    assert.match(spawnSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).stdout, /README\.md/, 'it works once the disk is back');
  } finally { rmSync(runs, { force: true }); }
});

test('gitCommonDir: the folder git itself names, and git is not started for a usual checkout', async () => {
  const repo = realpathSync(await freshRepo());
  const other = realpathSync(await freshRepo());
  const base = realpathSync(tmpDir('wt-common-'));
  const g = (dir, ...a) => { const r = spawnSync('git', ['-c', 'protocol.file.allow=always', ...a], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  mkdirSync(join(repo, 'a', 'b'), { recursive: true });
  mkdirSync(join(repo, 'odd', '.git'), { recursive: true });
  g(repo, 'worktree', 'add', '-q', '-b', 'linked', join(base, 'linked'));
  g(repo, 'submodule', 'add', '-q', other, 'sub');
  g(base, 'clone', '-q', '--bare', repo, 'bare');
  mkdirSync(join(base, 'none'));
  if (process.platform !== 'win32') symlinkSync(join(repo, 'a'), join(base, 'link'));
  await checkRows([
    { name: 'the project folder', dir: repo, quiet: true },
    { name: 'a folder in it', dir: join(repo, 'a', 'b'), quiet: true },
    { name: 'a linked worktree', dir: join(base, 'linked'), quiet: true },
    { name: 'a submodule', dir: join(repo, 'sub'), quiet: true },
    ...(process.platform === 'win32' ? [] : [{ name: 'a link to a folder of the project', dir: join(base, 'link', 'b'), quiet: true }]),
    { name: 'a folder with a `.git` folder that is no repository', dir: join(repo, 'odd') },
    { name: 'a bare repository', dir: join(base, 'bare') },
    { name: 'a folder in a bare repository', dir: join(base, 'bare', 'refs') },
    { name: 'another repository named by the environment', dir: repo, gitEnv: { ...process.env, GIT_DIR: join(other, '.git') } },
  ].map(({ name, dir, quiet = false, gitEnv = null }) => ({ name, run: async () => {
    const said = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: dir, encoding: 'utf8', env: gitEnv || process.env }).stdout.trim();
    let got;
    const calls = await gitCalls(async () => { got = await gitCommonDir(dir, { gitEnv }); });
    assert.equal(got, realpathSync.native(resolve(realpathSync(dir), said)));
    if (quiet) assert.deepEqual(calls, []);
  } })));
  assert.equal(await gitCommonDir(join(base, 'none')), null, 'no repository');
  assert.equal(await gitCommonDir(join(base, 'not-there')), null);
});

test('forgetHalfMade: only the entry of a worktree that git had put no files in, and not the one of what stands there now', async () => {
  await checkRows([
    { name: 'half made, and gone', add: ['--no-checkout'], then: (dir) => rmSync(dir, { recursive: true }), stays: false },
    { name: 'a checkout that was moved away from there', add: [], then: moveAway, stays: true },
    { name: 'a worktree without files that stands there', add: ['--no-checkout'], then: () => {}, stays: true },
  ].map(({ name, add, then, stays }) => ({ name, run: async () => {
    const repo = await freshRepo();
    const dir = join(realpathSync(tmpDir('wt-half-')), 'wt');
    assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', ...add, '-b', 'half', dir]).status, 0);
    then(dir);
    await forgetHalfMade(repo, dir);
    assert.equal(isRegistered(repo, dir), stays);
  } })));
});

test('forgetGoneWorktrees: the checkout of a person stays registered when git does not say which branch it had', POSIX, async () => {
  const repo = await freshRepo();
  mkdirSync(worcaHome(), { recursive: true });
  const dir = join(branchWorktreeRoot(realpathSync(worcaHome())), 'p', 'unsaid');
  assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'unsaid', dir]).status, 0);
  moveAway(dir);
  const real = execSync('command -v git', { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-cc-mute-git-');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n[ "$1" = worktree ] && [ "$2" = list ] && exit 1\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
  try { await forgetGoneWorktrees(repo, { dir }); } finally { process.env.PATH = was; }
  assert.equal(isRegistered(repo, dir), true);
  await forgetGoneWorktrees(repo, { dir });
  assert.deepEqual([isRegistered(repo, dir), freedBranchDir(await gitCommonDir(repo), 'unsaid')], [false, dir], 'once git says it, the branch is noted and the entry goes');
});

test('forgetGoneWorktrees: a lock that cannot be read is a lock', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const repo = await freshRepo();
  const dir = join(realpathSync(repo), '.worca-cc', 'worktrees', 'shut');
  spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'shut', dir]); spawnSync('git', ['-C', repo, 'worktree', 'lock', dir]);
  rmSync(dir, { recursive: true });
  const lock = join(repo, '.git', 'worktrees', 'shut', 'locked');
  execSync(`chmod 000 "${lock}"`);
  try { await forgetGoneWorktrees(repo, { dir }); } finally { if (existsSync(lock)) execSync(`chmod 600 "${lock}"`); }
  assert.equal(isRegistered(repo, dir), true);
});

for (const [way, move] of [
  ['moved by hand', (from, to) => `mv "${from}" "${to}"`],
  ['moved by git', (from, to) => `"$REAL_GIT" worktree move --force "${from}" "${to}"`],
]) test(`createWorktree: another checkout ${way} to the new one's path keeps the work in it, as the refusal says`, POSIX, async () => {
  const repo = await freshRepo(); const dir = join(realpathSync(repo), '.worca-cc', 'worktrees', 'taken');
  const mine = await createWorktree({ projectDir: repo, pipelineId: 'victim', sourceBranch: 'main', featureBranch: 'worca-cc/victim' });
  writeFileSync(join(mine.worktreeDir, 'new.txt'), 'not committed\n');
  execSync('git add new.txt', { cwd: mine.worktreeDir });
  const real = execSync('command -v git', { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-cc-swap-git-');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
REAL_GIT="${real}"
"$REAL_GIT" "$@"; e=$?
if [ "$1" = worktree ] && [ "$2" = add ]; then mv "${dir}" "${dir}-away"; ${move(mine.worktreeDir, dir)}; fi
exit $e
`, { mode: 0o755 });
  const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
  try { await assert.rejects(createWorktree({ projectDir: repo, pipelineId: 'taken', sourceBranch: 'main', featureBranch: 'worca-cc/taken' }), /what stands there now was left alone/); }
  finally { process.env.PATH = was; }
  assert.equal(existsSync(mine.worktreeDir), false, 'the other checkout really moved');
  assert.equal(existsSync(join(dir, 'new.txt')) && readFileSync(join(dir, 'new.txt'), 'utf8'), 'not committed\n');
});

/** A `git` first in PATH that runs the real one and then, when `match` holds, the shell line `after`. */
function gitWithAfter(match, after) {
  const real = execSync('command -v git', { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-cc-after-git-');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n"${real}" "$@"; e=$?\nif ${match}; then ${after}; fi\nexit $e\n`, { mode: 0o755 });
  const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
  return () => { process.env.PATH = was; };
}

test('deleteBranchIfAt: a commit that lands at the very last moment keeps the branch, and the answer does not say that it went', async () => {
  const repo = await freshRepo();
  const sha = revParse(repo, 'main');
  spawnSync('git', ['-C', repo, 'branch', 'worca-cc/late']);
  const other = join(realpathSync(tmpDir('wt-late-')), 'wt');
  const res = await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/late', sha, keep: async () => {
    spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', other, 'worca-cc/late']);
    spawnSync('git', ['-C', other, 'commit', '-q', '--allow-empty', '-m', 'their commit']);
    spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', other]);
    return null;
  } });
  assert.deepEqual([res.deleted, res.reason], [false, 'update-ref']);
  assert.notEqual(revParse(repo, 'refs/heads/worca-cc/late'), sha, 'the branch is there, with their commit');
});

test('deleteBranchIfAt: git gives no answer about the worktrees: the branch stays', POSIX, async () => {
  const repo = await freshRepo();
  spawnSync('git', ['-C', repo, 'branch', 'worca-cc/unsaid']);
  const sha = revParse(repo, 'main');
  const real = execSync('command -v git', { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-cc-mute-git-');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n[ "$1" = worktree ] && [ "$2" = list ] && exit 1\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
  let res;
  try { res = await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/unsaid', sha }); } finally { process.env.PATH = was; }
  assert.deepEqual([res.deleted, res.reason], [false, 'unknown-holder']);
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/unsaid'));
});

test('deleteBranchIfAt: a branch that only points to another one goes alone, never the other', async () => {
  const repo = await freshRepo();
  spawnSync('git', ['-C', repo, 'branch', 'theirs']);
  spawnSync('git', ['-C', repo, 'symbolic-ref', 'refs/heads/worca-cc/alias', 'refs/heads/theirs']);
  await deleteBranchIfAt({ projectDir: repo, branch: 'worca-cc/alias', sha: revParse(repo, 'main') });
  assert.ok((await listLocalBranches(repo)).includes('theirs'));
});

test('createWorktree: another checkout moved to the new one\'s path while git writes the files keeps the work in it', POSIX, async () => {
  const repo = await freshRepo(); const dir = join(realpathSync(repo), '.worca-cc', 'worktrees', 'during');
  const mine = await createWorktree({ projectDir: repo, pipelineId: 'victim2', sourceBranch: 'main', featureBranch: 'worca-cc/victim2' });
  writeFileSync(join(mine.worktreeDir, 'new.txt'), 'not committed\n');
  const restore = gitWithAfter('[ "$1" = read-tree ]', `mv "${dir}" "${dir}-away"; mv "${mine.worktreeDir}" "${dir}"`);
  try { await assert.rejects(createWorktree({ projectDir: repo, pipelineId: 'during', sourceBranch: 'main', featureBranch: 'worca-cc/during' }), /what stands there now was left alone/); }
  finally { restore(); }
  assert.equal(existsSync(mine.worktreeDir), false, 'precondition: the other checkout really moved');
  assert.equal(existsSync(join(dir, 'new.txt')), true);
});

test('createDetachedWorktree: stopped just as another checkout took its place, it leaves that one alone', POSIX, async () => {
  const repo = await freshRepo(); const dir = join(realpathSync(tmpDir('wt-inspect-')), 'wt');
  const mine = await createWorktree({ projectDir: repo, pipelineId: 'victim3', sourceBranch: 'main', featureBranch: 'worca-cc/victim3' });
  writeFileSync(join(mine.worktreeDir, 'new.txt'), 'not committed\n');
  const stop = new AbortController();
  const restore = gitWithAfter('[ "$1" = worktree ] && [ "$2" = add ]', `mv "${dir}" "${dir}-away"; mv "${mine.worktreeDir}" "${dir}"`);
  const unpatch = patchFs('lstat', (lstat) => async (p, ...a) => { if (existsSync(`${dir}-away`)) stop.abort(); return lstat(p, ...a); });
  try { await assert.rejects(createDetachedWorktree({ projectDir: repo, worktreeDir: dir, ref: 'main', signal: stop.signal }), { name: 'AbortError' }); }
  finally { unpatch(); restore(); }
  assert.equal(existsSync(join(dir, 'new.txt')), true);
});

test('forgetGoneWorktrees: the checkout of a person stays registered while the database gives no answer', async () => {
  const { getDb } = await import('../src/core/db.mjs');
  const repo = await freshRepo();
  mkdirSync(join(worcaHome(), 'runs'), { recursive: true });
  const dir = join(realpathSync(join(worcaHome(), 'runs')), 'nodb0001', 'repos', 'm');
  assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'nodb', dir]).status, 0);
  seedPipelineRow({ id: 'nodb0001', projectKey: 'wt-0000aaaa', status: 'done', branch: { source: 'main', feature: 'nodb', worktreeDir: dir, checkout: { at: '2026-12-22T00:00:00.000Z', by: 'ada' } } });
  moveAway(dir);
  const db = getDb();
  db.prepare = () => { throw new Error('database is locked'); };
  try { await forgetGoneWorktrees(repo, { dir }); } finally { delete db.prepare; }
  assert.equal(isRegistered(repo, dir), true, 'its branch could not be noted');
  await forgetGoneWorktrees(repo, { dir });
  assert.deepEqual([isRegistered(repo, dir), freedBranchDir(await gitCommonDir(repo), 'nodb')], [false, dir]);
});

test('a worktree an agent made by a path in another spelling goes with the run root it is in, and frees its branch; one beside the root stays', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('wt-typed-');
  await checkRows(typed.map(({ how, path }, i) => ({ name: how, run: async () => {
    const repo = await freshRepo();
    const root = join(disk, 'runs', `r${i}`);
    const add = (dir, branch) => { assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', branch, dir]).status, 0); return dir; };
    const as = (dir) => join(path, dir.slice(disk.length));
    const free = (branch) => spawnSync('git', ['-C', repo, 'branch', '-D', branch]).status === 0;
    add(as(join(root, 'scratch', 'stands')), 'agent-stands');
    rmSync(add(as(join(root, 'scratch', 'deleted')), 'agent-deleted'), { recursive: true });
    const beside = add(as(join(disk, 'runs', `r${i}-2`, 'theirs')), 'theirs');
    rmSync(beside, { recursive: true });
    await removingWorktreesIn(root, [repo], async () => rmSync(root, { recursive: true, force: true }));
    assert.deepEqual(['agent-stands', 'agent-deleted', 'theirs'].map(free), [true, true, false]);
  } })));
});

test('a gone checkout in a Worca home typed in another spelling frees its branch, and its folder, also through a link to that home', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('wt-typed-gone-');
  await checkRows(typed.map(({ how, path }, i) => ({ name: how, run: async () => {
    const repo = await freshRepo();
    const add = (dir, ...args) => { assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', ...args, dir]).status, 0); return dir; };
    const link = join(dirname(disk), `link-${i}`); symlinkSync(path, link);
    const at = (home, name) => join(home, '.worca-cc', 'runs', `r${i}`, name);
    for (const name of ['branch', 'folder', 'among']) rmSync(add(at(path, name), '-b', name), { recursive: true });
    const half = add(at(link, 'half'), '--detach');
    rmSync(join(repo, '.git', 'worktrees', 'half', 'index')); rmSync(half, { recursive: true });
    await withEnv({ WORCA_HOME: disk }, async () => {
      await forgetGoneWorktrees(repo, { branch: 'branch' });
      await forgetGoneWorktrees(repo, { branch: 'among', among: [at(link, 'among')] });
    });
    await forgetGoneWorktrees(repo, { dir: at(link, 'folder') });
    await forgetHalfMade(repo, half);
    assert.deepEqual(readdirSync(join(repo, '.git')).includes('worktrees') ? readdirSync(join(repo, '.git', 'worktrees')) : [], []);
  } })));
});

test('a worktree that is nowhere near Worca\'s folders is not looked at on the disk: it can be on one that does not answer', async (t) => {
  const repo = await freshRepo();
  const theirs = join(tmpDir('wt-elsewhere-'), 'theirs');
  assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', theirs]).status, 0);
  const asked = t.mock.method(realpathSync, 'native', realpathSync.native);
  await removingWorktreesIn(join(tmpDir('wt-elsewhere-root-'), 'r1'), [repo], async () => {});
  await forgetGoneWorktrees(repo, { branch: 'no-such' });
  assert.deepEqual(asked.mock.calls.map((c) => c.arguments[0]).filter((p) => p.includes('wt-elsewhere-') && p.endsWith('theirs')), []);
});

test('a link put above a person\'s worktree after it was made does not make it one of the run\'s: it stays registered, and so does its branch', POSIX, async () => {
  const home = tmpDir('wt-relinked-');
  await withEnv({ WORCA_HOME: home }, async () => {
    const repo = await freshRepo(); const g = (...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
    const root = join(worcaHome(), 'runs', 'r1'); mkdirSync(join(root, 'x'), { recursive: true });
    const mine = join(repo, '.worktrees', 'mine');
    assert.equal(g('worktree', 'add', '-q', '-b', 'feat', mine).status, 0);
    renameSync(join(repo, '.worktrees'), join(repo, '.aside')); symlinkSync(join(root, 'x'), join(repo, '.worktrees'));
    await forgetGoneWorktrees(repo, { branch: 'feat' });
    await removingWorktreesIn(root, [repo], async () => rmSync(root, { recursive: true, force: true }));
    assert.notEqual(g('branch', '-D', 'feat').status, 0);
    rmSync(join(repo, '.worktrees')); renameSync(join(repo, '.aside'), join(repo, '.worktrees'));
    assert.equal(spawnSync('git', ['-C', mine, 'status', '--short']).status, 0, 'their folder works again');
  });
});

test('a link an agent put in place of its checkout: the worktree it made in there is forgotten with it, and frees its branch', POSIX, async () => {
  await checkRows([['the project', (repo) => repo], ['the folder above it', (repo) => dirname(repo)], ['nowhere', (repo) => join(repo, 'no-such')]].map(([name, target], i) => ({ name, run: async () => {
    const repo = await freshRepo();
    const at = join(tmpDir('wt-link-root-'), 'checkout');
    assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', `sub${i}`, join(at, 'sub')]).status, 0);
    rmSync(at, { recursive: true }); symlinkSync(target(repo), at);
    await removingWorktreesIn(at, [repo], async () => unlinkSync(at));
    assert.deepEqual([spawnSync('git', ['-C', repo, 'branch', '-D', `sub${i}`]).status, existsSync(join(repo, '.git'))], [0, true]);
  } })));
});

test('removingWorktreesIn: git is not asked in a project folder inside the root, however either path is spelled', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('wt-typed-own-');
  for (const { how, path } of typed) {
    const repo = await freshRepo();
    const work = join(disk, 'runs', 'r1', 'work');
    mkdirSync(dirname(work), { recursive: true });
    renameSync(repo, work);
    const gone = join(path, 'runs', 'r1', 'task');
    assert.equal(spawnSync('git', ['-C', work, 'worktree', 'add', '-q', '--detach', gone]).status, 0);
    rmSync(gone, { recursive: true });
    await removingWorktreesIn(join(disk, 'runs', 'r1'), [join(path, 'runs', 'r1', 'work')], async () => {});
    assert.equal(readdirSync(join(work, '.git', 'worktrees')).length, 1, `${how}: its repository was left alone`);
    rmSync(join(disk, 'runs'), { recursive: true });
  }
});

test('a worktree in the project, made by a path in another letter case and then moved out, keeps its branch and what is staged in it', {
  skip: RESPELLED.skip || (process.platform === 'win32' && 'letter case never counts there: it is a worktree in the project like any other'),
}, async (t) => {
  const { disk, typed } = respelledTmpDir('wt-typed-moved-');
  const as = typed.find(({ path }) => path.toLowerCase() === disk.toLowerCase())?.path;
  if (!as) { t.skip('letter case counts on this disk'); return; }
  const repo = join(disk, 'repo'); renameSync(await freshRepo(), repo);
  const g = (cwd, ...args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  const dir = join(as, 'repo', '.worktrees', 'theirs'); const moved = join(tmpDir('wt-moved-out-'), 'theirs');
  assert.equal(g(repo, 'worktree', 'add', '-q', '-b', 'theirs', dir).status, 0);
  writeFileSync(join(dir, 'staged.txt'), 'x\n'); assert.equal(g(dir, 'add', 'staged.txt').status, 0);
  renameSync(dir, moved);
  await forgetGoneWorktrees(repo, { branch: 'theirs' });
  assert.notEqual(g(repo, 'branch', '-D', 'theirs').status, 0);
  assert.equal(g(moved, 'diff', '--cached', '--name-only').stdout, 'staged.txt\n');
});

test('the checkout of a branch terminal stays registered when git has its path in another spelling', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('wt-typed-terminal-');
  await checkRows(typed.map(({ how, path }, i) => ({ name: how, run: async () => withEnv({ WORCA_HOME: path }, async () => {
    const repo = await freshRepo();
    const dir = join(branchWorktreeRoot(worcaHome()), 'p', `br${i}`);
    assert.equal(spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', `br${i}`, dir]).status, 0);
    rmSync(dir, { recursive: true });
    await removingWorktreesIn(join(disk, '.worca-cc'), [repo], async () => {});
    assert.notEqual(spawnSync('git', ['-C', repo, 'branch', '-D', `br${i}`]).status, 0, 'a person may have moved it');
  }) })));
});
