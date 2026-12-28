import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateWorld } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { gitState } from '../src/core/git-available.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { commitStagedWork, createDetachedWorktree, createWorktree, snapshotWorktreePatch } from '../src/core/worktree.mjs';
import { openBranchWorktree } from '../src/core/terminal/worktrees.mjs';
import { createPr, diffNumstat, diffPatch, pushBranch, uncommittedPatch } from '../src/core/git-info.mjs';
import { fastForward, fetchRemote, syncStatus } from '../src/core/git-sync.mjs';
import { writeCursorProjectFiles } from '../src/core/engines/cursor.mjs';
import { applyPatch, overlayFiles } from '../src/core/exec-env/git-transfer.mjs';
import { assembleRunContext } from '../src/core/run-context.mjs';

useTempHome(after);

const PROGRAMS = ['diff-command', 'diff-external', 'filter-clean', 'filter-included', 'filter-smudge', 'fsmonitor', 'hook', 'textconv'];

const planted = realpathSync(tmpDir('planted-'));
const program = join(planted, 'program');
const ran = join(planted, 'ran');
function plant(repo) {
  writeFileSync(program, `#!/bin/sh\ncase "$0" in */hooks/*) touch '${ran}/hook';; *) touch '${ran}/'"$1";; esac\ncase "$1" in filter-*) cat;; textconv) cat "$2";; esac\n`, { mode: 0o755 });
  writeFileSync(join(planted, 'included'), `[filter "included"]\n\tsmudge = ${program} filter-included\n\tclean = cat\n`);
  rmSync(join(repo, '.git', 'hooks'), { recursive: true, force: true }); mkdirSync(join(repo, '.git', 'hooks'));
  for (const h of ['pre-commit', 'commit-msg', 'post-commit', 'pre-push', 'reference-transaction', 'post-checkout', 'post-merge']) symlinkSync(program, join(repo, '.git', 'hooks', h));
  appendFileSync(join(repo, '.git', 'config'), `[core]\n\tfsmonitor = ${program} fsmonitor\n[filter "planted"]\n\tclean = ${program} filter-clean\n\tsmudge = ${program} filter-smudge\n`
    + `[diff "planted"]\n\ttextconv = ${program} textconv\n\tcommand = ${program} diff-command\n[diff]\n\texternal = ${program} diff-external\n`
    + ['gitdir:**/.git/worktrees/**', 'onbranch:feature'].map((when) => `[includeIf "${when}"]\n\tpath = ${join(planted, 'included')}\n`).join(''));
  writeFileSync(join(repo, '.git', 'info', 'attributes'), '* filter=planted diff=planted\n*.inc filter=included !diff\n');
}
function plantedRepo() {
  const world = realpathSync(templateWorld('planted', (dir) => {
    const repo = join(dir, 'repo');
    const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
    const commit = (files, msg) => { for (const f of files) writeFileSync(join(repo, f), 'seed\n'); git('-C', repo, 'add', '-A'); git('-C', repo, 'commit', '-qm', msg); };
    git('init', '-q', '--bare', '-b', 'main', 'origin.git'); git('clone', '-q', join(dir, 'origin.git'), 'repo');
    git('-C', repo, 'config', 'user.name', 't'); git('-C', repo, 'config', 'user.email', 't@t');
    commit(['seed.txt', 'seed.inc'], 'seed'); git('-C', repo, 'branch', 'feature'); commit(['next.txt'], 'next');
    git('-C', repo, 'push', '-q', 'origin', 'main'); git('-C', repo, 'reset', '-q', '--hard', 'HEAD~1');
    plant(repo);
  }));
  rmSync(ran, { recursive: true, force: true }); mkdirSync(ran);
  return { world, repo: join(world, 'repo') };
}

const edit = (repo) => { for (const f of ['seed.txt', 'seed.inc']) writeFileSync(join(repo, f), 'seed\nchanged\n'); writeFileSync(join(repo, 'work.txt'), 'work\n'); };
const edited = (act) => (repo, world) => { edit(repo); return act(repo, world); };
const holdsSeed = (dir) => existsSync(join(dir, 'seed.inc'));

const COMMITS = {
  'the commit at the end of a run': edited(async (repo) => (await createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } })
    ._commitWork({ worktreeDir: repo, branch: 'main' })).committed),
  'Apply to branch': edited(async (repo) => (await commitStagedWork(repo, { message: 'work' })).ok),
};
const OTHERS = {
  'a push': async (repo) => (await pushBranch(repo, 'feature')).ok,
  'a fetch with a fast-forward': async (repo) => (await fetchRemote(repo)).ok && (await fastForward(repo, { base: 'main' })).commits === 1,
  'a status': edited(async (repo) => (await syncStatus(repo, { base: 'main' })).dirty),
  'a diff': edited(async (repo) => { await diffNumstat(repo, 'HEAD'); return (await diffPatch(repo, 'HEAD')).includes('+changed'); }),
  'the patch of a retained run': edited(async (repo, world) => (await snapshotWorktreePatch(repo, join(world, 'patch'))).ok),
  'the patch of a checkout': edited(async (repo, world) => (await uncommittedPatch(repo, { base: 'refs/heads/main', outFile: join(world, 'patch') })).ok),
  'a worktree on a new branch': async (repo, world) => holdsSeed((await createWorktree({ projectDir: repo, pipelineId: 'p1', sourceBranch: 'feature', featureBranch: 'new', baseDir: join(world, 'wt') })).worktreeDir),
  'a worktree on a branch that is there': async (repo, world) => holdsSeed((await createWorktree({ projectDir: repo, pipelineId: 'p1', sourceBranch: 'main', featureBranch: 'feature', baseDir: join(world, 'wt') })).worktreeDir),
  'a worktree on a commit': async (repo, world) => { await createDetachedWorktree({ projectDir: repo, worktreeDir: join(world, 'wt'), ref: 'feature' }); return holdsSeed(join(world, 'wt')); },
  'the checkout of a terminal': async (repo) => holdsSeed((await openBranchWorktree({ projectKey: 'planted', projectDir: repo, branch: 'feature' })).dir),
  'the git that gh starts': edited((repo) => {
    const bin = tmpDir('planted-gh-');
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\ngit status >&2; git diff >&2; echo https://github.com/o/r/pull/1\n', { mode: 0o755 });
    return withEnv({ PATH: `${bin}${delimiter}${process.env.PATH}` }, async () => (await createPr({ projectDir: repo, base: 'main', head: 'feature', title: 'T' })).ok);
  }),
  'the look for skills': async (repo, world) => {
    mkdirSync(join(world, 'run'));
    await assembleRunContext({ runRoot: join(world, 'run'), homeDir: world, members: [{ projectKey: 'k', projectName: 'P', projectDir: repo, worktreeDir: repo }] });
    return true;
  },
  "the files of Cursor in a run's checkout": (repo) => { writeCursorProjectFiles(repo, { '.cursor/cli.json': '{}\n' }); return existsSync(join(repo, '.cursor', 'cli.json')); },
  'the way into a sandbox and back': edited(async (repo, world) => {
    writeFileSync(join(world, 'patch'), 'diff --git a/back.txt b/back.txt\nnew file mode 100644\n--- /dev/null\n+++ b/back.txt\n@@ -0,0 +1 @@\n+back\n');
    await overlayFiles({ worktreeDir: repo });
    await applyPatch({ worktreeDir: repo, patchFile: join(world, 'patch'), paths: ['back.txt'] });
    return readFileSync(join(repo, 'back.txt'), 'utf8') === 'back\n';
  }),
};

test('a planted repository runs none of its programs, whatever Worca does with git', { skip: process.platform === 'win32' && 'the planted programs are shell scripts' }, async () => {
  await gitState({ fresh: true });
  const ISOLATED = { WORCA_AGENT_USER: 'worca-agent', WORCA_AGENT_HOME: '/home/worca-agent' };
  const row = (name, act, { env = {}, ownHooks = false } = {}) => ({ name, run: async () => {
    const { repo, world } = plantedRepo();
    assert.equal(await withEnv(env, () => act(repo, world)), true);
    assert.deepEqual(readdirSync(ran), ownHooks ? ['hook'] : []);
  } });
  await checkRows([
    { name: 'plain git runs them all', run: () => {
      const { repo } = plantedRepo();
      edit(repo);
      for (const args of [['diff'], ['diff', '--no-ext-diff'], ['commit', '-qam', 'x'], ['worktree', 'add', '-q', '../plain', 'feature']]) spawnSync('git', args, { cwd: repo });
      assert.deepEqual(readdirSync(ran).sort(), PROGRAMS);
    } },
    ...Object.entries(COMMITS).flatMap(([name, act]) => [row(name, act, { ownHooks: true }), row(`${name}, agents isolated`, act, { env: ISOLATED })]),
    ...Object.entries(OTHERS).map(([name, act]) => row(name, act)),
  ]);
});
