import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withDiskError } from './helpers/fs-gate.mjs';
import { canonicalProjectRoot, primeGitFacts, projectKey, _resetCanonicalRootCache } from '../src/core/store.mjs';
import { isGitRepo, _isGitRepoTesting } from '../src/core/workspaces.mjs';
import { blockedGitFile } from '../src/core/git-pointer.mjs';
import { guardedGitEnv, guardedGitEnvSync, _testing as guardTesting } from '../src/core/git-guard.mjs';
import { branchHolder, branchTip } from '../src/core/worktree-registry.mjs';
import { assembleRunContext, mcpjsonApproval, tracksPath } from '../src/core/run-context.mjs';
import { createWorktree, isValidSourceRef, listLocalBranches, resolveDefaultBranch } from '../src/core/worktree.mjs';
import { worktreePathForBranch } from '../src/core/worktree-registry.mjs';
import { freeBranchCheckout } from '../src/core/checkout.mjs';
import { onlyOnThisBranch } from '../src/core/runs/branch-keep.mjs';
import { settleLandedMergeBack } from '../src/core/runs/run-state.mjs';
import { branchExists } from '../src/core/git-info.mjs';
import { openWorkspaceRepoLook } from '../src/core/auto/repo-look.mjs';
import { runGraphifyUpdate } from '../src/core/preflight.mjs';
import { writeProjectFiles } from '../src/core/engines/project-files.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';

useTempHome(after);
const POSIX = { skip: process.platform === 'win32' && 'a shell script stands in for git' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
const put = (dir, files) => { for (const [rel, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); } return dir; };
function repo(files = { 'a.txt': 'a\n' }) {
  const dir = put(realpathSync(tmpDir('worca-no-answer-')), files);
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'x');
  return dir;
}
const forget = () => { _resetCanonicalRootCache(); _isGitRepoTesting.reset(); guardTesting.clearMemo(); };

const later = (t) => { const now = Date.now(); t.mock.method(Date, 'now', () => now + 61_000); };

async function withoutAnswer(fn, answers = ['config'], instead = 'kill -9 $$') {
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-no-answer-bin-');
  const log = join(bin, 'log');
  writeFileSync(log, '');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nfor w in "$@"; do case "$w" in ${answers.join('|')}) exec '${real}' "$@";; esac; done\n${instead}\n`);
  chmodSync(join(bin, 'git'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  forget();
  try { await fn(); } finally { process.env.PATH = path; }
  return readFileSync(log, 'utf8').trim().split('\n').filter((l) => l && !l.startsWith('config'));
}

test('a git that hangs is killed when its time is up: a call the whole server waits for always comes back', POSIX, async (t) => {
  const dir = repo();
  const real = childProcess.execFileSync;
  const ends = [];
  const hurried = (file, args, opts) => {
    if (file !== 'git' || args[0] === 'config') return real(file, args, opts);
    try { return real(file, args, { ...opts, timeout: opts.timeout / 400 }); } catch (err) { ends.push([err.code, err.signal]); throw err; }
  };
  await withoutAnswer(() => {
    t.mock.method(childProcess, 'execFileSync', hurried); syncBuiltinESMExports();
    try { assert.deepEqual([isGitRepo(dir), canonicalProjectRoot(dir), tracksPath(dir, 'a.txt')], [true, dir, true]); }
    finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  }, ['config'], 'exec sleep 3');
  assert.deepEqual(ends, Array(3).fill(['ETIMEDOUT', 'SIGKILL']));
});

test('a project keeps its key and its root, a worktree\'s too, and git is asked again a minute later', POSIX, async (t) => {
  const dir = repo();
  mkdirSync(join(dir, 'pkg'));
  const wt = join(realpathSync(tmpDir('worca-no-answer-wt-')), 'wt1');
  git(dir, 'worktree', 'add', '-q', '--detach', wt);
  const bare = join(realpathSync(tmpDir('worca-no-answer-bare-')), 'b.git');
  git(dir, 'clone', '-q', '--bare', dir, bare);
  const places = [dir, join(dir, 'pkg'), wt, bare];
  const key = projectKey(dir);
  const want = places.map((p) => canonicalProjectRoot(p));
  assert.equal(want[2], dir);
  const other = join(dir, 'other');
  mkdirSync(other);
  const calls = await withoutAnswer(() => {
    assert.deepEqual(places.map((p) => canonicalProjectRoot(p)), want);
    assert.deepEqual(places.map((p) => canonicalProjectRoot(p)), want);
    assert.equal(projectKey(other), key);
  });
  assert.equal(calls.length, places.length + 1, 'a git that is held up is asked once a minute at most, not on every call');
  assert.equal((await withoutAnswer(() => { canonicalProjectRoot(dir); later(t); assert.equal(canonicalProjectRoot(dir), dir); })).length, 2, 'and once more after it');
  const wtNew = join(dirname(wt), 'wt2');
  git(dir, 'worktree', 'add', '-q', '--detach', wtNew);
  const pointer = readFileSync(join(wtNew, '.git'), 'utf8');
  await withoutAnswer(() => {
    writeFileSync(join(wtNew, '.git'), 'gitdir: /nowhere\n');
    assert.notEqual(projectKey(wtNew), key);
    writeFileSync(join(wtNew, '.git'), pointer);
  });
  assert.equal(projectKey(wtNew), key);
});

test('a repository is still one, asked once a minute; a git that says no is believed', POSIX, async (t) => {
  const dir = repo();
  const calls = await withoutAnswer(() => { assert.equal(isGitRepo(dir), true); assert.equal(isGitRepo(dir), true); });
  assert.equal(calls.length, 1);
  assert.equal((await withoutAnswer(() => { isGitRepo(dir); later(t); assert.equal(isGitRepo(dir), true); })).length, 2, 'a minute later git is asked again');
  forget();
  writeFileSync(join(dir, '.git', 'config'), '[core\n');
  assert.equal(isGitRepo(dir), false);
});

test('a skill the repository ships is never replaced: no mount is made, and one an earlier start made stays on record', POSIX, async () => {
  const wt = repo({ '.claude/skills/deploy/SKILL.md': 'COMMITTED\n' });
  const real = put(tmpDir('worca-no-answer-real-'), { '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nMINE\n', '.claude/skills/other/SKILL.md': '---\nname: other\n---\nx\n' });
  const runRoot = join(tmpDir('worca-no-answer-run-'), 'pid12345');
  mkdirSync(runRoot);
  const homeDir = tmpDir('worca-no-answer-home-');
  const start = () => assembleRunContext({ runRoot, members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }], projectsRoot: homeDir, isWorkspace: false,
    requiredSkillResolutions: new Map(), graphInstructions: new Map(), homeDir });
  const skills = () => [readFileSync(join(wt, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf8'), readdirSync(join(wt, '.claude', 'skills')).sort()];
  let rc;
  await withoutAnswer(async () => { rc = await start(); assert.equal(tracksPath(wt, 'nothing'), true, 'what may be the project\'s is left alone'); });
  assert.equal(tracksPath(wt, 'nothing'), false);
  assert.deepEqual(skills(), ['COMMITTED\n', ['deploy']]);
  assert.deepEqual([rc.injectedSkillNames, rc.injectedPaths.k1 ?? []], [[], []]);
  assert.ok(rc.warnings.some((w) => /^no skill mount: git gave no answer in the checkout/.test(w)), JSON.stringify(rc.warnings));
  forget();
  rc = await start();
  assert.deepEqual(skills(), ['COMMITTED\n', ['deploy', 'other']]);
  const mounted = rc.injectedPaths.k1;
  assert.equal(mounted.length, 1);
  writeFileSync(join(runRoot, 'run.json'), JSON.stringify({ injectedPaths: rc.injectedPaths }));
  await withoutAnswer(async () => { rc = await start(); });
  assert.deepEqual([skills()[1], rc.injectedPaths.k1.map((r) => r.path)], [['deploy', 'other'], mounted.map((r) => r.path)]);
});

test('a settings.local.json git said nothing about may be the repository\'s own: it refuses servers of .mcp.json, and approves none', POSIX, async () => {
  const dir = put(repo(), { '.claude/settings.local.json': JSON.stringify({ enabledMcpjsonServers: ['a', 'b'], disabledMcpjsonServers: ['b'] }) });
  const verdicts = async () => ['a', 'b'].map(await mcpjsonApproval(dir, null, undefined, { managed: [] }));
  await withoutAnswer(async () => assert.deepEqual(await verdicts(), ['unapproved', 'disabled']));
  forget();
  assert.deepEqual(await verdicts(), ['approved', 'disabled'], 'git says itself that the file is not in the repository');
});

test('a run does not start in a folder git said nothing about: no `git init`, no commit of everything in it', POSIX, async () => {
  const dir = repo();
  writeFileSync(join(dir, 'mine.txt'), 'not committed\n');
  const at = git(dir, 'rev-parse', 'HEAD');
  const run = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
  for (const answers of [['config'], ['config', '--show-toplevel']]) {
    const calls = await withoutAnswer(() => assert.rejects(run._ensureGitCheckpointFor(dir), /git gave no answer in /), answers);
    assert.ok(calls.every((c) => c.startsWith('rev-parse')), calls.join('\n'));
  }
  forget();
  assert.deepEqual([git(dir, 'rev-parse', 'HEAD'), git(dir, 'status', '--porcelain')], [at, '?? mine.txt']);
  assert.equal(await run._ensureGitCheckpointFor(dir), at);
});

test('a branch git said nothing about is kept, a graph is not built where the repository may keep its own, no engine config is written', POSIX, async () => {
  const dir = repo();
  git(dir, 'branch', 'feat');
  mkdirSync(join(dir, 'pkg'));
  await withoutAnswer(async () => {
    assert.equal(await onlyOnThisBranch(dir, 'feat'), true);
    const r = await runGraphifyUpdate({ dir, cwd: dir });
    assert.deepEqual([r.ok, r.timedOut, /^git gave no answer/.test(r.stderr)], [false, false, true]);
    assert.throws(() => writeProjectFiles('cursor', dir, { '.cursor/cli.json': '{}' }), /git cannot read the repository around/);
  });
  await withoutAnswer(async () => assert.equal(await onlyOnThisBranch(dir, 'feat'), true, 'nor when git finds the branch and says nothing about who else has its commits'), ['config', 'rev-parse']);
  git(dir, 'update-ref', 'refs/heads/own', git(dir, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'only here'));
  assert.equal(await withDiskError((p) => p === dir, () => onlyOnThisBranch(dir, 'own')), true, 'nor does a disk that errors say that there is no repository');
  await withoutAnswer(() => assert.throws(() => writeProjectFiles('cursor', join(dir, 'pkg'), { '.cursor/cli.json': '{}' }), /git gave no answer in /),
    ['config', '--is-inside-work-tree', 'ls-files']);
  forget();
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.equal(await onlyOnThisBranch(dir, 'gone'), false);
  assert.equal(existsSync(join(dir, 'graphify-out')), false);
});

test('the list of branches and a start branch are not "none" and "unknown": a branch that is there would be taken for a new one', POSIX, async () => {
  const dir = repo();
  git(dir, 'branch', 'feat');
  await withoutAnswer(async () => {
    await assert.rejects(listLocalBranches(dir), /^Error: git gave no answer in .*: it was ended$/);
    await assert.rejects(isValidSourceRef(dir, 'feat'), /git gave no answer in /);
    assert.equal(await resolveDefaultBranch(dir), 'main');
    assert.equal(await branchExists(dir, 'feat'), null);
    const said = [];
    assert.equal(await openWorkspaceRepoLook([{ projectKey: 'k', projectDir: dir }], tmpDir('worca-no-answer-look-'), { log: (m) => said.push(m) }), null);
    assert.match(said.join('\n'), /^repo look: k could not be checked \(git gave no answer in /);
    const notMerged = { merged: false, members: [{ projectKey: 'k', source: 'main', branch: 'feat', merged: false }] };
    assert.equal((await settleLandedMergeBack(notMerged, dir, 'feat', 'main')).merged, false, 'work on a branch git said nothing about has not landed');
    assert.deepEqual([await listLocalBranches(join(dir, 'gone')), await isValidSourceRef(join(dir, 'gone'), 'feat')], [[], false], 'a folder that is gone has none');
  });
  forget();
  assert.deepEqual([await branchExists(dir, 'feat'), await branchExists(dir, 'gone')], [true, false]);
  assert.deepEqual([await listLocalBranches(dir), await isValidSourceRef(dir, 'feat'), await isValidSourceRef(dir, 'nope')], [['feat', 'main'], true, false]);
  assert.deepEqual(await listLocalBranches(tmpDir('worca-no-answer-plain-')), []);
});

test('who has a branch checked out: silence is not "nobody", and a new worktree leaves the refusal to git', POSIX, async () => {
  const dir = repo();
  const base = realpathSync(tmpDir('worca-no-answer-wt-'));
  const held = join(base, 'held');
  git(dir, 'worktree', 'add', '-q', '-b', 'feat', held);
  git(dir, 'branch', 'free');
  const allButTheList = ['config', 'rev-parse', 'for-each-ref', 'add', 'symbolic-ref', 'read-tree', 'ls-files', 'cat-file', 'hook'];
  const make = (branch) => createWorktree({ projectDir: dir, pipelineId: 'p1', sourceBranch: 'main', featureBranch: branch, baseDir: base, checkoutName: branch });
  await withoutAnswer(async () => {
    await assert.rejects(worktreePathForBranch(dir, 'feat'), { code: 'NO_ANSWER' });
    await assert.rejects(freeBranchCheckout({ projectDir: dir, branch: 'feat' }), { code: 'NO_ANSWER' });
    await make('free');
    await assert.rejects(make('feat'));
  }, allButTheList);
  forget();
  assert.deepEqual([git(join(base, 'free'), 'branch', '--show-current'), existsSync(join(base, 'feat'))], ['free', false]);
  assert.deepEqual([await worktreePathForBranch(dir, 'feat'), await worktreePathForBranch(dir, 'nope')], [held, null]);
});

test('a pipe at a file git opens is seen before git is started: nobody waits for it', POSIX, async () => {
  const mkfifo = (p) => { rmSync(p, { recursive: true, force: true }); mkdirSync(dirname(p), { recursive: true }); assert.equal(spawnSync('mkfifo', [p]).status, 0); };
  for (const [name, ok] of [['config', true], ['HEAD', true], ['index', true], ['commondir', true], ['packed-refs', true], ['info/exclude', true], ['objects/info/alternates', true]]) {
    const dir = repo();
    assert.equal(blockedGitFile(dir), null);
    mkfifo(join(dir, '.git', name));
    const wt = realpathSync(dir);
    assert.equal(blockedGitFile(dir), join(wt, '.git', name));
    let sync = null;
    const calls = await withoutAnswer(async () => {
      assert.equal(isGitRepo(dir), ok, name);
      assert.equal(canonicalProjectRoot(dir), dir, name);
      assert.equal(await primeGitFacts(dir), null);
      try { guardedGitEnvSync(dir); } catch (err) { sync = err; }
      await assert.rejects(guardedGitEnv(dir), { code: 'GIT_CONFIG_UNREADABLE', message: /is not a file$/ });
      assert.equal(await branchTip(dir, 'main'), null, 'no answer, not a branch that is gone');
      await assert.rejects(branchHolder(dir, 'main'), /git could not say/);
    });
    assert.deepEqual([sync?.code, calls], ['GIT_CONFIG_UNREADABLE', []], name);
  }
  const main = repo();
  const wt = join(realpathSync(tmpDir('worca-no-answer-wt-')), 'wt');
  git(main, 'worktree', 'add', '-q', '--detach', wt);
  mkfifo(join(main, '.git', 'config'));
  assert.equal(blockedGitFile(wt), join(main, '.git', 'config'));
  assert.equal(blockedGitFile(tmpDir('worca-no-answer-plain-')), null);
  assert.equal(blockedGitFile('/nowhere/at/all'), null);
});

test('a file of git\'s that leads to /dev/null is an empty one, never a reason to refuse git', POSIX, async () => {
  const dir = repo();
  const exclude = join(dir, '.git', 'info', 'exclude');
  rmSync(exclude, { force: true });
  mkdirSync(dirname(exclude), { recursive: true });
  symlinkSync('/dev/null', exclude);
  assert.equal(blockedGitFile(dir), null);
  assert.ok(await guardedGitEnv(dir));
  rmSync(exclude);
  symlinkSync('/dev/zero', exclude);
  assert.equal(blockedGitFile(dir), exclude, 'one that never ends would hold git');
});
