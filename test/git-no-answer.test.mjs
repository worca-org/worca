import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withDiskError } from './helpers/fs-gate.mjs';
import { canonicalProjectRoot, _resetCanonicalRootCache } from '../src/core/store.mjs';
import { isGitRepo, _isGitRepoTesting } from '../src/core/workspaces.mjs';
import { _testing as guardTesting } from '../src/core/git-guard.mjs';
import { tracksPath } from '../src/core/run-context.mjs';
import { onlyOnThisBranch } from '../src/core/runs/branch-keep.mjs';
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

test('a run does not start in a folder git said nothing about: no `git init`, no commit of everything in it', POSIX, async () => {
  const dir = repo();
  writeFileSync(join(dir, 'mine.txt'), 'not committed\n');
  const at = git(dir, 'rev-parse', 'HEAD');
  const run = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
  for (const answers of [['config'], ['config', '--show-toplevel']]) {
    const calls = await withoutAnswer(() => assert.rejects(run._ensureGitCheckpointFor(dir), { code: 'NO_ANSWER' }), answers);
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
    assert.equal(r.ok, false);
    assert.throws(() => writeProjectFiles('cursor', dir, { '.cursor/cli.json': '{}' }));
  });
  await withoutAnswer(async () => assert.equal(await onlyOnThisBranch(dir, 'feat'), true, 'nor when git finds the branch and says nothing about who else has its commits'), ['config', 'rev-parse']);
  git(dir, 'update-ref', 'refs/heads/own', git(dir, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'only here'));
  assert.equal(await withDiskError((p) => p === dir, () => onlyOnThisBranch(dir, 'own')), true, 'nor does a disk that errors say that there is no repository');
  await withoutAnswer(() => assert.throws(() => writeProjectFiles('cursor', join(dir, 'pkg'), { '.cursor/cli.json': '{}' })),
    ['config', '--is-inside-work-tree', 'ls-files']);
  forget();
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.equal(await onlyOnThisBranch(dir, 'gone'), false);
  assert.equal(existsSync(join(dir, 'graphify-out')), false);
});

