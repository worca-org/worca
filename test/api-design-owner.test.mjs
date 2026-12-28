import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rm } from 'node:fs/promises';
import { _resetForTests } from '../src/core/db.mjs';
import { getBuild, getDesign, listAgents } from '../src/core/design/store.mjs';
import { routesOf } from './helpers/live-app.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const TITLE = 'Ada private launch page';
const ENV = {
  WORCA_MOCK: '1', WORCA_FLAGS: 'design', WORCA_MOCK_DESIGN_MS: '2', WORCA_CHROME: 'none',
  WORCA_IDENTITY_HEADER: 'x-test-user', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1,::1',
};
const DROPPED = ['WORCA_AGENT_USER', 'WORCA_AGENT_HOME', 'WORCA_DESIGN_MAX_BUILDERS', 'WORCA_DESIGN_MAX_AGENTS'];
const SAVED_KEYS = [...Object.keys(ENV), ...DROPPED, 'WORCA_HOME'];
const saved = {};
let mod, srv, port, wsBase, homeDir;
const clients = [];

const ROUTES = [
  { method: 'GET', path: '/api/design/:id' },
  { method: 'PATCH', path: '/api/design/:id', body: { title: 'x' } },
  { method: 'DELETE', path: '/api/design/:id' },
  { method: 'POST', path: '/api/design/:id/preview-token' },
  { method: 'POST', path: '/api/design/:id/builds/:bid/stop' },
  { method: 'POST', path: '/api/design/:id/builds/:bid/agents/:aid/stop' },
  { method: 'POST', path: '/api/design/:id/builds/:bid/answer', body: { askId: 'as_ab12cd34', answers: [{ id: 'q', value: 'a' }] } },
  { method: 'POST', path: '/api/design/:id/builds/:bid/continue', body: {} },
  { method: 'POST', path: '/api/design/:id/versions/:n/restore', body: {} },
  { method: 'POST', path: '/api/design/:id/export', body: { format: 'html' } },
  { method: 'GET', path: '/api/design/:id/thumb' },
  { method: 'GET', path: '/api/design/:id/export/mp4' },
  { method: 'GET', path: '/api/design/:id/export/mp4/file' },
  { method: 'DELETE', path: '/api/design/:id/export/mp4' },
  { method: 'GET', path: '/api/design/:id/models' },
  { method: 'GET', path: '/api/design/:id/pictures' },
  { method: 'GET', path: '/api/design/:id/pictures/:pictureId' },
  { method: 'GET', path: '/api/design/:id/sound' },
  { method: 'GET', path: '/api/design/:id/sound/files/:name' },
  { method: 'POST', path: '/api/design/:id/sound/ask' },
];
const OPEN = [
  { method: 'GET', path: '/api/design' },
  { method: 'POST', path: '/api/design' },
  { method: 'GET', path: '/api/design/limits' },
  { method: 'GET', path: '/api/design/models' },
];
const FRAME_TYPES = ['design-build', 'design-plan', 'design-agent', 'design-section', 'design-delta', 'design-file',
  'design-question', 'design-restored', 'design-thumb'];

let D, B, A;

function call(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: '127.0.0.1', port, path: url, method,
      headers: { connection: 'close', ...(data === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }), ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, body: json, text });
      });
    });
    r.on('error', reject);
    if (data !== null) r.write(data);
    r.end();
  });
}
const as = (name) => ({ 'x-test-user': name });
const fill = (path) => path.replace(':id', D.id).replace(':bid', B).replace(':aid', A).replace(':name', 'voice-open.wav').replace(':n', '1').replace(':pictureId', '1');
async function adaDesign(title) {
  const r = await call('POST', '/api/design', { kind: 'web', title }, as(ADA));
  assert.equal(r.status, 201, r.text);
  return r.body.design;
}

before(async () => {
  for (const k of SAVED_KEYS) saved[k] = process.env[k];
  homeDir = tmpDir('worca-design-owner-');
  Object.assign(process.env, ENV, { WORCA_HOME: homeDir });
  for (const k of DROPPED) delete process.env[k];
  _resetForTests();
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
  wsBase = `ws://127.0.0.1:${port}/ws`;

  D = await adaDesign(TITLE);
  assert.equal(D.createdBy, ADA, 'made through the route as Ada, so its maker is Ada, not local');
  ({ buildId: B } = await mod._testing.ctx.designBuilds.start({ designId: D.id, brief: 'MOCK_SECTIONS=1', by: ADA }));
  await mod._testing.ctx.designBuilds.settled();
  assert.equal(getBuild(B).status, 'done');
  A = listAgents(B)[0].id;
  D = getDesign(D.id);
  assert.equal(D.version, 1);
});
after(async () => {
  for (const c of clients) c.ws.terminate();
  if (mod?._testing.ctx.designBuilds) { mod._testing.ctx.designBuilds.pauseAll(); await mod._testing.ctx.designBuilds.settled(); }
  if (srv) {
    srv.closeAllConnections?.();
    await Promise.race([new Promise((r) => srv.close(r)), new Promise((r) => setTimeout(r, 500).unref())]);
  }
  _resetForTests();
  for (const k of SAVED_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function fakeSockets() {
  const mkSock = (extra) => {
    const got = [];
    const ws = { readyState: 1, OPEN: 1, send: (t) => got.push(JSON.parse(t)), ...extra };
    mod._testing.sockets.add(ws);
    return { ws, got };
  };
  return { ada: mkSock({ worcaViewer: ADA }), bob: mkSock({ worcaViewer: BOB }), nobody: mkSock({ worcaViewer: null }), ext: mkSock({ worcaExtension: {} }) };
}
const dropSockets = (s) => { for (const x of Object.values(s)) mod._testing.sockets.delete(x.ws); };
function sendFrames(designId, tag) {
  for (const type of FRAME_TYPES) mod._testing.broadcast({ type, designId, buildId: B, seq: 1, ts: 1, marker: `${tag}:${type}` });
}
const marked = (sock, tag) => sock.got.filter((m) => typeof m.marker === 'string' && m.marker.startsWith(`${tag}:`)).map((m) => m.type);

test('every /api/design route is in this table', () => {
  const real = routesOf(mod.app).filter((r) => /^\/api\/design(\/|$)/.test(r.path)).map((r) => `${r.method} ${r.path}`);
  const table = [...ROUTES, ...OPEN].map((r) => `${r.method} ${r.path}`);
  assert.equal(new Set(table).size, table.length, 'no row twice');
  assert.deepEqual(real.filter((k) => !table.includes(k)), [], 'a real /api/design route is not classified: add it to ROUTES (owner-checked) or OPEN');
  assert.deepEqual(table.filter((k) => !real.includes(k)), [], 'a table row is no real route');
});

test('another person gets 404 on all of them, and nothing changed', async () => {
  const design = getDesign(D.id);
  const build = getBuild(B);
  const unknown = await call('GET', '/api/design/d_000000000000', undefined, as(BOB));
  await checkRows(ROUTES.map((r) => ({
    name: `${r.method} ${r.path}`,
    run: async () => {
      const res = await call(r.method, fill(r.path), r.body, as(BOB));
      assert.equal(res.status, 404, res.text);
      assert.deepEqual(res.body, unknown.body, 'the same answer as for a design that does not exist');
      assert.equal(res.text.includes(D.title), false);
    },
  })));
  assert.deepEqual(getDesign(D.id), design, 'the design row is untouched');
  assert.deepEqual(getBuild(B), build, 'the build row is untouched');
  assert.deepEqual(mod._testing.ctx.designBuilds.live().filter((x) => x.designId === D.id), [], 'nothing was started');
});

test('frames reach their owner only', () => {
  const s = fakeSockets();
  try {
    sendFrames(D.id, 'own');
    assert.deepEqual(marked(s.ada, 'own'), FRAME_TYPES, 'Ada gets all');
    assert.deepEqual(marked(s.bob, 'own'), [], 'Bob none');
    assert.deepEqual(marked(s.nobody, 'own'), FRAME_TYPES, 'a socket with no viewer (a local install) gets them');
  } finally {
    dropSockets(s);
  }
});

