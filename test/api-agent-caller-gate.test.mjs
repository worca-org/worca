import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { UI_TOKEN_HEADER } from '../src/core/ui-instance.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const ENV_KEYS = ['WORCA_HOME', 'WORCA_MOCK', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME', 'WORCA_IDENTITY_HEADER', 'WORCA_IDENTITY_TRUSTED_PROXIES'];
const prev = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const JSONH = { 'content-type': 'application/json' };
let homeDir, app, srv, base, port, token, testing;
let PEER = null;

const isolate = () => { process.env.WORCA_AGENT_USER = 'worca-agent'; process.env.WORCA_AGENT_HOME = '/home/worca-agent'; };
const unisolate = () => { delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME; };

async function call(method, path, body, headers = {}) {
  const r = await fetch(`${base}${path}`, { method, headers: { ...JSONH, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, body: json };
}
const withToken = () => ({ [UI_TOKEN_HEADER]: token });

function wsOpen(headers = {}) {
  return new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    ws.once('message', (m) => { const hello = JSON.parse(String(m)); ws.close(); done({ ok: true, hello }); });
    ws.once('unexpected-response', (_q, res) => done({ ok: false, status: res.statusCode }));
    ws.once('error', () => done({ ok: false, status: 0 }));
  });
}

before(async () => {
  homeDir = tmpDir('worca-cc-g1-');
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const mod = await import('../ui/server.mjs');
  testing = mod._testing;
  token = testing.uiToken();
  app = mod.app;
  srv = appServer(app);
  srv.on('connection', (sock) => {
    const real = sock.remoteAddress;
    Object.defineProperty(sock, 'remoteAddress', { configurable: true, get: () => PEER ?? real });
  });
  mod.server.listeners('upgrade').forEach((l) => srv.on('upgrade', l));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  unisolate();
  if (srv) { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); }
  for (const k of ENV_KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  await rm(homeDir, { recursive: true, force: true });
});

test('isolation on: without the token only the health check answers, and three routes that ask for a credential of their own', async () => {
  const routes = app.router.stack.filter((l) => l.route).flatMap((l) => [l.route.path].flat().filter((p) => typeof p === 'string')
    .flatMap((p) => Object.keys(l.route.methods).map((m) => [m.toUpperCase(), p.replace(/[:*][A-Za-z]+/g, 'x').replace(/[{}]/g, '')])));
  assert.ok(routes.length > 400, `${routes.length} routes`);
  Object.assign(testing.uiControl, { token, onShutdown: () => {} });
  isolate();
  try {
    const open = new Map();
    for (const [method, path] of routes.filter(([, p]) => !p.startsWith('/api/ingress/'))) {
      const r = await call(method, path);
      if (r.body?.code !== 'AGENT_CALLER_BLOCKED') open.set(`${method} ${path}`, r.status);
    }
    assert.deepEqual(Object.fromEntries(open), { 'GET /api/health': 200, 'POST /api/ask/relay': 403, 'POST /api/ask/commands': 403, 'POST /api/shutdown': 401 });
  } finally { unisolate(); Object.assign(testing.uiControl, { token: null, onShutdown: null }); }
});

test('isolation on: the per-boot token restores the API (the in-box worca CLI); a wrong token does not', async () => {
  isolate();
  try {
    assert.equal((await call('GET', '/api/settings', undefined, { [UI_TOKEN_HEADER]: 'f'.repeat(64) })).status, 403);
    assert.equal((await call('GET', '/api/settings', undefined, withToken())).status, 200);
    const g = await call('POST', '/api/guardrails', { name: 'Operator Set', settings: {} }, withToken());
    assert.equal(g.status, 201);
  } finally { unisolate(); }
});

test('isolation on: the WebSocket refuses an untokened loopback caller and accepts the token', async () => {
  isolate();
  try {
    const bare = await wsOpen();
    assert.equal(bare.ok, false);
    assert.equal(bare.status, 403);
    const ok = await wsOpen(withToken());
    assert.equal(ok.ok, true);
    assert.equal(ok.hello.type, 'hello');
  } finally { unisolate(); }
});

test('the identity header names a person only from WORCA_IDENTITY_TRUSTED_PROXIES', async () => {
  process.env.WORCA_IDENTITY_HEADER = 'X-Forwarded-Email';
  process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1';
  const as = (peer) => { PEER = peer; return call('GET', '/api/whoami', undefined, { 'x-forwarded-email': 'victim@example.com' }); };
  try {
    unisolate();
    assert.equal((await as('127.0.0.1')).body.name, 'victim@example.com', 'the trusted proxy vouches');
    for (const peer of ['127.0.0.2', '::ffff:127.0.0.3', '::1']) {
      const r = await as(peer);
      assert.deepEqual([r.status, r.body.source, r.body.name], [200, 'local', null], `${peer} named a person`);
    }
    process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '10.9.9.9';
    assert.equal((await as('127.0.0.1')).body.source, 'local', 'a peer that is not the listed proxy');
  } finally { PEER = null; delete process.env.WORCA_IDENTITY_HEADER; delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES; }
});

test('the /ws upgrade drops the identity header from an untrusted peer: the socket names nobody', async () => {
  process.env.WORCA_IDENTITY_HEADER = 'X-Forwarded-Email';
  const socketAs = (peer) => new Promise((done, fail) => {
    PEER = peer;
    const known = new Set(testing.sockets);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'x-forwarded-email': 'victim@example.com' } });
    ws.once('message', () => {
      const mine = [...testing.sockets].find((s) => !known.has(s));
      ws.close();
      done(mine ? { viewer: mine.worcaViewer, actor: mine.terminalActor } : null);
    });
    ws.once('unexpected-response', (_q, res) => fail(new Error(`upgrade answered ${res.statusCode}`)));
    ws.once('error', fail);
  });
  try {
    unisolate();
    process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1';
    assert.deepEqual(await socketAs('127.0.0.1'), { viewer: 'victim@example.com', actor: 'victim@example.com' }, 'the trusted proxy vouches');
    for (const [peer, proxies] of [['127.0.0.2', '127.0.0.1'], ['127.0.0.1', '10.9.9.9']]) {
      process.env.WORCA_IDENTITY_TRUSTED_PROXIES = proxies;
      assert.deepEqual(await socketAs(peer), { viewer: null, actor: 'local' }, `${peer} (proxies ${proxies}) named a person on /ws`);
    }
  } finally { PEER = null; delete process.env.WORCA_IDENTITY_HEADER; delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES; }
});

test('every 127/8 peer is this box, not only 127.0.0.1 (HTTP, WebSocket, terminal)', async () => {
  isolate();
  try {
    for (const peer of ['127.0.0.2', '::ffff:127.0.0.2', '127.1.2.3']) {
      PEER = peer;
      const settings = await call('GET', '/api/settings');
      assert.equal(settings.status, 403, `${peer}: GET /api/settings`);
      assert.equal(settings.body?.code, 'AGENT_CALLER_BLOCKED');
      assert.equal((await call('POST', '/api/guardrails', { name: 'Agent Set', settings: {} })).status, 403, `${peer}: POST /api/guardrails`);
      assert.equal((await call('GET', '/api/terminal')).status, 403, `${peer}: GET /api/terminal`);
      const ws = await wsOpen();
      assert.deepEqual([ws.ok, ws.status], [false, 403], `${peer}: the WebSocket`);
      assert.equal((await call('GET', '/api/settings', undefined, withToken())).status, 200, `${peer}: the token still admits`);
    }
  } finally { PEER = null; unisolate(); }
});
