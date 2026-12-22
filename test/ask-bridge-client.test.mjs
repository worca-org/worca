// test/ask-bridge-client.test.mjs — the chat child's loopback bridge to the Worca server, which the command, tab, proxy
// and security tools share: when there is one, what a call sends, and what a refusal says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loopbackBridge } from '../src/core/ask/bridge-client.mjs';
import { defaultCommandDeps } from '../src/core/ask/command-deps.mjs';
import { defaultTabDeps } from '../src/core/ask/tab-deps.mjs';
import { defaultProxyDeps } from '../src/core/ask/proxy-deps.mjs';
import { securityBridge } from '../src/core/ask/security-deps.mjs';

const BRIDGE_URL = 'http://127.0.0.1:4317/api/ask/x';
const NAMES = { cfgVar: 'X_CFG', tokenVar: 'X_TOKEN', header: 'x-worca-ask-x' };
const env = (cfg, token = 'tok') => ({ X_CFG: typeof cfg === 'string' ? cfg : JSON.stringify(cfg), X_TOKEN: token });
/** A fetch that answers `answer` and keeps every request it saw. */
function fakeFetch(answer = { ok: true, json: async () => ({ result: 'done' }) }) {
  const seen = [];
  return { seen, fetchImpl: async (url, o) => { seen.push({ url, method: o.method, headers: o.headers, body: JSON.parse(o.body) }); return answer; } };
}

test('no bridge without a loopback address and a token', () => {
  const refused = {
    'nothing set': {},
    'the address is not JSON': env('{'),
    'no address in it': env({ tabs: true }),
    'an address that is no text': env({ url: 4317 }),
    'another host': env({ url: 'http://evil.test:4317/api/ask/x' }),
    'a host that only starts like this machine': env({ url: 'http://127.0.0.1.evil.test:4317/api/ask/x' }),
    'this machine as the login of another host': env({ url: 'http://127.0.0.1:4317@evil.test/api/ask/x' }),
    'an address inside another one': env({ url: 'http://evil.test/?http://127.0.0.1:4317/' }),
    'https': env({ url: 'https://127.0.0.1:4317/api/ask/x' }),
    'an empty token': env({ url: BRIDGE_URL }, ''),
    'no token': { X_CFG: JSON.stringify({ url: BRIDGE_URL }) },
  };
  for (const [what, e] of Object.entries(refused)) assert.equal(loopbackBridge({ env: e, ...NAMES }), null, what);
  assert.notEqual(loopbackBridge({ env: env({ url: BRIDGE_URL }), ...NAMES }), null);
});

test('a call posts the operation with its fields, the token in the named header only, and gives the result', async () => {
  const { seen, fetchImpl } = fakeFetch();
  const bridge = loopbackBridge({ env: env({ url: BRIDGE_URL, tabs: true }), ...NAMES, fetchImpl });
  assert.deepEqual(bridge.cfg, { url: BRIDGE_URL, tabs: true }, 'the parsed settings, for the tools that read more than the address');
  assert.equal(await bridge.call('status'), 'done');
  assert.equal(await bridge.call('run', { input: { id: 1 }, op: 'stop' }), 'done');
  const headers = { 'content-type': 'application/json', 'x-worca-ask-x': 'tok' };
  assert.deepEqual(seen, [
    { url: BRIDGE_URL, method: 'POST', headers, body: { op: 'status' } },
    // A field named like the operation never replaces it.
    { url: BRIDGE_URL, method: 'POST', headers, body: { op: 'run', input: { id: 1 } } },
  ]);
});

test('a refusal throws the server\'s own words, or the status when it gave none', async () => {
  const refusal = (status, json) => loopbackBridge({ env: env({ url: BRIDGE_URL }), ...NAMES, fetchImpl: fakeFetch({ ok: false, status, json }).fetchImpl }).call('x');
  await assert.rejects(refusal(409, async () => ({ error: 'the terminal is closed' })), { message: 'the terminal is closed' });
  await assert.rejects(refusal(403, async () => ({})), { message: 'worca answered HTTP 403' });
  await assert.rejects(refusal(502, async () => { throw new SyntaxError('not JSON'); }), { message: 'worca answered HTTP 502' });
});

test('each tool family reads its own variables and sends its own header', async () => {
  const cfg = JSON.stringify({ url: BRIDGE_URL, tabs: true });
  const families = {
    commands: { env: { WORCA_ASK_COMMANDS: cfg, ASK_COMMAND_TOKEN: 'c' }, header: ['x-worca-ask-command', 'c'], body: { op: 'read', input: { id: 1 } },
      call: (o) => defaultCommandDeps(o).commands?.read({ id: 1 }) },
    tabs: { env: { WORCA_ASK_TABS: cfg, ASK_TABS_TOKEN: 't' }, header: ['x-worca-ask-tabs', 't'], body: { op: 'open', input: { id: 1 } },
      call: (o) => defaultTabDeps(o).tabs?.open({ id: 1 }) },
    // The proxy tools hand their input over; the server is asked by name only and never sees it.
    'proxy status': { env: { WORCA_ASK_PROXY: cfg, ASK_PROXY_TOKEN: 'p' }, header: ['x-worca-ask-proxy', 'p'], body: { op: 'status' },
      call: (o) => defaultProxyDeps(o).proxy.status?.({ password: 'pw' }) },
    'proxy test': { env: { WORCA_ASK_PROXY: cfg, ASK_PROXY_TOKEN: 'p' }, header: ['x-worca-ask-proxy', 'p'], body: { op: 'test' },
      call: (o) => defaultProxyDeps(o).proxy.test?.({ password: 'pw' }) },
    security: { env: { WORCA_ASK_PROXY: cfg, ASK_PROXY_TOKEN: 'p' }, header: ['x-worca-ask-proxy', 'p'], body: { op: 'project-env', projectKey: 'k' },
      call: (o) => securityBridge(o)?.('project-env', { projectKey: 'k' }) },
  };
  for (const [what, f] of Object.entries(families)) {
    const { seen, fetchImpl } = fakeFetch();
    assert.equal(await f.call({ env: f.env, fetchImpl }), 'done', what);
    assert.deepEqual(seen, [{ url: BRIDGE_URL, method: 'POST', headers: { 'content-type': 'application/json', [f.header[0]]: f.header[1] }, body: f.body }], what);
    const noToken = Object.fromEntries(Object.entries(f.env).filter(([k]) => !k.endsWith('_TOKEN')));
    assert.equal(await f.call({ env: noToken, fetchImpl }), undefined, `${what}: no token, no tool`);
    assert.equal(seen.length, 1, `${what}: and nothing sent`);
  }
});
