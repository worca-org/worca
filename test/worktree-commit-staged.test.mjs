import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, realpath, rename, symlink, writeFile, mkdir, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createWorktree, commitStagedWork, snapshotWorktreePatch, withUncommittedWork } from '../src/core/worktree.mjs';
import { writeProjectFiles } from '../src/core/engines/project-files.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { gitCalls } from './helpers/git-calls.mjs';
import { withEnv } from './helpers/with-env.mjs';

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const POSIX = { skip: process.platform === 'win32' ? 'hook scripts are POSIX shell' : false };
let n = 0;
async function worktree() {
  const repo = templateRepo('cswork', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  created.push(repo);
  const wt = await createWorktree({ projectDir: repo, pipelineId: `cs${++n}`, sourceBranch: 'main', featureBranch: `worca-cc/cs${n}` });
  return { repo, wt };
}
const MOUNT = '.claude/rules/worca';

test('commits the staged work and anything new, without the memory mount', async () => {
  const { wt } = await worktree();
  await writeFile(join(wt.worktreeDir, 'work.txt'), 'agent work\n');
  git(wt.worktreeDir, ['add', '-A']);
  await writeFile(join(wt.worktreeDir, 'later.txt'), 'edited after the failure\n');
  await mkdir(join(wt.worktreeDir, MOUNT), { recursive: true });
  await writeFile(join(wt.worktreeDir, MOUNT, 'rule.md'), 'memory\n');
  git(wt.worktreeDir, ['add', '-f', MOUNT]);
  const r = await commitStagedWork(wt.worktreeDir, { message: 'worca: t\n\nPipeline x', exclude: [MOUNT] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.committed, true);
  assert.equal(r.hooksBypassed, false);
  assert.equal(r.sha, git(wt.worktreeDir, ['rev-parse', `refs/heads/${wt.branch}`]).stdout.trim());
  const files = git(wt.worktreeDir, ['show', '--name-only', '--format=', 'HEAD']).stdout.trim().split('\n').sort();
  assert.deepEqual(files, ['later.txt', 'work.txt']);
  assert.equal(git(wt.worktreeDir, ['log', '-1', '--format=%s']).stdout.trim(), 'worca: t');
});

test('nothing to commit is success with committed:false', async () => {
  const { wt } = await worktree();
  assert.deepEqual(await commitStagedWork(wt.worktreeDir, { message: 'm', exclude: [MOUNT] }),
    { ok: true, committed: false, sha: null, hooksBypassed: false });
});

test('a folder that git may not open: the result says that nobody looked into it, also where git status finds other new files first', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  await checkRows([['the only change', 0], ['in a new folder with other files', 12]].map(([name, others]) => ({ name, run: async () => {
    const { wt } = await worktree();
    const shut = join(wt.worktreeDir, 'data', 'm');
    await mkdir(shut, { recursive: true });
    await writeFile(join(shut, 'only-copy.txt'), 'x\n');
    for (let i = 0; i < others; i++) await writeFile(join(wt.worktreeDir, 'data', `${'abcdefnopqrs'[i]}.txt`), 'x\n');
    await chmod(shut, 0o000);
    try {
      const r = await commitStagedWork(wt.worktreeDir, { message: 'm' });
      assert.deepEqual([r.ok, r.committed, r.unseen], [true, others > 0, true], JSON.stringify(r));
    } finally { await chmod(shut, 0o755); }
  } })));
});

test('Worca\'s engine config file where git takes no path from here, behind a link or in a submodule, does not stop the commit', async () => {
  await checkRows([
    ['a link', async (dir) => { await mkdir(join(dir, 'config')); await rename(join(dir, '.cursor'), join(dir, 'config', 'cursor')); await symlink(join('config', 'cursor'), join(dir, '.cursor'), 'junction'); }],
    ['a submodule', async (dir) => {
      const cursor = join(dir, '.cursor');
      for (const args of [['init', '-q'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'sub']]) assert.equal(git(cursor, args).status, 0);
      assert.equal(git(dir, ['-c', 'advice.addEmbeddedRepo=false', 'add', '-f', '.cursor']).status, 0);
    }],
  ].map(([name, put]) => ({ name, run: async () => {
    const { wt } = await worktree();
    writeProjectFiles('cursor', wt.worktreeDir, { '.cursor/cli.json': '{}\n' });
    await put(wt.worktreeDir);
    await writeFile(join(wt.worktreeDir, 'work.txt'), 'x\n');
    const r = await commitStagedWork(wt.worktreeDir, { message: 'm' });
    assert.deepEqual([r.ok, r.committed], [true, true], JSON.stringify(r));
    assert.match(git(wt.worktreeDir, ['show', '--name-only', '--format=', 'HEAD']).stdout, /^work\.txt$/m);
  } })));
});

test('an agent\'s engine config file that only Worca\'s exclude line hides counts as uncommitted work, and the patch of a Discard has it', async () => {
  const { wt } = await worktree();
  const dir = wt.worktreeDir;
  writeProjectFiles('cursor', dir, { '.cursor/cli.json': '{}\n', '.cursor/mcp.json': '{}\n' });
  assert.deepEqual(await withUncommittedWork([dir]), [], 'Worca\'s own are no work');
  await writeFile(join(dir, '.cursor', 'mcp.json'), 'the agent\'s\n');
  assert.deepEqual(await withUncommittedWork([dir]), [dir]);
  const out = join(await realpath(created.at(-1)), 'saved.patch');
  const { ok, file } = await snapshotWorktreePatch(dir, out);
  assert.deepEqual([ok, file], [true, out]);
  assert.deepEqual((await readFile(out, 'utf8')).match(/^\+\+\+ .+$/gm), ['+++ b/.cursor/mcp.json']);
});

test('a checkout may hold work while git gives no answer whether it hides an agent\'s file in it', async () => {
  const { wt } = await worktree();
  const dir = wt.worktreeDir;
  await mkdir(join(dir, '.cursor'));
  await writeFile(join(dir, '.cursor', 'mcp.json'), 'the agent\'s\n');
  await writeFile(join(created.at(-1), '.git', 'info', 'exclude'), '.cursor/\n');
  const untold = new Set();
  let found = null;
  await gitCalls(async () => { found = await withUncommittedWork([dir], { untold }); }, { before: (args) => { if (args.includes('check-ignore')) throw new Error('git cannot start'); } });
  assert.deepEqual([found, [...untold]], [[dir], [dir]]);
});

test('the patch of a checkout with a folder that git may only list: it names the folder, and no file in there reads as deleted', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const { wt: { worktreeDir: dir } } = await worktree();
  const shut = join(dir, 'src');
  await mkdir(shut);
  await writeFile(join(shut, 'a.txt'), 'as committed\n');
  for (const args of [['add', '-A'], ['commit', '-qm', 'src']]) git(dir, args);
  await writeFile(join(dir, 'edit.txt'), 'an edit\n');
  await chmod(shut, 0o644);
  try {
    const out = join(await realpath(created.at(-1)), 'saved.patch');
    const { ok, leftOut } = await snapshotWorktreePatch(dir, out);
    assert.deepEqual([ok, leftOut], [true, `src/a.txt: Permission denied. Make it and its folder accessible or delete it in ${dir}, then try again.`]);
    assert.deepEqual((await readFile(out, 'utf8')).match(/^diff --git .+$/gm), ['diff --git a/edit.txt b/edit.txt']);
  } finally { await chmod(shut, 0o755); }
});

test('an engine config file that the project tracks in other letter case is no uncommitted work, unless it is another file or was changed', async () => {
  const repo = templateRepo('cscase', { branch: 'main', user: true, files: { '.Cursor/mcp.json': '{}\n' } });
  created.push(repo);
  await writeFile(join(repo, '.git', 'info', 'exclude'), '/.cursor/mcp.json\n');
  const { worktreeDir: dir } = await createWorktree({ projectDir: repo, pipelineId: 'cscase', sourceBranch: 'main', featureBranch: 'worca-cc/case' });
  assert.deepEqual(await withUncommittedWork([dir]), []);
  await mkdir(join(dir, '.cursor'), { recursive: true });
  await writeFile(join(dir, '.cursor', 'mcp.json'), 'the agent\'s\n');
  assert.deepEqual(await withUncommittedWork([dir]), [dir]);
});

test('a failing hook fails the commit with its message, and only bypassHooks retries without hooks', POSIX, async () => {
  const { repo, wt } = await worktree();
  const hook = join(repo, '.git', 'hooks', 'pre-commit');
  await writeFile(hook, '#!/bin/sh\necho "lint failed: 3 errors" >&2\nexit 1\n');
  await chmod(hook, 0o755);
  await writeFile(join(wt.worktreeDir, 'work.txt'), 'x\n');
  const failed = await commitStagedWork(wt.worktreeDir, { message: 'm' });
  assert.equal(failed.ok, false);
  assert.equal(failed.step, 'commit');
  assert.match(failed.message, /lint failed: 3 errors/);
  assert.match(git(wt.worktreeDir, ['diff', '--cached', '--name-only']).stdout, /work\.txt/, 'the work stays staged');
  const bypassed = await commitStagedWork(wt.worktreeDir, { message: 'm', bypassHooks: true });
  assert.equal(bypassed.ok, true, JSON.stringify(bypassed));
  assert.equal(bypassed.hooksBypassed, true);
});

test('hooksOff (a sandbox run\'s work) commits without running any hook, even one that would pass', POSIX, async () => {
  const { repo, wt } = await worktree();
  const marker = join(repo, 'hook-ran');
  const hook = join(repo, '.git', 'hooks', 'pre-commit');
  await writeFile(hook, `#!/bin/sh\ntouch "${marker}"\n`);
  await chmod(hook, 0o755);
  await writeFile(join(wt.worktreeDir, 'work.txt'), 'from the sandbox\n');
  const r = await commitStagedWork(wt.worktreeDir, { message: 'm', hooksOff: true });
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.committed, true);
  git(repo, ['config', '--unset', 'user.email']);
  const noOne = join(repo, '.git', 'no-one');
  await writeFile(noOne, '[user]\n\tuseConfigOnly = true\n');
  await writeFile(join(wt.worktreeDir, 'more.txt'), 'from the sandbox\n');
  await withEnv({ GIT_CONFIG_GLOBAL: noOne, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_EMAIL: undefined, EMAIL: undefined }, async () => {
    assert.equal((await commitStagedWork(wt.worktreeDir, { message: 'm', hooksOff: true })).committed, true);
  });
  assert.equal(git(wt.worktreeDir, ['log', '-1', '--format=%ae']).stdout, 'orchestrator@local\n', 'precondition: the second commit command made it');
  assert.equal(spawnSync('test', ['-e', marker]).status, 1, 'the pre-commit hook did not run');
});

test('a worktree that is not on the asked branch is refused before anything is committed', async () => {
  const { wt } = await worktree();
  await writeFile(join(wt.worktreeDir, 'work.txt'), 'x\n');
  git(wt.worktreeDir, ['add', '-A']);
  git(wt.worktreeDir, ['checkout', '-q', '--detach']);
  const detached = await commitStagedWork(wt.worktreeDir, { message: 'm', branch: wt.branch });
  assert.equal(detached.ok, false);
  assert.equal(detached.step, 'branch');
  assert.match(detached.message, /detached HEAD/);
  git(wt.worktreeDir, ['switch', '-q', '-c', 'side']);
  const side = await commitStagedWork(wt.worktreeDir, { message: 'm', branch: wt.branch });
  assert.equal(side.step, 'branch');
  assert.match(side.message, /on side, not /);
  assert.match(git(wt.worktreeDir, ['diff', '--cached', '--name-only']).stdout, /work\.txt/, 'nothing committed: the work stays staged');
  const back = git(wt.worktreeDir, ['switch', '-q', wt.branch]);
  assert.equal(back.status, 0, back.stderr);
  const r = await commitStagedWork(wt.worktreeDir, { message: 'm', branch: wt.branch });
  assert.equal(r.committed, true, JSON.stringify(r));
});

test('a worktree that is gone fails at status', async () => {
  const r = await commitStagedWork(join(created[0] || '/nonexistent', 'no-such-dir'), { message: 'm' });
  assert.equal(r.ok, false);
  assert.equal(r.step, 'status');
});

test('unresolved conflicts are refused before anything is staged or committed', async () => {
  const { wt } = await worktree();
  const g = (args) => git(wt.worktreeDir, args);
  g(['switch', '-q', '-c', 'other']);
  await writeFile(join(wt.worktreeDir, 'README.md'), 'other\n');
  g(['-c', 'commit.gpgsign=false', 'commit', '-qam', 'other']);
  g(['switch', '-q', wt.branch]);
  await writeFile(join(wt.worktreeDir, 'README.md'), 'mine\n');
  g(['-c', 'commit.gpgsign=false', 'commit', '-qam', 'mine']);
  g(['merge', '--no-edit', 'other']);
  const unresolved = () => g(['diff', '--name-only', '--diff-filter=U']).stdout.trim();
  assert.equal(unresolved(), 'README.md');
  const r = await commitStagedWork(wt.worktreeDir, { message: 'm', branch: wt.branch });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.step, 'add');
  assert.match(r.message, /unresolved conflicts \(README\.md\)/);
  assert.equal(unresolved(), 'README.md', 'the conflict is still unresolved');
  assert.equal(g(['log', '-1', '--format=%s']).stdout.trim(), 'mine', 'nothing committed');
});

test('a project that ignores .claude/ commits: the mount exclude under the ignored directory is dropped', async () => {
  const { wt } = await worktree();
  await writeFile(join(wt.worktreeDir, '.gitignore'), '.claude/\n');
  await mkdir(join(wt.worktreeDir, MOUNT), { recursive: true });
  await writeFile(join(wt.worktreeDir, MOUNT, 'rule.md'), 'memory\n');
  await writeFile(join(wt.worktreeDir, 'work.txt'), 'agent work\n');
  const r = await commitStagedWork(wt.worktreeDir, { message: 'm', exclude: [MOUNT] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const files = git(wt.worktreeDir, ['show', '--name-only', '--format=', 'HEAD']).stdout.trim().split('\n').sort();
  assert.deepEqual(files, ['.gitignore', 'work.txt']);
});

test('a message function gets the staged changes, and its text is the commit message', async () => {
  const { wt } = await worktree();
  await writeFile(join(wt.worktreeDir, 'work.txt'), 'one\ntwo\n');
  let seen = null;
  const r = await commitStagedWork(wt.worktreeDir, {
    message: async (changes) => { seen = changes; return 'worca: fn\n\nWorca-Run: abc'; },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.committed, true);
  assert.deepEqual(seen, { files: [{ status: 'A', path: 'work.txt', added: 2, removed: 0 }], insertions: 2, deletions: 0 });
  assert.equal(git(wt.worktreeDir, ['log', '-1', '--format=%B']).stdout.trimEnd(), 'worca: fn\n\nWorca-Run: abc');
});

test('a message function is not called when nothing is staged', async () => {
  const { wt } = await worktree();
  let called = false;
  const r = await commitStagedWork(wt.worktreeDir, { message: () => { called = true; return 'x'; } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.committed, false);
  assert.equal(called, false);
});
