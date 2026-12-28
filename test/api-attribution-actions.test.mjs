import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const H = 'X-Forwarded-Email';
const as = (who) => (who ? { [H]: who } : {});
let homeDir, prevHome, srv, base, runs, readPipeline;
const req = async (method, p, body, who) => {
  const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json', ...as(who) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};

before(async () => {
  homeDir = tmpDir('worca-cc-attrib-act-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_IDENTITY_HEADER = H;
  process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1,::1';
  const mod = await import('../ui/server.mjs');
  ({ _testing: { ctx: { runs } } } = mod);
  ({ readPipeline } = await import('../src/core/artifacts.mjs'));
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

test('Ask threads: owned by their creator; others get 404; "delete all" deletes only your own', async () => {
  const a = (await req('POST', '/api/ask/threads', { title: 'Ada’s' }, 'ada@example.com')).body.thread;
  const g = (await req('POST', '/api/ask/threads', { title: 'Grace’s' }, 'grace@example.com')).body.thread;
  assert.equal(a.createdBy, 'ada@example.com');
  const listA = (await req('GET', '/api/ask/threads', null, 'ada@example.com')).body;
  assert.deepEqual(listA.threads.map((t) => t.id).filter((id) => id === a.id || id === g.id), [a.id]);
  assert.equal((await req('GET', `/api/ask/threads/${g.id}`, null, 'ada@example.com')).status, 404);
  assert.equal((await req('PATCH', `/api/ask/threads/${g.id}`, { title: 'mine now' }, 'ada@example.com')).status, 404);
  assert.equal((await req('DELETE', `/api/ask/threads/${g.id}`, null, 'ada@example.com')).status, 404);
  assert.equal((await req('POST', '/api/ask/mcp-preview', { threadId: g.id, context: {} }, 'grace@example.com')).status, 200);
  assert.equal((await req('POST', '/api/ask/mcp-preview', { threadId: g.id, context: {} }, 'ada@example.com')).status, 404, 'the MCP picker preview reads a thread too');
  const chipOf = async (who) => (await req('POST', '/api/ask/refs/resolve', { refs: [`chat:${g.id}`] }, who)).body.refs[`chat:${g.id}`];
  assert.deepEqual(await chipOf('grace@example.com'), { ok: true, kind: 'chat', title: 'Grace’s' });
  assert.deepEqual(await chipOf('ada@example.com'), { ok: false }, 'an answer chip never names another person\'s chat');
  assert.equal((await req('GET', `/api/ask/threads/${g.id}`, null, 'grace@example.com')).status, 200);
  const cleared = (await req('DELETE', '/api/ask/threads', null, 'ada@example.com')).body;
  assert.equal(cleared.removed.threads, 1);
  assert.equal((await req('GET', `/api/ask/threads/${g.id}`, null, 'grace@example.com')).status, 200, 'Grace keeps hers');
  assert.equal((await req('GET', `/api/ask/threads/${g.id}`)).status, 200);
});

