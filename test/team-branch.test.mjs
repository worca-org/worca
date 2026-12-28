import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { git, makeOrigin, cloneAs, installFailingClientHooks, useGitSandbox } from './helpers/metrics-git.mjs';
import { makeRecord } from './fixtures/team-metrics/records.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { refreshTeamLayer, teamMemoryStatus } from '../src/core/memory-team.mjs';
import { runTeamGit, _testing as teamGit } from '../src/core/team-branch.mjs';
import { discoverProject, enableTeamMetrics, writeOutbox, flushSlug, projectMetricsStatus, worktreePath as metricsWorktree, METRICS_BRANCH, _testing as metricsTesting } from '../src/core/metrics/sync.mjs';
import { readScope, _testing as readTesting } from '../src/core/metrics/read.mjs';
import { discoverPolicy } from '../src/core/policy/sync.mjs';

const skip = process.platform === 'win32' ? 'sh hooks are not portable to win32' : false;
const root = realpathSync(tmpDir('worca-team-branch-'));
useGitSandbox(before, after);
useTempHome(after);
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { teamGit.reset(); metricsTesting.reset(); readTesting.reset(); });

async function project(name) {
  const bare = makeOrigin(root, name);
  const dir = cloneAs(root, 'm', bare, name);
  await addProject({ name, path: dir });
  return { bare, dir };
}
const answerGit = (answer) => teamGit.setGit(async (cwd, args, opts) => answer(args, cwd) ?? teamGit.defaultGit(cwd, args, opts));
const failed = (stderr) => ({ ok: false, code: 1, stdout: '', stderr });

test('team git runs none of the project\'s hooks and takes neither a person nor a repository from the environment', { skip }, async () => {
  const { bare, dir } = await project('own-env');
  installFailingClientHooks(dir);
  await withEnv({
    GIT_AUTHOR_NAME: 'Real Person', GIT_AUTHOR_EMAIL: 'real@person', GIT_COMMITTER_NAME: 'Real Person', GIT_COMMITTER_EMAIL: 'real@person',
    GIT_AUTHOR_DATE: '2001-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z',
    GIT_DIR: join(root, 'nowhere'), GIT_WORK_TREE: root, GIT_INDEX_FILE: join(root, 'nowhere.index'),
  }, async () => {
    assert.equal((await runTeamGit(dir, ['rev-parse', '--show-toplevel'])).stdout.trim(), dir);
    assert.equal((await runTeamGit(dir, ['config', '--get-all', 'core.hooksPath'])).stdout.trim().split('\n').at(-1), join(worcaHome(), 'metrics', 'no-hooks'));
    assert.equal((await runTeamGit(root, ['rev-parse', '--absolute-git-dir'], { env: { GIT_DIR: join(dir, '.git') } })).stdout.trim(), join(dir, '.git'),
      'a repository the caller names is kept');
  });
  await withEnv({
    GIT_AUTHOR_NAME: 'Real Person', GIT_AUTHOR_EMAIL: 'real@person', GIT_COMMITTER_NAME: 'Real Person', GIT_COMMITTER_EMAIL: 'real@person',
    GIT_AUTHOR_DATE: '2001-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z',
  }, () => enableTeamMetrics(dir, { mode: 'here', attribution: 'none' }));
  const commit = git(bare, 'log', '-1', '--format=%an|%ae|%cn|%ce|%ad', '--date=format:%Y', METRICS_BRANCH);
  assert.match(commit, /^Worca\|worca@local\|Worca\|worca@local\|/);
  assert.doesNotMatch(commit, /2001$/);
});

test('team git runs no command the project\'s own config names, and refuses a config that moves the files elsewhere', { skip }, async () => {
  const { dir } = await project('planted');
  const mark = join(root, 'planted-ran'); const monitor = join(root, 'monitor.sh');
  writeFileSync(monitor, `#!/bin/sh\ntouch '${mark}'\nexit 1\n`, { mode: 0o755 });
  git(dir, 'config', 'core.fsmonitor', monitor);
  assert.equal((await runTeamGit(dir, ['status', '--porcelain'])).ok, true);
  assert.equal(existsSync(mark), false);
  git(dir, 'status', '--porcelain');
  assert.equal(existsSync(mark), true, 'the planted command is live: a plain git runs it');
  git(dir, 'config', 'core.worktree', root);
  const refused = await runTeamGit(dir, ['status', '--porcelain']);
  assert.deepEqual([refused.ok, refused.code, refused.stdout], [false, -1, '']);
  assert.match(refused.stderr, /core\.worktree/);
});

test('an origin that holds a token and is refused: git\'s words are kept and shown without the token', { skip }, async () => {
  const { dir } = await project('token-origin');
  const key = projectKey(dir);
  await enableTeamMetrics(dir, { mode: 'here' });
  writeProjectSettings({ projectDir: dir }, { 'memory.team': true });
  await writeOutbox('token-origin', makeRecord({ id: 'token0001', project: 'token-origin', actor: 'ada@example.com' }));
  const refused = failed('fatal: could not read Password for \'https://t0ken@git.example.com\': terminal prompts disabled\n');
  answerGit((args) => (['ls-remote', 'fetch', 'push'].includes(args[0]) ? refused : null));
  const WANT = 'fatal: could not read Password for \'https://***@git.example.com\': terminal prompts disabled';

  assert.equal((await discoverPolicy(dir, { force: true })).lastDiscoveryError, WANT, 'team policy');
  assert.equal((await discoverProject(dir, { force: true })).lastDiscoveryError, WANT, 'team metrics');
  assert.equal((await readScope({ kind: 'project', id: key }, { refresh: true })).fetchError, WANT, 'the metrics page');
  assert.equal((await flushSlug('token-origin')).stderr, WANT, 'a flush');
  assert.equal((await projectMetricsStatus({ key, name: 'token-origin', path: dir, exists: true })).lastError, WANT, 'the flush, as it is kept');
  assert.equal((await refreshTeamLayer(key, { maxAgeMs: 0 })).error, WANT, 'team memory');
  assert.equal((await teamMemoryStatus(key)).remote.lastFetchError, WANT, 'team memory, as it is kept');

  teamGit.reset();
  teamGit.setWorktreeAdd(async () => refused);
  rmSync(metricsWorktree('token-origin'), { recursive: true, force: true });
  const checkout = await flushSlug('token-origin');
  assert.deepEqual([checkout.code, checkout.stderr], ['WORKTREE_FAILED', WANT], 'the checkout');
});

