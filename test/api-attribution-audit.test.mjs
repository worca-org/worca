import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { WebSocket } from 'ws';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

useTempHome(after);

const H = 'X-Forwarded-Email';
const as = (who) => (who ? { [H]: who } : {});
let homeDir, prevHome, srv, base, runs, mod;
const req = async (method, p, body, who) => {
  const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json', ...as(who) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};

before(async () => {
  homeDir = tmpDir('worca-cc-attrib-audit-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_IDENTITY_HEADER = H;
  process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1,::1';
  mod = await import('../ui/server.mjs');
  ({ _testing: { ctx: { runs } } } = mod);
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  for (const e of runs.values()) { try { e.orch?.stop?.(); } catch {} }
  if (srv) await new Promise((r) => srv.close(r));
  delete process.env.WORCA_MOCK;
  delete process.env.WORCA_IDENTITY_HEADER;
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test('Ask frames reach only the thread owner on a shared sign-in; others and the hello never see them', async () => {
  const t = await req('POST', '/api/ask/threads', {}, 'ada@example.com');
  assert.ok(t.status === 200 || t.status === 201, JSON.stringify(t.body));
  const threadId = t.body.thread?.id || t.body.id;
  if (!mod.server.listening) await new Promise((r) => mod.server.listen(0, '127.0.0.1', r));
  const wsPort = mod.server.address().port;
  const open = (who) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws`, { headers: { ...as(who), host: '127.0.0.1', origin: 'http://127.0.0.1' } });
    const got = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    ws.on('open', () => resolve({ ws, got }));
    ws.on('error', reject);
  });
  const ada = await open('ada@example.com');
  const grace = await open('grace@example.com');
  await Promise.all([ada, grace].map((c) => waitFor(() => c.got.length > 0)));
  mod._testing.broadcast({ type: 'ask-message', threadId, message: { id: 'm1', text: 'private' } });
  mod._testing.broadcast({ type: 'projects-changed', action: 'x' });
  await Promise.all([ada, grace].map((c) => waitFor(() => c.got.some((f) => f.type === 'projects-changed' && f.action === 'x'))));
  const askFor = (c) => c.got.filter((f) => f.type === 'ask-message' && f.threadId === threadId);
  assert.equal(askFor(ada).length, 1, 'the owner gets it');
  assert.equal(askFor(grace).length, 0, 'someone else does not');
  ada.ws.close(); grace.ws.close();
  await new Promise((r) => mod.server.close(r));
});

