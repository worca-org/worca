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

test('no token from the public host -> 401 with a sign-in hint', async () => {
  const r = await get('/api/projects');
  assert.equal(r.status, 401);
  assert.match(r.body.error, /^unauthorized: sign in through/);
});

test('a valid Access token from the public host passes', async () => {
  const r = await get('/api/projects', { ...withToken(), origin: `https://${PUBLIC}` });
  assert.equal(r.status, 200);
});

test('invalid tokens are refused: other app, expired, tampered', async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await get('/api/projects', withToken({ aud: ['aud-worca-02'] }))).status, 401);
  assert.equal((await get('/api/projects', withToken({ exp: now - 300 }))).status, 401);
  const [h, p] = signAccessJwt(key).split('.');
  assert.equal((await get('/api/projects', { 'cf-access-jwt-assertion': `${h}.${p}.AAAA` })).status, 401);
});

test('a host outside the allowlist is 403 before any token check, naming the setting', async () => {
  const r = await get('/api/projects', { ...withToken(), host: 'worca-02.example.com' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'forbidden: host not allowed (see WORCA_ALLOWED_HOSTS)');
  const o = await get('/api/projects', { ...withToken(), origin: 'https://evil.net' });
  assert.equal(o.status, 403, 'cross-site Origin with a valid cookie-borne token is still refused');
});

test('/api/health answers remotely without a token, with name + version only', async () => {
  const r = await get('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['name', 'version']);
});

test('in-container callers (loopback peer + loopback Host) are exempt and see the full health', async () => {
  const projects = await realFetch(`http://127.0.0.1:${port}/api/projects`);
  assert.equal(projects.status, 200);
  const health = await (await realFetch(`http://127.0.0.1:${port}/api/health`)).json();
  assert.equal(health.pid, process.pid);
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

test('the platform drains Worca before a deploy with its heartbeat token, without a sign-in', async (t) => {
  t.after(() => { delete process.env.WORCA_HEARTBEAT_TOKEN; });
  process.env.WORCA_HEARTBEAT_TOKEN = 'heartbeat';
  assert.equal((await post('/api/drain', { authorization: 'Bearer other' })).status, 401);
  const r = await post('/api/drain', { authorization: 'Bearer heartbeat' });
  assert.deepEqual([r.status, r.body?.draining], [200, true]);
});
