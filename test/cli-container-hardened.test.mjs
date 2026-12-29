import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { useTempHome } from './helpers/temp-home.mjs';
import { postureRows } from '../src/cli/container-hardened.mjs';
import { DEFAULT_ALLOW } from '../src/core/egress-proxy.mjs';

useTempHome(after);

const running = { Running: true };
function box(over = {}) {
  const worcaEnv = { WORCA_DATA_DIR: '/data', WORCA_BROKER_URL: 'http://broker:8080', HTTPS_PROXY: 'http://egress:3128', HTTP_PROXY: 'http://egress:3128', ANTHROPIC_API_KEY: '', ...(over.worcaEnv || {}) };
  return {
    containers: {
      worca: { State: running, Config: { Env: Object.entries(worcaEnv).map(([k, v]) => `${k}=${v}`) }, NetworkSettings: { Networks: { 'worca-hardened_internal': {} , ...(over.nets || {}) } },
        Mounts: [{ Type: 'volume', Destination: '/data', RW: true }, ...(over.mounts || [])] },
      broker: { State: over.brokerDown ? { Running: false } : running, Config: { Env: ['WORCA_BROKER_MODE=single'] } },
      egress: { State: running, Config: { Env: ['WORCA_EGRESS_ALLOWLIST=1'] } },
      ui: { State: running, Config: { Env: [] } },
    },
    networks: [{ Name: 'worca-hardened_internal', Internal: true }, { Name: 'worca-hardened_default', Internal: false }],
    sidecar: 'sidecar' in over ? over.sidecar : { state: 'not-configured', policy: { mode: 'allowlist', allow: [...DEFAULT_ALLOW] } },
    logs: over.logs ?? "worca-entrypoint: agents run as worca-agent; they cannot read worca's settings, database or environment\n[worca-ui] credentials: broker single, slots anthropic\n",
  };
}

test('posture: each protection that is off says so', () => {
  const noLogin = { state: 'needs-login', upstream: 'proxy:8080', policy: { mode: 'allowlist' } };
  const rows = [
    ['agents', {}, 'on'],
    ['agents', { logs: 'worca-entrypoint: cannot start commands as worca-agent (sudo refused); agents run as worca instead\n[worca-ui] credentials: broker single' }],
    ['agents', { logs: '[worca-ui] credentials: broker single' }, 'unknown'],
    ['model-key', {}, 'on'],
    ['model-key', { worcaEnv: { ANTHROPIC_API_KEY: 'sk-ant-x' } }],
    ['model-key', { brokerDown: true }],
    ['proxy-login', { worcaEnv: { HTTPS_PROXY: 'http://ACME%5Cjdoe:pw@proxy:8080' } }],
    ['proxy-login', { sidecar: noLogin }],
    ['proxy-login', { sidecar: { state: 'error', error: 'x', policy: { mode: 'allowlist' } } }],
    ['allowlist', {}, 'on'],
    ['allowlist', { nets: { 'worca-hardened_default': {} } }],
    ['allowlist', { sidecar: { state: 'not-configured', policy: { mode: 'open' } } }],
    ['no-host-mount', {}, 'on'],
    ['no-host-mount', { mounts: [{ Type: 'bind', Destination: '/Users/me/dev', RW: true }] }],
  ];
  const status = (over, id) => postureRows(box(over)).rows.find((r) => r.id === id).status;
  assert.deepEqual(rows.map(([id, over]) => [id, status(over, id)]), rows.map(([id, , want = 'off']) => [id, want]));
  const down = postureRows({ containers: { worca: { State: { Running: false } } }, logs: 'worca: the credential broker is on, but model credentials are still reachable by agents:\n' });
  assert.equal(down.running, false);
});

