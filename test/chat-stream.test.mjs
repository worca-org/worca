import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST, CUT_OFF } from './helpers/fake-host.mjs';
import { createStream } from '../ui/public/chat/stream.mjs';

const page = usePage({ beforeEach, afterEach });
const A = 'ask_1'; const B = 'ask_2';
const streams = [];
afterEach(() => { for (const s of streams.splice(0)) s.destroy(); });

function rig({ ctx = {}, st: over = {}, stored = null } = {}) {
  const st = { destroyed: false, open: true, host: 'page', threadId: null, wantThread: undefined, model: null, loadGen: 0, designGen: 0, scopeHeld: null, unread: false,
    unreadThread: null, mcp: {}, queues: new Map(), askedIn: new Set(), commands: new Map(), rowEls: null, seenRows: new Set(), pinned: false, restoreTop: 12, stopBy: null, ...over };
  const stop = page.document.createElement('button'); stop.hidden = true;
  const drawn = []; const got = {}; let clock = 1000;
  const { deps, asked, names } = page.deps({
    doc: page.document, st, fetch: globalThis.fetch, now: () => clock, raf: (fn) => { drawn.push(fn); },
    el: { stop, elapsed: page.document.createElement('span'), orb: null }, chatsCol: null,
    readStoredThread: () => stored, queueOf: (id) => st.queues.get(id) || null, threadIdNow: () => st.threadId, draftKeyNow: () => st.threadId || 'new',
    composerCards: () => ({ sweep: async () => {}, describeGraphs: async () => {} }), describedGraphShowing: () => false, hasSelectionInside: () => false,
    rowOf: () => null, activeEngine: () => (st.model && st.model.thread().engine) || 'claude', ...ctx,
  });
  const stream = createStream(deps); streams.push(stream);
  const chat = (id, more = {}) => ({ thread: { id, title: `Chat ${id}`, engine: 'claude', ...more.thread }, messages: [], worktrees: [], ...more.snap });
  for (const id of [A, B]) { got[id] = chat(id); page.answers[`GET /api/ask/threads/${id}`] = () => (typeof got[id] === 'function' ? got[id]() : got[id]); }
  const frames = () => { for (const fn of drawn.splice(0)) fn(); };
  const reads = () => page.sent('GET').map(([url]) => url.split('/').pop());
  const of = (name) => asked.filter((a) => a[0] === name).map((a) => a.slice(1));
  return { stream, st, asked, names, got, chat, drawn, frames, reads, of, stop, el: deps.el, tick: (ms) => { clock += ms; } };
}
function held() { let give; const said = new Promise((ok) => { give = ok; }); return [() => said, give]; }
const open = async (r, id, more) => { if (more) r.got[id] = r.chat(id, more); await r.stream.switchThread(id); r.frames(); r.asked.length = 0; page.calls.length = 0; };
const live = (id, seq, more = {}) => ({ type: 'ask-start', threadId: id, messageId: 'm1', seq, startedAt: new Date(1000).toISOString(), ...more });

test('a chat opens at its bottom with its own pick, scope and tools; the same chat read again keeps the reader and the pick', async () => {
  const r = rig();
  await r.stream.switchThread(A);
  assert.deepEqual([r.st.threadId, r.st.wantThread, r.st.pinned, r.st.restoreTop, r.st.designGen], [A, A, true, null, 1]);
  assert.deepEqual([r.of('storeThread'), r.of('swapDraft'), r.of('paintTitle'), r.of('emitWatch')], [[[A]], [[A]], [[`Chat ${A}`]], [['thread']]]);
  for (const n of ['applyThreadPick', 'applyThreadScope', 'renderTranscript', 'updateMeters', 'setWorktrees', 'updateSendStop']) assert.equal(r.of(n).length, 1, n);
  r.asked.length = 0; Object.assign(r.st, { pinned: false, restoreTop: 40, scopeHeld: A });
  r.stream.onHello([]); await page.settle();
  assert.deepEqual([r.st.pinned, r.st.restoreTop, r.of('applyThreadPick'), r.of('applyThreadScope'), r.of('emitWatch'), r.of('renderTranscript').length], [false, 40, [], [], [], 1]);
  r.asked.length = 0; r.got[A] = r.chat(A, { thread: { engine: 'codex' } });
  r.stream.onHello([]); await page.settle();
  assert.equal(r.of('applyThreadPick').length, 1, 'the chat moved to another engine while this tab was offline');
});

test('an answer that a newer load has overtaken paints nothing, whether it comes late, fails or cannot be read', async () => {
  for (const [what, late] of [['late', null], ['a 500', { status: 500, body: {} }], ['a 404', { status: 404, body: {} }], ['a lost answer', LOST], ['a body that cannot be read', CUT_OFF]]) {
    const r = rig({ stored: A }); const [wait, give] = held();
    r.got[A] = wait;
    const first = r.stream.switchThread(A);
    await r.stream.switchThread(B); r.asked.length = 0;
    give(late ?? r.chat(A));
    assert.equal(await first, null, what);
    assert.deepEqual([r.st.threadId, r.st.wantThread, r.asked], [B, B, []], what);
  }
});

test('a load that fails after the same chat was picked again does not give the page back: the newer one opens it', async () => {
  for (const body of [false, true]) {
    const waits = []; const later = () => new Promise((ok, no) => { waits.push({ ok, no }); });
    const r = rig({ ctx: { fetch: () => (body ? Promise.resolve({ ok: true, status: 200, json: later }) : later()) } });
    const first = r.stream.switchThread(A); await page.settle(2);
    const second = r.stream.switchThread(A); await page.settle(2);
    r.asked.length = 0; waits[0].no(new TypeError('Failed to fetch'));
    assert.deepEqual([await first, r.st.wantThread, r.asked], [null, A, []]);
    waits[1].ok(body ? r.chat(A) : { ok: true, status: 200, json: async () => r.chat(A) });
    await second; assert.equal(r.st.threadId, A);
  }
});

test('a chat that turns out to be gone after the panel is changes nothing', async () => {
  const r = rig({ stored: A }); const [wait, give] = held(); r.got[A] = wait;
  const first = r.stream.switchThread(A); r.st.destroyed = true; r.asked.length = 0; give({ status: 404, body: {} });
  assert.deepEqual([await first, r.asked], [null, []]);
});

test('a body that arrives after a newer load, or after the panel is gone, paints nothing either', async () => {
  for (const gone of [false, true]) {
    const bodies = [];
    const r = rig({ ctx: { fetch: async () => ({ ok: true, status: 200, json: () => new Promise((ok, no) => { bodies.push({ ok, no }); }) }) } });
    const first = r.stream.switchThread(A); await page.settle(2);
    if (gone) r.st.destroyed = true; else { void r.stream.switchThread(B); await page.settle(2); }
    r.asked.length = 0; bodies[0].ok(r.chat(A));
    assert.deepEqual([await first, r.st.threadId, r.asked], [null, null, []]);
    if (gone) continue;
    const again = rig({ ctx: { fetch: async () => ({ ok: true, status: 200, json: () => new Promise((ok, no) => { bodies.push({ ok, no }); }) }) } });
    const lost = again.stream.switchThread(A); await page.settle(2); void again.stream.switchThread(B); await page.settle(2);
    again.asked.length = 0; bodies.at(-2).no(new SyntaxError('cut'));
    assert.deepEqual([await lost, again.st.wantThread, again.asked], [null, B, []], 'an unreadable body of an overtaken load gives nothing back');
  }
  const r = rig(); const [wait, give] = held(); r.got[A] = wait;
  const first = r.stream.switchThread(A); r.st.destroyed = true; r.asked.length = 0; give(r.chat(A));
  assert.deepEqual([await first, r.asked], [null, []]);
});

test('a chat that is gone goes home; one that cannot be read gives the page back to the chat it shows', async () => {
  const r = rig({ stored: B }); await open(r, A);
  r.got[B] = { status: 404, body: {} };
  await r.stream.switchThread(B);
  assert.deepEqual([r.of('storeThread').at(-1), r.of('forgetDrafts'), r.of('newThread'), r.of('route')], [[null], [[[B]]], [[{ focus: true }]], [[null, { replace: true }]]]);
  for (const bad of [{ status: 500, body: {} }, LOST, CUT_OFF]) {
    r.st.wantThread = A; r.asked.length = 0; page.calls.length = 0; r.got[B] = bad;
    assert.equal(await r.stream.switchThread(B), null);
    assert.deepEqual([r.st.threadId, r.st.wantThread, r.of('storeThread').at(-1), r.of('swapDraft').at(-1), r.of('route')], [A, A, [A], [A], [[A, { replace: true }]]]);
    await page.settle();
    assert.deepEqual(r.reads(), [B, A], 'what the shown chat missed meanwhile is read again');
  }
});

test('one read again at a time; a switch that fails while one is out asks for one more', async () => {
  const r = rig(); await open(r, A);
  const [wait, give] = held(); r.got[A] = wait;
  r.stream.onHello([]); r.stream.onHello([]); await page.settle();
  assert.deepEqual(r.reads(), [A]);
  r.got[B] = { status: 500, body: {} };
  await r.stream.switchThread(B); await page.settle();
  assert.deepEqual(r.reads(), [A, B], 'the read that is out has not ended');
  r.got[A] = r.chat(A); give(r.chat(A)); await page.settle();
  assert.deepEqual(r.reads(), [A, B, A]);
  page.calls.length = 0; r.st.wantThread = B;
  r.stream.onHello([]); await page.settle();
  assert.deepEqual(r.reads(), [], 'a chat that is loading brings its own fresh state');
  r.st.wantThread = A; r.st.destroyed = true;
  r.stream.onHello([]); await page.settle();
  assert.deepEqual(r.reads(), []);
});

test('a chat whose repaint failed is read again at the next reconnect', async () => {
  let broken = false;
  const r = rig({ ctx: { renderTranscript: () => { if (broken) throw new Error('a row failed'); } } }); await open(r, A);
  for (broken of [true, false]) { r.stream.onHello([]); await page.settle(); }
  assert.deepEqual(r.reads(), [A, A]);
});

test('a running reply is followed on this socket once, and again after a switch or a new socket', async () => {
  const r = rig({ st: {} }); const running = { snap: { inFlight: { messageId: 'm1' } } };
  await r.stream.switchThread(A); assert.deepEqual(r.of('sendWs'), []);
  r.stream.subscribe(A); r.stream.subscribe(A); r.stream.subscribe(null);
  assert.deepEqual(r.of('sendWs'), [[{ type: 'subscribe', threadId: A }]]);
  r.stream.onHello([]); await page.settle(); r.stream.subscribe(A);
  assert.equal(r.of('sendWs').length, 2, 'a new socket knows of no chat: the next send names it again');
  r.got[A] = r.chat(A, running); r.asked.length = 0;
  r.stream.onHello([]); await page.settle();
  assert.deepEqual(r.of('sendWs'), [[{ type: 'subscribe', threadId: A }]], 'the server replays the running reply into the fresh model');
  r.asked.length = 0; await r.stream.switchThread(A);
  assert.equal(r.of('sendWs').length, 1, 'a chat read again on the same socket has a fresh model too');
});

test('a queue whose reply ended while its chat was not open waits; one behind a running reply does not', async () => {
  for (const [inFlight, draining, waits] of [[null, false, true], [{ messageId: 'm1' }, false, false], [null, true, false]]) {
    const r = rig(); const q = { items: [{}], paused: false, draining }; r.st.queues.set(A, q);
    r.got[A] = r.chat(A, { snap: { inFlight } }); await r.stream.switchThread(A);
    assert.equal(q.paused, waits);
  }
});

test('a gap in the numbers of a reply reads the chat again and applies nothing', async () => {
  const r = rig(); await open(r, A);
  r.stream.pushServerFrame(live(A, 1)); r.frames(); page.calls.length = 0; r.asked.length = 0;
  r.stream.pushServerFrame({ type: 'ask-delta', threadId: A, messageId: 'm1', seq: 5, text: 'x' }); await page.settle();
  assert.deepEqual([r.reads(), r.of('announce')], [[A], []]);
});

test('the end of a reply sends the next queued message; an error or a Stop holds it, a voice stop does not', async () => {
  for (const [frame, by, wants] of [[{ type: 'ask-done' }, null, 'drainQueue'], [{ type: 'ask-done', status: 'stopped' }, null, 'pauseQueue'],
    [{ type: 'ask-done', status: 'stopped' }, 'voice', 'drainQueue'], [{ type: 'ask-error', error: 'no' }, null, 'pauseQueue']]) {
    const r = rig(); await open(r, A);
    r.st.queues.set(A, { items: [{}], paused: false });
    r.stream.pushServerFrame(live(A, 1)); r.st.stopBy = by; r.asked.length = 0;
    r.stream.pushServerFrame({ threadId: A, messageId: 'm1', seq: 2, ...frame });
    assert.deepEqual(r.names().filter((n) => /Queue$/.test(n)), [wants]);
    assert.deepEqual([r.of('announce'), r.of('refreshWorktrees').length, r.st.stopBy], [[['answer finished']], 1, null]);
  }
});

test('a frame of another chat holds its queue and lights the dot only for a chat asked in this tab', async () => {
  const r = rig(); await open(r, A);
  r.st.queues.set(B, { items: [{}], paused: false });
  const done = { type: 'ask-done', threadId: B, messageId: 'm9', seq: 1 };
  r.stream.pushServerFrame(done);
  assert.deepEqual([r.st.queues.get(B).paused, r.of('setUnread'), r.of('announce')], [true, [], []]);
  r.st.open = false; r.stream.pushServerFrame(done); assert.deepEqual(r.of('setUnread'), []);
  r.st.askedIn.add(B); r.stream.pushServerFrame(done); assert.deepEqual(r.of('setUnread'), [[true, B]]);
  assert.equal(r.of('scheduleThreadsRefresh').length, 3);
  r.asked.length = 0; r.stream.pushServerFrame({ type: 'ask-message', threadId: B, unread: true, message: { id: 'x' } });
  assert.deepEqual(r.of('setUnread'), [[true, B]]);
  r.asked.length = 0;
  for (const type of ['ask-command', 'ask-command-summary', 'ask-scope', 'ask-widgets']) r.stream.pushServerFrame({ type, threadId: B, command: {}, scope: {}, blockId: 'b' });
  const did = () => r.asked.filter((a) => a[0] !== 'proposalHolds.serverCopy');
  assert.deepEqual(did(), [], 'a command, a scope and a widget are the open chat’s only');
  r.asked.length = 0;
  r.stream.pushServerFrame({ type: 'ask-scope', threadId: A, scope: { p: 1 }, label: 'L' }); r.stream.pushServerFrame({ type: 'ask-command', threadId: A, command: { id: 'c' } });
  assert.deepEqual(did(), [['applyServerScope', { p: 1 }, 'L'], ['applyCommandFrame', { id: 'c' }]]);
  const [[named]] = r.of('proposalHolds.serverCopy').slice(-1);
  assert.deepEqual([named('c'), named('card_2')], [true, false], 'a card the frame names ends the hold of its press');
});

test('a cleared history drops what the page kept of the chats it names, and goes home only when one of them is shown', async () => {
  const r = rig(); await open(r, A);
  const fill = () => { r.asked.length = 0; r.st.askedIn = new Set([A, B]); r.st.queues = new Map([[A, { items: [] }], [B, { items: [] }]]); Object.assign(r.st, { unread: true, unreadThread: B }); };
  fill(); r.stream.pushServerFrame({ type: 'ask-history-cleared', threadIds: [B] });
  assert.deepEqual([[...r.st.askedIn], [...r.st.queues.keys()], r.of('forgetDrafts'), r.of('dropRecent'), r.of('onChatsClosed'), r.of('setUnread'), r.of('newThread')], [[A], [A], [[[B]]], [[[B]]], [[[B]]], [[false]], []]);
  fill(); r.stream.pushServerFrame({ type: 'ask-history-cleared' });
  assert.deepEqual([r.st.askedIn.size, r.st.queues.size, r.of('forgetDrafts'), r.of('newThread'), r.of('route')], [0, 0, [[null]], [[{ focus: true }]], [[null, { replace: true }]]]);
});

test('the echo of this composer’s send empties it once, and only while it still holds that chat’s draft', async () => {
  for (const [owner, wants] of [[A, ['clearSentDraft', 'Q', 'R']], [B, ['settleSentElsewhere', B, 'hi']]]) {
    const r = rig(); await open(r, A);
    Object.assign(r.st, { draftFor: A, echo: { sendId: 's1', owner, text: 'hi', quoted: 'Q', requirements: 'R', cleared: false } });
    const echo = { type: 'ask-message', threadId: A, sendId: 's1', message: { id: 'u1', role: 'user', text: 'hi', status: 'done' } };
    r.stream.pushServerFrame(echo); r.stream.pushServerFrame(echo);
    assert.deepEqual(r.asked.filter((a) => /^clearSent|^settleSent/.test(a[0])), [wants]);
  }
});

test('many frames make one repaint: the cards settle, the pin holds, and then the rows count as shown', async () => {
  const r = rig(); await r.stream.switchThread(A); r.frames();
  r.stream.scheduleFlush(); r.stream.scheduleFlush();
  assert.equal(r.drawn.length, 1);
  r.st.rowEls = new Map([['m1', {}]]); r.asked.length = 0; r.frames();
  const seen = r.names().filter((n) => ['proposalHolds.settleEnding', 'relayoutCards', 'applyPin', 'updateAddons', 'revealWaiting'].includes(n));
  assert.deepEqual(seen, ['proposalHolds.settleEnding', 'relayoutCards', 'applyPin', 'updateAddons', 'revealWaiting']);
  assert.deepEqual([...r.st.seenRows], ['m1']);
  r.stream.scheduleFlush(); r.st.destroyed = true; r.asked.length = 0; r.frames();
  assert.deepEqual(r.asked, [], 'a panel that is gone paints nothing');
  r.stream.scheduleFlush(); assert.equal(r.drawn.length, 0);
});

test('a row the reader has marked text in is rebuilt when the mark is gone', async () => {
  let marked = true; const row = { id: 'm1' }; const node = {};
  const r = rig({ ctx: { hasSelectionInside: () => marked, rowOf: (id) => (id === 'm1' ? row : null) } });
  await open(r, A); r.stream.pushServerFrame(live(A, 1)); r.frames();
  r.st.rowEls = new Map([['m1', node]]); r.asked.length = 0;
  r.stream.pushServerFrame({ type: 'ask-card', threadId: A, messageId: 'm1', seq: 2, block: { kind: 'card', id: 'c1', state: 'proposed', card: {} } });
  r.frames(); assert.deepEqual([r.of('refreshRow'), r.drawn.length], [[], 1]);
  r.frames(); assert.deepEqual([r.of('refreshRow'), r.drawn.length], [[], 1], 'still marked on the next frame: it waits on');
  marked = false; r.frames();
  assert.deepEqual(r.of('refreshRow'), [[row]]);
  marked = true; r.asked.length = 0; r.stream.pushServerFrame({ type: 'ask-label', threadId: A, messageId: 'm1', seq: 3, label: 'Reading' });
  r.frames(); assert.deepEqual([r.of('refreshRow'), r.drawn.length], [[], 1], 'a new line under the orb waits as well');
  marked = false; r.frames(); assert.deepEqual(r.of('refreshRow'), [[row]]);
});

test('the running time counts from the reply’s start and its tick ends with the reply, a new chat and the panel', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const r = rig(); await open(r, A);
  r.stream.pushServerFrame(live(A, 1)); r.frames(); r.tick(61000);
  t.mock.timers.tick(1000); assert.equal(r.drawn.length, 1); r.frames();
  assert.match(r.el.elapsed.textContent, /^1m 0?1s$|^1:01$/);
  r.stream.stopElapsed(); t.mock.timers.tick(5000); assert.equal(r.drawn.length, 0);
  r.stream.pushServerFrame({ type: 'ask-done', threadId: A, messageId: 'm1', seq: 2 }); r.stream.pushServerFrame(live(A, 1, { messageId: 'm2' })); r.frames();
  r.stream.destroy(); t.mock.timers.tick(5000); assert.equal(r.drawn.length, 0);
});

test('the tick of the running time holds no process open', async (t) => {
  const r = rig(); await open(r, A);
  const ticks = t.mock.method(globalThis, 'setInterval');
  r.stream.pushServerFrame(live(A, 1));
  assert.deepEqual(ticks.mock.calls.map((c) => c.result.hasRef()), [false]);
});
