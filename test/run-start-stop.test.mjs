// test/run-start-stop.test.mjs
// A Stop while a run starts, at each git call it makes in the project's own folder. The git on the PATH holds one call
// until the run is stopped and ignores the SIGTERM that a Stop sends: it does what it was started for all the same, as a
// git that is faster than its signal does. A file of its own: the PATH is the whole process's.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { projectKey } from '../src/core/store.mjs';
import { _testing as guardTesting } from '../src/core/git-guard.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

useTempHome(after);
const POSIX = { skip: process.platform === 'win32' && 'a shell script stands in for git' };
const REAL = process.platform === 'win32' ? 'git' : execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const git = (cwd, ...args) => execFileSync(REAL, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const said = (cwd, ...args) => { try { return git(cwd, ...args); } catch { return null; } };

/** `fn({ stopAt })` with a git that holds the first call whose words contain `held`, before it does its work or (`done`) once
 *  it has. `stopAt(run)` stops the run while it is held and lets it go on. Resolves with the calls that began after the Stop. */
async function withHeldGit(held, fn, { done = false } = {}) {
  const bin = tmpDir('worca-start-stop-bin-');
  const [log, began, goOn, ended] = ['log', 'began', 'go-on', 'ended'].map((n) => join(bin, n));
  writeFileSync(log, '');
  const hold = `: > '${began}'; until [ -e '${goOn}' ]; do sleep 0.01; done`;
  writeFileSync(join(bin, 'git'), `#!/bin/sh
trap '' TERM
echo "$*" >> '${log}'
case "$*" in *'${held}'*) if [ ! -e '${began}' ]; then ${done ? `'${REAL}' "$@"; code=$?; ${hold}` : `${hold}; '${REAL}' "$@"; code=$?`}; : > '${ended}'; exit $code; fi;; esac
exec '${REAL}' "$@"
`);
  chmodSync(join(bin, 'git'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  guardTesting.clearMemo();
  let before = 0;
  const lines = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const stopAt = async (run) => {
    await waitFor(() => existsSync(began), { timeout: 20_000 });
    run.stop();
    before = lines().length;
    writeFileSync(goOn, '');
  };
  try {
    await fn({ stopAt });
    // Why: The stopped run leaves this git at work, and it may still write while the test looks.
    await waitFor(() => existsSync(ended), { timeout: 20_000 });   // the run does not wait for it
  } finally { writeFileSync(goOn, ''); process.env.PATH = path; guardTesting.clearMemo(); }
  return lines().slice(before);
}

const folder = () => { const dir = realpathSync(tmpDir('worca-start-stop-')); writeFileSync(join(dir, 'a.txt'), 'a\n'); writeFileSync(join(dir, 'b.txt'), 'b\n'); return dir; };
const repo = () => { const dir = folder(); git(dir, 'init', '-q', '-b', 'main'); return dir; };
const withCommit = () => { const dir = repo(); git(dir, 'add', 'a.txt'); git(dir, 'commit', '-qm', 'x'); return dir; };
/** What a start can change in the repository `dir`. */
const look = (dir) => (existsSync(join(dir, '.git')) ? {
  head: said(dir, 'rev-parse', '--verify', '-q', 'HEAD'), status: said(dir, 'status', '--porcelain'), staged: said(dir, 'ls-files', '-s'),
  identity: said(dir, 'config', '--local', '--get-regexp', '^user\\.'),
} : 'no repository');
const WRITES = /^(-c user\.\S+ -c user\.\S+ )?(init|add|commit|config user\.|branch|worktree add|read-tree|update-ref|merge)\b/;
const start = (dir, opts = {}) => createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, ...opts });

const FIRST = 'rev-parse --show-toplevel';
for (const [name, make, held] of [
  ['a folder without a repository', folder, [FIRST, 'init', 'config user.name', 'add -A']],
  ['a repository without a commit', repo, ['rev-parse HEAD', 'add -A', 'commit --allow-empty']],
  ['a repository with a commit', withCommit, [FIRST, 'rev-parse HEAD']],
]) {
  test(`${name}: no git starts once the run is stopped, whatever git was doing then, and the next start goes on from there`, POSIX, async () => {
    for (const [at, done] of held.flatMap((h) => [[h, false], [h, true]])) {
      const what = `stopped at git ${at}, ${done ? 'done' : 'not begun'}`;
      const dir = make();
      const was = look(dir);
      const run = start(dir);
      const calls = await withHeldGit(at, async ({ stopAt }) => {
        await Promise.all([assert.rejects(run._ensureGitCheckpointFor(dir), { name: 'AbortError' }, what), stopAt(run)]);
      }, { done });
      assert.deepEqual(calls, [], what);
      if (make === withCommit || at === FIRST) assert.deepEqual(look(dir), was, what);
      const ref = await start(dir)._ensureGitCheckpointFor(dir);
      assert.deepEqual([ref, make === withCommit ? '?? b.txt' : ''], [git(dir, 'rev-parse', 'HEAD'), git(dir, 'status', '--porcelain')], what);
      if (make !== folder) assert.equal(look(dir).identity, null, `${what}: no identity in a repository that Worca did not make`);
    }
  });
}

test('a repository that git could not open keeps the identity its owner gave it', POSIX, async () => {
  const dir = repo();
  git(dir, 'config', 'user.email', 'owner@example.com');
  rmSync(join(dir, '.git', 'HEAD'));
  assert.ok(await start(dir)._ensureGitCheckpointFor(dir));
  assert.equal(git(dir, 'config', '--local', 'user.email'), 'owner@example.com');
});

test('a whole start that is stopped: one project, and the members of a workspace that were not reached yet', POSIX, async () => {
  const dirs = [folder(), folder()];
  const run = start(dirs[0]);
  let r;
  await withHeldGit(FIRST, async ({ stopAt }) => { [r] = await Promise.all([run.run(), stopAt(run)]); });
  assert.deepEqual([r.status, look(dirs[0])], ['stopped', 'no repository']);
  const projects = dirs.map((d) => ({ projectKey: projectKey(d), projectDir: d, projectName: projectKey(d) }));
  const ws = createOrchestrator({ prompt: 'x', auto: true, claude: { mock: true }, workspace: { id: 'ws-stop', name: 'Stop', description: '', projects } });
  await withHeldGit(FIRST, async ({ stopAt }) => { [r] = await Promise.all([ws.run(), stopAt(ws)]); });
  assert.deepEqual([r.status, ...dirs.map(look)], ['stopped', 'no repository', 'no repository']);
});

test('a run that is stopped while its checkout is made writes nothing more; the branch git had made is in nobody\'s way', POSIX, async () => {
  const dir = withCommit();
  const was = look(dir);
  const opts = { branch: { source: 'main', feature: 'topic' } };
  const run = start(dir, opts);
  let r;
  const calls = await withHeldGit('worktree add', async ({ stopAt }) => { [r] = await Promise.all([run.run(), stopAt(run)]); }, { done: true });
  assert.deepEqual([r.status, look(dir), calls.filter((c) => WRITES.test(c))], ['stopped', was, []]);
  assert.equal(git(dir, 'branch', '--list', 'topic'), 'topic');
  assert.equal((await start(dir, opts).run()).status, 'done');
});

test('the base branch does not move once the run is stopped, and no branch is made for a source that only the remote has', POSIX, async () => {
  const origin = withCommit();
  const dir = join(realpathSync(tmpDir('worca-start-stop-clone-')), 'clone');
  git(origin, 'clone', '-q', origin, dir);
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'newer');
  git(origin, 'branch', 'late');
  const sync = { members: { [projectKey(dir)]: { enabled: true } } };
  const here = () => [git(dir, 'rev-parse', 'refs/heads/main'), git(dir, 'branch', '--list'), git(dir, 'status', '--porcelain')];
  const was = here();
  for (const [source, at] of [['late', 'fetch'], ['main', 'fetch'], ['main', 'rev-list']]) {   // `late` first: a fetch brings it
    const run = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, branch: { source }, sync });
    let r;
    const calls = await withHeldGit(at, async ({ stopAt }) => { [r] = await Promise.all([run.run(), stopAt(run)]); });
    assert.deepEqual([r.status, here()], ['stopped', was], `${source}, ${at}`);
    assert.deepEqual(calls.filter((c) => WRITES.test(c)), [], `${source}, ${at}`);
  }
  const goesOn = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' }, sync });
  goesOn.pipeline = { dir: tmpDir('worca-start-stop-run-') };
  assert.equal((await goesOn._syncMemberBase({ projectKey: projectKey(dir), projectDir: dir }, 'main')).record.result, 'fast-forwarded', 'a run that goes on moves it');
});
