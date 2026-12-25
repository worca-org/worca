import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitEnvFor, stripHostCredentials, stripBackendSecrets, hostLookupNeeded, githubOnlyEnv, TRACKER_STRIP_ONLY_KEYS, isTrackerTokenKey, pickBackendSecrets } from '../src/core/host-credentials.mjs';
import { githubEnv, credentialEnv } from '../src/core/github-credentials.mjs';
import { azureEnv } from '../src/core/azure-credentials.mjs';
import { bitbucketEnv } from '../src/core/bitbucket-credentials.mjs';
import { bitbucketServerEnv } from '../src/core/bitbucket-server-credentials.mjs';
import '../src/core/exec-env/index.mjs';   // loads the registry, which registers each backend's secretEnv
import { checkRows } from './helpers/rows.mjs';
import { withEnv } from './helpers/with-env.mjs';

const NO_ADO = { WORCA_ADO_TOKEN: undefined, WORCA_ADO_READ_TOKEN: undefined, WORCA_ADO_WRITE_TOKEN: undefined, AZURE_DEVOPS_EXT_PAT: undefined,
  WORCA_BB_TOKEN: undefined, WORCA_BB_READ_TOKEN: undefined, WORCA_BB_WRITE_TOKEN: undefined,
  WORCA_GITLAB_TOKEN: undefined, WORCA_GITLAB_READ_TOKEN: undefined, WORCA_GITLAB_WRITE_TOKEN: undefined, WORCA_GITLAB_GIT_TOKEN: undefined,
  WORCA_GITLAB_HOSTS: undefined, WORCA_GITLAB_API_BASE: undefined };
/** Every ambient variable that opens a D6/D7/D20 host-lookup gate: Azure credentials, push-as-person, App mode. */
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

  // P3-T1: a gitlab.com remote is a GitLab host now, so it gets the GitLab credential helper.
  await withEnv({ WORCA_GITLAB_TOKEN: 'glpat_x', GH_TOKEN: undefined, GIT_CONFIG_COUNT: undefined }, async () => {
    const gl = await gitEnvFor('write', 'https://gitlab.com/g/r.git', { githubEnvImpl });
    assert.equal(gl.error, null);
    assert.equal(gl.env.WORCA_GITLAB_GIT_TOKEN, 'glpat_x');
    assert.equal(gl.env.GH_TOKEN, undefined, 'no GitHub key on a GitLab call');
    assert.equal(gl.env.MINTED, undefined, 'no GitHub mint for GitLab');
    assert.equal(seen.length, 1, 'no GitHub mint for GitLab');
    assert.equal(gl.env.GIT_CONFIG_KEY_0, 'credential.https://gitlab.com.helper');
    assert.equal(gl.env.GIT_CONFIG_VALUE_0, '', 'the empty value first clears the machine helpers');
    assert.equal(gl.env.GIT_CONFIG_KEY_1, 'credential.https://gitlab.com.helper');
    assert.match(gl.env.GIT_CONFIG_VALUE_1, /\$WORCA_GITLAB_GIT_TOKEN/, 'the helper reads the scoped token');
    assert.equal(gl.env.GIT_CONFIG_COUNT, '2');
  });
});

test('gitEnvFor classifies the host from the injected base, so an injected GitLab allow-list is honoured (M7)', async () => {
  const injected = { PATH: '/bin', WORCA_GITLAB_HOSTS: 'gitlab.example.com', WORCA_GITLAB_TOKEN: 'glpat_injected', GH_TOKEN: 'g' };
  // The process environment names no GitLab host: only the injected base does, so only the fix routes it to gitlab.
  await withEnv({ WORCA_GITLAB_HOSTS: undefined, WORCA_GITLAB_TOKEN: undefined, GH_TOKEN: undefined }, async () => {
    const r = await gitEnvFor('write', 'https://gitlab.example.com/g/r.git', { base: injected });
    assert.equal(r.error, null);
    assert.equal(r.env.WORCA_GITLAB_GIT_TOKEN, 'glpat_injected');
    assert.equal(r.env.GIT_CONFIG_KEY_0, 'credential.https://gitlab.example.com.helper');
    assert.equal(r.env.GH_TOKEN, undefined);
  });
});

test('gitEnvFor strips the execution-backend secrets from a GitLab remote\'s git child (M2)', async () => {
  // The registry is loaded above, so E2B_*/WORCA_E2B_*/WORCA_DOCKER_* count as backend secrets; a probe without it
  // sees isBackendSecret false and reports a false "no leak". The checkpoint's default branch stripped them.
  assert.deepEqual(stripBackendSecrets({ E2B_API_KEY: 'k', WORCA_DOCKER_TOKEN: 'd', PATH: '/bin' }), { PATH: '/bin' });
  await withEnv({ WORCA_GITLAB_TOKEN: 'glpat_x', E2B_API_KEY: 'e2b_k', WORCA_E2B_TEMPLATE: 'tpl',
    WORCA_DOCKER_TOKEN: 'dtok', GIT_CONFIG_COUNT: undefined }, async () => {
    const gl = await gitEnvFor('read', 'https://gitlab.com/g/r.git');
    assert.equal(gl.error, null);
    assert.equal(gl.env.WORCA_GITLAB_GIT_TOKEN, 'glpat_x', 'the GitLab helper is still attached');
    for (const k of ['E2B_API_KEY', 'WORCA_E2B_TEMPLATE', 'WORCA_DOCKER_TOKEN']) assert.equal(gl.env[k], undefined, k);
  });
});

test('gitEnvFor never hands a git child the raw WORCA_GITLAB_API_BASE, for every forge', async () => {
  // The base is configuration when well-formed, but its userinfo/query/fragment form carries a credential, and no
  // git child — for any host — needs a code host's REST base. The forge branches build their own env without
  // stripHostCredentials, so each one must drop it explicitly (major, cycle 6).
  const API = 'https://user:pass@gitlab.example.com/gitlab/api/v4';
  const injected = { PATH: '/bin', GH_TOKEN: 'g', WORCA_ADO_TOKEN: 'a', WORCA_BB_TOKEN: 'b',
    WORCA_BB_SERVER_HOSTS: 'bbs.example.com', WORCA_BB_SERVER_TOKEN: 's',
    WORCA_GITLAB_TOKEN: 'glpat_x', WORCA_GITLAB_HOSTS: 'gitlab.example.com', WORCA_GITLAB_API_BASE: API };
  for (const url of [
    'https://github.com/o/r.git',
    'https://dev.azure.com/acme/Shop/_git/api',
    'https://bitbucket.org/acme/api.git',
    'https://bbs.example.com/scm/ACME/api.git',
    'https://gitlab.example.com/gitlab/group/sub/project.git',
  ]) {
    const r = await gitEnvFor('read', url, { base: injected });
    assert.equal(r.error, null, url);
    assert.equal(r.env.WORCA_GITLAB_API_BASE, undefined, `${url} must not carry the raw API base`);
  }
});

test('the credential builders themselves drop the raw WORCA_GITLAB_API_BASE and the GitLab token', async () => {
  // The cycle-7 fix stripped the base at the gitEnvFor/readCred BRANCH level, but the builders those branches call
  // copy the base env verbatim, so a caller that builds its own env (plugin-repo, skills-registry, a cwd-less gh
  // child) still received it. The four sibling strips now drop the base too, so every builder output is clean.
  const API = 'https://user:pass@gitlab.example.com/gitlab/api/v4';
  const base = { PATH: '/bin', GH_TOKEN: 'g', WORCA_ADO_TOKEN: 'a', WORCA_BB_TOKEN: 'b',
    WORCA_BB_SERVER_HOSTS: 'bbs.example.com', WORCA_BB_SERVER_TOKEN: 's',
    WORCA_GITLAB_TOKEN: 'glpat_x', WORCA_GITLAB_HOSTS: 'gitlab.example.com', WORCA_GITLAB_API_BASE: API };
  const envs = {
    githubEnv: (await githubEnv('read', { base })).env,
    credentialEnv: credentialEnv('read', base),
    azureEnv: azureEnv('read', base),
    bitbucketEnv: bitbucketEnv('read', base),
    bitbucketServerEnv: bitbucketServerEnv('read', 'bbs.example.com', base),
  };
  for (const [name, env] of Object.entries(envs)) {
    assert.equal(env.WORCA_GITLAB_API_BASE, undefined, `${name} must not carry the raw API base`);
    assert.equal(env.WORCA_GITLAB_TOKEN, undefined, `${name} must not carry a GitLab credential`);
  }
});

test('gitEnvFor passes base to the GitHub env only when the caller gave one (runClone seam keeps {role, repo})', async () => {
  const seen = [];
  await gitEnvFor('read', 'https://github.com/acme/ok1.git', { githubEnvImpl: async (role, o) => { seen.push({ role, ...o }); return { env: {}, error: null }; } });
  assert.deepEqual(seen, [{ role: 'read', repo: 'acme/ok1' }]);
});

test('stripHostCredentials removes GitHub, Azure and Bitbucket keys, including the strip-only Boards token (M1)', () => {
  assert.deepEqual(stripHostCredentials({ ...base, WORCA_ADO_GIT_TOKEN: 'x', WORCA_GIT_TOKEN: 'y', WORCA_ADO_BOARDS_TOKEN: 'b', WORCA_BB_GIT_TOKEN: 'x', WORCA_BB_EMAIL: 'e' }), { PATH: '/bin' });
});

test('stripHostCredentials removes every GitLab credential key and the API base; the allow-list is configuration, kept', () => {
  // WORCA_GITLAB_API_BASE can carry a credential (gitlabApiBase refuses a userinfo/query/fragment form), and no
  // child needs the REST base, so it never reaches a spawn either. The host allow-list is just names: kept.
  assert.deepEqual(stripHostCredentials({ ...base, WORCA_GITLAB_TOKEN: 't', WORCA_GITLAB_READ_TOKEN: 'r', WORCA_GITLAB_WRITE_TOKEN: 'w',
    WORCA_GITLAB_GIT_TOKEN: 'g', WORCA_GITLAB_HOSTS: 'gitlab.example.com', WORCA_GITLAB_API_BASE: 'https://gitlab.example.com/gitlab/api/v4' }),
  { PATH: '/bin', WORCA_GITLAB_HOSTS: 'gitlab.example.com' });
});

test('stripHostCredentials ignores the case of a GitLab variable name (Windows, M3)', () => {
  // A lowercase spelling reads as the credential on win32, so the master strip must drop it too.
  assert.deepEqual(stripHostCredentials({ PATH: '/bin', worca_gitlab_token: 't', worca_gitlab_read_token: 'r',
    worca_gitlab_write_token: 'w', worca_gitlab_git_token: 'g', worca_gitlab_api_base: 'https://gitlab.example.com/api/v4?private_token=glpat-X',
    worca_gitlab_hosts: 'kept' }), { PATH: '/bin', worca_gitlab_hosts: 'kept' });
});

test('stripHostCredentials and every git env drop the strip-only tracker tokens (jira-source)', async () => {
  assert.ok(TRACKER_STRIP_ONLY_KEYS.includes('WORCA_JIRA_TOKEN'));
  // One variable per Jira profile: WORCA_JIRA_TOKEN and WORCA_JIRA_TOKEN_<NAME>, any case (Windows).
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
    { name: 'GitLab credential: open', run: () => {
      assert.equal(hostLookupNeeded({ env: { WORCA_GITLAB_TOKEN: 'g' } }), true);
      assert.equal(hostLookupNeeded({ env: { WORCA_GITLAB_READ_TOKEN: 'g' } }), true);
      assert.equal(hostLookupNeeded({ env: { WORCA_GITLAB_WRITE_TOKEN: 'g' } }), true);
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
  // CLOSED_GATES also clears push-as-person + broker and App mode; the split GitHub tokens are cleared
  // so an ambient WORCA_GH_WRITE_TOKEN cannot replace GH_TOKEN.
  const r = await withEnv({ ...CLOSED_GATES, WORCA_GH_READ_TOKEN: undefined, WORCA_GH_WRITE_TOKEN: undefined,
    GH_TOKEN: 'ghp_x', WORCA_ADO_BOARDS_TOKEN: 'b', WORCA_BB_GIT_TOKEN: 'x' },
  () => githubOnlyEnv('write', { repo: null }));
  assert.equal(r.error, null);
  assert.equal(r.env.GH_TOKEN, 'ghp_x');
  assert.equal(r.env.WORCA_ADO_BOARDS_TOKEN, undefined);
  assert.equal(r.env.WORCA_BB_GIT_TOKEN, undefined, 'no Bitbucket helper variable on a GitHub-only env');
});
