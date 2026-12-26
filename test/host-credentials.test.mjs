import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitEnvFor, stripHostCredentials, hostLookupNeeded, githubOnlyEnv, stripAllForgesExcept, TRACKER_STRIP_ONLY_KEYS, isTrackerTokenKey, pickBackendSecrets } from '../src/core/host-credentials.mjs';
import '../src/core/exec-env/index.mjs';
import { checkRows } from './helpers/rows.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { credentialEnv, tokenMode, GIT_CREDENTIAL_HELPER } from '../src/core/github-credentials.mjs';
import { azureEnv, azureWorkItemsAuthHeader, ADO_GIT_CREDENTIAL_HELPER, ADO_HELPER_KEYS } from '../src/core/azure-credentials.mjs';
import { bitbucketEnv, readBitbucketCredentials, BB_GIT_CREDENTIAL_HELPER, BB_HELPER_KEY } from '../src/core/bitbucket-credentials.mjs';
import { bitbucketServerEnv, readBitbucketServerCredentials } from '../src/core/bitbucket-server-credentials.mjs';
import { withSafeGitConfig } from '../src/core/workflow-tests/try-guard-env.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';

const NO_ADO = { WORCA_ADO_TOKEN: undefined, WORCA_ADO_READ_TOKEN: undefined, WORCA_ADO_WRITE_TOKEN: undefined, AZURE_DEVOPS_EXT_PAT: undefined,
  WORCA_BB_TOKEN: undefined, WORCA_BB_READ_TOKEN: undefined, WORCA_BB_WRITE_TOKEN: undefined };
const CLOSED_GATES = { ...NO_ADO, WORCA_GH_AS_PERSON: undefined, WORCA_BROKER_URL: undefined,
  WORCA_GH_APP_ID: undefined, WORCA_GH_APP_KEY_FILE: undefined, WORCA_GH_APP_KEY_B64: undefined };

const base = { PATH: '/bin', GH_TOKEN: 'g', WORCA_ADO_TOKEN: 'a', WORCA_BB_TOKEN: 'b' };

test('gitEnvFor picks the credential by the remote host', async () => {
  const seen = [];
  const githubEnvImpl = async (role, o) => { seen.push({ role, repo: o.repo }); return { env: { ...o.base, MINTED: '1' }, error: null }; };
  const gh = await gitEnvFor('write', 'https://github.com/o/r.git', { base, githubEnvImpl });
  assert.deepEqual(seen, [{ role: 'write', repo: 'o/r' }]);
  assert.equal(gh.env.MINTED, '1');
  assert.equal(gh.env.WORCA_ADO_TOKEN, undefined, 'no Azure token on a GitHub call');

  const az = await gitEnvFor('read', 'git@ssh.dev.azure.com:v3/acme/Shop/api', { base, githubEnvImpl });
  assert.equal(az.error, null);
  assert.equal(az.env.WORCA_ADO_GIT_TOKEN, 'a');
  assert.equal(az.env.GH_TOKEN, undefined);
  assert.equal(seen.length, 1, 'no GitHub mint for Azure');
  assert.equal(gh.env.WORCA_BB_TOKEN, undefined, 'no Bitbucket token on a GitHub call');
  assert.equal(az.env.WORCA_BB_TOKEN, undefined, 'no Bitbucket token on an Azure call');

  const bb = await gitEnvFor('write', 'git@bitbucket.org:acme/api.git', { base, githubEnvImpl });
  assert.equal(bb.error, null);
  assert.equal(bb.env.WORCA_BB_GIT_TOKEN, 'b');
  assert.equal(bb.env.WORCA_BB_TOKEN, undefined);
  assert.equal(bb.env.GH_TOKEN, undefined);
  assert.equal(bb.env.WORCA_ADO_TOKEN, undefined);
  assert.equal(seen.length, 1, 'no GitHub mint for Bitbucket');

  const other = await gitEnvFor('write', 'https://gitlab.com/g/r.git', { base, githubEnvImpl });
  assert.deepEqual(other, { env: { PATH: '/bin' }, error: null });
});

test('gitEnvFor passes base to the GitHub env only when the caller gave one (runClone seam keeps {role, repo})', async () => {
  const seen = [];
  await gitEnvFor('read', 'https://github.com/acme/ok1.git', { githubEnvImpl: async (role, o) => { seen.push({ role, ...o }); return { env: {}, error: null }; } });
  assert.deepEqual(seen, [{ role: 'read', repo: 'acme/ok1' }]);
});

test('stripHostCredentials removes GitHub, Azure and Bitbucket keys, including the strip-only Boards token (M1)', () => {
  assert.deepEqual(stripHostCredentials({ ...base, WORCA_ADO_GIT_TOKEN: 'x', WORCA_GIT_TOKEN: 'y', WORCA_ADO_BOARDS_TOKEN: 'b', WORCA_BB_GIT_TOKEN: 'x', WORCA_BB_EMAIL: 'e' }), { PATH: '/bin' });
});

test('stripHostCredentials and every git env drop the strip-only tracker tokens (jira-source)', async () => {
  assert.ok(TRACKER_STRIP_ONLY_KEYS.includes('WORCA_JIRA_TOKEN'));
  const jira = { WORCA_JIRA_TOKEN: 'j', WORCA_JIRA_TOKEN_DC: 'd', worca_jira_token_cloud: 'c' };
  assert.deepEqual(stripHostCredentials({ ...base, ...jira, WORCA_JIRA_TOKENX: 'kept', WORCA_JIRA_TOKEN_: 'kept too' }),
    { PATH: '/bin', WORCA_JIRA_TOKENX: 'kept', WORCA_JIRA_TOKEN_: 'kept too' });
  assert.deepEqual(['WORCA_JIRA_TOKEN', 'WORCA_JIRA_TOKEN_DC', 'worca_jira_token_cloud', 'WORCA_JIRA_TOKENX', 'WORCA_JIRA_TOKEN_', 'JIRA_TOKEN'].map(isTrackerTokenKey),
    [true, true, true, false, false, false]);
  const gh = await gitEnvFor('read', 'https://github.com/acme/ok1.git', { githubEnvImpl: async () => ({ env: { ...jira }, error: null }) });
  const az = await gitEnvFor('read', 'https://dev.azure.com/acme/Shop/_git/api', { base: { ...base, ...jira } });
  const bb = await gitEnvFor('read', 'git@bitbucket.org:acme/api.git', { base: { ...base, ...jira } });
  const other = await gitEnvFor('read', 'https://example.com/x.git', { base: { ...base, ...jira } });
  assert.equal(bb.env.WORCA_BB_GIT_TOKEN, 'b');
  for (const r of [gh, az, bb, other]) assert.deepEqual(Object.keys(r.env).filter(isTrackerTokenKey), []);
});

test('stripHostCredentials removes execution-backend keys; pickBackendSecrets returns only them', () => {
  assert.deepEqual(stripHostCredentials({ E2B_API_KEY: 'k', WORCA_E2B_TEMPLATE: 't', PATH: '/bin' }), { PATH: '/bin' });
  assert.deepEqual(pickBackendSecrets({ E2B_API_KEY: 'k', PATH: '/bin' }), { E2B_API_KEY: 'k' });
});

test('stripHostCredentials removes the E2B client vars and WORCA_E2B_*: only the worca server reads them', () => {
  const e2b = { E2B_API_KEY: 'e2b_k', E2B_API_URL: 'http://localhost:3000', E2B_SANDBOX_URL: 'http://localhost:3002',
    E2B_ACCESS_TOKEN: 't', E2B_DOMAIN: 'd', E2B_DEBUG: 'false', WORCA_E2B_TEMPLATE: 'worca-agent' };
  assert.deepEqual(stripHostCredentials({ PATH: '/bin', WORCA_RUN_ID: 'r', ...e2b }), { PATH: '/bin', WORCA_RUN_ID: 'r' });
});

test('hostLookupNeeded: only App mode, an Azure credential, or (for pushes) push-as-person', async () => {
  await checkRows([
    { name: 'token / none modes: closed', run: () => {
      assert.equal(hostLookupNeeded({ env: {} }), false);
      assert.equal(hostLookupNeeded({ push: true, env: { GH_TOKEN: 'g' } }), false);
      assert.equal(hostLookupNeeded({ push: true, env: { WORCA_GH_READ_TOKEN: 'R', WORCA_GH_WRITE_TOKEN: 'W' } }), false);
    } },
    { name: 'Azure credential: open', run: () => {
      assert.equal(hostLookupNeeded({ env: { WORCA_ADO_TOKEN: 'a' } }), true);
      assert.equal(hostLookupNeeded({ env: { AZURE_DEVOPS_EXT_PAT: 'a' } }), true);
    } },
    { name: 'Bitbucket credential: open', run: () => {
      assert.equal(hostLookupNeeded({ env: { WORCA_BB_TOKEN: 'b' } }), true);
      assert.equal(hostLookupNeeded({ env: { WORCA_BB_READ_TOKEN: 'b' } }), true);
    } },
    { name: 'App mode: open', run: () => {
      assert.equal(hostLookupNeeded({ env: { WORCA_GH_APP_ID: '1', WORCA_GH_APP_KEY_B64: 'eA==' } }), true);
    } },
    { name: 'push-as-person: open for pushes only, and only with a broker', run: () => {
      const env = { WORCA_GH_AS_PERSON: 'required', WORCA_BROKER_URL: 'http://127.0.0.1:9' };
      assert.equal(hostLookupNeeded({ push: true, env }), true);
      assert.equal(hostLookupNeeded({ push: false, env }), false);
      assert.equal(hostLookupNeeded({ push: true, env: { WORCA_GH_AS_PERSON: 'required' } }), false, 'asPersonMode is null without a broker');
    } },
  ]);
});

test('githubOnlyEnv: the closed-gate env keeps the GitHub token and drops the Boards token (s4)', async () => {
  const r = await withEnv({ ...CLOSED_GATES, WORCA_GH_READ_TOKEN: undefined, WORCA_GH_WRITE_TOKEN: undefined,
    GH_TOKEN: 'ghp_x', WORCA_ADO_BOARDS_TOKEN: 'b', WORCA_BB_GIT_TOKEN: 'x' },
  () => githubOnlyEnv('write', { repo: null }));
  assert.equal(r.error, null);
  assert.equal(r.env.GH_TOKEN, 'ghp_x');
  assert.equal(r.env.WORCA_ADO_BOARDS_TOKEN, undefined);
  assert.equal(r.env.WORCA_BB_GIT_TOKEN, undefined, 'no Bitbucket helper variable on a GitHub-only env');
});

const EVERY = { PATH: '/bin', GH_TOKEN: 'g', WORCA_ADO_TOKEN: 'a', WORCA_ADO_BOARDS_TOKEN: 'ab', WORCA_BB_TOKEN: 'b', WORCA_BB_SERVER_TOKEN: 's',
  WORCA_JIRA_TOKEN: 'j', E2B_API_KEY: 'e', WORCA_E2B_TEMPLATE: 't' };

test("a variable that Worca looks for a code host's token in never reaches an agent", async () => {
  await checkRows([
    ['Azure DevOps', azureWorkItemsAuthHeader, 'WORCA_ADO_TOKEN'],
    ['Bitbucket', readBitbucketCredentials, 'WORCA_BB_TOKEN'],
    ['Bitbucket Server', readBitbucketServerCredentials, 'WORCA_BB_SERVER_TOKEN'],
  ].map(([name, lookUp, known]) => ({ name, run: () => {
    const asked = {};
    lookUp(new Proxy({}, { get: (_, variable) => { asked[variable] = 'secret'; } }));
    assert.equal(asked[known], 'secret', 'the look-up asks this environment');
    assert.deepEqual(stripHostCredentials({ PATH: '/bin', ...asked }), { PATH: '/bin' });
  } })));
});

test('stripAllForgesExcept keeps the keys of one forge and nothing else that is secret', async () => {
  await checkRows([
    ['github', { GH_TOKEN: 'g' }],
    ['azure', { WORCA_ADO_TOKEN: 'a', WORCA_ADO_BOARDS_TOKEN: 'ab' }],
    ['bitbucket', { WORCA_BB_TOKEN: 'b' }],
    ['bitbucket-server', { WORCA_BB_SERVER_TOKEN: 's' }],
    [null, {}],
  ].map(([forge, kept]) => ({ name: String(forge), run: () => assert.deepEqual(stripAllForgesExcept(forge, EVERY), { PATH: '/bin', ...kept }) })));
  assert.deepEqual(stripHostCredentials(EVERY), { PATH: '/bin' });
});

test('every git env drops the execution-backend keys too', async () => {
  const githubEnvImpl = async (role, o) => ({ env: { ...o.base }, error: null });
  const left = (env) => Object.keys(env).filter((k) => /E2B|JIRA/.test(k));
  await checkRows([
    ...['https://github.com/o/r.git', 'https://dev.azure.com/acme/Shop/_git/api', 'git@bitbucket.org:acme/api.git', 'https://gitlab.com/g/r.git'].map((url) => (
      { name: url, run: async () => assert.deepEqual(left((await gitEnvFor('read', url, { base: EVERY, githubEnvImpl })).env), []) })),
    { name: 'a Bitbucket Server', run: () => withEnv({ WORCA_BB_SERVER_HOSTS: 'bbs.example.com' }, async () => {
      const { env } = await gitEnvFor('read', 'https://bbs.example.com/scm/ops/api.git', { base: EVERY });
      assert.deepEqual(left(env), []);
      assert.equal(env.GIT_CONFIG_VALUE_1, 'Authorization: Bearer s');
    }) },
    { name: 'the host-blind GitHub env', run: () => withEnv({ ...CLOSED_GATES, WORCA_JIRA_TOKEN: 'j', E2B_API_KEY: 'e' }, async () =>
      assert.deepEqual(left((await githubOnlyEnv('read', { repo: null })).env), [])) },
  ]);
});

test("each forge's git settings follow the ones already there: an empty value first, then its own", async () => {
  const there = { PATH: '/bin', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.proxy', GIT_CONFIG_VALUE_0: 'p' };
  const pairs = (env) => Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
  const helper = (key, value) => [[key, ''], [key, value]];
  const BBS = 'http.https://bbs.example.com/.extraHeader';
  await checkRows([
    ['GitHub', (b) => credentialEnv('read', { ...b, GH_TOKEN: 'g' }), helper('credential.https://github.com.helper', GIT_CREDENTIAL_HELPER)],
    ['Azure DevOps', (b) => azureEnv('read', { ...b, WORCA_ADO_TOKEN: 'a' }), ADO_HELPER_KEYS.flatMap((k) => helper(k, ADO_GIT_CREDENTIAL_HELPER))],
    ['Bitbucket', (b) => bitbucketEnv('read', { ...b, WORCA_BB_TOKEN: 'b' }), helper(BB_HELPER_KEY, BB_GIT_CREDENTIAL_HELPER)],
    ['Bitbucket Server', (b) => bitbucketServerEnv('read', 'bbs.example.com', { ...b, WORCA_BB_SERVER_TOKEN: 's' }), helper(BBS, 'Authorization: Bearer s')],
  ].flatMap(([name, envOf, own]) => [
    { name, run: () => assert.deepEqual(pairs(envOf({ PATH: '/bin' })), own) },
    { name: `${name}, after a setting that is there`, run: () => assert.deepEqual(pairs(envOf(there)), [['http.proxy', 'p'], ...own]) },
    { name: `${name}: a count that is no number starts at 0`, run: () => assert.deepEqual(pairs(envOf({ PATH: '/bin', GIT_CONFIG_COUNT: 'x' })), own) },
  ]));
  const home = tmpDir('host-credentials-');
  const keys = ['core.hooksPath', 'core.fsmonitor', 'commit.gpgsign'];
  assert.deepEqual(pairs(withSafeGitConfig(there, home)).map(([k]) => k), ['http.proxy', ...keys]);
  await withEnv({ GIT_CONFIG_COUNT: undefined, WORCA_ROW: 'x' }, () => {
    const env = withSafeGitConfig(null, home);
    assert.equal(env.WORCA_ROW, 'x');
    assert.deepEqual(pairs(env).map(([k]) => k), keys);
  });
});

test('tokenMode: one token for both roles, or one per role with the shared one filling the gap', async () => {
  await checkRows([
    [[null, null, null], { mode: 'none', read: null, write: null }],
    [['s', null, null], { mode: 'single', read: 's', write: 's' }],
    [[null, 'r', null], { mode: 'split', read: 'r', write: null }],
    [[null, null, 'w'], { mode: 'split', read: null, write: 'w' }],
    [['s', 'r', null], { mode: 'split', read: 'r', write: 's' }],
    [['s', 'r', 'w'], { mode: 'split', read: 'r', write: 'w' }],
  ].map(([args, want]) => ({ name: JSON.stringify(args), run: () => assert.deepEqual(tokenMode(...args), want) })));
});

test("gh, which runs git itself, sees GitHub's credential and no other host's", { skip: process.platform === 'win32' && 'the stand-in gh is a shell script' }, async () => {
  const bin = tmpDir('host-credentials-gh-');
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nenv\n');
  chmodSync(join(bin, 'gh'), 0o755);
  const seen = async (env) => {
    const r = await gitInfo.defaultRun('gh', ['api', 'x'], env ? { env } : {});
    return Object.keys(EVERY).filter((k) => k !== 'PATH' && new RegExp(`^${k}=`, 'm').test(r.stdout));
  };
  await withEnv({ ...EVERY, PATH: `${bin}:${process.env.PATH}` }, async () => {
    assert.deepEqual(await seen({ ...process.env }), ['GH_TOKEN'], 'with the env the caller made');
    assert.deepEqual(await seen(), ['GH_TOKEN'], "with this process's own");
  });
});
