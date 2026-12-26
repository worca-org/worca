import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createQueue, QUEUE_MAX } from '../ui/public/chat/queue.mjs';

const page = usePage({ beforeEach, afterEach });
const A = 'ask_1'; const B = 'ask_2';

function rig({ ctx = {}, st: over = {} } = {}) {
  page.body('<div id="dock"><div id="q" hidden><span id="note"></span><button id="resume" hidden></button><ol id="list"></ol></div><textarea id="in"></textarea></div>');
  const make = (tag, cls, text) => { const n = page.document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const st = { destroyed: false, threadId: A, draftFor: A, queues: new Map(), pendingFiles: [], quote: null, sending: false, hist: { idx: 0, draft: 'x' }, ...over };
  const input = page.$('#in'); const sends = []; const said = []; const busy = { now: true };
  const { deps, asked, names } = page.deps({
    doc: page.document, st, make, el: { input, queue: page.$('#q'), queueList: page.$('#list'), queueNote: page.$('#note'), queueResume: page.$('#resume') },
    lineIcon: () => make('svg'), turnBusy: () => busy.now, motionOk: () => false, requirementsOn: () => true, attachScope: () => null,
    pageContext: () => ({ view: 'runs' }), focusComposer: () => input.focus(), announce: (t) => { said.push(t); },
    sendMessage: (item) => new Promise((ok, no) => { sends.push({ text: item.text, item, ok, no }); }), ...ctx,
  });
  const queue = createQueue(deps);
  const add = (text, more = {}) => queue.enqueueDraft({ text, quote: null, files: [], ...more });
  return { queue, st, asked, names, sends, said, busy, input, add };
}
const cards = () => [...page.document.querySelectorAll('#list > li')].reverse();
const texts = () => cards().map((li) => li.querySelector('.ask-queue-text').textContent);
const key = (node, k, init = {}) => node.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
const paused = () => page.$('#resume').hidden === false;

test('a queued message keeps what it was written with, the composer empties, and only three wait', () => {
  const r = rig(); const quote = { text: 'said' }; const file = { name: 'a.txt' };
  Object.assign(r.st, { quote, pendingFiles: [file] }); r.input.value = 'one';
  const files = [file];
  assert.equal(r.add('one', { quote, files, requirements: [{ seq: 4 }], features: [{ seq: 4, title: 'F' }] }), 'queued');
  files.push({ name: 'b.txt' });
  const [item] = r.st.queues.get(A).items;
  assert.deepEqual([item.files, item.quote, item.page, item.requirements], [[file], quote, { view: 'runs' }, [{ seq: 4 }]]);
  assert.deepEqual([r.input.value, r.st.pendingFiles, r.st.quote, r.st.hist], ['', [], null, { idx: -1, draft: '' }]);
  assert.deepEqual(r.asked.find((a) => a[0] === 'dropAttached'), ['dropAttached', [{ seq: 4 }]]);
  r.add('two\nmore'); r.add('three');
  assert.deepEqual([r.add('four'), texts(), page.$('#note').textContent], [false, ['one', 'two', 'three'], 'Queue full: sends when the reply finishes']);
  assert.equal(r.said.at(-1), `Queue full: ${QUEUE_MAX} messages wait for this reply`);
  assert.match(cards()[0].querySelector('.ask-queue-text').getAttribute('aria-label'), /^Queued message 1 of 3, sends next: one\. Edit$/);
  r.st.threadId = null;
  assert.equal(r.add('five'), false, 'a new chat has no reply to wait for');
});

test('a draft the composer has already handed on is settled in its own chat, and the text on screen stays', () => {
  const r = rig({ st: { draftFor: B } }); r.input.value = 'the next chat’s draft';
  r.add('one');
  assert.deepEqual([r.input.value, r.asked.find((a) => a[0] === 'settleSentElsewhere')], ['the next chat’s draft', ['settleSentElsewhere', A, 'one']]);
});

test('one message goes per finished reply, the oldest first; a finish seen while its send is out is not lost', async () => {
  const r = rig();
  for (const t of ['one', 'two', 'three']) r.add(t);
  r.queue.drainQueue();
  assert.equal(r.sends.length, 0, 'the reply still runs');
  r.busy.now = false;
  r.queue.drainQueue();
  assert.deepEqual([r.sends.map((s) => s.text), cards()[0].className, cards()[0].querySelector('.ask-queue-pen').disabled], [['one'], 'ask-queue-item is-entering is-sending', true]);
  r.sends[0].ok(true); await page.settle();
  assert.deepEqual([texts(), r.sends.length], [['two', 'three'], 1]);
  r.queue.drainQueue(); r.queue.drainQueue();
  r.sends[1].ok(true); await page.settle();
  assert.deepEqual([r.sends.map((s) => s.text), texts()], [['one', 'two', 'three'], ['three']]);
  r.sends[2].ok(true); await page.settle();
  assert.deepEqual([r.st.queues.size, page.$('#q').hidden], [0, true]);
});

test('"a reply is running" keeps the message first; a send that failed pauses the queue until it is resumed', async () => {
  const r = rig(); r.busy.now = false;
  r.add('one'); r.add('two');
  r.queue.drainQueue(); r.sends[0].ok('busy'); await page.settle();
  assert.deepEqual([texts(), paused()], [['one', 'two'], false]);
  r.queue.drainQueue(); r.sends[1].no(new Error('down')); await page.settle();
  assert.deepEqual([texts(), paused(), page.$('#note').textContent, r.said.at(-1)], [['one', 'two'], true, 'Queue paused', 'Queue paused']);
  r.queue.drainQueue();
  assert.equal(r.sends.length, 2);
  page.$('#resume').focus();
  r.queue.resumeQueue();
  assert.deepEqual([r.sends.length, paused(), page.document.activeElement], [3, false, r.input], 'the button goes: the focus moves to the input');
});

test('a send that ends after the chat was left settles its own queue only; after the page is gone it touches nothing', async () => {
  const r = rig(); r.busy.now = false;
  r.add('one'); r.add('two');
  r.queue.drainQueue(); r.queue.drainQueue();
  Object.assign(r.st, { threadId: B, draftFor: B }); r.busy.now = true; r.add('other'); r.busy.now = false;
  const said = r.said.length;
  r.sends[0].ok(true); await page.settle();
  assert.deepEqual([r.st.queues.get(A).items.map((i) => i.text), texts(), r.sends.length, r.said.length], [['two'], ['other'], 1, said]);
  r.st.queues.get(A).again = false; r.st.threadId = A;
  r.queue.drainQueue();
  Object.assign(r.st, { destroyed: true });
  const before = page.$('#list').innerHTML;
  r.sends[1].ok(true); await page.settle();
  assert.deepEqual([r.st.queues.get(A).items.length, page.$('#list').innerHTML], [1, before]);
  r.queue.drainQueue();
  assert.equal(r.sends.length, 2, 'and starts nothing');
});

test('editing in place: Enter saves, Escape does not, an emptied message goes; the first one waits while it is edited', async () => {
  const r = rig();
  r.add('one'); r.add('two');
  const field = () => page.$('.ask-queue-edit');
  page.click(cards()[1].querySelector('.ask-queue-text'));
  field().value = 'changed'; key(field(), 'Escape');
  assert.deepEqual([texts(), field()], [['one', 'two'], null]);
  page.click(cards()[1].querySelector('.ask-queue-pen'));
  field().value = 'two!'; key(field(), 'Enter', { shiftKey: true });
  assert.ok(field(), 'Shift+Enter is a new line');
  key(field(), 'Enter');
  assert.deepEqual([texts(), page.document.activeElement], [['one', 'two!'], cards()[1].querySelector('.ask-queue-text')]);
  page.click(cards()[0].querySelector('.ask-queue-text'));
  r.busy.now = false;
  r.queue.drainQueue();
  assert.equal(r.sends.length, 0);
  key(field(), 'Escape');
  assert.deepEqual(r.sends.map((s) => s.text), ['one'], 'the edit is over: the held one goes');
  r.sends[0].ok(true); await page.settle();
  page.click(cards()[0].querySelector('.ask-queue-text'));
  field().value = '  '; key(field(), 'Enter');
  assert.deepEqual([cards().length, page.document.activeElement], [0, r.input]);
});

test('a click elsewhere saves the message under edit', () => {
  const r = rig();
  r.add('one'); r.add('two');
  page.click(cards()[1].querySelector('.ask-queue-text'));
  page.$('.ask-queue-edit').value = 'two, longer';
  r.input.focus();
  assert.deepEqual([texts(), page.$('.ask-queue-edit'), page.document.activeElement], [['one', 'two, longer'], null, r.input]);
});

test('a press on the tick of the message under edit leaves the focus in its field; on another card the press is a plain one', () => {
  const r = rig();
  r.add('one'); r.add('two');
  page.click(cards()[1].querySelector('.ask-queue-pen'));
  const takesFocus = (card) => card.querySelector('.ask-queue-pen').dispatchEvent(new page.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  assert.deepEqual(cards().map(takesFocus), [true, false]);
  page.click(cards()[1].querySelector('.ask-queue-pen'));
  assert.deepEqual([page.$('.ask-queue-edit'), takesFocus(cards()[1])], [null, true]);
});

test('the first message goes while the second is edited: the field keeps its focus and the half-typed text', async () => {
  const r = rig(); r.busy.now = false;
  for (const t of ['one', 'two', 'three']) r.add(t);
  r.queue.drainQueue();
  page.click(cards()[1].querySelector('.ask-queue-text'));
  const field = page.$('.ask-queue-edit'); field.value = 'two, half';
  r.sends[0].ok(true); await page.settle();
  assert.deepEqual([page.document.activeElement === field, field.isConnected, field.value, texts()], [true, true, 'two, half', ['two', 'three']]);
  assert.deepEqual(r.sends.map((s) => s.text), ['one']);
});

test('× hands the focus to a neighbour; a change typed in a chat that is left is kept there', () => {
  const r = rig();
  for (const t of ['one', 'two', 'three']) r.add(t);
  page.click(cards()[1].querySelector('.ask-queue-x'));
  assert.deepEqual([texts(), page.document.activeElement.textContent], [['one', 'three'], 'one']);
  page.click(cards()[0].querySelector('.ask-queue-text'));
  page.$('.ask-queue-edit').value = 'one, edited';
  r.st.threadId = B;
  r.queue.renderQueue();
  assert.deepEqual([cards().length, r.st.queues.get(A).items[0].text], [0, 'one, edited']);
});

test('a message refused for its features shows why on its card, and loses one with ×', async () => {
  const r = rig({ ctx: { resolveFetch: async () => ({ items: [{ seq: 4, status: 'archived', id: 'FEAT-4', title: 'Login' }] }) } }); r.busy.now = false;
  r.add('one', { requirements: [{ seq: 4 }], features: [{ seq: 4, id: 'FEAT-4', title: 'Login', status: 'ok' }] });
  r.queue.drainQueue(); r.sends[0].ok(false); await page.settle();
  const [item] = r.st.queues.get(A).items;
  assert.deepEqual([item.features.map((f) => f.status), page.$('.ask-queue-features').hidden], [['archived'], false]);
  page.click(page.$('.ask-queue-features button'));
  assert.deepEqual([item.requirements, item.features, page.$('.ask-queue-features').hidden], [[], [], true]);
});

test('a card that leaves slides out as a copy; destroy forgets every queue and stops waiting for the copies', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig({ ctx: { motionOk: () => true } });
  const ghosts = () => page.document.querySelectorAll('[data-ask-queue-ghost]').length;
  r.add('one'); r.add('two');
  page.click(cards()[0].querySelector('.ask-queue-x'));
  assert.deepEqual([ghosts(), texts()], [1, ['two']]);
  t.mock.timers.tick(400);
  assert.equal(ghosts(), 0, 'no animation ended: the backstop takes it');
  page.click(cards()[0].querySelector('.ask-queue-x'));
  r.add('three');
  assert.equal(ghosts(), 1);
  const copy = page.$('[data-ask-queue-ghost]'); let removed = 0; copy.remove = () => { removed += 1; };
  r.queue.destroy();
  t.mock.timers.tick(400);
  assert.deepEqual([r.st.queues.size, removed], [0, 0]);
});
