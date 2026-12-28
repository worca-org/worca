import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { holdMockTurn, isAssistant, isTextDelta } from './helpers/ask-hold.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let homeDir, srv, base, wsBase, mod, prevHome, prevOsHome, prevProfile;
const JSONH = { 'Content-Type': 'application/json' };
const MODEL = { model: 'claude-opus-5-5', effort: 'high' };

before(async () => {
  homeDir = tmpDir('worca-cc-askmsg-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  prevOsHome = process.env.HOME; prevProfile = process.env.USERPROFILE;
  process.env.HOME = homeDir; process.env.USERPROFILE = homeDir;
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;
});

after(async () => {
  for (const [, job] of mod._testing.askJobs) { try { job.turn?.stop?.(); } catch {} }
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  if (prevOsHome === undefined) delete process.env.HOME; else process.env.HOME = prevOsHome;
  if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
  delete process.env.WORCA_MOCK;
  delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
  await rm(homeDir, { recursive: true, force: true });
});

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
const newThread = async () => (await (await post('/api/ask/threads', {})).json()).thread;
const snapshot = async (id) => (await fetch(`${base}/api/ask/threads/${id}`)).json();

function openWs(query = '') {
  const ws = new WebSocket(`${wsBase}${query}`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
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
const framesFor = (msgs, threadId) => msgs.filter((m) => m.threadId === threadId
  && typeof m.type === 'string' && m.type.startsWith('ask-') && typeof m.seq === 'number');

test('a full mock turn: 202, stamped frames to ask-done, persistence, session, title, echo', async () => {
  const t = await newThread();
  const { ws, msgs, opened } = openWs(`?threadId=${t.id}`);
  await opened;
  const r = await post(`/api/ask/threads/${t.id}/messages`, { text: 'hi there', ...MODEL });
  assert.equal(r.status, 202);
  const { userMessageId, assistantMessageId } = await r.json();
  assert.match(userMessageId, /^askm_[0-9a-f]{8}$/);
  await waitFor(() => framesFor(msgs, t.id).some((f) => f.type === 'ask-done'));
  const frames = framesFor(msgs, t.id);
  assert.equal(frames[0].type, 'ask-start');
  assert.equal(frames[0].userMessageId, userMessageId);
  assert.equal(frames[0].messageId, assistantMessageId);
  for (let i = 1; i < frames.length; i += 1) {
    assert.equal(frames[i].seq, frames[i - 1].seq + 1, 'per-job monotonic seq');
  }
  const done = frames.at(-1);
  assert.equal(done.type, 'ask-done');
  assert.equal(done.status, 'done');
  assert.equal(done.threadTotals.turns, 1);
  const echo = msgs.find((m) => m.type === 'ask-message' && m.threadId === t.id);
  assert.ok(echo && echo.message.id === userMessageId, 'user message echoed for other tabs');
  const snap = await snapshot(t.id);
  const asst = snap.messages.find((m) => m.id === assistantMessageId);
  assert.equal(asst.status, 'done');
  assert.equal(asst.text, '[mock] hi there', 'the mock echoes the USER text — the context header was stripped');
  assert.equal(snap.thread.sessionId, 'mock-session-ask-1');
  assert.equal(snap.inFlight, null);
  const titled = await waitFor(() => msgs.find((m) => m.type === 'ask-title' && m.threadId === t.id));
  assert.ok(typeof titled.title === 'string' && titled.title, 'ask-title carries the new title');
  assert.equal((await snapshot(t.id)).thread.title, titled.title, 'the announced title is the stored one');
  ws.close();
});

test('mid-turn reconnect: ?threadId= replay and {type:subscribe,threadId} both deliver the stamped prefix', async (tc) => {
  const release = holdMockTurn(tc, isAssistant);
  const t = await newThread();
  const a = openWs(`?threadId=${t.id}`);
  await a.opened;
  await post(`/api/ask/threads/${t.id}/messages`, { text: 'MOCK_SLOW replay me', ...MODEL });
  await waitFor(() => release.reached() >= 1);
  assert.ok(!framesFor(a.msgs, t.id).some((f) => f.type === 'ask-done'), 'the held turn is still in flight');
  await waitFor(() => framesFor(a.msgs, t.id).length >= 3);
  const b = openWs(`?threadId=${t.id}`);
  await b.opened;
  await waitFor(() => framesFor(b.msgs, t.id).length >= 3);
  const seqOf = (list) => list.map((f) => `${f.seq}:${f.type}`);
  const bFrames = framesFor(b.msgs, t.id);
  assert.deepEqual(seqOf(bFrames.slice(0, 3)), seqOf(framesFor(a.msgs, t.id).slice(0, 3)), 'replayed prefix identical');
  const c = openWs();
  await c.opened;
  c.ws.send(JSON.stringify({ type: 'subscribe', threadId: t.id }));
  // Why: On a slow machine live frames arrive before the replay: do not check the order of arrival.
  await waitFor(() => framesFor(c.msgs, t.id).some((f) => f.seq === 1));
  const cSeqs = [...new Set(framesFor(c.msgs, t.id).map((f) => f.seq))].sort((x, y) => x - y);
  assert.deepEqual(cSeqs.slice(0, 3), [1, 2, 3], 'in-band subscribe replays from the start');
  release();
  await waitFor(() => framesFor(a.msgs, t.id).some((f) => f.type === 'ask-done'));
  a.ws.close(); b.ws.close(); c.ws.close();
});

test('two messages sent to one chat at the same moment start one reply: the other is refused', async () => {
  const thread = await newThread();
  const send = (text) => mod._testing.startAskTurn({ threadId: thread.id, thread, ctx: {}, ...MODEL, text });
  const [first, second] = await Promise.all([send('one'), send('two')]);
  assert.deepEqual([first.ok, second.ok, second.status], [true, false, 409]);
  const snap = await settled(thread.id);
  assert.deepEqual(snap.messages.map((m) => m.role), ['user', 'assistant']);
});

test('stop: ask-done stopped/user with costUsd null; idempotent; bad shape 400', async (tc) => {
  const release = holdMockTurn(tc, isTextDelta);
  const t = await newThread();
  const { ws, msgs, opened } = openWs(`?threadId=${t.id}`);
  await opened;
  await post(`/api/ask/threads/${t.id}/messages`, { text: 'MOCK_SLOW stopping', ...MODEL });
  await waitFor(() => framesFor(msgs, t.id).some((f) => f.type === 'ask-delta'));
  await waitFor(() => release.reached() >= 1);
  assert.ok(!framesFor(msgs, t.id).some((f) => f.type === 'ask-done'), 'the held turn is still streaming');
  assert.deepEqual(await (await post(`/api/ask/threads/${t.id}/stop`, {})).json(), { ok: true });
  const done = await waitFor(() => framesFor(msgs, t.id).find((f) => f.type === 'ask-done'));
  assert.equal(done.status, 'stopped');
  assert.equal(done.reason, 'user');
  assert.equal(done.costUsd, null, 'no result frame arrived before the abort');
  assert.deepEqual(await (await post(`/api/ask/threads/${t.id}/stop`, {})).json(), { ok: true }, 'idempotent after done');
  assert.equal((await post('/api/ask/threads/zzz/stop', {})).status, 400);
  const snap = await snapshot(t.id);
  const asst = snap.messages.at(-1);
  assert.equal(asst.status, 'stopped');
  assert.equal(asst.reason, 'user');
  assert.equal(asst.costUsd, null);
  assert.equal(snap.thread.totals.turns, 1, 'a null-cost turn still counts');
  ws.close();
});

const b64 = (x) => Buffer.from(x).toString('base64');

test('any file type is accepted: .py text, .zip generic binary, mislabelled .png; the generic body downloads as an attachment', async () => {
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 1, 2, 3]);
  const t = await newThread();
  const { ws, msgs, opened } = openWs(`?threadId=${t.id}`);
  await opened;
  const r = await post(`/api/ask/threads/${t.id}/messages`, { text: 'look', ...MODEL, attachments: [
    { name: 'tool.py', dataBase64: b64('print(1)\n') }, { name: 'a.ZIP', dataBase64: zip.toString('base64') },
    { name: 'spoof.png', dataBase64: b64('plain text, not a png') }, { name: 'vector.svg', dataBase64: b64('<svg onload="x"/>') },
    { name: 'README', dataBase64: zip.toString('base64') }] });
  assert.equal(r.status, 202, JSON.stringify(await r.clone().json()));
  await waitFor(() => framesFor(msgs, t.id).some((f) => f.type === 'ask-done'));
  const rows = Object.fromEntries((await snapshot(t.id)).attachments.map((a) => [a.name, a]));
  assert.deepEqual(['tool.py', 'a.ZIP', 'spoof.png', 'vector.svg', 'README'].map((n) => [rows[n].kind, rows[n].mime]), [
    ['text', 'text/plain'], ['binary', 'application/octet-stream'], ['text', 'text/plain'], ['text', 'text/plain'], ['binary', 'application/octet-stream']]);
  assert.ok(existsSync(join(homeDir, '.worca-cc', 'ask', t.id, 'att', `${rows['a.ZIP'].id}.zip`)), 'the original extension is kept on disk');
  assert.ok(existsSync(join(homeDir, '.worca-cc', 'ask', t.id, 'att', `${rows.README.id}.bin`)), 'no extension -> .bin');
  const dl = await fetch(`${base}/api/ask/threads/${t.id}/attachments/${rows['a.ZIP'].id}`);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
  assert.match(dl.headers.get('content-disposition'), /^attachment;.*a\.ZIP/);
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), zip);
  assert.equal((await fetch(`${base}/api/ask/threads/${t.id}/attachments/${rows['a.ZIP'].id}?as=text`)).status, 415);
  const svg = await fetch(`${base}/api/ask/threads/${t.id}/attachments/${rows['vector.svg'].id}`);
  assert.equal(svg.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(svg.headers.get('x-content-type-options'), 'nosniff');
  ws.close();
});

test('POST /messages is 403 while the total cost window is spent — chat stops at the cap it helps fill', async () => {
  const { setTotalCostLimitUsd } = await import('../src/core/settings.mjs');
  const { recordAskCostDelta, budgetStatus } = await import('../src/core/cost-budget.mjs');
  const t = await newThread();
  await setTotalCostLimitUsd(1);
  try {
    recordAskCostDelta({ threadId: t.id, messageId: 'msg_budget01', amountUsd: 1.5 });
    assert.equal(budgetStatus().blocked, true, 'fixture: the window is spent by chat alone');
    const r = await post(`/api/ask/threads/${t.id}/messages`, { text: 'hi', ...MODEL });
    assert.equal(r.status, 403);
    const body = await r.json();
    assert.equal(body.budget.blocked, true);
    assert.equal((await snapshot(t.id)).messages.length, 0, 'nothing was written');
    assert.equal(mod._testing.askJobs.has(t.id), false, 'no turn started');
  } finally {
    await setTotalCostLimitUsd(null);
  }

  const { ctx } = mod._testing;
  const { brokerStartRefusal } = ctx;
  ctx.brokerStartRefusal = async (_req, models) => `no key for ${models}`;
  delete process.env.WORCA_MOCK;
  try {
    assert.deepEqual(await ctx.askCredentialGate({}, MODEL.model), { status: 409, error: `no key for ${MODEL.model}`, code: 'credential-missing' }, 'nor on a sign-in that is not the person\'s');
  } finally {
    process.env.WORCA_MOCK = '1';
    ctx.brokerStartRefusal = brokerStartRefusal;
  }
});

const settled = async (id) => {
  for (let i = 0; i < 600; i++) { const s = await snapshot(id); if (!s.inFlight) return s; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error('the turn never settled');
};
