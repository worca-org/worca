import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { TEAM, AUD, CERTS_URL, makeAccessKey, signAccessJwt, certsFetch } from './helpers/access-jwt.mjs';

useTempHome(after);

const PUBLIC = 'worca-01.example.com';
const key = makeAccessKey();
const keysRef = { keys: [key] };
const fakeCerts = certsFetch(keysRef);
const realFetch = globalThis.fetch;
let srv, port;

function importServerThatKeepsTheStubbedFetch() {
  globalThis.fetch = (url, opts) => (String(url) === CERTS_URL ? fakeCerts(url) : realFetch(url, opts));
  return import('../ui/server.mjs');
}

before(async () => {
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_ALLOWED_HOSTS = PUBLIC;
  process.env.WORCA_CF_ACCESS_TEAM_DOMAIN = TEAM;
  process.env.WORCA_CF_ACCESS_AUD = AUD;
  srv = (await importServerThatKeepsTheStubbedFetch()).server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  globalThis.fetch = realFetch;
  for (const k of ['WORCA_MOCK', 'WORCA_ALLOWED_HOSTS', 'WORCA_CF_ACCESS_TEAM_DOMAIN', 'WORCA_CF_ACCESS_AUD']) delete process.env[k];
});

function send(method, path, headers = {}, text) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers: { host: PUBLIC, ...headers } }, (resp) => {
      let body = '';
      resp.setEncoding('utf8');
      resp.on('data', (c) => { body += c; });
      resp.on('end', () => res({ status: resp.statusCode, body: body ? JSON.parse(body) : null }));
    });
    r.on('error', rej);
    r.end(text);
  });
}
const get = (path, headers) => send('GET', path, headers);
const post = (path, headers, text) => send('POST', path, headers, text);
const withToken = (claims) => ({ 'cf-access-jwt-assertion': signAccessJwt(key, claims) });

test('invalid tokens are refused: other app, other team, expired, not valid yet, tampered', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [{ aud: ['aud-worca-02'] }, { aud: undefined }, { iss: 'https://other.cloudflareaccess.com' }, { iss: undefined },
    { exp: now - 300 }, { exp: undefined }, { nbf: now + 300 }]) {
    assert.equal((await get('/api/projects', withToken(claims))).status, 401, JSON.stringify(claims));
  }
  const [h, p] = signAccessJwt(key).split('.');
  assert.equal((await get('/api/projects', { 'cf-access-jwt-assertion': `${h}.${p}.AAAA` })).status, 401);
});

test('a host outside the allowlist is 403, whatever token it brings', async () => {
  assert.equal((await get('/api/projects', { ...withToken(), origin: `https://${PUBLIC}` })).status, 200);
  for (const host of ['worca-02.example.com', 'evil.net', `evil${PUBLIC}`, `evil.${PUBLIC}`, `${PUBLIC}.evil.net`]) {
    assert.equal((await get('/api/projects', { ...withToken(), host })).status, 403, host);
    const o = await get('/api/projects', { ...withToken(), origin: `https://${host}` });
    assert.equal(o.status, 403, `${host}: cross-site Origin with a valid cookie-borne token is still refused`);
  }
});

test('a person acts under the name of the sign-in, whatever name a header brings', async (t) => {
  t.after(() => { delete process.env.WORCA_IDENTITY_HEADER; delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES; });
  Object.assign(process.env, { WORCA_IDENTITY_HEADER: 'x-forwarded-email', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1,::1' });
  assert.deepEqual((await get('/api/whoami', { ...withToken(), 'x-forwarded-email': 'victim@example.com' })).body,
    { name: 'me@example.com', source: 'access', shared: true });
});

function wsOutcome(headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('unexpected-response', (_req, resp) => { resolve(resp.statusCode); resp.resume(); });
    ws.on('error', () => resolve('error'));
  });
}

test('WebSocket upgrade: token required from the public host, refused otherwise', async () => {
  const origin = `https://${PUBLIC}`;
  assert.equal(await wsOutcome({ host: PUBLIC, origin }), 401);
  assert.equal(await wsOutcome({ host: PUBLIC, origin, ...withToken() }), 'open');
  assert.equal(await wsOutcome({ host: PUBLIC, origin, ...withToken({ aud: 'other' }) }), 401);
  assert.equal(await wsOutcome({ host: 'evil.net', ...withToken() }), 403);
  assert.equal(await wsOutcome({ host: '127.0.0.1', origin: 'http://127.0.0.1' }), 'open', 'in-container');
});

test('a GitHub webhook needs no sign-in and no allowed host: its signature admits it', async (t) => {
  t.after(() => { delete process.env.WORCA_GH_WEBHOOK_SECRET; });
  process.env.WORCA_GH_WEBHOOK_SECRET = 'hook-secret';
  const sign = (secret) => ({ host: 'hooks.example.net', 'content-type': 'application/json', 'x-github-event': 'ping', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update('{}').digest('hex')}` });
  assert.equal((await post('/api/ingress/github', sign('hook-secret'), '{}')).status, 200);
  assert.equal((await post('/api/ingress/github', sign('other'), '{}')).status, 404);
});

