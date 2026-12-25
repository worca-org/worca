// test/gitlab-credentials.test.mjs — GitLab credentials: the modes, the host-scoped git helper, the REST
// header, and the self-managed API/web base. No network, no git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GITLAB_CREDENTIAL_KEYS, GITLAB_HOSTS_KEY, GITLAB_API_BASE_KEY, gitlabHosts, isGitlabHostAllowed,
  gitlabApiBase, gitlabWebBase, gitlabWebPrefix, sanitisedGitlabApiBase, readGitlabCredentials, gitlabDoctorLine, withGitlabToken, gitlabEnv, gitlabAuthHeader,
  stripGitlabCredentials, stripGitlabApiBase,
} from '../src/core/gitlab-credentials.mjs';
import { checkRows } from './helpers/rows.mjs';
import { withEnv } from './helpers/with-env.mjs';

const HOST = 'gitlab.example.com';
// Every GitLab token family the shared source knows (src/core/mcp-secrets.mjs), one per row.
const GITLAB_FAMILIES = ['glpat', 'gldt', 'glrt', 'glptt', 'glcbt', 'glimt', 'glft', 'glsoat', 'glffct', 'gloas', 'glagent'];
const HELPER = '!f() { test "$1" = get || exit 0; echo username=oauth2; echo "password=$WORCA_GITLAB_GIT_TOKEN"; }; f';

test('readGitlabCredentials: none, single and split modes', async () => {
  await checkRows([
    { name: 'nothing set', run: () => assert.deepEqual(readGitlabCredentials({}), { mode: 'none', read: null, write: null }) },
    { name: 'single token covers both roles (trimmed)', run: () => {
      assert.deepEqual(readGitlabCredentials({ WORCA_GITLAB_TOKEN: ' t ' }), { mode: 'single', read: 't', write: 't' });
    } },
    { name: 'either split token selects split mode; a role left unset stays null', run: () => {
      assert.deepEqual(readGitlabCredentials({ WORCA_GITLAB_READ_TOKEN: 'r' }), { mode: 'split', read: 'r', write: null });
      assert.deepEqual(readGitlabCredentials({ WORCA_GITLAB_WRITE_TOKEN: 'w' }), { mode: 'split', read: null, write: 'w' });
    } },
    { name: 'split roles fall back to the single token', run: () => {
      assert.deepEqual(readGitlabCredentials({ WORCA_GITLAB_TOKEN: 't', WORCA_GITLAB_WRITE_TOKEN: 'w' }), { mode: 'split', read: 't', write: 'w' });
    } },
    { name: 'defaults to the process environment', run: () => withEnv({
      WORCA_GITLAB_TOKEN: 'envt', WORCA_GITLAB_READ_TOKEN: undefined, WORCA_GITLAB_WRITE_TOKEN: undefined,
    }, () => assert.deepEqual(readGitlabCredentials(), { mode: 'single', read: 'envt', write: 'envt' })) },
  ]);
});

test('gitlabHosts: comma, semicolon and whitespace separated, lower-cased; empty when unset', async () => {
  await checkRows([
    { name: 'the key name', run: () => assert.equal(GITLAB_HOSTS_KEY, 'WORCA_GITLAB_HOSTS') },
    { name: 'unset → empty', run: () => assert.deepEqual([...gitlabHosts({})], []) },
    { name: 'splits, trims and lower-cases', run: () => assert.deepEqual(
      [...gitlabHosts({ WORCA_GITLAB_HOSTS: 'GitLab.Example.com, gitlab.corp ; other.example  ' })],
      ['gitlab.example.com', 'gitlab.corp', 'other.example']) },
  ]);
});

test('gitlabDoctorLine: token presence and allow-listed hosts, never a token value', async () => {
  const NO_HOSTS = '; self-managed hosts: none (gitlab.com only)';
  const NO_TOKEN = 'GitLab: no token set (set WORCA_GITLAB_TOKEN, or WORCA_GITLAB_READ_TOKEN / WORCA_GITLAB_WRITE_TOKEN)';
  await checkRows([
    { name: 'nothing set', run: () => assert.equal(gitlabDoctorLine({}), `${NO_TOKEN}${NO_HOSTS}`) },
    { name: 'one token', run: () => assert.equal(gitlabDoctorLine({ WORCA_GITLAB_TOKEN: 'glpat-secret' }),
      `GitLab: token set (WORCA_GITLAB_TOKEN)${NO_HOSTS}`) },
    { name: 'a blank token is not set', run: () => assert.equal(gitlabDoctorLine({ WORCA_GITLAB_TOKEN: '   ' }), `${NO_TOKEN}${NO_HOSTS}`) },
    { name: 'the split pair', run: () => assert.equal(gitlabDoctorLine({ WORCA_GITLAB_READ_TOKEN: 'r', WORCA_GITLAB_WRITE_TOKEN: 'w' }),
      `GitLab: tokens set (WORCA_GITLAB_READ_TOKEN, WORCA_GITLAB_WRITE_TOKEN)${NO_HOSTS}`) },
    { name: 'a read-only split names the missing write token', run: () => assert.equal(gitlabDoctorLine({ WORCA_GITLAB_READ_TOKEN: 'r' }),
      `GitLab: token set (WORCA_GITLAB_READ_TOKEN); split mode is incomplete: WORCA_GITLAB_WRITE_TOKEN is not set${NO_HOSTS}`) },
    { name: 'a write-only split names the missing read token', run: () => assert.equal(gitlabDoctorLine({ WORCA_GITLAB_WRITE_TOKEN: 'w' }),
      `GitLab: token set (WORCA_GITLAB_WRITE_TOKEN); split mode is incomplete: WORCA_GITLAB_READ_TOKEN is not set${NO_HOSTS}`) },
    { name: 'a complete split alongside the single token carries no hint', run: () => assert.equal(
      gitlabDoctorLine({ WORCA_GITLAB_TOKEN: 't', WORCA_GITLAB_READ_TOKEN: 'r', WORCA_GITLAB_WRITE_TOKEN: 'w' }),
      `GitLab: tokens set (WORCA_GITLAB_TOKEN, WORCA_GITLAB_READ_TOKEN, WORCA_GITLAB_WRITE_TOKEN)${NO_HOSTS}`) },
    { name: 'hosts are split, lower-cased and sorted', run: () => assert.equal(
      gitlabDoctorLine({ WORCA_GITLAB_READ_TOKEN: 'r', WORCA_GITLAB_WRITE_TOKEN: 'w', WORCA_GITLAB_HOSTS: 'GitLab.Example.com, zulu.example; alpha.example' }),
      'GitLab: tokens set (WORCA_GITLAB_READ_TOKEN, WORCA_GITLAB_WRITE_TOKEN); self-managed hosts: alpha.example, gitlab.example.com, zulu.example') },
    { name: 'a blank host list reads as none', run: () => assert.equal(
      gitlabDoctorLine({ WORCA_GITLAB_HOSTS: '  ' }), `${NO_TOKEN}${NO_HOSTS}`) },
    { name: 'no line ever carries a token value or fragment', run: () => {
      for (const env of [{}, { WORCA_GITLAB_TOKEN: 'glpat-secret' },
        { WORCA_GITLAB_READ_TOKEN: 'glpat-read-secret', WORCA_GITLAB_WRITE_TOKEN: 'glpat-write-secret' }]) {
        const line = gitlabDoctorLine(env);
        assert.equal(line.includes('glpat'), false, line);
        assert.equal(line.includes('secret'), false, line);
      }
    } },
    { name: 'defaults to the process environment', run: () => withEnv({
      WORCA_GITLAB_TOKEN: 'envt', WORCA_GITLAB_READ_TOKEN: undefined, WORCA_GITLAB_WRITE_TOKEN: undefined, WORCA_GITLAB_HOSTS: undefined,
    }, () => assert.equal(gitlabDoctorLine(), `GitLab: token set (WORCA_GITLAB_TOKEN)${NO_HOSTS}`)) },
  ]);
});

test('stripGitlabCredentials removes all four keys and keeps everything else', () => {
  assert.deepEqual([...GITLAB_CREDENTIAL_KEYS],
    ['WORCA_GITLAB_TOKEN', 'WORCA_GITLAB_READ_TOKEN', 'WORCA_GITLAB_WRITE_TOKEN', 'WORCA_GITLAB_GIT_TOKEN']);
  assert.deepEqual(stripGitlabCredentials({
    PATH: '/bin', WORCA_GITLAB_TOKEN: 't', WORCA_GITLAB_READ_TOKEN: 'r', WORCA_GITLAB_WRITE_TOKEN: 'w',
    WORCA_GITLAB_GIT_TOKEN: 'g', WORCA_GITLAB_HOSTS: 'h', WORCA_GITLAB_API_BASE: 'b',
  }), { PATH: '/bin', WORCA_GITLAB_HOSTS: 'h', WORCA_GITLAB_API_BASE: 'b' });
});

test('the GitLab strips ignore case: Windows environment names are case-insensitive (M3)', () => {
  // A non-canonically spelled variable still reads as WORCA_GITLAB_TOKEN on win32 (Node's lookup is
  // case-insensitive), so deleting only the exact-case key would let the PAT reach an agent spawn.
  assert.deepEqual(stripGitlabCredentials({
    PATH: '/bin', worca_gitlab_token: 't', Worca_Gitlab_Read_Token: 'r', worca_gitlab_write_token: 'w',
    worca_gitlab_git_token: 'g', worca_gitlab_hosts: 'kept',
  }), { PATH: '/bin', worca_gitlab_hosts: 'kept' });
  assert.deepEqual(stripGitlabApiBase({
    PATH: '/bin', worca_gitlab_api_base: 'https://gitlab.example.com/api/v4?private_token=glpat-X', Worca_Gitlab_Api_Base: 'y',
  }), { PATH: '/bin' });
});

test('isGitlabHostAllowed: gitlab.com always, a self-managed host only from the allow-list', () => {
  const env = { WORCA_GITLAB_HOSTS: 'gitlab.example.com' };
  assert.equal(isGitlabHostAllowed('gitlab.com', env), true);
  assert.equal(isGitlabHostAllowed('GitLab.com', env), true);
  assert.equal(isGitlabHostAllowed('gitlab.example.com', env), true);
  assert.equal(isGitlabHostAllowed('GITLAB.example.com', env), true);
  assert.equal(isGitlabHostAllowed('gitlab.other.com', env), false);
  assert.equal(isGitlabHostAllowed(undefined, env), false);
  assert.equal(isGitlabHostAllowed(42, env), false);
});

test('gitlabAuthHeader: PRIVATE-TOKEN for any GitLab access token family, Bearer for a genuine OAuth token, null without one', async () => {
  await checkRows([
    // Every family the shared GITLAB_TOKEN_FAMILIES source knows is an access token, not an OAuth bearer.
    ...['glpat', 'gldt', 'glrt', 'glptt', 'glcbt', 'glimt', 'glft', 'glsoat', 'glffct', 'gloas', 'glagent'].map((family) => ({
      name: `${family}- access token family → PRIVATE-TOKEN`, run: () => assert.deepEqual(
        gitlabAuthHeader('read', { WORCA_GITLAB_TOKEN: `${family}-abc123` }), { 'PRIVATE-TOKEN': `${family}-abc123` }),
    })),
    { name: 'write role uses the write token', run: () => assert.deepEqual(
      gitlabAuthHeader('write', { WORCA_GITLAB_READ_TOKEN: 'glpat-r', WORCA_GITLAB_WRITE_TOKEN: 'glsoat-w' }), { 'PRIVATE-TOKEN': 'glsoat-w' }) },
    { name: 'OAuth token', run: () => assert.deepEqual(
      gitlabAuthHeader('write', { WORCA_GITLAB_WRITE_TOKEN: 'oauth-xyz' }), { authorization: 'Bearer oauth-xyz' }) },
    { name: 'no token for the role', run: () => assert.equal(gitlabAuthHeader('write', { WORCA_GITLAB_READ_TOKEN: 'glpat-r' }), null) },
    { name: 'nothing set', run: () => assert.equal(gitlabAuthHeader('read', {}), null) },
  ]);
});

test('withGitlabToken: two GIT_CONFIG entries scoped to the host, the token in the helper variable', async () => {
  await checkRows([
    { name: 'raises the count by two and writes the reset then the helper', run: () => {
      const env = withGitlabToken({ GIT_CONFIG_COUNT: '3', WORCA_GITLAB_TOKEN: 'old' }, 'tok', HOST);
      assert.equal(env.GIT_CONFIG_COUNT, '5');
      assert.equal(env.GIT_CONFIG_KEY_3, `credential.https://${HOST}.helper`);
      assert.equal(env.GIT_CONFIG_VALUE_3, '', 'the empty reset entry comes first');
      assert.equal(env.GIT_CONFIG_KEY_4, `credential.https://${HOST}.helper`);
      assert.equal(env.GIT_CONFIG_VALUE_4, HELPER);
      assert.equal(env.WORCA_GITLAB_GIT_TOKEN, 'tok');
      assert.equal(env.WORCA_GITLAB_TOKEN, undefined, 'the deployment token never survives beside the helper');
    } },
    { name: 'no token → the stripped env only, no config at all', run: () => {
      const env = withGitlabToken({ PATH: '/bin', WORCA_GITLAB_TOKEN: 'old' }, null, HOST);
      assert.deepEqual(env, { PATH: '/bin' });
      assert.equal(env.GIT_CONFIG_COUNT, undefined);
    } },
    { name: 'no host → no helper', run: () => assert.deepEqual(withGitlabToken({ PATH: '/bin' }, 'tok', null), { PATH: '/bin' }) },
  ]);
});

test('gitlabEnv: every other host credential stripped, the helper scoped to the given host', async () => {
  const base = { PATH: '/bin', GH_TOKEN: 'g', WORCA_GIT_TOKEN: 'gt', WORCA_ADO_TOKEN: 'a', WORCA_ADO_GIT_TOKEN: 'ag',
    WORCA_BB_TOKEN: 'b', WORCA_BB_GIT_TOKEN: 'bg', WORCA_BB_GIT_USER: 'bu', WORCA_BB_SERVER_TOKEN: 's',
    WORCA_GITLAB_TOKEN: 'gl', WORCA_GITLAB_GIT_TOKEN: 'stale' };
  await checkRows([
    { name: 'write: no other host key survives, the helper names exactly this host', run: () => {
      const env = gitlabEnv('write', HOST, base);
      for (const k of ['GH_TOKEN', 'WORCA_GIT_TOKEN', 'WORCA_ADO_TOKEN', 'WORCA_ADO_GIT_TOKEN', 'WORCA_BB_TOKEN',
        'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER', 'WORCA_BB_SERVER_TOKEN', 'WORCA_GITLAB_TOKEN']) {
        assert.equal(env[k], undefined, k);
      }
      assert.equal(env.GIT_CONFIG_COUNT, '2');
      assert.equal(env.GIT_CONFIG_KEY_0, `credential.https://${HOST}.helper`);
      assert.equal(env.GIT_CONFIG_VALUE_0, '');
      assert.equal(env.GIT_CONFIG_KEY_1, `credential.https://${HOST}.helper`);
      assert.equal(env.GIT_CONFIG_VALUE_1, HELPER);
      assert.equal(env.WORCA_GITLAB_GIT_TOKEN, 'gl', 'the role token is the helper variable');
      assert.equal(env.PATH, '/bin', 'everything else is kept');
    } },
    { name: 'read takes the read token, write the write token', run: () => {
      const env = { WORCA_GITLAB_READ_TOKEN: 'r', WORCA_GITLAB_WRITE_TOKEN: 'w' };
      assert.equal(gitlabEnv('read', HOST, env).WORCA_GITLAB_GIT_TOKEN, 'r');
      assert.equal(gitlabEnv('write', HOST, env).WORCA_GITLAB_GIT_TOKEN, 'w');
    } },
    { name: 'another host gets its own scoped key', run: () => {
      assert.equal(gitlabEnv('read', 'gitlab.com', { WORCA_GITLAB_READ_TOKEN: 'r' }).GIT_CONFIG_KEY_0, 'credential.https://gitlab.com.helper');
    } },
  ]);
});

test('gitlabApiBase / gitlabWebBase / gitlabWebPrefix: root and sub-path', async () => {
  await checkRows([
    { name: 'the key name', run: () => assert.equal(GITLAB_API_BASE_KEY, 'WORCA_GITLAB_API_BASE') },
    { name: 'unset → the host root', run: () => {
      assert.equal(gitlabApiBase(HOST, {}), `https://${HOST}/api/v4`);
      assert.equal(gitlabWebBase(HOST, {}), `https://${HOST}`);
      assert.deepEqual(gitlabWebPrefix(HOST, {}), []);
    } },
    { name: 'a setting for another host is ignored', run: () => {
      const env = { WORCA_GITLAB_API_BASE: 'https://elsewhere.example.com/gitlab/api/v4' };
      assert.equal(gitlabApiBase(HOST, env), `https://${HOST}/api/v4`);
      assert.equal(gitlabWebBase(HOST, env), `https://${HOST}`);
      assert.deepEqual(gitlabWebPrefix(HOST, env), []);
    } },
    { name: 'a sub-path without /api/v4 gains it; the host match ignores case', run: () => {
      const env = { WORCA_GITLAB_API_BASE: `https://${HOST}/gitlab` };
      assert.equal(gitlabApiBase(HOST.toUpperCase(), env), `https://${HOST}/gitlab/api/v4`);
    } },
    { name: 'both https://host/gitlab and https://host/gitlab/api/v4 give the sub-path base', run: () => {
      for (const value of [`https://${HOST}/gitlab`, `https://${HOST}/gitlab/api/v4`, `https://${HOST}/gitlab/api/v4/`]) {
        const env = { WORCA_GITLAB_API_BASE: value };
        assert.equal(gitlabApiBase(HOST, env), `https://${HOST}/gitlab/api/v4`, value);
        assert.equal(gitlabWebBase(HOST, env), `https://${HOST}/gitlab`, value);
        assert.deepEqual(gitlabWebPrefix(HOST, env), ['gitlab'], value);
      }
    } },
    { name: 'a malformed value never throws', run: () => {
      assert.equal(gitlabApiBase(HOST, { WORCA_GITLAB_API_BASE: 'not a url' }), `https://${HOST}/api/v4`);
    } },
    { name: 'a non-https value is rebuilt as https and keeps the install path (a base never downgrades the scheme)', run: () => {
      const env = { WORCA_GITLAB_API_BASE: `http://${HOST}/gitlab/api/v4` };
      assert.equal(gitlabApiBase(HOST, env), `https://${HOST}/gitlab/api/v4`);
      assert.equal(gitlabWebBase(HOST, env), `https://${HOST}/gitlab`);
      assert.deepEqual(gitlabWebPrefix(HOST, env), ['gitlab']);
    } },
    { name: 'a query is dropped; the base stays https', run: () => {
      const env = { WORCA_GITLAB_API_BASE: `https://${HOST}/api/v4?private_token=glpat-SECRETVALUE` };
      assert.equal(gitlabApiBase(HOST, env), `https://${HOST}/api/v4`);
      assert.equal(gitlabWebBase(HOST, env), `https://${HOST}`);
      assert.deepEqual(gitlabWebPrefix(HOST, env), []);
    } },
    { name: 'userinfo and a fragment are dropped but the install path is kept', run: () => {
      for (const value of [
        `https://user:pass@${HOST}/gitlab/api/v4`,
        `https://${HOST}/gitlab/api/v4#frag`,
      ]) {
        const env = { WORCA_GITLAB_API_BASE: value };
        assert.equal(gitlabApiBase(HOST, env), `https://${HOST}/gitlab/api/v4`, value);
        assert.equal(gitlabWebBase(HOST, env), `https://${HOST}/gitlab`, value);
        assert.deepEqual(gitlabWebPrefix(HOST, env), ['gitlab'], value);
      }
    } },
    { name: 'a ported base drops the port but keeps the install path (the portless credential-helper key still matches)', run: () => {
      const accepted = { WORCA_GITLAB_API_BASE: `https://${HOST}/gitlab/api/v4` };
      const ported = { WORCA_GITLAB_API_BASE: `https://${HOST}:8443/gitlab/api/v4` };
      assert.equal(gitlabApiBase(HOST, ported), `https://${HOST}/gitlab/api/v4`);
      assert.equal(gitlabWebBase(HOST, ported), `https://${HOST}/gitlab`);
      assert.deepEqual(gitlabWebPrefix(HOST, ported), ['gitlab']);
      // the derived identity is the same whether the base was accepted or refused for its port
      assert.deepEqual(
        [gitlabWebBase(HOST, ported), gitlabWebPrefix(HOST, ported)],
        [gitlabWebBase(HOST, accepted), gitlabWebPrefix(HOST, accepted)]);
    } },
    { name: 'a base whose only non-api path segment is a token falls back to the host root, for every GitLab token family (a base is not a secret carrier)', run: () => {
      for (const token of GITLAB_FAMILIES) {
        for (const value of [
          `https://${HOST}/${token}-ABCDEFGHIJKLMNOPQRST/api/v4`,
          `https://${HOST}/${token}-ABCDEFGHIJKLMNOPQRST`,
        ]) {
          const env = { WORCA_GITLAB_API_BASE: value };
          assert.equal(gitlabApiBase(HOST, env), `https://${HOST}/api/v4`, value);
          assert.equal(gitlabWebBase(HOST, env), `https://${HOST}`, value);
          assert.deepEqual(gitlabWebPrefix(HOST, env), [], value);
        }
      }
    } },
    { name: 'a token-shaped segment is dropped but the install path is kept, so the identity matches an accepted base (M3)', run: () => {
      const accepted = { WORCA_GITLAB_API_BASE: `https://${HOST}/gitlab/api/v4` };
      for (const token of GITLAB_FAMILIES) {
        const env = { WORCA_GITLAB_API_BASE: `https://${HOST}/${token}-ABCDEFGHIJKLMNOPQRST/gitlab/api/v4` };
        assert.equal(gitlabApiBase(HOST, env), `https://${HOST}/gitlab/api/v4`, token);
        assert.equal(gitlabWebBase(HOST, env), `https://${HOST}/gitlab`, token);
        assert.deepEqual(gitlabWebPrefix(HOST, env), ['gitlab'], token);
        assert.deepEqual([gitlabWebBase(HOST, env), gitlabWebPrefix(HOST, env)],
          [gitlabWebBase(HOST, accepted), gitlabWebPrefix(HOST, accepted)], token);
      }
    } },
  ]);
});

test('sanitisedGitlabApiBase: the credential-free base an engine adapter may restore after the spawn strip (M2)', async () => {
  await checkRows([
    { name: 'absent or blank → null (the strip stays in place)', run: () => {
      assert.equal(sanitisedGitlabApiBase(undefined), null);
      assert.equal(sanitisedGitlabApiBase('  '), null);
    } },
    { name: 'a well-formed base is idempotent and gains /api/v4', run: () => {
      assert.equal(sanitisedGitlabApiBase(`https://${HOST}/gitlab/api/v4`), `https://${HOST}/gitlab/api/v4`);
      assert.equal(sanitisedGitlabApiBase(`https://${HOST}/gitlab`), `https://${HOST}/gitlab/api/v4`);
    } },
    { name: 'a credential-bearing form is rebuilt without the credential', run: () => {
      const out = sanitisedGitlabApiBase(`https://user:glpat-RAWTOKEN@${HOST}:8443/gitlab/api/v4?private_token=glpat-RAWTOKEN#frag`);
      assert.equal(out, `https://${HOST}/gitlab/api/v4`);
      assert.equal(out.includes('RAWTOKEN'), false);
    } },
    { name: 'a malformed value → null, never a throw', run: () => {
      assert.equal(sanitisedGitlabApiBase('not a url'), null);
    } },
  ]);
});

test('readGitlabCredentials tolerates a missing env (null), like the sibling credential readers', () => {
  assert.deepEqual(readGitlabCredentials(null), { mode: 'none', read: null, write: null });
});
