// The web server's one context (ui/server/context.mjs): what the routes and the server's own modules read. A name that is
// swapped later (a test's stand-in, the live egress policy) must be read as it is at that moment, and two parts must not
// give the same name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServerContext, provide } from '../ui/server/context.mjs';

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
