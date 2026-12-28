import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';

import { makePanel, openChat } from './helpers/ask-panel-harness.mjs';

const TID = 'ask_00000001';
const MID = 'askm_00000001';

function snapBody(over = {}) {
  return {
    thread: { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} },
    messages: [{ id: 'askm_u0000001', threadId: TID, seq: 1, role: 'user', text: 'hi', blocks: [], status: null, reason: null, model: null, effort: null, usage: null, costUsd: null, durationMs: null, createdAt: 't' }],
    attachments: [], runLinks: [], inFlight: null, ...over,
  };
}

function handlerFor(snapshotRef) {
  return (url) => {
    if (url.startsWith(`/api/ask/threads/${TID}`)) return { ok: true, status: 200, json: async () => snapshotRef.body };
    if (url.startsWith('/api/ask/threads')) return { ok: true, status: 200, json: async () => ({ threads: [{ id: TID, title: 'T', updatedAt: 't', createdAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {}, runLinks: 0, inFlight: false }] }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
}

async function openWith(snapshotRef, overrides = {}) {
  const ctx = makePanel({ fetchHandler: handlerFor(snapshotRef), ...overrides });
  await openChat(ctx, TID);
  return ctx;
}

const OTHER = 'ask_00000002';
const NEW = 'ask_00000003';
const chat = (id) => { const body = snapBody(); return { ...body, thread: { ...body.thread, id, title: id, context: id === NEW ? null : { pinned: true, projectKey: `project-of-${id}` } } }; };
const LATE = {
  'the body of the first chat arrives': (slow) => ({ ok: true, status: 200, json: async () => { await slow; return chat(TID); } }),
  'the answer for the first chat arrives': async (slow) => { await slow; return { ok: true, status: 200, json: async () => chat(TID) }; },
  'the first chat turns out to be gone': async (slow) => { await slow; return { ok: false, status: 404, json: async () => ({}) }; },
  'the body of the first chat breaks off': (slow) => ({ ok: true, status: 200, json: async () => { await slow; throw new Error('cut'); } }),
};
const NEXT = {
  'another chat is chosen': { id: OTHER, choose: (ctx) => ctx.panel.open({ threadId: OTHER }) },
  'a new chat is chosen': { id: NEW, choose: (ctx) => ctx.doc.querySelector('[data-ask-new-btn]').click() },
};

test('an open chat fetches again what it missed, and a slow answer for another chat never takes the place of the chosen one', async () => {
  await checkRows([
    { name: 'ask-panel-stream: a seq gap triggers one REST resync + forced resubscribe', run: async () => {
      const ref = { body: snapBody() };
      const ctx = await openWith(ref);
      const getsBefore = ctx.fetchCalls.filter((c) => c.url.startsWith(`/api/ask/threads/${TID}`)).length;
      ctx.panel.pushServerFrame({ type: 'ask-start', userMessageId: 'u', model: 'm', effort: 'high', startedAt: 't', threadId: TID, messageId: MID, seq: 1 });
      ref.body = snapBody({ inFlight: { messageId: MID } });
      ctx.panel.pushServerFrame({ type: 'ask-delta', text: 'lost', threadId: TID, messageId: MID, seq: 3 });
      await ctx.tick();
      await ctx.tick();
      const getsAfter = ctx.fetchCalls.filter((c) => c.url.startsWith(`/api/ask/threads/${TID}`)).length;
      assert.equal(getsAfter, getsBefore + 1, 'exactly one re-fetch');
      assert.deepEqual(ctx.wsSends.at(-1), { type: 'subscribe', threadId: TID }, 'resubscribed after the re-fetch');
      ctx.panel.pushServerFrame({ type: 'ask-delta', text: 'recovered', threadId: TID, messageId: MID, seq: 4 });
      ctx.flush();
      assert.match(ctx.doc.querySelector('.ask-answer').textContent, /recovered/);
    } },
    { name: 'ask-panel-stream: a gap on an already-subscribed thread still re-requests the replay', run: async () => {
      const ref = { body: snapBody({ inFlight: { messageId: MID } }) };
      const ctx = await openWith(ref);
      const subs = () => ctx.wsSends.filter((s) => s.type === 'subscribe' && s.threadId === TID).length;
      assert.equal(subs(), 1, 'loadThread subscribed once');
      ctx.panel.pushServerFrame({ type: 'ask-start', userMessageId: 'u', model: 'm', effort: 'high', startedAt: 't', threadId: TID, messageId: MID, seq: 1 });
      ctx.panel.pushServerFrame({ type: 'ask-delta', text: 'lost', threadId: TID, messageId: MID, seq: 9 });
      await ctx.tick();
      await ctx.tick();
      assert.equal(subs(), 2, 'the forced resubscribe re-requests the ring replay');
    } },
    { name: 'Send pressed while the chosen chat still loads', run: async () => {
      const slow = Promise.withResolvers();
      const ctx = makePanel({ fetchHandler: (url) => (url === `/api/ask/threads/${OTHER}` ? slow.promise : handlerFor({ body: chat(TID) })(url)) });
      await openChat(ctx, TID);
      ctx.panel.open({ threadId: OTHER });
      ctx.doc.querySelector('.ask-input').value = 'delete the old tables';
      ctx.doc.querySelector('[data-ask-send]').click();
      await ctx.tick();
      slow.resolve({ ok: true, status: 200, json: async () => chat(OTHER) });
      await ctx.tick();
      await ctx.tick();
      assert.deepEqual(ctx.fetchCalls.filter((c) => c.url.startsWith(`/api/ask/threads/${TID}/`) && c.opts.method === 'POST'), []);
      assert.equal(ctx.doc.querySelector('.ask-input').value, 'delete the old tables', 'the text waits in the chosen chat');
    } },
    ...Object.entries(LATE).flatMap(([what, late]) => Object.entries(NEXT).map(([next, { id, choose }]) => ({ name: `${next}, then ${what}`, run: async () => {
      const slow = Promise.withResolvers();
      const ctx = makePanel({ fetchHandler: (url, { method = 'GET' }) => {
        if (method === 'POST' && url === '/api/ask/threads') return { ok: true, status: 201, json: async () => ({ thread: chat(NEW).thread }) };
        if (method === 'GET' && url === `/api/ask/threads/${TID}`) return late(slow.promise);
        if (method === 'GET' && url === `/api/ask/threads/${OTHER}`) return { ok: true, status: 200, json: async () => chat(OTHER) };
        return { ok: true, status: 200, json: async () => ({ threads: [] }) };
      } });
      ctx.panel.open({ threadId: TID });
      await ctx.tick();
      choose(ctx);
      await ctx.tick();
      await ctx.tick();
      slow.resolve();
      await ctx.tick();
      await ctx.tick();
      ctx.flush();
      assert.equal(ctx.doc.querySelector('.ask-title').textContent, id === OTHER ? OTHER : 'New chat');
      ctx.doc.querySelector('.ask-input').value = 'delete the old tables';
      ctx.doc.querySelector('[data-ask-send]').click();
      await ctx.tick();
      await ctx.tick();
      const sent = ctx.fetchCalls.filter((c) => c.url.endsWith('/messages')).map((c) => [c.url, JSON.parse(c.opts.body).context.projectKey ?? null]);
      assert.deepEqual(sent, [[`/api/ask/threads/${id}/messages`, id === OTHER ? `project-of-${OTHER}` : null]]);
    } }))),
  ]);
});

