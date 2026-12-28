import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

useTempHome(after);

let homeDir, srv, base, wsBase, mod, prevHome;

before(async () => {
  homeDir = tmpDir('worca-cc-askthreads-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}/ws`;
});

after(async () => {
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true });
});

const del = (p) => fetch(`${base}${p}`, { method: 'DELETE' });
const chatFrameTypes = () => {
  const root = new URL('../', import.meta.url);
  const files = ['ui/server/', 'ui/routes/', 'src/core/ask/'].flatMap((d) => readdirSync(new URL(d, root), { recursive: true }).filter((f) => f.endsWith('.mjs')).map((f) => d + f));
  return new Set(files.flatMap((f) => [...readFileSync(new URL(f, root), 'utf8').matchAll(/(?:type: |emit\(|[?:] )'(ask-[a-z-]+)'/g)].map((m) => m[1])));
};

test('DELETE /api/ask/threads (bulk) removes every chat, stops jobs, clears askDeleting and broadcasts ask-history-cleared', async () => {
  const store = await import('../src/core/ask/store.mjs');
  const msgs = [];
  const ws = new WebSocket(wsBase, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const a = store.createThread();
  const b = store.createThread();
  const m = store.appendMessage(a.id, { role: 'user', text: 'x' });
  store.addAttachment(a.id, m.id, { name: 'n.md', text: 'hello' });
  const dir = store.attachmentsDir(a.id);
  assert.ok(existsSync(dir));
  const stops = [];
  const graceTimer = setTimeout(() => {}, 60_000);
  mod._testing.askJobs.set(b.id, { turn: { stop: () => stops.push(b.id) }, status: 'running', graceTimer });
  const total = store.countThreads();
  assert.ok(total >= 2);
  const r = await del('/api/ask/threads');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.deepEqual(j.failed, []);
  assert.equal(j.removed.threads, total);
  assert.equal(j.removed.worktrees, 0);
  assert.equal(store.countThreads(), 0);
  assert.equal(store.countAttachments(), 0);
  assert.ok(!existsSync(dir), 'attachment dir gone');
  assert.ok(stops.length >= 1, 'the running job was stopped');
  assert.equal(mod._testing.askJobs.has(b.id), false, 'the job entry was dropped');
  assert.equal(mod._testing.askDeleting.size, 0, 'askDeleting is empty again');
  await new Promise((res, rej) => {
    const t0 = Date.now();
    (function tick() {
      if (msgs.some((x) => x.type === 'ask-history-cleared')) return res();
      if (Date.now() - t0 > 4000) return rej(new Error('no ask-history-cleared frame'));
      setTimeout(tick, 15);
    })();
  });
  const frame = msgs.find((x) => x.type === 'ask-history-cleared');
  assert.deepEqual(frame, { type: 'ask-history-cleared' }, 'seq-less, threadId-less out-of-turn frame');
  ws.close();
  const again = await (await del('/api/ask/threads')).json();
  assert.deepEqual(again, { ok: true, removed: { threads: 0, worktrees: 0 }, failed: [] });
  const hist = await (await fetch(`${base}/api/ask/history`)).json();
  assert.deepEqual(hist, { threads: 0, worktrees: 0, attachments: 0, inFlight: 0 });
});

test('show_files copies on the attachment route: an SVG gets the sandbox CSP; ?as=text is JSON {text} for text kinds only, capped, owner-only', async () => {
  const store = await import('../src/core/ask/store.mjs');
  const url = (t, a, q = '') => `${base}/api/ask/threads/${t}/attachments/${a}${q}`;
  await checkRows([
    { name: 'an SVG copy is served as image/svg+xml with the sandbox CSP; a PNG has no CSP', run: async () => {
      const t = store.createThread();
      const svg = store.addAttachment(t.id, null, { name: 'logo.svg', kind: 'image', mime: 'image/svg+xml', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
      const png = store.addAttachment(t.id, null, { name: 'a.png', kind: 'image', mime: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex') });
      const r = await fetch(url(t.id, svg.id));
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'image/svg+xml');
      assert.equal(r.headers.get('content-security-policy'), "sandbox; default-src 'none'");
      const rp = await fetch(url(t.id, png.id));
      assert.equal(rp.status, 200);
      assert.equal(rp.headers.get('content-security-policy'), null);
    } },
    { name: '?as=text: a markdown copy comes back as {text}; an SVG is 415; a text body over 2 MiB is 413', run: async () => {
      const t = store.createThread();
      const md = store.addAttachment(t.id, null, { name: 'r.md', kind: 'text', mime: 'text/markdown', text: '# Report' });
      const svg = store.addAttachment(t.id, null, { name: 'logo.svg', kind: 'image', mime: 'image/svg+xml', data: Buffer.from('<svg/>') });
      const big = store.addAttachment(t.id, null, { name: 'big.md', kind: 'text', mime: 'text/markdown', text: 'a'.repeat(2 * 1024 * 1024 + 1) });
      const r = await fetch(url(t.id, md.id, '?as=text'));
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { text: '# Report' });
      assert.equal((await fetch(url(t.id, svg.id, '?as=text'))).status, 415);
      assert.equal((await fetch(url(t.id, big.id, '?as=text'))).status, 413);
    } },
    { name: 'shared sign-in: another person gets 404 on ?as=text, the owner gets 200', run: async () => {
      const prev = process.env.WORCA_IDENTITY_HEADER;
      process.env.WORCA_IDENTITY_HEADER = 'x-test-user';
      process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1,::1';
      try {
        const t = store.createThread({ createdBy: 'bob@example.com' });
        const md = store.addAttachment(t.id, null, { name: 'r.md', kind: 'text', mime: 'text/markdown', text: 'mine' });
        assert.equal((await fetch(url(t.id, md.id, '?as=text'), { headers: { 'x-test-user': 'ada@example.com' } })).status, 404);
        assert.equal((await fetch(url(t.id, md.id, '?as=text'), { headers: { 'x-test-user': 'bob@example.com' } })).status, 200);
      } finally {
        if (prev === undefined) delete process.env.WORCA_IDENTITY_HEADER; else process.env.WORCA_IDENTITY_HEADER = prev;
      }
    } },
  ]);
});

test('bootMaintenance sweeps streaming messages and reports the ask summary', async () => {
  const store = await import('../src/core/ask/store.mjs');
  const thread = store.createThread();
  store.appendMessage(thread.id, { role: 'user', text: 'q' });
  const asst = store.appendMessage(thread.id, { role: 'assistant', text: 'partial', status: 'streaming' });
  const cloneCard = (id) => ({ role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id, state: 'cloning', card: { type: 'clone' } }] });
  const oldClone = store.appendMessage(thread.id, cloneCard('card_0c0c0c01'));
  const boot = (await import('../ui/server/boot-maintenance.mjs')).createBootMaintenance(mod._testing.ctx).bootMaintenance();
  assert.equal(store.getMessage(asst.id).status, 'error');
  assert.equal(store.getMessage(oldClone.id).blocks[0].state, 'failed', 'an old clone card too');
  const live = store.appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
  const liveClone = store.appendMessage(thread.id, cloneCard('card_0c0c0c02'));
  const summary = await boot;
  assert.equal(store.getMessage(live.id).status, 'streaming');
  assert.equal(store.getMessage(liveClone.id).blocks[0].state, 'cloning');
  store.finishMessage(live.id, { text: '', blocks: [], status: 'done' });
  store.setMessageBlocks(liveClone.id, []);
  assert.equal(typeof summary.ask.interrupted, 'number');
  assert.ok(summary.ask.interrupted >= 1);
  assert.equal(typeof summary.ask.emptyThreads, 'number');
  const row = store.getMessage(asst.id);
  assert.equal(row.status, 'error');
  assert.ok(row.blocks.some((b) => b.kind === 'notice'));
});

test('on a shared sign-in the live text of a chat reaches the pages of its owner and nobody else', async (t) => {
  const store = await import('../src/core/ask/store.mjs');
  const { broadcast, sockets, askJobs } = mod._testing;
  const [ANA, BO] = ['ana@example.com', 'bo@example.com'];
  Object.assign(process.env, { WORCA_IDENTITY_HEADER: 'x-test-user', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1,::1' });
  const page = (worcaViewer) => { const got = []; const ws = { OPEN: 1, readyState: 1, worcaViewer, terminalAllowed: true, send: (x) => got.push(JSON.parse(x)) }; sockets.add(ws); return { ws, got }; };
  const [ana, bo] = [page(ANA), page(BO)];
  t.after(() => { delete process.env.WORCA_IDENTITY_HEADER; delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES; for (const p of [ana, bo]) sockets.delete(p.ws); });
  const [mine, his] = [ANA, BO].map((createdBy) => store.createThread({ createdBy }).id);

  const types = [...chatFrameTypes()];
  assert.ok(['ask-message', 'ask-delta', 'ask-card', 'ask-command', 'ask-widgets'].every((type) => types.includes(type)), String(types));
  for (const type of types) broadcast({ type, threadId: mine, text: 'private' });
  broadcast({ type: 'projects-changed' });
  assert.deepEqual(ana.got.map((f) => f.type), [...types, 'projects-changed']);
  assert.deepEqual(bo.got.map((f) => f.type), ['projects-changed']);

  ana.got.length = 0; bo.got.length = 0;
  const as = (who, method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-test-user': who }, ...(body && { body: JSON.stringify(body) }) });
  assert.equal((await as(ANA, 'POST', `/api/ask/threads/${mine}/messages`, { text: 'hello', model: 'claude-opus-5-5', effort: 'high' })).status, 202);
  await waitFor(() => ana.got.some((f) => f.type === 'ask-done') && askJobs.get(mine)?.status !== 'running');
  assert.ok(ana.got.some((f) => f.type === 'ask-delta'));
  assert.deepEqual(bo.got.filter((f) => f.type.startsWith('ask-')), [], 'a whole real reply');

  assert.equal((await as(BO, 'DELETE', '/api/ask/threads')).status, 200);
  assert.deepEqual([!!store.getThread(mine), !!store.getThread(his)], [true, false]);
  assert.deepEqual(ana.got.find((f) => f.type === 'ask-history-cleared').threadIds, [his], 'the others hear only which chats are gone');
});
