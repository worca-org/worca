import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createQueue } from '../ui/public/chat/queue.mjs';

const page = usePage({ beforeEach, afterEach });
const A = 'ask_1';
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
const texts = () => [...page.document.querySelectorAll('#list > li')].reverse().map((li) => li.querySelector('.ask-queue-text').textContent);

test('one message goes per finished reply, the oldest first; a finish seen while its send is out is not lost, a message that did not go stays', async () => {
  const r = rig();
  for (const t of ['one', 'two', 'three']) r.add(t);
  r.queue.drainQueue();
  assert.equal(r.sends.length, 0, 'the reply still runs');
  r.busy.now = false;
  r.queue.drainQueue();
  assert.deepEqual(r.sends.map((s) => s.text), ['one']);
  r.sends[0].ok(true); await page.settle();
  assert.deepEqual([texts(), r.sends.length], [['two', 'three'], 1]);
  r.queue.drainQueue(); r.queue.drainQueue();
  r.sends[1].ok(true); await page.settle();
  assert.deepEqual([r.sends.map((s) => s.text), texts()], [['one', 'two', 'three'], ['three']]);
  r.sends[2].ok(true); await page.settle();
  assert.deepEqual([r.st.queues.size, page.$('#q').hidden], [0, true]);
  for (const [how, end] of [['refused', (x) => x.ok(false)], ['lost', (x) => x.no(new Error('gone'))]]) {
    const b = rig();
    b.busy.now = false;
    for (const t of ['one', 'two']) b.add(t);
    b.queue.drainQueue();
    end(b.sends[0]); await page.settle();
    b.queue.drainQueue(); await page.settle();
    assert.deepEqual([texts(), b.sends.length, page.$('#resume').hidden], [['one', 'two'], 1, false], `${how}: nothing is thrown away and nothing overtakes it`);
    b.queue.resumeQueue();
    assert.equal(b.sends.at(-1).text, 'one');
  }
});
