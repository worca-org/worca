import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createServerContext, provide } from '../ui/server/context.mjs';
import { createThread } from '../src/core/ask/store.mjs';
import { getDb } from '../src/core/db.mjs';
import { _testing as git, gitAvailable } from '../src/core/git-available.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

const socket = (extra = {}) => { const got = []; return Object.assign({ readyState: 1, OPEN: 1, send: (t) => got.push(JSON.parse(t)), got }, extra); };

test('a new context has the live runs, the open sockets and the two ways to tell them', () => {
  const ctx = createServerContext();
  assert.deepEqual([ctx.runs instanceof Map, ctx.sockets instanceof Set, typeof ctx.broadcast, typeof ctx.emitChanged], [true, true, 'function', 'function']);
  assert.notEqual(createServerContext().runs, ctx.runs, 'each context has its own');
});

test('emitChanged sends the bare frame to every open socket, and a socket that throws does not stop the others', () => {
  const ctx = createServerContext();
  provide(ctx, { designBuilds: { frameOwner: () => undefined } });
  const [a, closed, b] = [socket(), socket({ readyState: 3 }), socket()];
  for (const ws of [a, closed, socket({ send() { throw new Error('gone'); } }), b]) ctx.sockets.add(ws);
  ctx.emitChanged('runs-changed');
  ctx.emitChanged('tags-changed', 'saved');
  const frames = [{ type: 'runs-changed', action: null }, { type: 'tags-changed', action: 'saved' }];
  assert.deepEqual([a.got, closed.got, b.got], [frames, [], frames]);
});

test('provide keeps a getter live: a value swapped after the context was filled is the one read', () => {
  const ctx = createServerContext();
  let probe = 'real';
  let held = 1;
  const given = provide(ctx, { get probe() { return probe; }, get held() { return held; }, set held(v) { held = v; }, plain: 7 });
  probe = 'swapped';
  ctx.held = 2;
  assert.deepEqual([ctx.probe, held, ctx.plain], ['swapped', 2, 7]);
  assert.equal(given.plain, 7, 'the caller gets the members back');
});

test('provide refuses a name the context already has', () => {
  const ctx = createServerContext();
  provide(ctx, { a: 1 });
  assert.throws(() => provide(ctx, { a: 2 }), /server context: "a" is given twice/);
  assert.throws(() => provide(ctx, { runs: new Map() }), /server context: "runs" is given twice/);
});

function withSockets(...sockets) {
  const ctx = createServerContext();
  provide(ctx, { designBuilds: { frameOwner: () => undefined } });
  for (const ws of sockets) ctx.sockets.add(ws);
  return ctx;
}

test('a chat listener that throws neither stops the frame on its way to the open tabs nor throws at the sender', () => {
  const tab = socket();
  const ctx = withSockets(tab);
  const frame = { type: 'ask-delta', threadId: 'ask_1', text: 'Hi' };
  ctx.askBus.on('ask_1', () => { throw new Error('listener'); });
  ctx.broadcast(frame);
  assert.deepEqual(tab.got, [frame]);
});

test('on a shared sign-in the frames of a chat reach its owner and nobody else who is signed in', () => {
  const [ada, bob] = [socket({ worcaViewer: 'ada@acme.test' }), socket({ worcaViewer: 'bob@acme.test' })];
  const frame = { type: 'ask-delta', threadId: createThread({ createdBy: 'ada@acme.test' }).id, text: 'Hi' };
  withSockets(ada, bob).broadcast(frame);
  assert.deepEqual([ada.got, bob.got], [[frame], []]);
});

test('the browser extension gets no frame of a chat whose kind cannot be read', () => {
  const extension = socket({ worcaExtension: {} });
  const ctx = withSockets(extension);
  const [unread, readable] = [createThread().id, createThread().id].map((threadId) => ({ type: 'ask-delta', threadId, text: 'Hi' }));
  getDb().exec('ALTER TABLE ask_threads RENAME TO ask_threads_away');
  try { ctx.broadcast(unread); } finally { getDb().exec('ALTER TABLE ask_threads_away RENAME TO ask_threads'); }
  ctx.broadcast(readable);
  assert.deepEqual(extension.got, [readable]);
});

const readTooEarly = new Set();
globalThis.watchReads = (ctx) => new Proxy(ctx, { get(members, name) { if (!(name in members)) readTooEarly.add(name); return members[name]; } });
let started = null;
const startServer = () => (started ??= (async () => {
  delete process.env.WORCA_GIT;
  git.useProbe(async () => { for (let turn = 0; turn < 3; turn += 1) await new Promise(setImmediate); return { available: true, version: '9.9.9' }; });
  const real = JSON.stringify(new URL('../ui/server/context.mjs', import.meta.url).href);
  const url = `data:text/javascript,import * as real from ${real}; export const { provide } = real; export const createServerContext = () => watchReads(real.createServerContext());`;
  const hook = registerHooks({ resolve: (specifier, from, next) => (specifier === './server/context.mjs' ? { url, shortCircuit: true } : next(specifier, from)) });
  const { _testing: { ctx } } = await import('../ui/server.mjs');
  hook.deregister();
  return { ctx, sawGit: gitAvailable() };
})());

test('the server waits for the first answer about git: nothing of a start takes git for missing', async () => {
  assert.equal((await startServer()).sawGit, true);
});

test('no part of the server reads, while it is made, a part that is made after it', async () => {
  const { ctx } = await startServer();
  assert.ok('drainServer' in ctx, 'the parts are there');
  assert.deepEqual([...readTooEarly].filter((name) => name in ctx), []);
});
