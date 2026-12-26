import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { bootSidebar, stopSidebar, ok, OFFLINE, pairedRoutes, SNAP } from './helpers/sidebar-harness.mjs';

afterEach(stopSidebar);
const BASE = { 'worca.baseUrl': 'http://127.0.0.1:4888' };
const PAIRED = { ...BASE, 'worca.token': 'tok' };
const [A, B] = ['askt_0000000a', 'askt_0000000b'];
const THREADS = [{ id: A, title: 'Chat A' }, { id: B, title: 'Chat B' }];
const PAIR = '/api/extension/pair';
const code = (requestId, digits) => ok({ requestId, code: digits, pollKey: 'pk', expiresAt: 0 });
const unpaired = () => ok({ code: 'extension-unpaired', error: 'not paired' }, 401);
const saying = (id, text, more = {}) => { const s = SNAP(id); s.messages[0].text = text; return { ...s, ...more }; };
const chat = (h) => h.$('.chat-head select[aria-label="Chat"]');
const press = (h, label) => h.click([...h.$$('button')].find((b) => b.textContent === label));
const count = (h, path) => h.paths().filter((p) => p === path).length;

test('the background hears from an open sidebar within 30 seconds, after which Chrome stops an idle service worker', async () => {
  const h = await bootSidebar({ storage: PAIRED, route: pairedRoutes() });
  await h.tick(29_000);
  assert.ok(h.posted.some((m) => m.type === 'ping'));
});

test('only the newest Connect decides the screen: a late answer to an earlier click changes nothing', async () => {
  for (const late of [code('req1', '111111'), ok({ error: 'busy' }, 500), OFFLINE]) {
    const first = Promise.withResolvers();
    let clicks = 0;
    const h = await bootSidebar({ storage: BASE, route: pairedRoutes((p) => (p === PAIR ? ((clicks += 1) === 1 ? first.promise : code('req2', '222333')) : null)) });
    await press(h, 'Connect');
    await press(h, 'Connect');
    assert.match(h.$('.wx-pairing').textContent, /222 333/);
    first.resolve(late);
    await h.flush();
    assert.match(h.$('.wx-pairing')?.textContent ?? 'the code is gone', /222 333/);
    stopSidebar();
  }
});

test('saving another address ends a pairing: the old code is not asked for again and its late answer changes nothing', async () => {
  const poll = Promise.withResolvers();
  const h = await bootSidebar({ storage: BASE, route: pairedRoutes((p) => (p === PAIR ? code('req1', '111111') : p === `${PAIR}/req1` ? poll.promise : null)) });
  const save = async (address) => { h.doc.getElementById('wx-base-url').value = address; await press(h, 'Save'); };
  await press(h, 'Connect');
  await save('http://127.0.0.1:4889');
  await h.tick(1500);
  assert.equal(count(h, `${PAIR}/req1`), 0);
  await press(h, 'Connect');
  await h.tick(1500);
  assert.equal(count(h, `${PAIR}/req1`), 1);
  await save('http://127.0.0.1:4890');
  poll.resolve(ok({ status: 'denied' }));
  await h.flush();
  assert.ok(h.$('.wx-unpaired'));
});

test('a first load that fails right after the pairing shows the reason and is tried again, never the used code', async () => {
  let broken = true;
  const h = await bootSidebar({ storage: BASE, route: pairedRoutes((p) => (p === PAIR ? code('req1', '111111')
    : p === `${PAIR}/req1` ? ok({ status: 'approved', token: 'tok', id: 'ext_1' })
      : p === '/api/ask/models' && broken ? ok({ error: 'the catalog is broken' }, 500) : null)) });
  await press(h, 'Connect');
  await h.tick(1500);
  assert.match(h.$('.wx-offline')?.textContent ?? 'the code is still there', /the catalog is broken/);
  broken = false;
  await h.tick(5000);
  assert.ok(h.$('textarea.ask-input'), 'connected');
});

test('a pairing that ended waits for the token of another window and keeps it, and forgets only its own', async () => {
  const boot = () => bootSidebar({ storage: PAIRED, route: pairedRoutes((p, o) => (p === '/api/extension/status' && o.headers.Authorization !== `Bearer ${valid}` ? unpaired() : null)) });
  let valid = 'tok';
  const h = await boot();
  valid = 'tok2';
  h.sockets[0].onclose({ code: 4003 });
  await h.tick(1500);
  h.store['worca.token'] = 'tok2';
  await h.tick(500);
  assert.equal(h.store['worca.token'], 'tok2');
  assert.ok(h.$('textarea.ask-input'), 'still in the chat');
  assert.deepEqual(h.sockets.at(-1).protocols, ['worca-ext', 'tok2']);
  stopSidebar();
  valid = 'tok';
  const alone = await boot();
  valid = 'tok2';
  alone.sockets[0].onclose({ code: 4003 });
  await alone.tick(2000);
  assert.equal(alone.store['worca.token'], undefined);
  assert.ok(alone.$('.wx-unpaired'));
});

test('the late close of a replaced socket neither reconnects nor cuts off the new one', async () => {
  const answers = { [`/api/ask/threads/${A}`]: SNAP(A), '/api/ask/models': { models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['high'] }] } };
  const h = await bootSidebar({ storage: PAIRED, route: pairedRoutes((p, o, method) => (method === 'POST' ? OFFLINE : answers[p] ? ok(answers[p]) : null), { threads: THREADS }) });
  await h.change(chat(h), A);
  h.type('hello');
  await h.click(h.$('.ask-send'));
  await h.fromBackground({ type: 'context', id: h.posted.at(-1).id, data: null });
  await press(h, 'Try again');
  assert.equal(h.sockets.length, 2);
  const probes = count(h, '/api/extension/hello');
  h.sockets[0].onclose({ code: 1006 });
  await h.tick(1500);
  assert.equal(count(h, '/api/extension/hello'), probes);
  await h.frame({ type: 'ask-title', threadId: A, title: 'Named by the new socket' });
  assert.equal(chat(h).selectedOptions[0].textContent, 'Named by the new socket');
});

test('a turn that ended while the socket was down gives Send back after the reconnect', async () => {
  let snap = { ...SNAP(A), inFlight: { messageId: 'askm_00000002' } };
  const h = await bootSidebar({ storage: PAIRED, route: pairedRoutes((p) => (p === `/api/ask/threads/${A}` ? ok(snap) : null), { threads: THREADS }) });
  await h.change(chat(h), A);
  assert.equal(h.$('.ask-send').hidden, true, 'the turn runs');
  snap = SNAP(A);
  await h.frame({ type: 'hello' });
  assert.equal(h.$('.ask-send').hidden, false);
});

test('a slow answer for the chat before never replaces or closes the chat that is open now', async () => {
  for (const late of [ok(saying(A, 'words of A')), ok({ error: 'gone' }, 404)]) {
    const slow = Promise.withResolvers();
    const h = await bootSidebar({ storage: PAIRED, route: pairedRoutes((p) => (p === `/api/ask/threads/${A}` ? slow.promise : p === `/api/ask/threads/${B}` ? ok(saying(B, 'words of B')) : null), { threads: THREADS }) });
    await h.change(chat(h), A);
    await h.change(chat(h), B);
    slow.resolve(late);
    await h.flush();
    assert.equal(chat(h).value, B);
    assert.deepEqual(h.$$('.ask-msg').map((m) => m.textContent), ['words of B']);
    stopSidebar();
  }
});
