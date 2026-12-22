// test/pr-forges.test.mjs — which adapter answers for a pull request: git-info's one map of forges (gh for GitHub and
// every unknown host, a REST adapter for the rest) and the gh adapter itself (src/core/pr/github.mjs) on hand-made
// runners. Nothing here reaches a host: gh is the scripted runner, the REST adapters get a scripted fetch.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FORGE_LABEL, REST_PR_FORGES, parseRemoteUrl } from '../src/core/forge.mjs';
import {
  createPr, prMergeable, lookupPrForBranch, prLifecycleState, prBaseOf, prChecks, prWatchSnapshot, prWatchJobLog, prWatchReply, prWatchComment,
  prProviderFor, prHostsAvailable, projectHasPrHost, _testing as gitInfo,
} from '../src/core/git-info.mjs';
import { createGithubPr } from '../src/core/pr/github.mjs';
import * as azurePr from '../src/core/pr/azure.mjs';
import * as bitbucketPr from '../src/core/pr/bitbucket.mjs';
import * as bitbucketServerPr from '../src/core/pr/bitbucket-server.mjs';
import { checkRows } from './helpers/rows.mjs';
import { withEnv } from './helpers/with-env.mjs';

const NO_REST = { WORCA_ADO_TOKEN: undefined, WORCA_ADO_READ_TOKEN: undefined, WORCA_ADO_WRITE_TOKEN: undefined, AZURE_DEVOPS_EXT_PAT: undefined,
  WORCA_BB_TOKEN: undefined, WORCA_BB_READ_TOKEN: undefined, WORCA_BB_WRITE_TOKEN: undefined,
  WORCA_BB_SERVER_HOSTS: undefined, WORCA_BB_SERVER_TOKEN: undefined, WORCA_BB_SERVER_READ_TOKEN: undefined, WORCA_BB_SERVER_WRITE_TOKEN: undefined };
const ENV = { ...NO_REST, WORCA_GH_READ_TOKEN: 'read-token', WORCA_GH_WRITE_TOKEN: 'write-token', GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GH_HOST: undefined,
  WORCA_GH_AS_PERSON: undefined, WORCA_BROKER_URL: undefined, WORCA_GH_APP_ID: undefined, WORCA_GH_APP_KEY_FILE: undefined, WORCA_GH_APP_KEY_B64: undefined };

// Every forge Worca has a name for: a remote on it, a pull request on it, and how its REST adapter gets a token.
const SAMPLES = {
  github: { origin: 'https://github.com/acme/api.git', prUrl: 'https://github.com/acme/api/pull/7' },
  azure: { origin: 'https://dev.azure.com/acme/Shop/_git/api', prUrl: 'https://dev.azure.com/acme/Shop/_git/api/pullrequest/7',
    host: 'dev.azure.com', adapter: azurePr, env: { WORCA_ADO_TOKEN: 'pat' } },
  bitbucket: { origin: 'https://bitbucket.org/acme/api.git', prUrl: 'https://bitbucket.org/acme/api/pull-requests/7',
    host: 'api.bitbucket.org', adapter: bitbucketPr, env: { WORCA_BB_TOKEN: 'token' } },
  'bitbucket-server': { origin: 'https://bbs.example.com/scm/PROJ/api.git', prUrl: 'https://bbs.example.com/projects/PROJ/repos/api/pull-requests/7',
    host: 'bbs.example.com', adapter: bitbucketServerPr, env: { WORCA_BB_SERVER_HOSTS: 'bbs.example.com', WORCA_BB_SERVER_TOKEN: 'token' } },
};
const REST = Object.entries(SAMPLES).filter(([, s]) => s.adapter);

const answer = (stdout) => ({ ok: true, stdout, stderr: '', code: 0 });
const failure = (stderr, code = 1) => ({ ok: false, stdout: '', stderr, code });
const originIs = (url) => answer(`origin\t${url} (fetch)\norigin\t${url} (push)\n`);

afterEach(() => { gitInfo.reset(); for (const [, s] of REST) s.adapter._testing.reset(); });

test('every forge with a name has an adapter; the REST ones are REST_PR_FORGES; only GitHub takes a pull request from a fork', () =>
  withEnv({ ...ENV, ...SAMPLES['bitbucket-server'].env }, () => {
    assert.deepEqual(Object.keys(SAMPLES), Object.keys(FORGE_LABEL), 'a sample per forge');
    const providers = Object.values(SAMPLES).map((s) => prProviderFor(parseRemoteUrl(s.origin)));
    assert.deepEqual(providers.map((p) => [p.forge, p.label]), Object.entries(FORGE_LABEL));
    assert.deepEqual(providers.filter((p) => p.rest).map((p) => p.forge), [...REST_PR_FORGES]);
    assert.deepEqual(providers.filter((p) => !p.forkRefusal).map((p) => p.forge), ['github']);
    for (const p of providers.filter((x) => x.rest)) assert.match(p.forkRefusal({ name: 'upstream' }), /^\S.* \(forks\) are not supported yet; push to upstream\.$/);
    for (const other of [null, { host: 'gitlab.com', owner: 'a', repo: 'b' }, { host: 'ghe.corp', owner: 'a', repo: 'b' }]) assert.equal(prProviderFor(other).forge, 'github');
  }));

/** Every public read and write of a pull request, by its URL, by its base remote, or by the project's own remote. */
const CALLS = {
  'prMergeable by URL': ({ prUrl }) => prMergeable({ projectDir: '/r', prUrl }),
  'prMergeable by base remote': ({ remote }) => prMergeable({ projectDir: '/r', head: 'feat', baseRemote: remote }),
  'prMergeable by project': () => prMergeable({ projectDir: '/r', head: 'feat' }),
  'lookupPrForBranch by URL': ({ prUrl }) => lookupPrForBranch({ projectDir: '/r', head: 'feat', prUrl }),
  'lookupPrForBranch by project': () => lookupPrForBranch({ projectDir: '/r', head: 'feat' }),
  prLifecycleState: ({ prUrl }) => prLifecycleState({ projectDir: '/r', prUrl }),
  prBaseOf: ({ prUrl }) => prBaseOf({ projectDir: '/r', prUrl }),
  prChecks: ({ prUrl }) => prChecks({ projectDir: '/r', prUrl }),
  prWatchSnapshot: ({ prUrl }) => prWatchSnapshot({ projectDir: '/r', prUrl }),
  prWatchJobLog: ({ prUrl }) => prWatchJobLog({ projectDir: '/r', prUrl, databaseId: 12 }),
  prWatchReply: ({ prUrl }) => prWatchReply({ projectDir: '/r', prUrl, threadId: '1', body: 'done' }),
  prWatchComment: ({ prUrl }) => prWatchComment({ projectDir: '/r', prUrl, body: 'done' }),
  createPr: ({ remote }) => createPr({ projectDir: '/r', base: 'main', head: 'feat', title: 'T', baseRemote: remote, pushRemote: remote }),
};
// The Bitbucket Server adapter answers these without asking its host.
const SERVER_LOCAL = ['prWatchJobLog', 'prWatchReply', 'prWatchComment'];

test('a pull request on a REST host goes to that host, and gh is never started for it', () => checkRows(REST.flatMap(([forge, s]) =>
  Object.entries(CALLS).map(([name, call]) => ({ name: `${forge}: ${name}`, run: () => withEnv({ ...ENV, ...s.env }, async () => {
    const spawned = []; const asked = new Set();
    gitInfo.setRunner(async (cmd, args) => { spawned.push(cmd); return cmd === 'git' && args[0] === 'remote' ? originIs(s.origin) : failure('no'); });
    s.adapter._testing.setFetch(async (url) => { asked.add(new URL(String(url)).host); return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }); });
    await call({ prUrl: s.prUrl, remote: { name: 'origin', ...parseRemoteUrl(s.origin) } });
    assert.ok(!spawned.includes('gh'), 'no gh');
    assert.deepEqual([...asked], forge === 'bitbucket-server' && SERVER_LOCAL.includes(name) ? [] : [s.host]);
  }) })))));

test('which host is asked for mergeability: the pull request URL\'s, else the base remote\'s, else the project\'s own remote\'s', () => {
  const { github, azure, bitbucket } = SAMPLES;
  const remote = (s) => ({ name: 'base', ...parseRemoteUrl(s.origin) });
  return checkRows([
    ['a GitHub URL, over an Azure base in an Azure project', { prUrl: github.prUrl, baseRemote: remote(azure) }, azure, ['gh']],
    ['a Bitbucket URL, over an Azure base in an Azure project', { prUrl: bitbucket.prUrl, baseRemote: remote(azure) }, azure, [bitbucket.host]],
    ['an Azure base, in a Bitbucket project', { baseRemote: remote(azure) }, bitbucket, [azure.host]],
    ['a GitHub base, in an Azure project', { baseRemote: remote(github) }, azure, [azure.host]],
    ['no base, in a Bitbucket project', {}, bitbucket, [bitbucket.host]],
    ['no base, in a GitHub project', {}, github, ['gh']],
  ].map(([name, opts, project, want]) => ({ name, run: () => withEnv({ ...ENV, ...azure.env, ...bitbucket.env }, async () => {
    const asked = new Set();
    gitInfo.setRunner(async (cmd, args) => { if (cmd === 'git') return originIs(project.origin); if (args[0] === '--version') return answer('gh version 2'); asked.add(cmd); return failure('no'); });
    for (const s of [azure, bitbucket]) s.adapter._testing.setFetch(async (url) => { asked.add(new URL(String(url)).host); return new Response('{}', { status: 500 }); });
    assert.equal(await prMergeable({ projectDir: '/r', head: 'feat', ...opts }), 'UNKNOWN');
    assert.deepEqual([...asked], want);
  }) })));
});

test('a REST host that fails is a failed lookup, never "no pull request"', () => checkRows(REST.flatMap(([forge, s]) =>
  [[401, 'auth'], [500, 'failed']].map(([status, reason]) => ({ name: `${forge}: ${status}`, run: () => withEnv({ ...ENV, ...s.env }, async () => {
    gitInfo.setRunner(async () => originIs(s.origin));
    s.adapter._testing.setFetch(async () => new Response('{}', { status }));
    assert.deepEqual(await lookupPrForBranch({ projectDir: '/r', head: 'feat', prUrl: s.prUrl }), { ok: false, reason });
    assert.deepEqual(await lookupPrForBranch({ projectDir: '/r', head: 'feat' }), { ok: false, reason });
  }) })))));

test('without a REST credential a GitHub read starts only the gh call it needs: gh is not asked for first', () => withEnv(ENV, async () => {
  const { prUrl } = SAMPLES.github;
  const started = async (call) => { const calls = []; gitInfo.setRunner(async (cmd, args) => { calls.push(`${cmd} ${args.slice(0, 2).join(' ')}`); return failure('no'); }); await call(); return calls; };
  assert.deepEqual(await started(() => prMergeable({ projectDir: '/r', prUrl })), ['gh pr view']);
  assert.deepEqual(await started(() => prMergeable({ projectDir: '/r', head: 'feat' })), ['gh pr view']);
  assert.deepEqual(await started(() => prLifecycleState({ projectDir: '/r', prUrl })), ['gh pr view']);
  assert.deepEqual(await started(() => prBaseOf({ projectDir: '/r', prUrl })), ['gh pr view']);
  assert.deepEqual(await started(() => lookupPrForBranch({ projectDir: '/r', head: 'feat', prUrl })), ['gh pr view', 'gh pr list']);
  assert.deepEqual(await started(() => prHostsAvailable()), ['gh --version']);
}));

test('a project\'s own remote decides who may read its pull requests: its REST host needs its credential, any other host gh\'s login', () => withEnv({ ...ENV, WORCA_ADO_TOKEN: 'pat' }, async () => {
  const can = (origin, gh) => { gitInfo.setRunner(async (cmd, args) => (cmd === 'git' ? originIs(origin) : gh(args))); return projectHasPrHost('/r'); };
  const noLogin = (args) => (args[0] === 'auth' ? failure('no login') : answer('gh version 2'));
  assert.equal(await can(SAMPLES.azure.origin, () => failure('no gh', 127)), true);
  assert.equal(await can(SAMPLES.bitbucket.origin, () => answer('')), false, 'no Bitbucket credential, and gh cannot read it');
  assert.equal(await can(SAMPLES.github.origin, noLogin), true);
  assert.equal(await can('https://ghe.corp/acme/api.git', noLogin), false);
  assert.equal(await can('https://ghe.corp/acme/api.git', () => answer('')), true);
}));

test('the gh adapter starts nothing itself: reads and writes go through the calls it is given, each on its own side', () => withEnv(ENV, async () => {
  const calls = [];
  const via = (side, reply) => async (...a) => { const args = Array.isArray(a[0]) ? a[0] : a[1]; calls.push(`${side} ${a[0] === 'gh' || Array.isArray(a[0]) ? '' : `${a[0]} `}${args[0]} ${args[1]}`); return reply; };
  const make = (over = {}) => createGithubPr({ run: via('run', failure('no')), ghRead: via('read', failure('no')), ghWrite: via('write', failure('a pull request already exists')),
    ghUsable: async () => true, hasGh: async () => true, ...over });
  const { prUrl } = SAMPLES.github;
  const gh = make();
  const seen = async (call) => { calls.length = 0; await call(); return [...calls]; };
  assert.deepEqual(await seen(() => gh.createPr({ projectDir: '/r', base: 'main', head: 'feat' })), ['write graphql pr create', 'run pr view'], 'the existing pull request is read as the person');
  assert.deepEqual(await seen(() => gh.lookup({ projectDir: '/r', head: 'feat', prUrl })), ['read graphql pr view', 'read graphql pr list']);
  assert.deepEqual(await seen(() => gh.prMergeable({ projectDir: '/r', head: 'feat' })), ['read graphql pr view']);
  assert.deepEqual(await seen(() => gh.prLifecycleState({ projectDir: '/r', prUrl })), ['read graphql pr view']);
  assert.deepEqual(await seen(() => gh.prBaseOf({ projectDir: '/r', prUrl })), ['read graphql pr view']);
  assert.deepEqual((await seen(() => gh.prChecks({ projectDir: '/r', prUrl }))).sort(), ['read graphql api graphql', 'read graphql pr view']);
  assert.deepEqual(await seen(() => gh.prWatchSnapshot({ projectDir: '/r', prUrl })), ['read graphql api graphql']);
  assert.deepEqual(await seen(() => gh.failedBuildLog({ projectDir: '/r', prUrl, databaseId: 5 })), ['read core run view']);
  assert.deepEqual(await seen(() => gh.replyToThread({ projectDir: '/r', prUrl, threadId: 'T1', body: 'done' })), ['write graphql api graphql']);
  assert.deepEqual(await seen(() => gh.prComment({ projectDir: '/r', prUrl, body: 'done' })), ['write graphql pr comment']);

  // A machine set up for a REST host alone has no gh: a read says so and starts nothing.
  const none = make({ ghUsable: async () => false, hasGh: async () => false });
  calls.length = 0;
  assert.deepEqual(await none.available(), { ok: false, reason: 'GitHub CLI (gh) is not available' });
  assert.deepEqual(await none.lookup({ projectDir: '/r', head: 'feat', prUrl }), { ok: false, reason: 'gh-unavailable' });
  assert.deepEqual(await none.prBaseOf({ projectDir: '/r', prUrl }), { ok: false, reason: 'gh-unavailable' });
  assert.equal(await none.prMergeable({ projectDir: '/r', prUrl }), 'UNKNOWN');
  assert.equal(await none.prLifecycleState({ projectDir: '/r', prUrl }), null);
  assert.equal(await none.prChecks({ projectDir: '/r', prUrl }), null);
  assert.deepEqual(calls, []);
}));
