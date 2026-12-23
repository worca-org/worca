// test/ui-surface-client.test.mjs — the chat client the Workflows dock and the Design chat share (no DOM). What each of the
// two adds has its own file: ui-workflows-chat and ui-design-chat-client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSurfaceChatClient, echoAttachments } from '../ui/public/chat/surface-client.mjs';
import { UNREACHABLE_DETAIL } from '../ui/public/action-errors.mjs';

const MODELS = { default: { model: 'm', effort: 'e' }, models: [] };
const thread = (id, extra = {}) => ({ id, title: 'Chat', kind: 'mine', ...extra });

/** A client over a fake server. `log` holds, in order, each request as `METHOD path` and each onThread / onChange call.
 *  `answers` maps such a line to `[status, body]` or a function giving it; `hold` is awaited before a message is answered. */
function rig({ answers = {}, hold = null, ...options } = {}) {
  const log = [];
  const bodies = [];
  const ws = [];
  const fetch = async (url, { method = 'GET', body } = {}) => {
    const line = `${method} ${url.replace('/api/ask/', '')}`;
    log.push(line);
    if (body) bodies.push([line, JSON.parse(body)]);
    if (/messages$/.test(url) && hold) await hold;
    const given = answers[line];
    const [status, data] = typeof given === 'function' ? given() : given
      || (line === 'GET models' ? [200, MODELS]
        : method === 'GET' ? [200, { thread: thread(url.split('/').at(-1)), messages: [], attachments: [], runLinks: [], inFlight: null }]
          : /messages$/.test(url) ? [202, { userMessageId: 'msg_0000aaaa', assistantMessageId: 'msg_0000bbbb' }] : [200, {}]);
    if (status === 0) throw new Error('socket gone');
    return { ok: status >= 200 && status < 300, status, json: async () => data };
  };
  const client = createSurfaceChatClient({
    fetch, sendWs: (m) => ws.push(m), isOwn: (t) => t.kind === 'mine', loadError: 'Not loaded.',
    createThread: async () => { log.push('create'); return { thread: thread('ask_00000002') }; },
    onThread: (id) => log.push(`thread ${id}`), onChange: (kind) => log.push(kind), ...options,
  });
  return { client, log, bodies, ws };
}
const ticks = async (n = 6) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const steps = (log) => log.filter((l) => l !== 'sending' && l !== 'structure');

test('a new chat: the model is picked before or after the thread is made, as the surface asks', async () => {
  const first = rig({ pickFirst: true });
  assert.deepEqual(await first.client.send('Hi'), { ok: true });
  assert.deepEqual(steps(first.log), ['GET models', 'create', 'thread ask_00000002', 'POST threads/ask_00000002/messages']);
  const after = rig();
  assert.deepEqual(await after.client.send('Hi'), { ok: true });
  assert.deepEqual(steps(after.log), ['create', 'thread ask_00000002', 'GET models', 'POST threads/ask_00000002/messages']);
  assert.deepEqual(after.ws, [{ type: 'subscribe', threadId: 'ask_00000002' }]);
  // With no model to pick, the first makes no thread; the second already has one.
  const none = { 'GET models': [200, {}] };
  const noThread = rig({ pickFirst: true, answers: none });
  assert.deepEqual(await noThread.client.send('Hi'), { ok: false, error: 'No model is available for the chat.' });
  assert.equal(noThread.client.threadId(), null);
  const made = rig({ answers: none });
  assert.deepEqual(await made.client.send('Hi'), { ok: false, error: 'No model is available for the chat.' });
  assert.equal(made.client.threadId(), 'ask_00000002');
});

test('a stored chat loads before anything else, whichever order the surface asks for', async () => {
  for (const pickFirst of [true, false]) {
    const { client, log } = rig({ pickFirst, initialThreadId: 'ask_00000001' });
    assert.deepEqual(await client.send('Hi'), { ok: true });
    assert.deepEqual(steps(log), ['GET threads/ask_00000001', 'GET models', 'POST threads/ask_00000001/messages'], String(pickFirst));
  }
  const down = rig({ initialThreadId: 'ask_00000001', answers: { 'GET threads/ask_00000001': [0] } });
  assert.deepEqual(await down.client.send('Hi'), { ok: false, error: 'Not loaded.' });
  assert.equal(down.client.threadId(), 'ask_00000001', 'a chat that could not be read is kept for the next try');
  const gone = rig({ initialThreadId: 'ask_00000001', answers: { 'GET threads/ask_00000001': [404, {}] } });
  assert.deepEqual(await gone.client.send('Hi'), { ok: true });
  assert.equal(gone.client.threadId(), 'ask_00000002', 'a deleted one is replaced');
});

test("createThread's three answers: a thread, the id of one to load, or why there is none", async () => {
  const other = rig({ createThread: async () => ({ threadId: 'ask_00000003' }) });
  assert.deepEqual(await other.client.send('Hi'), { ok: true });
  assert.deepEqual(steps(other.log), ['thread ask_00000003', 'GET threads/ask_00000003', 'GET models', 'POST threads/ask_00000003/messages']);
  const unread = rig({ createThread: async () => ({ threadId: 'ask_00000003' }), answers: { 'GET threads/ask_00000003': [500, {}] } });
  assert.deepEqual(await unread.client.send('Hi'), { ok: false, error: 'Not loaded.' });
  const refused = rig({ createThread: async () => ({ error: 'no room' }) });
  assert.deepEqual(await refused.client.send('Hi'), { ok: false, error: 'no room' });
  assert.equal(refused.client.threadId(), null);
  assert.equal(refused.client.busy(), false);
  // It asks through the client's own POST, so a dropped connection there reads as one on the message.
  const cut = rig({ createThread: async (post) => { await post('/api/ask/threads', { mode: 'x' }); return {}; }, answers: { 'POST threads': [0] } });
  assert.deepEqual(await cut.client.send('Hi'), { ok: false, error: `It may not have been sent. ${UNREACHABLE_DETAIL}` });
});

test('onThread hears of a thread before the surface repaints, and drop() forgets it', async () => {
  const { client, log } = rig();
  await client.send('Hi');
  log.length = 0;
  client.drop();
  assert.deepEqual(log, ['thread null', 'structure']);
  assert.deepEqual([client.threadId(), client.model(), client.busy()], [null, null, false]);
  assert.equal(await client.open(), false);
});

test('a chat that is not this surface\'s own is dropped at load', async () => {
  const { client, log } = rig({ initialThreadId: 'ask_00000001', answers: { 'GET threads/ask_00000001': [200, { thread: thread('ask_00000001', { kind: 'theirs' }) }] } });
  assert.equal(await client.open(), false);
  assert.deepEqual(log, ['GET threads/ask_00000001', 'thread null', 'structure']);
});

test('a load whose body arrives after the chat was dropped brings nothing back', async () => {
  let land = null;
  const log = [];
  const client = createSurfaceChatClient({ initialThreadId: 'ask_00000001', isOwn: () => true, loadError: 'Not loaded.', createThread: async () => ({ error: 'x' }),
    fetch: async () => ({ ok: true, status: 200, json: () => new Promise((r) => { land = r; }) }), sendWs: (m) => log.push(m), onChange: (kind) => log.push(kind) });
  const opened = client.open();
  await ticks();
  client.drop();
  land({ thread: thread('ask_00000001'), messages: [], attachments: [], runLinks: [], inFlight: { messageId: 'm' } });
  assert.equal(await opened, false);
  assert.deepEqual([client.threadId(), client.model()], [null, null]);
  assert.deepEqual(log, ['structure'], 'only the drop');
});

test('a message whose chat was reloaded while it was out is not written into the chat now showing', async () => {
  let release = null;
  const { client } = rig({ initialThreadId: 'ask_00000001', hold: new Promise((r) => { release = r; }) });
  assert.equal(await client.open(), true);
  const sent = client.send('Hi');
  await ticks();
  client.onHello();
  await ticks();
  const shown = client.model();
  release();
  assert.deepEqual(await sent, { ok: true });
  assert.equal(client.model(), shown);
  assert.equal(shown.messages().length, 0, 'its rows arrive over the socket');
  assert.equal(client.busy(), false, 'and the reloaded chat waits for no reply of its own');
});

test('the message body: the words, the pick, what the surface adds, then the files', async () => {
  const { client, bodies } = rig({ extraBody: ({ pins = [] }) => ({ design: { pins } }) });
  await client.send('Hi', { pins: [1], attachments: [{ name: 'a.txt', dataBase64: 'YQ==', bytes: 1, attKind: 'text', mime: 'text/plain' }, { name: 'no data' }] });
  assert.deepEqual(bodies.at(-1)[1], { text: 'Hi', model: 'm', effort: 'e', design: { pins: [1] }, attachments: [{ name: 'a.txt', dataBase64: 'YQ==' }] });
  assert.deepEqual(client.model().messages().at(-1).blocks, [{ kind: 'attachment', id: null, name: 'a.txt', bytes: 1, attKind: 'text', mime: 'text/plain' }], 'the bubble shows its files');
});

test('echoAttachments: the server\'s rows with their ids, else the files that were sent', () => {
  const files = [{ name: 'a.txt', bytes: 3, attKind: 'text', mime: 'text/plain', dataBase64: 'YWJj' }];
  assert.deepEqual(echoAttachments([{ id: 'att_1', name: 'a.png', bytes: 9, kind: 'image', mime: 'image/png', extra: 1 }, { id: 'att_2', name: 'b', bytes: 1 }], files), [
    { id: 'att_1', name: 'a.png', bytes: 9, attKind: 'image', mime: 'image/png' },
    { id: 'att_2', name: 'b', bytes: 1, attKind: 'text', mime: null },
  ]);
  assert.deepEqual(echoAttachments([], files), [], 'an empty answer is an answer');
  assert.deepEqual(echoAttachments(undefined, files), [{ name: 'a.txt', bytes: 3, attKind: 'text', mime: 'text/plain' }]);
  assert.deepEqual(echoAttachments(undefined), []);
});
