import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { git, makeOrigin, cloneAs, installFailingClientHooks, useGitSandbox } from './helpers/metrics-git.mjs';
import { makeRecord } from './fixtures/team-metrics/records.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { respelledTmpDir, RESPELLED, tmpDir } from './helpers/tmp.mjs';
import { worktreeOutOfReach } from './helpers/own-worktree.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { createWorkspace } from '../src/core/workspaces.mjs';
import { projectKey } from '../src/core/store.mjs';
import { writeTeamMetricsPrefs, writeTeamPolicyPrefs } from '../src/core/config.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { refreshTeamLayer, teamMemoryStatus } from '../src/core/memory-team.mjs';
import {
  fetchTeamBranch, runTeamGit, ensureBranchWorktree, pushHint, samePath, createDiscovery, MISSING_REMOTE_REF, DISCOVERY_TTL_MS, DISCOVERY_RETRY_MS,
  _testing as teamGit,
} from '../src/core/team-branch.mjs';
import {
  discoverAll as discoverAllMetrics, discoverProject, enableTeamMetrics, resolveProjectSink, writeOutbox, flushSlug, projectMetricsStatus,
  worktreePath as metricsWorktree, ensureWorktree as ensureMetricsWorktree, metricsEvents, METRICS_BRANCH, PROTECTION_HINT as METRICS_HINT, _testing as metricsTesting,
} from '../src/core/metrics/sync.mjs';
import { readScope, _testing as readTesting } from '../src/core/metrics/read.mjs';
import { migrateSharedActors } from '../src/core/metrics/shared-actors.mjs';
import {
  discoverAllPolicies, enableTeamPolicy, discoverPolicy, publishPolicy, resolveProjectPolicy, POLICY_BRANCH, PROTECTION_HINT as POLICY_HINT,
} from '../src/core/policy/sync.mjs';

const skip = process.platform === 'win32' ? 'sh hooks are not portable to win32' : false;
const root = realpathSync(tmpDir('worca-team-branch-'));
useGitSandbox(before, after);
useTempHome(after);
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { teamGit.reset(); metricsTesting.reset(); readTesting.reset(); });

const agoIso = (ms) => new Date(Date.now() - ms).toISOString();
async function project(name) {
  const bare = makeOrigin(root, name);
  const dir = cloneAs(root, 'm', bare, name);
  await addProject({ name, path: dir });
  return { bare, dir };
}
const answerGit = (answer) => teamGit.setGit(async (cwd, args, opts) => answer(args, cwd) ?? teamGit.defaultGit(cwd, args, opts));
const failed = (stderr) => ({ ok: false, code: 1, stdout: '', stderr });

test('fetchTeamBranch brings the one branch it is asked for: no other branch, no tag, no FETCH_HEAD', { skip }, async () => {
  const { bare, dir } = await project('fetch-policy');
  await enableTeamPolicy(cloneAs(root, 'mate', bare, 'fetch-policy'), { mode: 'here' });
  const mate = join(root, 'mate', 'fetch-policy');
  git(mate, 'tag', 'v-policy', `refs/remotes/origin/${POLICY_BRANCH}`);
  git(mate, 'push', '-q', 'origin', 'v-policy', 'main:refs/heads/other');
  rmSync(join(dir, '.git', 'FETCH_HEAD'), { force: true });

  const r = await fetchTeamBranch(dir, POLICY_BRANCH);
  assert.equal(r.ok, true, r.stderr);
  assert.equal(git(dir, 'rev-parse', `refs/remotes/origin/${POLICY_BRANCH}`), git(bare, 'rev-parse', POLICY_BRANCH));
  assert.equal(git(dir, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/other', 'refs/tags', `refs/heads/${POLICY_BRANCH}`), '');
  assert.equal(existsSync(join(dir, '.git', 'FETCH_HEAD')), false, 'a git pull of the person reads that file');

  const none = await fetchTeamBranch(dir, 'worca-nothing');
  assert.equal(none.ok, false);
  assert.match(none.stderr, MISSING_REMOTE_REF);
});

test('fetchTeamBranch tries a lost race for the local ref again, at most three times, and nothing else', async () => {
  const RACE = 'error: cannot lock ref \'refs/remotes/origin/worca-policy\': is at 1111111 but expected 2222222';
  for (const [name, answers, calls, ok] of [
    ['git 2.50', [failed(RACE), failed(RACE), { ok: true, code: 0, stdout: '', stderr: '' }], 3, true],
    ['git 2.53', [failed('error: fetching ref refs/remotes/origin/worca-policy failed: incorrect old value provided'), { ok: true, code: 0, stdout: '', stderr: '' }], 2, true],
    ['never free', [failed(RACE), failed(RACE), failed(RACE), { ok: true }], 3, false],
    ['no network', [failed('fatal: unable to access origin'), { ok: true }], 1, false],
  ]) {
    const seen = [];
    teamGit.setGit(async (_cwd, args) => { seen.push(args); return answers[seen.length - 1]; });
    const r = await fetchTeamBranch(root, POLICY_BRANCH);
    assert.deepEqual([r.ok, seen.length], [ok, calls], name);
    assert.ok(seen.every((args) => args.at(-1) === `+refs/heads/${POLICY_BRANCH}:refs/remotes/origin/${POLICY_BRANCH}`), name);
  }
});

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

function program(name, body) {
  const file = join(root, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}
function plainRepo(name, personsConfig) {
  const dir = join(root, name);
  git(root, 'init', '-q', dir);
  writeFileSync(`${dir}.gitconfig`, `[user]\n\tname = Ann\n\temail = ann@example.com\n${personsConfig}`);
  return { dir, env: { GIT_CONFIG_GLOBAL: `${dir}.gitconfig`, GIT_SSH_COMMAND: undefined, GIT_SSH: undefined } };
}

test('a team commit in a project that signs its commits is not signed, so no passphrase prompt can hold it', { skip }, async () => {
  const mark = join(root, 'gpg-ran');
  const { dir, env } = plainRepo('signs', `[gpg]\n\tprogram = ${program('gpg.sh', `touch '${mark}'\nexit 1`)}\n`);
  git(dir, 'config', 'commit.gpgsign', 'true');
  const r = await withEnv(env, () => runTeamGit(dir, ['commit', '-q', '--allow-empty', '-m', 'team']));
  assert.deepEqual([r.ok, r.stderr, existsSync(mark)], [true, '', false]);
});

test('team git over ssh uses the person\'s own core.sshCommand', { skip }, async () => {
  const mark = join(root, 'ssh-ran');
  const { dir, env } = plainRepo('own-ssh', `[core]\n\tsshCommand = ${program('ssh.sh', `touch '${mark}'\nexit 1`)}\n`);
  await withEnv(env, () => runTeamGit(dir, ['fetch', 'ssh://git@127.0.0.1:9/team.git']));
  assert.equal(existsSync(mark), true);
});

test('a team fetch has the code host token; a local team command, and what the project makes it start, has none', { skip }, async () => {
  const seen = join(root, 'fetch-env');
  const { dir, env } = plainRepo('token-env', `[core]\n\tsshCommand = ${program('env.sh', `env > '${seen}'\nexit 1`)}\n`);
  const token = ['ghp', 'Ab1'.repeat(12)].join('_');
  git(dir, 'config', 'alias.environment', '!env');
  await withEnv({ ...env, GH_TOKEN: token }, async () => {
    const local = await runTeamGit(dir, ['environment']);
    assert.match(local.stdout, /^GIT_TERMINAL_PROMPT=0$/m);
    assert.equal(local.stdout.includes(token), false);
    await runTeamGit(dir, ['fetch', 'ssh://git@127.0.0.1:9/team.git']);
    assert.equal(readFileSync(seen, 'utf8').includes(token), true);
  });
});

test('ensureBranchWorktree: a second try after a half-made folder, a broken checkout made again, and what the person reads when it fails', async () => {
  const dir = join(root, 'checkouts', 'team');
  const ok = { ok: true, code: 0, stdout: '', stderr: '' };
  let tries = [];
  const setUp = ({ fetch = ok, adds = [ok] } = {}) => {
    tries = [];
    teamGit.setGit(async (_cwd, args) => (args[0] === 'fetch' ? fetch : args[0] === 'rev-parse' ? { ...ok, stdout: `${dir}\n` } : ok));
    teamGit.setWorktreeAdd(async (_project, at) => { tries.push(existsSync(at)); mkdirSync(at, { recursive: true }); return adds[tries.length - 1]; });
  };
  const fails = failed('Preparing worktree (detached HEAD 1234567)\nfatal: could not create the checkout\nhint: try again');
  let recreated = 0;
  const ensure = () => ensureBranchWorktree(dir, root, POLICY_BRANCH, { onRecreated: () => { recreated += 1; } });

  setUp({ adds: [fails, ok] });
  assert.equal(await ensure(), dir);
  assert.deepEqual([tries, recreated], [[false, false], 0], 'the half-made folder is gone before the second try');
  setUp();
  assert.equal(await ensure(), dir);
  assert.deepEqual([tries, recreated], [[], 0], 'a healthy checkout is used as it is');
  teamGit.setGit(async (_cwd, args) => (args[0] === 'rev-parse' ? failed('fatal: not a git repository') : ok));
  assert.equal(await ensure(), dir);
  assert.deepEqual([tries, recreated], [[false], 1], 'a broken one is removed, made again, and said to be');

  rmSync(dir, { recursive: true });
  setUp({ adds: [fails, fails] });
  await assert.rejects(ensure(), { code: 'WORKTREE_FAILED', message: 'fatal: could not create the checkout', stderr: fails.stderr });
  const echoes = failed('fatal: unable to access https://bot:q0pw@git.example.test/x.git/');
  rmSync(dir, { recursive: true });
  setUp({ adds: [echoes, echoes] });
  await assert.rejects(ensure(), (err) => !/q0pw/.test(err.message + err.stderr) && err.message === 'fatal: unable to access https://***@git.example.test/x.git/');
  setUp({ adds: [{ ...fails, replaced: true }, ok] });
  rmSync(dir, { recursive: true });
  await assert.rejects(ensure(), { code: 'WORKTREE_FAILED' });
  assert.deepEqual([tries, existsSync(dir)], [[false], true], 'what took its place meanwhile is somebody\'s: it stays, and there is no second try');
  rmSync(dir, { recursive: true });
  setUp({ fetch: failed('fatal: unable to access origin\nmore') });
  await assert.rejects(ensure(), { code: 'FETCH_FAILED', message: 'fatal: unable to access origin', stderr: 'fatal: unable to access origin\nmore' });
  setUp({ fetch: failed('') });
  await assert.rejects(ensure(), { code: 'FETCH_FAILED', message: 'git fetch failed' });
  assert.deepEqual(tries, []);
});

test('a metrics checkout that had to be made again is announced', { skip }, async () => {
  const { dir } = await project('announced');
  await enableTeamMetrics(dir, { mode: 'here' });
  const checkout = metricsWorktree('announced');
  rmSync(join(checkout, '.git'));
  const heard = [];
  const hear = (e) => heard.push(e);
  metricsEvents.on('changed', hear);
  try { assert.equal(await ensureMetricsWorktree('announced', dir), checkout); } finally { metricsEvents.off('changed', hear); }
  assert.deepEqual(heard, [{ slug: 'announced', action: 'worktree-recreated' }]);
  assert.ok(existsSync(join(checkout, '.git')));
});

test('pushHint: the advice of the branch for a push its rules refuse; only a branch that asks reads "permission" as one', () => {
  for (const stderr of [
    'remote: error: GH006: Protected branch update failed', 'remote: error: GH013: Repository rule violations found', 'GL-HOOK-ERR: no',
    '! [remote rejected] HEAD -> worca-metrics (pre-receive hook declined)', '! [remote rejected] HEAD (push declined due to a rule)', 'remote: Access DENIED',
  ]) assert.equal(pushHint(stderr, 'ask a maintainer'), 'ask a maintainer', stderr);
  for (const stderr of ['fatal: unable to access origin', '', null, undefined]) {
    assert.equal(pushHint(stderr, 'ask a maintainer'), null);
    assert.equal(pushHint(stderr, 'ask a maintainer', { permission: true }), null);
  }
  const rights = 'remote: error: insufficient permission for adding an object';
  assert.equal(pushHint(rights, 'ask a maintainer'), null);
  assert.equal(pushHint(rights, 'ask a maintainer', { permission: true }), 'ask a maintainer');
});

const RULES = 'remote: error: GH006: Protected branch update failed for refs/heads/team';
const refusePush = (stderr = RULES) => answerGit((args) => (args[0] === 'push' ? failed(stderr) : null));

test('a refused push of team metrics comes with the exemption advice wherever it is reported', { skip }, async () => {
  const { dir } = await project('hint-sink');
  const other = await project('hint-other');
  const member = await project('hint-member');
  const fresh = await project('hint-fresh');
  await enableTeamMetrics(dir, { mode: 'here' });
  await enableTeamMetrics(other.dir, { mode: 'here' });
  await enableTeamMetrics(member.dir, { mode: 'delegate', delegateTo: 'hint-sink' });
  const row = async (name, path) => projectMetricsStatus({ key: projectKey(path), name, path, exists: true });

  refusePush();
  await assert.rejects(enableTeamMetrics(fresh.dir, { mode: 'here' }), { code: 'PUSH_REJECTED', stderr: RULES, hint: METRICS_HINT }, 'switched on');
  await assert.rejects(enableTeamMetrics(member.dir, { mode: 'delegate', delegateTo: 'hint-other', change: true }), { code: 'PUSH_REJECTED', hint: METRICS_HINT }, 'pointed elsewhere');
  await writeOutbox('hint-sink', makeRecord({ id: 'hint0001', project: 'hint-sink', actor: 'ada@example.com' }));
  const flushed = await flushSlug('hint-sink');
  assert.deepEqual([flushed.code, flushed.hint], ['PUSH_REJECTED', METRICS_HINT], 'the flush');
  assert.equal((await row('hint-sink', dir)).lastErrorHint, METRICS_HINT, 'the project');
  assert.equal((await row('hint-member', member.dir)).lastErrorHint, METRICS_HINT, 'a project that records there');
  const chatter = 'remote: checking https://bot:q0pw@git.example.test/rules\n'.repeat(40);
  refusePush(`${chatter}${RULES}\n${chatter}`);
  const long = await flushSlug('hint-sink');
  assert.deepEqual([long.stderr.includes(RULES), long.stderr.includes('q0pw')], [true, false], 'a long answer is whole, without the login the remote echoed');
  const kept = await row('hint-sink', dir);
  assert.deepEqual([kept.lastErrorHint, kept.lastError.includes('q0pw')], [METRICS_HINT, false], 'and so is what is kept of it');
  const page = await readScope({ kind: 'project', id: projectKey(dir) });
  assert.deepEqual(page.sync.map((s) => [s.slug, s.hint]), [['hint-sink', METRICS_HINT]], 'the page');

  teamGit.reset();
  assert.equal((await flushSlug('hint-sink')).ok, true);
  const migrate = (opts = {}) => migrateSharedActors(dir, { names: ['ada@example.com'], ...opts });
  refusePush();
  let r = await migrate();
  assert.deepEqual([r.code, r.gitCode, r.hint], ['push-failed', 'PUSH_REJECTED', METRICS_HINT], 'the actors rewritten');
  answerGit((args) => (args[0] === 'fetch' ? failed('remote: Access denied') : null));
  r = await migrate({ dryRun: true });
  assert.deepEqual([r.message, r.hint], ['git fetch failed', METRICS_HINT], 'a dry run that cannot fetch');
  rmSync(metricsWorktree('hint-sink'), { recursive: true, force: true });
  r = await migrate({ dryRun: true });
  assert.deepEqual([r.message, r.hint], ['remote: Access denied', METRICS_HINT], 'no worktree to rewrite in');
  answerGit((args) => (args[0] === 'fetch' ? failed('remote: insufficient permission') : null));
  assert.equal((await migrate({ dryRun: true })).hint, null, 'metrics does not read "permission" as a rule');
});

test('a refused push of a team policy comes with the advice about rights, for a "permission" answer too', { skip }, async () => {
  const { dir } = await project('rights-home');
  const other = await project('rights-other');
  const follower = await project('rights-follower');
  const fresh = await project('rights-fresh');
  await enableTeamPolicy(dir, { mode: 'here' });
  await enableTeamPolicy(other.dir, { mode: 'here' });
  await enableTeamPolicy(follower.dir, { mode: 'follow', delegateTo: 'rights-home' });
  const { doc } = await discoverPolicy(dir, { force: true });
  for (const stderr of [RULES, 'remote: error: insufficient permission for adding an object']) {
    refusePush(stderr);
    const refused = { code: 'PUSH_REJECTED', stderr, hint: POLICY_HINT };
    await assert.rejects(enableTeamPolicy(fresh.dir, { mode: 'here' }), refused, 'switched on');
    await assert.rejects(enableTeamPolicy(follower.dir, { mode: 'follow', delegateTo: 'rights-other', change: true }), refused, 'follows another');
    await assert.rejects(publishPolicy(dir, { ...doc, title: 'New title' }), refused, 'published');
  }
  const stderr = 'To github.com:acme/shop.git\n ! [remote rejected] x -> y (pre-receive hook declined)';
  const message = '! [remote rejected] x -> y (pre-receive hook declined)';
  refusePush(stderr);
  await assert.rejects(enableTeamPolicy(fresh.dir, { mode: 'here' }), { message, stderr }, 'the policy names the reason, not the address');
  await assert.rejects(enableTeamMetrics(fresh.dir, { mode: 'here' }), { message, stderr }, 'and so do the metrics');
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

function discovery({ prefs = null, answer = { enabled: true, checkedAt: 'now' }, ...opts } = {}) {
  const asked = [];
  const d = createDiscovery({
    readPrefs: (key) => { assert.match(key, /^.+-[0-9a-f]{8}$/); return prefs; },
    discover: async (dir, o) => { asked.push([dir, o]); if (answer instanceof Error) throw answer; return answer; },
    homeField: 'metricsProject', ...opts,
  });
  return { ...d, asked };
}

test('prefsFor: the cache first; how long origin stays unasked depends on `discover`', async () => {
  const dir = join(root, 'plain'); mkdirSync(dir, { recursive: true });
  const fresh = { enabled: true, checkedAt: agoIso(1_000) };
  const old = { enabled: true, checkedAt: agoIso(DISCOVERY_TTL_MS + 1_000) };
  const justFailed = { enabled: false, lastDiscoveryAt: agoIso(DISCOVERY_RETRY_MS - 60_000) };
  const failedEarlier = { enabled: false, lastDiscoveryAt: agoIso(DISCOVERY_RETRY_MS + 1_000) };
  const BOUNDED = { lsTimeoutMs: 10_000, fetchTimeoutMs: 15_000 };
  const NEW = { enabled: true, checkedAt: 'now' };
  for (const [name, prefs, discover, asks, want] of [
    ['a fresh cache', fresh, true, [], fresh],
    ['an old cache', old, true, [undefined], NEW],
    ['no cache', null, true, [undefined], NEW],
    ['the default asks', old, undefined, [undefined], NEW],
    ['the cache only', old, false, [], old],
    ['the cache only, without one', null, false, [], null],
    ['if missing: never asked', null, 'if-missing', [BOUNDED], NEW],
    ['if missing: a try that just failed counts as asked', justFailed, 'if-missing', [], justFailed],
    ['if missing: a try that failed earlier does not', failedEarlier, 'if-missing', [BOUNDED], NEW],
    ['if missing: an old cache is good enough', old, 'if-missing', [], old],
  ]) {
    const d = discovery({ prefs });
    assert.deepEqual(await d.prefsFor(dir, discover === undefined ? undefined : { discover }), want, name);
    assert.deepEqual(d.asked, asks.map((o) => [dir, o]), name);
    const down = discovery({ prefs, answer: new Error('offline') });
    assert.deepEqual(await down.prefsFor(dir, { discover: discover ?? true }), prefs, `${name}, offline`);
  }
});

test('prefsFor with refreshStale: under "if-missing" an old cache answers at once and origin is asked behind it', async () => {
  const dir = join(root, 'plain'); mkdirSync(dir, { recursive: true });
  const old = { present: true, checkedAt: agoIso(DISCOVERY_TTL_MS + 1_000) };
  const d = discovery({ prefs: old, refreshStale: true });
  assert.deepEqual(await d.prefsFor(dir, { discover: 'if-missing' }), old);
  assert.deepEqual(d.asked, [[dir, undefined]]);
  const fresh = discovery({ prefs: { present: true, checkedAt: agoIso(1_000) }, refreshStale: true });
  await fresh.prefsFor(dir, { discover: 'if-missing' });
  assert.deepEqual(fresh.asked, []);
  await discovery({ prefs: old, refreshStale: true, answer: new Error('offline') }).prefsFor(dir, { discover: 'if-missing' });
  await new Promise((r) => setImmediate(r));
});

test('at a run\'s start an old answer is refreshed behind it for the policy, and left alone for metrics', { skip }, async () => {
  const { dir } = await project('old-answers');
  const checkedAt = agoIso(DISCOVERY_TTL_MS + 60_000);
  writeTeamMetricsPrefs(projectKey(dir), { enabled: false, hasOrigin: true, slug: 'old-answers', checkedAt });
  writeTeamPolicyPrefs(projectKey(dir), { present: false, hasOrigin: true, slug: 'old-answers', checkedAt });
  const asked = [];
  let policyAsked;
  const settled = new Promise((ok, no) => {
    const late = setTimeout(() => no(new Error('origin was not asked about the policy')), 5_000);
    policyAsked = () => { clearTimeout(late); ok(); };
  });
  teamGit.setGit(async (_cwd, args) => {
    asked.push(args.at(-1));
    if (args.at(-1) === `refs/heads/${POLICY_BRANCH}`) policyAsked();
    return failed('fatal: unable to access origin');
  });
  assert.deepEqual(await resolveProjectSink(dir, { discover: 'if-missing' }), { ok: false, reason: 'not-enabled' });
  assert.deepEqual(await resolveProjectPolicy(dir, { discover: 'if-missing' }), { ok: false, reason: 'not-enabled' });
  await settled;
  assert.deepEqual(asked, [`refs/heads/${POLICY_BRANCH}`]);
});

test('discoverAll: every registered project and every workspace\'s home, each with its answer or its failure', async () => {
  const mk = (name) => { const d = join(root, 'all', name); mkdirSync(d, { recursive: true }); git(d, 'init', '-q'); return realpathSync(d); };
  const [registered, gone, home, member] = ['registered', 'gone', 'home', 'member'].map(mk);
  await addProject({ name: 'registered', path: registered });
  await addProject({ name: 'gone', path: gone });
  rmSync(gone, { recursive: true, force: true });
  await createWorkspace({ name: 'All', projectPaths: [home, member], metricsProject: home });
  const asked = new Map();
  const { discoverAll } = createDiscovery({
    readPrefs: () => null, homeField: 'metricsProject',
    discover: async (path, opts) => { asked.set(path, opts); if (path === registered) throw new Error('no answer'); return { slug: basename(path) }; },
  });
  const byPath = new Map((await discoverAll({ force: true })).map((r) => [r.path, r]));
  assert.deepEqual(byPath.get(registered), { path: registered, error: 'no answer' });
  assert.deepEqual(byPath.get(home), { path: home, prefs: { slug: 'home' } });
  assert.deepEqual([byPath.has(gone), byPath.has(member)], [false, false]);
  assert.deepEqual(asked.get(home), { force: true });
  asked.clear();
  await discoverAll();
  assert.deepEqual(asked.get(home), { force: false });
});

test('a workspace whose metrics and policy have different homes: each is asked at its own', async () => {
  const mk = (name) => { const d = join(root, 'homes', name); mkdirSync(d, { recursive: true }); git(d, 'init', '-q'); return realpathSync(d); };
  const [metricsHome, policyHome] = [mk('metrics-home'), mk('policy-home')];
  await createWorkspace({ name: 'Two homes', projectPaths: [metricsHome, policyHome], metricsProject: metricsHome, policyProject: policyHome });
  const asked = async (all) => { const paths = (await all()).map((r) => r.path); return [metricsHome, policyHome].filter((p) => paths.includes(p)); };
  assert.deepEqual(await asked(discoverAllMetrics), [metricsHome]);
  assert.deepEqual(await asked(discoverAllPolicies), [policyHome]);
});

test('a broken team checkout, or one whose folder is gone, is made again; the person\'s own worktree out of reach stays', { skip }, async () => {
  const { bare, dir } = await project('own-worktree');
  await enableTeamPolicy(cloneAs(root, 'mate', bare, 'own-worktree'), { mode: 'here' });
  assert.equal((await fetchTeamBranch(dir, POLICY_BRANCH)).ok, true);
  const own = worktreeOutOfReach(dir, 'theirs');
  const wt = join(root, 'own-worktree-policy');
  await ensureBranchWorktree(wt, dir, POLICY_BRANCH);
  rmSync(join(wt, '.git'), { force: true });
  await ensureBranchWorktree(wt, dir, POLICY_BRANCH);
  assert.equal(git(wt, 'rev-parse', 'HEAD'), git(bare, 'rev-parse', POLICY_BRANCH));
  rmSync(wt, { recursive: true, force: true });
  await ensureBranchWorktree(wt, dir, POLICY_BRANCH);
  assert.equal(git(wt, 'rev-parse', 'HEAD'), git(bare, 'rev-parse', POLICY_BRANCH));
  own.assertKept('a team branch');
});

test('a team checkout reached by another spelling of its folder is kept, not made again', { skip: skip || RESPELLED.skip }, async () => {
  const { bare, dir } = await project('respelled');
  await enableTeamPolicy(cloneAs(root, 'mate', bare, 'respelled'), { mode: 'here' });
  const { disk, typed } = respelledTmpDir('worca-team-typed-');
  await ensureBranchWorktree(join(disk, 'team'), dir, POLICY_BRANCH);
  for (const { how, path } of typed) {
    await ensureBranchWorktree(join(path, 'team'), dir, POLICY_BRANCH, { onRecreated: () => assert.fail(how) });
  }
});

test('samePath: one project, however its folder is spelled', { skip }, async () => {
  const { dir } = await project('same');
  const linked = join(root, 'same-worktree');
  git(dir, 'worktree', 'add', '-q', '--detach', linked);
  assert.equal(samePath(dir, `${dir}/.`), true);
  assert.equal(samePath(dir, linked), true, 'a worktree of the project');
  assert.equal(samePath(dir, root), false);
  const { disk, typed } = respelledTmpDir('worca-same-typed-');
  for (const name of ['Shop', 'Shop 2']) git(root, 'init', '-q', join(disk, name));
  for (const { how, path } of typed) assert.deepEqual(['Shop', 'Shop 2'].map((name) => samePath(join(disk, 'Shop'), join(path, name))), [true, false], how);
  for (const [a, b] of [[dir, null], ['', dir], [undefined, undefined], [null, null]]) assert.equal(samePath(a, b), false);
});
