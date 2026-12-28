import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { githubLogin, copilotToken, invalidateCopilotToken, _resetCopilotCache } from '../src/core/bridge/providers/copilot.mjs';
import { rm, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { handleMessages, _resetBridgeWarnings } from '../src/core/bridge/upstream.mjs';
import { _resetBridgeTelemetry } from '../src/core/bridge/telemetry.mjs';
import { updateProvider, settingsFile } from '../src/core/settings.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body), headers: new Map() });
function stub(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, init });
    for (const [re, fn] of routes) if (re.test(url)) return fn(url, init, calls.length);
    return jsonRes(404, { message: `no stub for ${url}` });
  };
  f.calls = calls;
  return f;
}

beforeEach(() => _resetCopilotCache());

test('login + token exchange: cached until near expiry, refreshed after, invalidated on demand; apiHost from endpoints', async () => {
  let exchanges = 0;
  let now = 1_000_000_000_000;
  const f = stub([
    [/\/user$/, (u, init) => { assert.equal(init.headers.authorization, 'token gho_x'); return jsonRes(200, { login: 'octocat' }); }],
    [/copilot_internal\/v2\/token$/, () => { exchanges += 1; return jsonRes(200, { token: `cp_${exchanges}`, expires_at: Math.floor(now / 1000) + 1800, endpoints: { api: 'https://api.individual.githubcopilot.com/' } }); }],
  ]);
  assert.equal(await githubLogin('gho_x', { fetch: f }), 'octocat');
  const a = await copilotToken('gho_x', { fetch: f, now: () => now });
  assert.deepEqual(a, { token: 'cp_1', apiHost: 'https://api.individual.githubcopilot.com' });
  assert.equal((await copilotToken('gho_x', { fetch: f, now: () => now + 60_000 })).token, 'cp_1');
  now += 1790 * 1000;
  assert.equal((await copilotToken('gho_x', { fetch: f, now: () => now })).token, 'cp_2');
  invalidateCopilotToken('gho_x');
  assert.equal((await copilotToken('gho_x', { fetch: f, now: () => now })).token, 'cp_3');
  assert.equal(exchanges, 3);
});

test('copilot entry on a tenant: exchange on api.acme.ghe.com, request to the trusted endpoints.api; an untrusted endpoints.api goes to copilot-api.acme.ghe.com; no host never reaches github.com', async () => {
  const home = tmpDir('worca-cc-copilot-tenant-');
  const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try {
    _resetBridgeTelemetry(); _resetBridgeWarnings();
    const entry = { id: 'copilot-claude-x', upstream: { provider: 'copilot', api: 'anthropic', model: 'claude-x' } };
    const reply = () => {
      const r = { statusCode: 0, body: null };
      return Object.assign(r, { status(c) { r.statusCode = c; }, write() {}, end() {}, json(c, o) { r.statusCode = c; r.body = o; } });
    };
    const run = async (endpointsApi, { expired = '' } = {}) => {
      _resetCopilotCache();
      const urls = [];
      const signed = [];
      const fetch = async (url, { headers }) => {
        urls.push(String(url));
        if (/copilot_internal\/v2\/token$/.test(url)) return new Response(JSON.stringify({ token: `cp_${urls.length}`, expires_at: Math.floor(Date.now() / 1000) + 1800, endpoints: { api: endpointsApi } }), { status: 200 });
        signed.push(headers.authorization);
        if (headers.authorization === expired) return new Response('{}', { status: 401 });
        return new Response(JSON.stringify({ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' }), { status: 200, headers: { 'content-type': 'application/json' } });
      };
      const r = reply();
      await handleMessages({ entry, body: { model: entry.id, max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }, tag: 't', fetch, log: () => {} }, r);
      return { urls, r, signed };
    };
    await updateProvider('copilot', { accountType: 'ghe-com', enterpriseHost: 'acme.ghe.com' });
    await updateProvider('copilot', { githubToken: 'gho_t' });
    const trusted = await run('https://copilot-api.acme.ghe.com');
    assert.equal(trusted.r.statusCode, 200, JSON.stringify(trusted.r.body));
    assert.deepEqual(trusted.urls, ['https://api.acme.ghe.com/copilot_internal/v2/token', 'https://copilot-api.acme.ghe.com/v1/messages']);
    const late = await run('https://copilot-api.acme.ghe.com', { expired: 'Bearer cp_1' });
    assert.deepEqual([late.r.statusCode, late.signed, late.urls], [200, ['Bearer cp_1', 'Bearer cp_3'], [...trusted.urls, ...trusted.urls]], 'a token that ran out is renewed and the message goes out again');
    const untrusted = await run('https://evil.example');
    assert.deepEqual(untrusted.urls, ['https://api.acme.ghe.com/copilot_internal/v2/token', 'https://copilot-api.acme.ghe.com/v1/messages']);
    const file = settingsFile();
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ providers: { copilot: { accountType: 'ghe-com', githubToken: 'gho_t' } } }));
    const warn = console.warn; console.warn = () => {};
    try {
      const bad = await run('https://api.githubcopilot.com');
      assert.deepEqual(bad.urls, []);
      assert.equal(bad.r.statusCode, 502);
    } finally { console.warn = warn; }
  } finally {
    for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
    await rm(home, { recursive: true, force: true });
  }
});
