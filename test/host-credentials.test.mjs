import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripHostCredentials } from '../src/core/host-credentials.mjs';
import '../src/core/exec-env/index.mjs';
import { checkRows } from './helpers/rows.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { composeSpawnEnv } from '../src/core/engines/spawn.mjs';
import { scriptBaseEnv } from '../src/core/graph/script-runner.mjs';
import { pluginChildSpawn } from '../src/core/plugin-shim.mjs';
import { terminalEnv } from '../src/core/terminal/context.mjs';
import { askCommandEnv } from '../src/core/ask/command-policy.mjs';
import { sealBrokerSecret } from '../src/core/broker-client.mjs';
import { sealEgressSecret } from '../src/core/egress-sidecar-client.mjs';
import { azureWorkItemsAuthHeader } from '../src/core/azure-credentials.mjs';
import { readBitbucketCredentials } from '../src/core/bitbucket-credentials.mjs';
import { readBitbucketServerCredentials } from '../src/core/bitbucket-server-credentials.mjs';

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

const WORCA_SECRETS = ['GH_TOKEN', 'GITHUB_TOKEN', 'WORCA_GH_WRITE_TOKEN', 'WORCA_ADO_TOKEN', 'WORCA_ADO_GIT_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_BB_TOKEN', 'WORCA_BB_GIT_TOKEN',
  'WORCA_BB_SERVER_TOKEN', 'WORCA_JIRA_TOKEN', 'E2B_API_KEY', 'WORCA_BROKER_SECRET', 'WORCA_EGRESS_SECRET'];
const CLOUD_KEYS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_API_KEY', 'AZURE_CLIENT_SECRET'];
const LOGIN = 'http://bob:hidden@proxy.example:8080';
const PLAIN = 'http://proxy.example:8080';
const HOST_HOME = '/live/worca';
const ANY_NAME = [...WORCA_SECRETS, ...CLOUD_KEYS, 'HTTPS_PROXY', 'ALL_PROXY', 'WORCA_HOME'];

test('no program that Worca starts for an agent sees a secret of Worca, scrub on or off', async () => {
  const scrubs = [['no scrub', {}, CLOUD_KEYS], ['scrub', { envScrub: true }, []], ['scrub with every name allowed', { envScrub: true, envAllowlist: ANY_NAME }, CLOUD_KEYS]];
  const programs = [
    ...scrubs.map(([how, o, cloud]) => ({ name: `agent, ${how}`, build: () => composeSpawnEnv(o).env, cloud })),
    ...scrubs.map(([how, o, cloud]) => ({ name: `script card, ${how}`, build: () => scriptBaseEnv(o), cloud, ownHome: true })),
    { name: 'terminal of the chat', build: () => terminalEnv({ base: askCommandEnv(), sessionId: 't', mode: 'pty', cwd: '/w', agent: true }), cloud: [], login: PLAIN },
    { name: 'plugin', build: () => pluginChildSpawn(['child.mjs']).options.env, cloud: [] },
  ];
  await checkRows(programs.flatMap(({ name, build, cloud, ownHome, login = LOGIN }) => [...new Set([login, PLAIN])].map((proxy) => ({ name: `${name}, ${proxy}`, run: () => withEnv({
    ...Object.fromEntries([...WORCA_SECRETS, ...CLOUD_KEYS].map((k) => [k, `hidden-${k}`])), WORCA_BROKER_SECRET_FILE: undefined, WORCA_EGRESS_SECRET_FILE: undefined,
    HTTPS_PROXY: proxy, HTTP_PROXY: undefined, https_proxy: undefined, http_proxy: undefined, ALL_PROXY: proxy, NO_PROXY: 'intranet.example', WORCA_HOME: HOST_HOME,
  }, () => {
    sealBrokerSecret(); sealEgressSecret();
    const env = build();
    assert.deepEqual(Object.keys(env).filter((k) => env[k].includes('hidden')).sort(), [...cloud].sort());
    if (!ownHome) assert.notEqual(env.WORCA_HOME, HOST_HOME);
    assert.deepEqual([env.PATH, env.HOME, env.NO_PROXY, env.HTTPS_PROXY], [process.env.PATH, process.env.HOME, 'intranet.example', proxy === PLAIN ? PLAIN : undefined]);
  }) }))));
});
