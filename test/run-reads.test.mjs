// test/run-reads.test.mjs — the reads of `GET /api/ask/runs/:id` a chat panel's readers share (chat/run-source.mjs
// createRunReads): a line in the conversation, the run card beside the chat and a widget row that show one run ask for
// it once in 30 seconds. Only the request and its raw answer are shared: each reader keeps its own 404 rule, its own
// retries and its own snapshot, and a read made because something happened always sends its own request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRunReads, createRunSource } from '../ui/public/chat/run-source.mjs';
import { createRunCardFacts } from '../ui/public/chat/run-card-facts.mjs';
import { createWidgetFacts } from '../ui/public/chat/widget-facts.mjs';
import { createChatWidgets } from '../ui/public/chat/widgets-column.mjs';
import { moment } from './helpers/run-line-fixtures.mjs';

const P = '3f9a1c2e';
const URL_P = `/api/ask/runs/${P}`;
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const flush = async (n = 20) => { for (let i = 0; i < n; i += 1) await Promise.resolve(); };
const saved = (over = {}) => ({ state: { id: P, title: 'Fix the login', projectKey: 'app-0001', target: 'project', ...moment(3), ...over }, live: null, extras: null });

/** A fetch whose answers land when the test says so: `sent[i].land(answer)`. */
function heldFetch() {
  const sent = [];
  const fetch = (url) => new Promise((resolve, reject) => { sent.push({ url: String(url), land: resolve, fail: reject }); });
  return { sent, fetch };
}

// ---- the shared reads ----

test('two readers of one run: one request in a period, and each has the answer once', async () => {
  let t = 0;
  const urls = [];
  const reads = createRunReads({ fetch: async (u) => { urls.push(u); return json(200, { n: urls.length }); }, now: () => t });
  const a = reads.reader();
  const b = reads.reader();
  assert.equal((await a.due(P)).body.n, 1);
  t = 1_000;
  assert.equal((await b.due(P)).body.n, 1, 'the answer a got a second ago');
  assert.deepEqual(urls, [URL_P]);
  // The next period: whoever is due first asks, the other takes that answer.
  t = 30_000;
  assert.equal((await a.due(P)).body.n, 2);
  t = 31_000;
  assert.equal((await b.due(P)).body.n, 2);
  assert.equal(urls.length, 2);
  // A reader never gets an answer it has had, however young it is.
  assert.equal((await b.due(P)).body.n, 3);
  assert.equal(urls.length, 3);
  // Another run is another request.
  await a.due('c3d4e5f6');
  assert.equal(urls.at(-1), '/api/ask/runs/c3d4e5f6');
});

test('a due read takes no answer of an earlier period, and no failure', async () => {
  let t = 0;
  let answer = () => json(200, {});
  let n = 0;
  const reads = createRunReads({ fetch: async () => { n += 1; return answer(); }, now: () => t });
  const a = reads.reader();
  const b = reads.reader();
  await a.due(P);
  t = 30_000;
  await b.due(P);
  assert.equal(n, 2, 'asked 30 s ago: too old');
  t = 70_000;
  answer = () => { throw new Error('offline'); };
  assert.deepEqual(await a.due(P), { status: 0, ok: false, body: null });
  answer = () => json(200, { back: true });
  assert.deepEqual((await b.due(P)).body, { back: true });
  assert.equal(n, 4, 'a failure is not an answer to share');
});

test('a first read joins the one already out; a fresh one never does', async () => {
  const { sent, fetch } = heldFetch();
  const reads = createRunReads({ fetch, now: () => 0 });
  const a = reads.reader();
  const b = reads.reader();
  const first = a.first(P);
  const joined = b.first(P);
  assert.equal(sent.length, 1);
  const own = b.fresh(P);
  assert.equal(sent.length, 2, 'something happened after the first request left');
  sent[0].land(json(200, { n: 1 }));
  sent[1].land(json(200, { n: 2 }));
  assert.deepEqual([(await first).body.n, (await joined).body.n, (await own).body.n], [1, 1, 2]);
  // Nothing out: a first read sends its own.
  a.first(P);
  assert.equal(sent.length, 3);
});

test('a request that never comes back holds no later first read: only a young one is joined', async () => {
  let t = 0;
  const { sent, fetch } = heldFetch();
  const reads = createRunReads({ fetch, now: () => t });
  reads.reader().first(P);
  t = 29_999;
  reads.reader().first(P);
  assert.equal(sent.length, 1);
  t = 30_000;
  const late = reads.reader().first(P);
  assert.equal(sent.length, 2);
  sent[1].land(json(200, { n: 2 }));
  assert.equal((await late).body.n, 2);
});

test('an older answer that lands late never replaces a newer one', async () => {
  const { sent, fetch } = heldFetch();
  const reads = createRunReads({ fetch, now: () => 0 });
  const [a, b, c] = [reads.reader(), reads.reader(), reads.reader()];
  const slow = a.first(P);
  const quick = b.fresh(P);
  sent[1].land(json(200, { n: 2 }));
  assert.equal((await quick).body.n, 2);
  sent[0].land(json(200, { n: 1 }));
  assert.equal((await slow).body.n, 1);
  assert.equal((await c.due(P)).body.n, 2, 'the newest one asked, not the last one to land');
  // The reader that has the newer answer is not given the older one either.
  b.due(P);
  assert.equal(sent.length, 3);
});

test('no fetch, one that throws at once and an answer that is not JSON are failures, never a throw', async () => {
  const failed = { status: 0, ok: false, body: null };
  assert.deepEqual(await createRunReads({ fetch: null }).reader().first(P), failed);
  assert.deepEqual(await createRunReads({ fetch: () => { throw new Error('no network'); } }).reader().first(P), failed);
  assert.deepEqual(await createRunReads({ fetch: async () => null }).reader().first(P), failed);
  assert.deepEqual(await createRunReads({ fetch: async () => ({ ok: true, status: 200, json: async () => { throw new Error('html'); } }) }).reader().first(P), failed);
  assert.deepEqual(await createRunReads({ fetch: async () => json(404, { error: 'not found' }) }).reader().first(P), { status: 404, ok: false, body: null });
});

// ---- the three readers over them ----

/** A line, the card's facts and a widget's facts over one panel's reads, with one clock and no live run. */
function panel(t, { answer, store = null, ended = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let clock = Date.parse('2026-12-05T12:00:00.000Z');
  const now = () => clock;
  const urls = [];
  const box = { answer };
  const fetch = async (url) => {
    if (String(url) !== URL_P) return json(404, {});
    urls.push(String(url));
    return box.answer(urls.length);
  };
  const reads = createRunReads({ fetch, now });
  const source = createRunSource({ store, reads, ident: { pipelineId: P, runId: null }, now });
  const card = createRunCardFacts({ runStore: store, reads, fetch, now, onChange: () => {} });
  const widget = createWidgetFacts({ runStore: store, reads, fetch, now, onChange: () => {} });
  const follow = { key: `run:${P}`, kind: 'run', run: P, liveId: null, sequence: null, title: 'Fix the login', origin: 'propose', cardId: null, ended };
  return {
    box, urls, source, card, widget, follow,
    open() { source.read(); card.want([follow]); widget.want([{ kind: 'run', id: P }]); },
    /** Time passes a second at a time, as the panel's tick does. */
    async pass(seconds) {
      for (let i = 0; i < seconds; i += 1) {
        clock += 1000;
        t.mock.timers.tick(1000);
        source.tick(true);
        await flush();
      }
    },
    close() { source.destroy(); card.destroy(); widget.destroy(); },
  };
}

test('a line, a card and a widget of one run: one request when the chat opens and one every 30 s', async (t) => {
  const p = panel(t, { answer: () => json(200, saved()) });
  p.open();
  await flush();
  assert.equal(p.urls.length, 1);
  assert.equal(p.source.snap().title, 'Fix the login');
  assert.equal(p.card.cardOf(p.follow).word, 'Building');
  assert.equal(p.widget.facts('run', P).title, 'Fix the login');
  for (const n of [2, 3, 4]) {
    await p.pass(29);
    assert.equal(p.urls.length, n - 1);
    p.box.answer = () => json(200, saved({ title: `Round ${n}` }));
    await p.pass(1);
    assert.equal(p.urls.length, n);
    assert.equal(p.source.snap().title, `Round ${n}`);
    assert.equal(p.widget.facts('run', P).title, `Round ${n}`);
    assert.equal(p.card.refOf(p.follow).title, `Round ${n}`);
  }
  p.close();
});

test('each reader keeps its own rule for a run the server does not know', async (t) => {
  const p = panel(t, { answer: () => json(404, { error: 'not found' }) });
  p.open();
  await flush();
  assert.equal(p.urls.length, 1);
  assert.equal(p.source.gone, true, 'the line says it is not found');
  assert.equal(p.widget.facts('run', P), null, 'the widget row is gone for good');
  // The card waits for a row that is not written yet: it asks every 2 s.
  await p.pass(2);
  assert.equal(p.urls.length, 2);
  await p.pass(2);
  assert.equal(p.urls.length, 3);
  // Once the chat says that run ended, the card stops; the line asks on, every 30 s.
  p.card.want([{ ...p.follow, ended: true }]);
  await p.pass(4);
  const before = p.urls.length;
  await p.pass(20);
  assert.equal(p.urls.length, before);
  // The line is due 30 s after its own read: the card's last answer is of this period, and the line has not had it.
  p.box.answer = () => json(200, saved());
  await p.pass(3);
  assert.equal(p.urls.length, before);
  assert.equal(p.source.gone, true);
  await p.pass(30);
  assert.equal(p.urls.length, before + 1);
  assert.equal(p.source.gone, false);
  assert.equal(p.source.snap().title, 'Fix the login');
  assert.equal(p.widget.facts('run', P), null, 'the widget row never asks again');
  p.close();
});

test('a frame, an action and a new ending read again at once, whatever another reader was just told', async (t) => {
  const p = panel(t, { answer: () => json(200, saved()) });
  p.open();
  await flush();
  p.card.again(P);
  assert.equal(p.urls.length, 2, 'the card heard that the run moved');
  p.source.refresh();
  assert.equal(p.urls.length, 3, 'the line stopped the run');
  await flush();
  p.close();
});

test('a card that waits for the end of a teardown asks for itself, though the line was answered since', async (t) => {
  const p = panel(t, { answer: () => json(200, { ...saved({ status: 'done' }), finishing: true, extras: { results: { summary: 'x' } } }) });
  p.card.want([{ ...p.follow, ended: true }]);
  await flush();
  assert.equal(p.urls.length, 1);
  await p.pass(1);
  p.source.refresh();
  await flush();
  assert.equal(p.urls.length, 2);
  await p.pass(1);
  assert.equal(p.urls.length, 3, 'its own read, 2 s after its last: the line\'s answer may predate the end');
  p.close();
});

test('a new ending of a run this tab holds is read by each reader for itself', async (t) => {
  let snap = { source: 'live', runId: 'r1', pipelineId: P, title: 'Fix the login', status: 'running', terminal: false, run: moment(3) };
  const subs = new Set();
  const store = { get: (id) => (id === 'r1' ? snap : null), byPipeline: (id) => (id === P ? snap : null),
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); } };
  const p = panel(t, { store, answer: () => json(200, { ...saved({ status: 'done' }), extras: { results: { summary: 'x' } } }) });
  p.source.settle();
  p.card.want([p.follow]);
  p.widget.want([{ kind: 'steps', id: P }]);
  assert.equal(p.urls.length, 0, 'a run the tab holds is not asked for');
  snap = { ...snap, status: 'done', terminal: true, run: { ...snap.run, status: 'done' } };
  p.source.settle();
  p.card.cardOf(p.follow);
  p.widget.facts('steps', P);
  assert.equal(p.urls.length, 3);
  await flush();
  // Over: nobody asks again.
  await p.pass(90);
  assert.equal(p.urls.length, 3);
  p.close();
});

test('once the run ended, no reader asks again', async (t) => {
  const p = panel(t, { answer: () => json(200, saved()) });
  p.open();
  await flush();
  p.box.answer = () => json(200, { ...saved({ status: 'stopped', endReached: false }), extras: { results: { note: 'x' } } });
  await p.pass(31);
  assert.equal(p.source.snap().status, 'stopped');
  const n = p.urls.length;
  await p.pass(120);
  assert.equal(p.urls.length, n);
  p.close();
});

test('what happened to a run is read by its line itself, though another reader asked a moment ago', async () => {
  const over = () => json(200, saved({ status: 'done' }));
  let t = 0;
  const { sent, fetch } = heldFetch();
  /** A line and another reader over one panel's reads. */
  const pair = (store = null) => {
    sent.length = 0;
    const reads = createRunReads({ fetch, now: () => t });
    return { other: reads.reader(), line: createRunSource({ store, reads, ident: { pipelineId: P, runId: store ? 'r1' : null }, now: () => t }) };
  };
  // The run this tab holds ended.
  const ended = { source: 'live', runId: 'r1', pipelineId: P, status: 'done', terminal: true, run: moment(3) };
  let { other, line } = pair({ get: () => ended, byPipeline: () => ended });
  other.first(P);
  line.settle();
  assert.equal(sent.length, 2, 'the other answer may predate the end');
  // It ended without its results: one more read, after the pause.
  ({ other, line } = pair());
  line.read();
  sent[0].land(over());
  await flush();
  t += 30_000;
  other.due(P);
  assert.equal(sent.length, 2);
  line.tick(true);
  assert.equal(sent.length, 3, 'the late read');
  // An action while the line's read is out: once more after it.
  ({ other, line } = pair());
  line.read();
  line.refresh();
  other.fresh(P);
  sent[0].land(json(200, saved()));
  await flush();
  assert.equal(sent.length, 3, 'the read after the action');
});

test('a line whose read is still out when its next one is due waits for it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const { sent, fetch } = heldFetch();
  const source = createRunSource({ fetch, ident: { pipelineId: P, runId: null }, now: () => clock });
  source.read();
  sent[0].land(json(200, saved()));
  await flush();
  clock = 30_000;
  source.tick(true);
  assert.equal(sent.length, 2);
  for (let i = 0; i < 40; i += 1) { clock += 1000; source.tick(true); }
  sent[1].land(json(200, saved()));
  await flush();
  assert.equal(sent.length, 2, 'the slow answer is this period\'s; nothing piles up behind it');
  source.destroy();
});

test('the widgets column reads through the panel\'s reads: its run card and a bound row make no request of their own', async () => {
  const THREAD = 'ask_0000000a';
  const { window: win } = new JSDOM('<!doctype html><html><body><div class="chat-page" data-chat-page data-widgets="none">'
    + '<aside class="chat-widgets"></aside></div></body></html>', { url: 'http://localhost/' });
  const doc = win.document;
  const urls = [];
  const readers = [];
  const real = createRunReads({ fetch: async (u) => { urls.push(`panel ${u}`); return json(200, saved()); }, now: () => 1_000 });
  const host = createChatWidgets({
    fetch: async (u) => {
      const url = String(u);
      if (/^\/api\/ask\/runs\/[^/]+$/.test(url)) urls.push(`own ${url}`);
      if (url.endsWith('/widgets')) return json(200, { rev: 1, folded: [], hidden: [], holds: {}, widgets: [{ id: 'build', title: 'Build', rows: [{ label: 'Build it', bind: { run: P } }] }] });
      if (url.endsWith('/follows')) return json(200, { follows: [{ key: `run:${P}`, kind: 'run', run: P, liveId: null, sequence: null, title: 'Fix the login', origin: 'propose', cardId: null, ended: false }] });
      return json(404, {});
    },
    storage: { getItem: () => null, setItem() {}, removeItem() {} }, now: () => 1_000, runStore: null, notify: () => ({ el: null, close() {} }),
  });
  const page = doc.querySelector('.chat-page');
  const mounted = host.mount({ page, column: doc.querySelector('.chat-widgets') }, {
    doc, win, runReads: { reader() { const r = real.reader(); readers.push(r); return r; } },
    threadId: () => THREAD, view: () => 'thread', host: () => 'page', chatsPushWidth: () => 0, watch: () => () => {}, announce() {},
    attachment: () => null, revealCard() {},
  });
  mounted.relayout();
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
  assert.equal(readers.length, 2, 'one reader each');
  assert.deepEqual(urls, [`panel ${URL_P}`]);
  mounted.destroy();
});
