import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

after(endTurnsAndServer);
useTempHome(after);
let sandboxHome, srv, base, store, mod;
const prevEnv = {};
const send = async (method, p, b) => { const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b ?? {}) }); return { status: r.status, body: await r.json() }; };

before(async () => {
  sandboxHome = tmpDir('worca-ask-lock-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_MOCK']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs'); srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  store = await import('../src/core/ask/store.mjs');
});
const waitForEveryTurnWhileTheMockIsOn = () => waitFor(() => [...mod._testing.askJobs.values()].every((j) => j.status !== 'running'));
async function endTurnsAndServer() {
  await waitForEveryTurnWhileTheMockIsOn();
  if (srv) await Promise.race([new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
}

function codexChat() {
  const t = store.createThread();
  store.updateThread(t.id, { model: 'gpt-5.5', effort: 'low', engine: 'codex' });
  store.appendMessage(t.id, { role: 'user', text: 'hi' });
  store.appendMessage(t.id, { role: 'assistant', text: 'hello', status: 'done', model: 'gpt-5.5', effort: 'low', engine: 'codex' });
  return t.id;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(id) {
  for (let i = 0; i < 500 && mod._testing.askJobs.get(id)?.status === 'running'; i++) await sleep(10);
  assert.notEqual(mod._testing.askJobs.get(id)?.status, 'running', 'the turn settled');
}
const SWITCH = (id, body) => send('POST', `/api/ask/threads/${id}/engine`, body);

test('POST …/engine switches in one step; the next turn starts a fresh session with the transcript and records its engine', async () => {
  const id = codexChat();
  store.updateThread(id, { sessionId: 'codex:thr-1' });
  const reworded = store.appendMessage(id, { role: 'user', text: 'the wording taken back' });
  store.appendSupersedingMessage(id, { text: 'the final wording' }, reworded.id);
  const r = await SWITCH(id, { engine: 'claude', model: 'claude-opus-5-5', effort: 'high', dropTurns: 0 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.engineSwitch, { engine: 'claude', model: 'claude-opus-5-5', effort: 'high' });
  assert.equal(r.body.thread.id, id);
  assert.equal(Object.hasOwn(r.body.thread, 'readOutside'), false, 'the browser never learns that the chat read outside text');
  const t = store.getThread(id);
  assert.equal(t.id, id);
  assert.deepEqual([t.engine, t.model, t.effort, t.sessionId], ['claude', 'claude-opus-5-5', 'high', null]);
  const rows = store.listMessages(id);
  assert.deepEqual(rows.slice(0, 2).map((m) => m.text), ['hi', 'hello'], 'earlier messages are untouched');
  const div = rows.at(-1);
  assert.equal(div.role, 'system');
  assert.deepEqual(div.blocks[0].engineSwitch, { from: 'codex', to: 'claude', model: 'claude-opus-5-5', effort: 'high', droppedTurns: 0 });
  assert.equal((await (await fetch(`${base}/api/ask/threads/${id}`)).json()).thread.engine, 'claude');
  const post = await send('POST', `/api/ask/threads/${id}/messages`, { text: 'and now?', model: 'claude-opus-5-5', effort: 'high' });
  assert.equal(post.status, 202, JSON.stringify(post.body));
  const job = mod._testing.askJobs.get(id);
  assert.equal(job.turn.resumeSessionId, null, 'never the other engine\'s session');
  assert.match(job.turn.prompt, /\bhi\b[\s\S]*\bhello\b[\s\S]*the final wording[\s\S]*and now\?$/, 'the new engine reads the chat so far');
  assert.doesNotMatch(job.turn.prompt, /the wording taken back/, 'a message the person replaced is not told');
  await idle(id);
  const reply = store.listMessages(id).filter((m) => m.role === 'assistant').at(-1);
  assert.deepEqual([reply.engine, reply.model, reply.effort], ['claude', 'claude-opus-5-5', 'high']);

  const long = codexChat();
  store.updateThread(long, { sessionId: 'codex:thr-2' });
  for (let i = 0; i < 3; i++) store.appendMessage(long, { role: 'user', text: `${i} ${'x'.repeat(250_000)}` });
  const to = { engine: 'claude', model: 'claude-opus-5-5', effort: 'high' };
  for (const answer of [{}, { dropTurns: 0 }, { dropTurns: 1 }]) {
    const no = await SWITCH(long, { ...to, ...answer });
    assert.deepEqual([no.status, no.body.code, no.body.droppedTurns], [409, 'confirm-dropped-turns', 3], JSON.stringify(answer));
    assert.deepEqual([store.getThread(long).engine, store.getThread(long).sessionId], ['codex', 'codex:thr-2'], 'the chat stays as it was');
  }
  assert.equal((await SWITCH(long, { ...to, dropTurns: 3 })).status, 200);
});
