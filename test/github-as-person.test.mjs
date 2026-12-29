import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { githubEnv, resetPersonTokenCache } from '../src/core/github-credentials.mjs';
import { resetBrokerClient } from '../src/core/broker-client.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

const SECRET = 'g'.repeat(40);
let server; let url;
let slots = [{ id: 'anthropic', auth: 'x-api-key', upstream: 'https://api.anthropic.com' }];
const asked = [];
const SAVED = {};
const KEYS = ['WORCA_BROKER_URL', 'WORCA_BROKER_SECRET', 'WORCA_GH_AS_PERSON', 'GH_TOKEN'];

before(async () => {
  server = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const json = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== `Bearer ${SECRET}`) return json(401, {});
      if (req.url === '/internal/info') return json(200, { mode: 'multi', slots, publicUrl: 'https://keys.example.com' });
      if (req.url === '/internal/tokens/revoke') return json(200, { revoked: 0 });
      if (req.url === '/internal/github-token') {
        const { person } = JSON.parse(b);
        asked.push(person);
        if (person === 'ada@acme.dev') return json(200, { token: 'ghu_adas_own_token', expiresAt: null });
        if (person === 'old@acme.dev') return json(409, { error: 'GitHub would not renew the sign-in (bad_refresh_token): sign in again', code: 'expired' });
        return json(404, { error: `${person} has not connected GitHub`, code: 'not_connected' });
      }
      json(404, {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());
beforeEach(() => {
  for (const k of KEYS) SAVED[k] = process.env[k];
  process.env.WORCA_BROKER_URL = url;
  process.env.WORCA_BROKER_SECRET = SECRET;
  resetBrokerClient();
  resetPersonTokenCache();
  asked.length = 0;
});
afterEach(() => {
  for (const k of KEYS) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
  resetBrokerClient();
});

const base = (extra = {}) => ({ WORCA_BROKER_URL: url, GH_TOKEN: 'ghs_worcas_own', ...extra });

test('required: no token means no credential and a reason, never worca\'s own', async () => {
  const env = base({ WORCA_GH_AS_PERSON: 'required' });
  const ok = await githubEnv('write', { base: env, person: 'ada@acme.dev' });
  assert.equal(ok.env.GH_TOKEN, 'ghu_adas_own_token');
  const missing = await githubEnv('write', { base: env, person: 'bob@acme.dev' });
  assert.equal(missing.env.GH_TOKEN, undefined);
  assert.ok(missing.error);
  const expired = await githubEnv('write', { base: env, person: 'old@acme.dev' });
  assert.equal(expired.env.GH_TOKEN, undefined);
  assert.ok(expired.error);
  const system = await githubEnv('write', { base: env, person: null });
  assert.equal(system.env.GH_TOKEN, undefined);
  assert.ok(system.error);
});
