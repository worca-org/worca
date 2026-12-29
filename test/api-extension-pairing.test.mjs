import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { useTempHome } from './helpers/temp-home.mjs';
import { waitFor } from './helpers/wait.mjs';

useTempHome(after);
const CHROME = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
let srv, port, mod;

before(async () => {
  process.env.HOME = process.env.WORCA_HOME;
  process.env.USERPROFILE = process.env.WORCA_HOME;
  process.env.WORCA_MOCK = '1';
  delete process.env.WORCA_AGENT_USER;
  delete process.env.WORCA_AGENT_HOME;
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { if (srv) await new Promise((r) => srv.close(r)); delete process.env.WORCA_MOCK; });

function call(method, path, { origin, token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const h = { host: `127.0.0.1:${port}`, ...headers };
    if (origin) h.origin = origin;
    if (token) h.authorization = `Bearer ${token}`;
    if (data) { h['content-type'] = 'application/json'; h['content-length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, path, method, headers: h }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = text ? JSON.parse(text) : null; } catch {} resolve({ status: res.statusCode, headers: res.headers, body: json }); });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

async function pair(origin = CHROME) {
  const r = await call('POST', '/api/extension/pair', { origin, body: { name: 'Worca for Chrome', browser: 'chrome' } });
  assert.equal(r.status, 201);
  const ok = await call('POST', `/api/extension/pair/${r.body.requestId}/approve`);
  assert.equal(ok.status, 200);
  const got = await call('GET', `/api/extension/pair/${r.body.requestId}`, { origin, headers: { 'x-worca-pair-poll': r.body.pollKey } });
  assert.equal(got.body.status, 'approved');
  return got.body;
}

test('pair → token reaches the allowlist only; cards, commands, HEAD refused; missing/foreign token is 401', async () => {
  const { token } = await pair();
  const ok = await call('GET', '/api/ask/threads', { origin: CHROME, token });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['access-control-allow-origin'], CHROME);
  assert.equal((await call('GET', '/api/ask/threads', { origin: CHROME })).body.code, 'extension-unpaired');
  assert.equal((await call('GET', '/api/ask/threads', { origin: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', token })).status, 401);
  assert.equal((await call('GET', '/api/settings', { origin: CHROME, token })).body.code, 'extension-route');
  const inst = await call('GET', '/api/extension/install', { origin: CHROME, token });
  assert.equal(inst.status, 403, 'the install info is UI-only');
  assert.equal(inst.body.code, 'extension-route');
  assert.equal((await call('POST', '/api/run', { origin: CHROME, token, body: {} })).status, 403);
  const card = await call('POST', '/api/ask/threads/askt_x/cards/card_x', { origin: CHROME, token, body: { action: 'start' } });
  assert.deepEqual([card.status, card.body.code], [403, 'extension-route']);
  assert.equal((await call('GET', '/api/ask/commands/status', { origin: CHROME, token })).body.code, 'extension-route');
  assert.equal((await call('HEAD', '/api/ask/threads', { origin: CHROME, token })).status, 403);
  const st = await call('GET', '/api/extension/status', { origin: CHROME, token });
  assert.equal(st.body.paired, true);
});

test('approve/deny/revoke/list are refused for an extension caller, a cross-origin caller and an agent caller', async () => {
  const r = await call('POST', '/api/extension/pair', { origin: CHROME, body: { browser: 'chrome' } });
  assert.equal((await call('POST', `/api/extension/pair/${r.body.requestId}/approve`, { origin: CHROME })).status, 403);
  assert.equal((await call('POST', `/api/extension/pair/${r.body.requestId}/approve`, { origin: 'http://localhost:9999' })).status, 403);
  assert.equal((await call('POST', `/api/extension/pair/${r.body.requestId}/maybe`)).status, 404);
  assert.equal((await call('GET', '/api/extension/pairings', { origin: CHROME })).status, 403);
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(process.env.WORCA_HOME, 'agent-home');
  try {
    const a = await call('POST', `/api/extension/pair/${r.body.requestId}/approve`);
    assert.equal(a.status, 403);
    assert.equal(a.body.code, 'AGENT_CALLER_BLOCKED');
  } finally { delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME; }
});

test('WS: token in the subprotocol; only ask-* frames reach an extension socket; revoke closes it', async () => {
  const { token, id } = await pair();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['worca-ext', token], { headers: { origin: CHROME } });
  const frames = [];
  ws.on('message', (m) => frames.push(JSON.parse(String(m))));
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  assert.equal(ws.protocol, 'worca-ext');
  await waitFor(() => frames.length);
  assert.equal(frames[0].type, 'hello');
  assert.equal(frames[0].runs, undefined);
  mod._testing.broadcast({ type: 'notification', notification: { id: 'n1' } });
  mod._testing.broadcast({ type: 'ask-title', threadId: 't_x', title: 'T' });
  await waitFor(() => frames.some((f) => f.type === 'ask-title'));
  assert.deepEqual(frames.slice(1).map((f) => f.type), ['ask-title']);
  const closed = new Promise((r) => ws.once('close', (code) => r(code)));
  assert.equal((await call('DELETE', `/api/extension/pairings/${id}`)).status, 200);
  assert.equal(await closed, 4003);
  assert.equal((await call('GET', '/api/ask/threads', { origin: CHROME, token })).status, 401);
});

