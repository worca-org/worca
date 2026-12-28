import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createTranscript, scriptToolLine } from '../ui/public/chat/transcript.mjs';
import { createThreadModel } from '../ui/public/ask-model.mjs';

const page = usePage({ beforeEach, afterEach });
const made = [];
afterEach(() => { for (const t of made.splice(0)) t.destroy(); });

const user = (id, text = id) => ({ id, role: 'user', text, status: 'done', blocks: [] });
const reply = (id, blocks = [], more = {}) => ({ id, role: 'assistant', text: `answer ${id}`, status: 'done', blocks, ...more });
const card = (id, state = 'proposed', more = {}) => ({ kind: 'card', id, state, card: { type: 'demo' }, ...more });
const command = (id) => ({ kind: 'card', id: `c_${id}`, state: 'started', textAt: 0, card: { type: 'command', blockId: id, sessionId: `s_${id}`, command: 'ls' } });

function rig({ ctx = {}, st: over = {}, builder = () => null, ready = true } = {}) {
  page.body('<div id="page"><div id="col"></div></div>');
  const make = (tag, cls, text) => { const n = page.document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const st = { destroyed: false, open: true, threadId: 'ask_1', model: null, rowEls: null, cardEls: null, seenRows: new Set(), commands: new Map(), answerPending: null, runPoked: false, composerCards: null, ...over };
  const shown = []; const clock = { ms: 1000 }; let loaded;
  const { deps, asked, names } = page.deps({
    doc: page.document, win: page.window, fetch: globalThis.fetch, st, make, now: () => clock.ms, el: { transcriptCol: page.$('#col'), orb: null, thinking: null },
    commandCardOf: new WeakMap(), chatDeps: null, runStore: null, summariseCommands: () => false, cardCtx: {}, keepInPlace: (control, change) => change(),
    orbs: { create: () => make('canvas'), set() {} }, containsNode: (a, b) => a.contains(b),
    registeredCardBuilder: (b) => builder(b), registeredRev: (b) => JSON.stringify(b.card), isProgressBlock: () => false, closedProposalLine: () => '',
    buildNotice: (b) => make('div', 'notice', b.text), buildDivider: () => make('hr'), buildAttachmentPill: () => make('span'),
    renderer: { isReady: () => ready, isFailed: () => false, ensure: () => new Promise((ok) => { loaded = ok; }), highlight() {}, render: (t) => { shown.push(t); return { kind: 'text' }; } }, ...ctx,
  });
  const transcript = createTranscript(deps); made.push(transcript);
  const load = (...messages) => { st.model = createThreadModel({ threadId: 'ask_1' }); st.model.load({ thread: { id: 'ask_1' }, messages, inFlight: null }); transcript.renderTranscript(); };
  const rows = () => [...page.$('#col').children];
  return { transcript, st, asked, names, load, rows, shown, clock, el: deps.el, loaded: (ok) => loaded(ok), of: (n) => asked.filter((a) => a[0] === n) };
}
function demo({ handle = {}, el = () => page.document.createElement('button') } = {}) {
  const built = []; const gone = [];
  return { built, gone, builder: (b) => (b.card?.type === 'demo' ? make : null) };
  function make(b) { const node = el(); node.id = b.id; built.push(node); return { el: node, handle, dispose: () => { gone.push(b.id); } }; }
}

test('a row that stays keeps its element, a new one lands in its place, and one that is gone leaves', () => {
  const r = rig(); r.load(user('u1'), reply('m1'), user('u2')); const [u1, m1, u2] = r.rows();
  assert.deepEqual(r.rows().map((n) => n.hasAttribute('data-ask-enter')), [true, true, true]);
  r.st.seenRows = new Set(['u1', 'm1', 'u2']); for (const n of r.rows()) n.removeAttribute('data-ask-enter');
  r.load(user('u1'), user('u3'), reply('m1', [], { text: 'more' }), user('u2', 'other words'));
  const now = r.rows();
  assert.deepEqual([now[0] === u1, now[2] === m1, now[3] === u2, now.length], [true, true, false, 4], 'a reply is patched where it stands; a message with other words is built again');
  assert.deepEqual(now.map((n) => n.hasAttribute('data-ask-enter')), [false, true, false, false], 'only a message never shown rises in');
  assert.deepEqual([r.shown.at(-1), r.st.rowEls.get('u2').el === now[3]], ['more', true]);
  r.load(user('u2', 'other words'), user('u1')); assert.deepEqual([r.rows()[0] === now[3], r.rows()[1] === u1, r.rows().length], [true, true, 2]);
  r.st.model = null; r.transcript.renderTranscript(); assert.equal(r.rows().length, 0);
});

test('a card is one element: built once per pass, kept while its state holds, and given back when no row carries it', () => {
  const d = demo(); const r = rig(d);
  r.load(reply('m1', [card('c1')])); assert.equal(d.built.length, 1);
  r.load(reply('m1', [card('c1')])); assert.deepEqual([d.built.length, d.gone], [1, []]);
  r.load(reply('m1', [card('c1', 'dismissed')]));
  assert.deepEqual([d.built.length, d.gone, page.$('#c1') === d.built[1]], [2, ['c1'], true], 'asked for twice in one pass, built once');
  r.load(reply('m1')); assert.deepEqual([d.gone, r.st.cardEls.size], [['c1', 'c1'], 0]);
  let builds = 0; const plain = rig({ ctx: { isProgressBlock: () => { builds += 1; return false; } } });
  const ended = card('c9', 'dismissed', { card: { title: 'Ended' } });
  plain.load(reply('m1', [ended])); builds = 0; plain.load(reply('m1', [ended], { text: 'more' }));
  assert.deepEqual([builds, page.$('.ask-card-stub').textContent], [1, 'Ended'], 'asked for twice in one pass, built once');
});

test('a card that takes the change itself keeps its element; a builder that fails leaves a line, and is not asked again', () => {
  const told = []; const d = demo({ handle: { statesInPlace: true, blockChanged: (b) => { told.push(b.state); } } }); const r = rig(d);
  r.load(reply('m1', [card('c1')])); r.load(reply('m1', [card('c1', 'started', { card: { type: 'demo', n: 2 } })]));
  assert.deepEqual([d.built.length, told], [1, ['started']]);
  const warn = console.warn; console.warn = () => {};
  try {
    let tries = 0; const broken = () => { tries += 1; throw new Error('no'); };
    const b = rig({ builder: () => broken });
    b.load(reply('m1', [card('c1', 'proposed', { card: { type: 'demo', title: 'A card' } })])); b.load(reply('m1', [card('c1', 'proposed', { card: { type: 'demo', title: 'A card' } })]));
    assert.deepEqual([tries, page.$('.ask-card-stub').textContent], [1, 'A card']);
  } finally { console.warn = warn; }
});

test('a card that fails while it is given back leaves all the same, and the rows after it are drawn', () => {
  const r = rig({ builder: (b) => (b.card?.type === 'demo' ? () => ({ el: page.document.createElement('button'), dispose: () => { throw new Error('no'); } }) : null) });
  r.load(reply('m1', [card('c1')]));
  r.load(reply('m1'), user('u1'));
  assert.deepEqual([r.st.cardEls.size, r.rows().map((n) => n.querySelector('button')), r.rows().length], [0, [null, null], 2]);
});

test('a change of the level after a reply has ended still reads Done over its steps', () => {
  const r = rig(); const row = (status) => reply('m1', [{ kind: 'tool', id: 't1', name: 'Read', status: 'done', input: {} }], { status });
  const label = () => page.$('.ask-activity-label').textContent;
  r.load(row('streaming')); assert.equal(label(), 'Thinking');
  r.load(row('done')); assert.equal(label(), 'Done');
  r.st.rowEls.get('m1').relevel(); assert.equal(label(), 'Done');
});

test('a command’s first frame may come before its card; what the server says later never overwrites a newer one', async () => {
  const answers = []; const asks = [];
  const r = rig({ ctx: { fetch: (url) => { asks.push(url); return new Promise((ok) => { answers.push((view) => ok({ ok: !!view, json: async () => view })); }); } } });
  r.transcript.applyCommandFrame({ blockId: 'b1', status: 'running', tail: 'early' });
  r.load(reply('m1', [command('b1'), command('b2')]));
  assert.deepEqual([r.st.commands.get('b1').view.tail, asks], ['early', ['/api/ask/threads/ask_1/commands/b2']], 'a card with its own frame asks for nothing');
  r.transcript.applyCommandFrame({ blockId: 'b2', status: 'done', exitCode: 0, tail: 'final' });
  answers[0]({ status: 'running', tail: 'old' }); await page.settle();
  assert.equal(r.st.commands.get('b2').view.tail, 'final');
  r.load(reply('m1', [command('b3')])); const third = r.st.commands.get('b3');
  assert.equal(r.st.commands.has('b1'), false, 'a card that left takes its handle');
  answers[1](null); await page.settle(); assert.equal(third.view.status, 'done', 'an unknown command reads as ended');
});

test('a command’s late answer paints neither a card that is gone nor a panel that is', async () => {
  for (const end of [(r) => r.load(reply('m1')), (r) => { r.st.destroyed = true; }]) {
    let give; const r = rig({ ctx: { fetch: () => new Promise((ok) => { give = (view) => ok({ ok: true, json: async () => view }); }) } });
    r.load(reply('m1', [command('b1')])); const handle = r.st.commands.get('b1');
    end(r); r.asked.length = 0; give({ status: 'done', exitCode: 0, tail: 'late' }); await page.settle();
    assert.deepEqual([handle.view, r.of('emitWatch')], [null, []]);
  }
});

test('an open output and an open activity stay open when the row is built again', () => {
  const r = rig({ ctx: { fetch: async () => ({ ok: false }) } }); const tool = { kind: 'tool', id: 't1', name: 'Read', status: 'done', input: { file: 'a' } };
  page.document.documentElement.dataset.level = 'expert';
  r.transcript.applyCommandFrame({ blockId: 'b1', status: 'done', exitCode: 0, tail: 'out' }); r.load(reply('m1', [tool, command('b1')]));
  page.click(page.$('.ask-activity-head')); page.click(page.$('.ask-cmd-toggle'));
  assert.deepEqual([page.$('.ask-activity-body').hidden, page.$('.ask-cmd-out').hidden], [false, false]);
  r.load(); r.transcript.applyCommandFrame({ blockId: 'b1', status: 'done', exitCode: 0, tail: 'out' }); r.load(reply('m1', [tool, command('b1')]));
  assert.deepEqual([page.$('.ask-activity-body').hidden, page.$('.ask-cmd-out').hidden], [false, false]);
});

test('a long answer is not drawn on every frame while it streams, and never under a selection', () => {
  let marked = null; const r = rig({ ctx: { win: { getSelection: () => marked } } });
  r.load(user('u1')); let seq = 0;
  const frame = (f) => { seq += 1; r.st.model.apply({ threadId: 'ask_1', messageId: 'm1', seq, ...f }); };
  frame({ type: 'ask-start', startedAt: new Date(0).toISOString() }); r.transcript.renderTranscript();
  frame({ type: 'ask-delta', text: 'x'.repeat(9000) }); r.clock.ms = 2000; r.transcript.renderAnswerFor('m1');
  const drawn = r.shown.length; frame({ type: 'ask-delta', text: 'y' }); r.clock.ms = 2099; r.transcript.renderAnswerFor('m1');
  assert.deepEqual([r.shown.length, r.st.answerPending, r.of('scheduleFlush').length], [drawn, 'm1', 1]);
  r.clock.ms = 2100; const text = r.rows()[1].querySelector('.ask-answer').firstChild;
  marked = { rangeCount: 1, isCollapsed: false, anchorNode: text, focusNode: text }; r.transcript.renderAnswerFor('m1'); assert.equal(r.shown.length, drawn);
  marked = null; r.transcript.renderAnswerFor('m1'); assert.deepEqual([r.shown.length, r.shown.at(-1).length], [drawn + 1, 9001]);
});

test('the answers are drawn again once the Markdown library is there, asked for once, and not in a panel that is gone', async () => {
  for (const gone of [false, true]) {
    let asks = 0; let give;
    const r = rig({ ctx: { renderer: { isReady: () => false, isFailed: () => false, highlight() {}, ensure: () => { asks += 1; return new Promise((ok) => { give = ok; }); }, render: () => { r.shown.push(1); return { kind: 'text' }; } } } });
    r.load(reply('m1'), reply('m2')); assert.deepEqual([asks, r.shown.length], [1, 2]);
    r.st.destroyed = gone; give(true); await page.settle(2);
    assert.equal(r.shown.length, gone ? 2 : 4);
  }
});

test('one tick a second drives the cards that take it: not behind a closed panel, not on a hidden page, and not when none is left', (t) => {
  const live = new Map(); let id = 0;
  t.mock.method(globalThis, 'setInterval', (fn, ms) => { live.set(++id, { fn, ms }); return id; }); t.mock.method(globalThis, 'clearInterval', (n) => { live.delete(n); });
  let ticks = 0; const d = demo({ handle: { tick: () => { ticks += 1; } } }); const r = rig(d); const sec = () => { ticks = 0; for (const { fn } of [...live.values()]) fn(); return ticks; };
  r.load(reply('m1', [card('c1'), card('c2')])); assert.deepEqual([sec(), [...live.values()].map((l) => l.ms)], [2, [1000]], 'one tick for all of them');
  r.load(reply('m1', [card('c1')])); assert.equal(sec(), 1);
  r.st.open = false; assert.equal(sec(), 0); r.st.open = true;
  page.$('#page').className = 'hidden'; assert.equal(sec(), 0); page.$('#page').className = ''; assert.equal(sec(), 1);
  r.load(reply('m1')); assert.deepEqual([sec(), live.size], [0, 0], 'no card left: the timer goes');
  r.load(reply('m1', [card('c1')])); assert.equal(sec(), 1, 'a new card starts it again');
  r.transcript.destroy(); assert.equal(live.size, 0);
});

test('the tick of the cards holds no process open', (t) => {
  const ticks = t.mock.method(globalThis, 'setInterval');
  rig(demo({ handle: { tick() {} } })).load(reply('m1', [card('c1')]));
  assert.deepEqual(ticks.mock.calls.map((c) => c.result.hasRef()), [false]);
});

test('a card hears of its width when it changes, and of the run links that moved', () => {
  const said = []; const d = demo({ handle: { tick() {}, relayout: (w) => { said.push(w); }, linkChanged: (again) => { said.push(`links ${again}`); } } }); const r = rig(d);
  r.load(reply('m1', [card('c1')])); r.transcript.relayoutCards(); r.transcript.relayoutCards();
  Object.defineProperty(page.$('#c1'), 'clientWidth', { value: 300 }); r.transcript.relayoutCards();
  assert.deepEqual(said.splice(0), [0, 300]);
  r.st.runPoked = true; r.transcript.repaintProgressCards(); r.transcript.repaintProgressCards({ hydrate: true });
  assert.deepEqual([said, r.st.runPoked], [['links false', 'links true'], false]);
});

test('a script tool’s line is its key and what came back', () => {
  assert.deepEqual([scriptToolLine('test_script', { script: { key: 'runTests', status: 'blocking', exitCode: 1 } }), scriptToolLine('Read', {})], [{ target: 'runTests → blocking, exit 1' }, null]);
});

test('a shell file notice follows the error line, and a reload keeps the error line', () => {
  const r = rig({ ctx: { buildNotice: (b) => { const n = page.document.createElement('div'); n.className = b.finding ? 'shell-notice' : 'notice'; n.textContent = b.text; return n; } } });
  const shell = { kind: 'notice', text: 'git fails inside Claude Code. x', finding: { state: 'shell' } };
  r.load(reply('m1', [shell], { status: 'error', errorMessage: 'claude exited with code 1' }));
  const kinds = [...r.rows()[0].querySelectorAll('.ask-error-line, .shell-notice')].map((n) => n.className);
  assert.deepEqual(kinds, ['ask-error-line', 'shell-notice']);
  r.load(reply('m1', [shell], { status: 'error' }));
  assert.equal(r.rows()[0].querySelector('.ask-error-line').textContent, 'This turn ended with an error.');
});
