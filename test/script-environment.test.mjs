import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildEnvelope, envForShell, runScriptExecution, scriptBaseEnv } from '../src/core/graph/script-runner.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

const ctx = (over = {}) => ({
  node: { id: 'n_s', key: 'deploy', kind: 'script' }, executionId: 'x:n_s:1', ports: { inputs: [], outputs: [] },
  pipelineDir: tmpDir('worca-env-p-'), projectDir: tmpDir('worca-env-d-'), pipelineId: 'run-1', runCtx: {},
  script: { meta: { key: 'deploy', runtime: 'shell' }, command: 'true', params: { target: 'staging' } }, ...over,
});

const NEVER = {
  GitHub: ['GH_TOKEN', 'GITHUB_TOKEN', 'WORCA_GH_READ_TOKEN', 'WORCA_GH_WRITE_TOKEN', 'WORCA_GIT_TOKEN', 'WORCA_GH_APP_KEY_B64'],
  'Azure DevOps': ['WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_ADO_GIT_TOKEN', 'WORCA_ADO_BOARDS_TOKEN'],
  Bitbucket: ['WORCA_BB_TOKEN', 'WORCA_BB_READ_TOKEN', 'WORCA_BB_WRITE_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER'],
  'the sandbox provider': ['E2B_API_KEY', 'E2B_API_URL', 'E2B_SANDBOX_URL', 'WORCA_E2B_TEMPLATE'],
  'a proxy with a login': ['HTTPS_PROXY', 'ALL_PROXY'],
};
const PRIVATE = ['DATABASE_URL', 'AWS_SECRET_ACCESS_KEY'];
const WINDOWS = ['SYSTEMROOT', 'COMSPEC', 'PATHEXT'];
const CROWD = {
  ...Object.fromEntries([...Object.values(NEVER).flat(), ...PRIVATE, ...WINDOWS, 'LISTED'].map((k) => [k, 'x'])),
  HTTPS_PROXY: 'http://ACME%5Cjdoe:s3cret@proxy.example:8080', ALL_PROXY: 'http://u:s3cret@proxy.example:8080',
  https_proxy: undefined, all_proxy: undefined, HTTP_PROXY: undefined, http_proxy: undefined,
};
const listed = [...Object.values(NEVER).flat(), 'LISTED'];

test('what a script may find in its environment: one table', () => withEnv(CROWD, async () => {
  const seen = (claudeOpts, platform) => envForShell(buildEnvelope(ctx()), scriptBaseEnv(claudeOpts, platform));
  const present = (env, names) => names.filter((k) => k in env);
  const open = seen({});
  const clean = seen({ envScrub: true, envAllowlist: listed }, 'linux');
  const windows = seen({ envScrub: true }, 'win32');
  await checkRows([
    ...Object.entries(NEVER).flatMap(([whose, names]) => [
      { name: `${whose}, whole environment`, run: () => assert.deepEqual(present(open, names), []) },
      { name: `${whose}, clean environment, even when listed`, run: () => assert.deepEqual(present(clean, names), []) },
    ]),
    { name: 'the whole environment lets the rest through', run: () => assert.deepEqual(present(open, [...PRIVATE, 'LISTED']), [...PRIVATE, 'LISTED']) },
    { name: 'the clean environment lets only the listed name through', run: () => assert.deepEqual(present(clean, [...PRIVATE, ...WINDOWS, 'LISTED']), ['LISTED']) },
    { name: 'on Windows also what a program needs to start', run: () => assert.deepEqual(present(windows, [...PRIVATE, ...WINDOWS, 'LISTED']), WINDOWS) },
    { name: 'what Worca tells a script is always there', run: () => {
      for (const env of [open, clean, windows]) assert.deepEqual([env.WORCA_RUN_ID, env.WORCA_PARAM_TARGET, env.PATH !== undefined], ['run-1', 'staging', true]);
    } },
    { name: 'a key a person typed is in the environment and in no saved file', run: async () => {
      let env = null;
      const typed = ctx({ runCtx: { secretEnv: { DEPLOY_KEY: 'typed-by-a-person' } },
        execEnv: { remote: true, kind: 'e2b', envFor: (e) => { env = e; throw new Error('stop before the script starts'); } } });
      await assert.rejects(runScriptExecution(typed));
      assert.equal(env.DEPLOY_KEY, 'typed-by-a-person');
      const files = readdirSync(typed.pipelineDir, { recursive: true }).map((f) => join(typed.pipelineDir, f)).filter((f) => statSync(f).isFile());
      assert.ok(files.includes(env.WORCA_ENVELOPE), 'the file with the inputs was saved');
      for (const f of files) assert.ok(!readFileSync(f, 'utf8').includes('typed-by-a-person'), f);
    } },
  ]);
}));
