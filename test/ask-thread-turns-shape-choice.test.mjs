import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shapeChoiceCard, SHAPE_CHOICE_PENDING_LINE } from '../src/core/ask/shape-choice.mjs';

let homeDir, srv, base, mod, store, prevHome;
before(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'worca-cc-askshape-'));
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  store = await import('../src/core/ask/store.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  await Promise.race([new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true });
});
const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const send = (id, text, extra = {}) => post(`/api/ask/threads/${id}/messages`, { text, model: 'claude-opus-5-5', effort: 'high', context: {}, ...extra });
const idle = async () => { for (let i = 0; i < 500 && [...mod._testing.askJobs.values()].some((j) => j.status === 'running'); i++) await new Promise((r) => setTimeout(r, 10)); };
let n = 0;
function openThread(open = true) {
  const t = store.createThread();
  const cardId = `card_0000dd${String(++n).padStart(2, '0')}`;
  store.appendMessage(t.id, { role: 'user', text: 'build a big thing' });
  store.appendMessage(t.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: cardId, state: open ? 'proposed' : 'answered', card: { ...shapeChoiceCard(), ...(open ? {} : { choice: 'run_as_is' }) } }] });
  return { id: t.id, cardId };
}
const blockOf = (t) => store.findCard(t.id, t.cardId).block;

const lastReply = (t) => store.listMessages(t.id).filter((m) => m.role === 'assistant').at(-1);
const runCards = (m) => (m.blocks || []).filter((b) => b.kind === 'card' && !b.card.type);

async function keepsOpen(text) {
  await idle();
  const t = openThread();
  const r = await send(t.id, text);
  assert.equal(r.status, 202);
  assert.equal(blockOf(t).state, 'proposed');
  await idle();
  assert.equal(blockOf(t).state, 'proposed');
  const user = store.listMessages(t.id).filter((m) => m.role === 'user').at(-1);
  assert.equal(user.text, text);
  assert.equal((user.blocks || []).some((b) => b.kind === 'notice'), false);
  assert.equal(store.listMessages(t.id).some((m) => /worca event/.test(m.text || '')), false);
  const reply = lastReply(t);
  assert.ok(reply.text.endsWith(SHAPE_CHOICE_PENDING_LINE));
  assert.equal(runCards(reply).length, 0);
}

test("typed 'Use Shaper!' keeps the card open; the text is the person's own and the reply ends with the pending line", () => keepsOpen('Use Shaper!'));

test("typed 'run it' and 'run as is' keep the card open and get the pending line", async () => {
  await keepsOpen('run it');
  await keepsOpen('run as is');
});

test('cases: The person types something else → card stays open', async () => {
  await idle();
  const t = openThread();
  assert.equal((await send(t.id, 'how long will it take?')).status, 202);
  assert.equal(blockOf(t).state, 'proposed');
  await idle();
  const user = store.listMessages(t.id).filter((m) => m.role === 'user').at(-1);
  assert.equal(user.text, 'how long will it take?');
  assert.equal((user.blocks || []).some((b) => b.kind === 'notice'), false);
});

test("a click still answers after a typed 'use shaper'", async () => {
  await idle();
  const t = openThread();
  await send(t.id, 'use shaper');
  await idle();
  assert.equal(blockOf(t).state, 'proposed');
  const pick = await post(`/api/ask/threads/${t.id}/cards/${t.cardId}`, { choice: 'use_shaper' });
  assert.equal(pick.status, 200);
  assert.deepEqual([blockOf(t).state, blockOf(t).card.choice], ['answered', 'use_shaper']);
  await idle();
  assert.ok(store.listMessages(t.id).some((m) => m.role === 'user' && new RegExp(`^\\[worca event\\] question card ${t.cardId} answered: option "use_shaper"`).test(m.text || '')));
  const again = await post(`/api/ask/threads/${t.id}/cards/${t.cardId}`, { choice: 'run_as_is' });
  assert.deepEqual([again.status, (await again.json()).error], [409, 'card is answered']);
});

test("with no open card a typed 'use shaper' is an ordinary message", async () => {
  await idle();
  const t = openThread(false);
  assert.equal((await send(t.id, 'use shaper')).status, 202);
  await idle();
  const user = store.listMessages(t.id).filter((m) => m.role === 'user').at(-1);
  assert.equal(user.text, 'use shaper');
});

test('start the run keeps the card open and the reply ends with the reminder (the parent hold is pinned in ask-question-turn.test.mjs)', async () => {
  await idle();
  const t = openThread();
  assert.equal((await send(t.id, 'start the run')).status, 202);
  await idle();
  assert.equal(blockOf(t).state, 'proposed');
  const reply = lastReply(t);
  assert.equal(runCards(reply).length, 0);
  assert.ok(reply.text.endsWith(SHAPE_CHOICE_PENDING_LINE));
});

test('an unrelated message keeps the card open and its reply ends with the reminder', async () => {
  await idle();
  const t = openThread();
  await send(t.id, 'what time is it?');
  await idle();
  assert.equal(blockOf(t).state, 'proposed');
  assert.ok(lastReply(t).text.endsWith(SHAPE_CHOICE_PENDING_LINE));
});

test('on an answered card no reply carries the reminder', async () => {
  await idle();
  const a = openThread(false);
  await send(a.id, 'what time is it?');
  await idle();
  assert.equal(store.listMessages(a.id).some((m) => (m.text || '').includes(SHAPE_CHOICE_PENDING_LINE)), false);
});
