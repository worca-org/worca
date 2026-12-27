import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import { createThread, linkRun } from '../src/core/ask/store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let mod, srv, base, wsBase;
const tmpDirs = [];
before(async () => {
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;
});
after(async () => {
  mod._testing.ctx.runs.clear();
  if (srv) await Promise.race([new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  closeDbForTests();
  for (const d of tmpDirs) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
});
async function projectDir() { const d = tmpDir('worca-cc-ask-dir-'); tmpDirs.push(d); return d; }
const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const snapshot = async (id) => (await fetch(`${base}/api/ask/threads/${id}`)).json();
function openWs() {
  const ws = new WebSocket(wsBase, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  const msgs = [];
  ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
  const opened = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  return { ws, msgs, opened };
}
function waitFor(pred, timeoutMs = 60_000) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    (function tick() {
      const v = pred();
      if (v) return res(v);
      if (Date.now() - t0 > timeoutMs) return rej(new Error('waitFor timed out'));
      setTimeout(tick, 15);
    })();
  });
}

test('a direction to a followed run: 201, posted to the run, kept in the thread as a user row + a notice, broadcast to every tab', async () => {
  const { id: pid, dir } = await seedPipeline(await projectDir(), { title: 'Fix login', status: 'paused', steps: [] });
  const t = createThread();
  linkRun(t.id, { runId: pid, pipelineId: pid, status: 'paused' });
  const { ws, msgs, opened } = openWs();
  await opened;
  const res = await post(`/api/ask/threads/${t.id}/directions`, { runId: pid, text: '  Use the blue button  ' });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.match(body.id, /^d[a-z0-9]+$/);
  assert.match(await readFile(join(dir, 'directions.ndjson'), 'utf8'), /Use the blue button/, 'the run reads it on its next step');
  const snap = await snapshot(t.id);
  const user = snap.messages.find((m) => m.role === 'user');
  const notice = snap.messages.find((m) => m.role === 'system');
  assert.ok(user.text.includes('Use the blue button'));
  assert.deepEqual(user.blocks.map((b) => [b.kind, b.id, b.runId, b.pipelineId]), [['direction', body.id, pid, pid]]);
  assert.match(await readFile(join(dir, 'directions.ndjson'), 'utf8'), /"source":"chat"/, 'a chat direction is sourced `chat`');
  assert.deepEqual(notice.blocks.map((b) => b.kind), ['notice']);
  assert.deepEqual([body.message.id, body.notice.id], [user.id, notice.id]);
  const frames = await waitFor(() => { const f = msgs.filter((m) => m.type === 'ask-message' && m.threadId === t.id); return f.length >= 2 ? f : null; });
  assert.deepEqual(frames.map((f) => f.message.id), [user.id, notice.id]);
  assert.equal(frames.some((f) => typeof f.seq === 'number'), false, 'out-of-turn frames: no top-level seq');
  ws.close();
});
