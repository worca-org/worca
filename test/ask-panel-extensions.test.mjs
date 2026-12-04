// test/ask-panel-extensions.test.mjs — worca Chat CONTRACT §2 inside the Ask panel: a registered card builder wins
// over the built-in one (cache + rebuild rule, the progress family, a throwing builder falls back once), the ONE card
// ctx (chatDeps read at call time, postCard), and composer add-ons (lead row, update per render, beforeSend).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { makePanel } from './helpers/ask-panel-harness.mjs';
import { stampFrames } from './helpers/ask-frames.mjs';
import { registerChatCard, registerComposerAddon, _resetChatExtensions } from '../ui/public/chat/extensions.mjs';
import { installIntentAddon } from '../ui/public/chat/intent.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { INTENT_LEADS } from '../src/shared/intent-leads.mjs';

const TID = 'ask_00000001';
const MID = 'askm_00000001';
const THREAD = { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} };
const AWAY_CARD = {
  type: 'away', level: 'user', projectKey: null, projectName: null, set: { enabled: true }, unset: [],
  changes: [{ field: 'enabled', label: 'Which runs', before: 'Only runs I marked', after: 'All runs' }],
  summary: 'Which runs: All runs',
  before: ['From 22:00 to 07:00, worca answers questions on runs you marked. Other runs wait for you.'],
  after: ['From 22:00 to 07:00, worca answers questions on all runs.'],
  note: '',
};

beforeEach(() => _resetChatExtensions());

function api(rec) {
  return (url, opts) => {
    const method = (opts.method || 'GET').toUpperCase();
    (rec.calls ||= []).push(`${method} ${url}`);
    if (/\/cards\/card_/.test(url) && method === 'POST') {
      if (rec.cardThrows) throw new TypeError('Failed to fetch');           // the browser's offline error
      rec.cardBodies = [...(rec.cardBodies || []), JSON.parse(opts.body)];
      return rec.cardResponse || { ok: true, status: 200, json: async () => ({ ok: true, echo: JSON.parse(opts.body) }) };
    }
    if (url === `/api/ask/threads/${TID}/changes` && method === 'POST') {
      rec.changesBodies = [...(rec.changesBodies || []), JSON.parse(opts.body)];
      return rec.changesResponse || { ok: true, status: 201, json: async () => ({ message: { id: 'askm_a0000001' } }) };
    }
    if (url === `/api/ask/threads/${TID}/messages` && method === 'POST') {
      rec.messageBodies = [...(rec.messageBodies || []), JSON.parse(opts.body)];
      return { ok: true, status: 202, json: async () => ({ userMessageId: 'askm_u0000009', attachments: [], contexts: [] }) };
    }
    if (url.startsWith(`/api/ask/threads/${TID}`) && method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ thread: THREAD, messages: [], attachments: [], runLinks: rec.runLinks || [], inFlight: null }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
}

async function openThread(rec = {}, deps = {}) {
  const ctx = makePanel({ fetchHandler: api(rec), deps });
  ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  ctx.flush();
  return ctx;
}
function push(ctx, bare, seqStart) {
  for (const f of stampFrames(bare, { threadId: TID, messageId: MID, seqStart })) ctx.panel.pushServerFrame(f);
  ctx.flush();
}
const START = { type: 'ask-start', userMessageId: 'askm_u0000001', model: 'm', effort: 'high', startedAt: 't' };
const card = (id, state, c, extra = {}) => ({ kind: 'card', id, state, card: c, ...extra });

test('a registered type wins over the built-in builder; the element is reused while the state holds and rebuilt (old one disposed) when it changes', async () => {
  const built = [];
  const disposed = [];
  registerChatCard('away', (block, c) => {
    const el = c.doc.createElement('div');
    el.className = 'x-away';
    el.dataset.state = block.state;
    built.push(block.state);
    return { el, dispose: () => disposed.push(block.state) };
  });
  const ctx = await openThread();
  push(ctx, [START, { type: 'ask-card', block: card('card_00000002', 'proposed', AWAY_CARD) }], 1);
  const first = ctx.doc.querySelector('.x-away');
  assert.ok(first, 'the registered builder rendered the card');
  assert.equal(ctx.doc.querySelector('.ask-awcard'), null, 'the built-in Away card did not');
  // A notice joins the row: its tail is rebuilt and the card element is reused (same state).
  push(ctx, [{ type: 'ask-block', block: { kind: 'notice', id: 'n_1', text: 'a note' } }], 3);
  assert.equal(ctx.doc.querySelector('.x-away'), first);
  push(ctx, [{ type: 'ask-card', block: card('card_00000002', 'applied', AWAY_CARD) }], 4);
  const second = ctx.doc.querySelector('.x-away');
  assert.notEqual(second, first);
  assert.equal(second.dataset.state, 'applied');
  assert.deepEqual(built, ['proposed', 'applied']);
  assert.deepEqual(disposed, ['proposed']);
});

test('`progress` takes every progress block (a track_run card and a started run proposal); another registered type never counts as one', async () => {
  const seen = [];
  registerChatCard('progress', (block, c) => { seen.push(block.id); const el = c.doc.createElement('div'); el.className = 'x-progress'; return { el }; });
  registerChatCard('receipt', (block, c) => { const el = c.doc.createElement('div'); el.className = 'x-receipt'; return { el }; });
  const ctx = await openThread();
  push(ctx, [
    START,
    { type: 'ask-card', block: card('card_00000001', 'proposed', { type: 'progress', pipelineId: 'aaaa1111', title: 'A' }) },
    { type: 'ask-card', block: card('card_00000002', 'started', { title: 'B', brief: 'b' }, { runId: '0f0f0f0f-0000-4000-8000-000000000001' }) },
    { type: 'ask-card', block: card('card_00000003', 'started', { type: 'receipt', label: 'Theme' }) },
  ], 1);
  assert.deepEqual(seen, ['card_00000001', 'card_00000002']);
  assert.equal(ctx.doc.querySelectorAll('.x-progress').length, 2);
  assert.equal(ctx.doc.querySelectorAll('.x-receipt').length, 1);
  assert.equal(ctx.doc.querySelector('.ask-rc'), null, 'the built-in progress card is not built');
});

test('the card ctx: ONE object for every card, the CONTRACT members, chatDeps read at call time', async () => {
  const seen = [];
  registerChatCard('receipt', (block, c) => { seen.push(c); return { el: c.doc.createElement('div') }; });
  const calls = [];
  const chatDeps = {
    openRunPanel: (ref, opts) => calls.push(['first', ref, opts]),
    openArtifact: (ref, artifact) => calls.push(['artifact', ref, artifact]),
  };
  const ctx = await openThread({}, { chatDeps });
  push(ctx, [START,
    { type: 'ask-card', block: card('card_00000001', 'applied', { type: 'receipt' }) },
    { type: 'ask-card', block: card('card_00000002', 'applied', { type: 'receipt' }) }], 1);
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1], 'the same ctx object');
  const c = seen[0];
  for (const k of ['doc', 'win', 'fetch', 'threadId', 'postCard', 'confirm', 'runStore', 'openRunPanel', 'openArtifact', 'openShipIt', 'runLinkFor', 'appendToComposer', 'announce']) {
    assert.ok(k in c, `ctx.${k}`);
  }
  assert.equal(c.threadId(), TID);
  c.openRunPanel({ runId: 'r1' }, { tab: 'logs' });
  chatDeps.openRunPanel = (ref, opts) => calls.push(['swapped', ref, opts]);    // P4 replaces it after the panel exists
  c.openRunPanel({ runId: 'r1' }, {});
  c.openArtifact({ runId: 'r1' }, { relPath: 'plan.md' });
  assert.equal(c.openShipIt({ pipelineId: 'aaaa1111' }), undefined, 'no openShipIt yet: a quiet no-op');
  assert.deepEqual(calls.map((x) => x[0]), ['first', 'swapped', 'artifact']);
  assert.deepEqual(calls[0].slice(1), [{ runId: 'r1' }, { tab: 'logs' }]);
  c.appendToComposer('hello');
  assert.equal(ctx.doc.querySelector('.ask-input').value, 'hello');
  c.announce('done');
  assert.equal(ctx.doc.querySelector('.sr-only[aria-live="polite"]').textContent, 'done');
});

test('ctx.runLinkFor finds the open chat\'s run link by pipeline id, card id or run id (refreshProgressIdent\'s lookup)', async () => {
  let c = null;
  registerChatCard('receipt', (block, cc) => { c = cc; return { el: cc.doc.createElement('div') }; });
  const rec = { runLinks: [{ runId: '0f0f0f0f-0000-4000-8000-000000000001', pipelineId: 'aaaa1111', cardId: 'card_00000002', status: 'running', phase: 'plan' }] };
  const ctx = await openThread(rec);
  push(ctx, [START, { type: 'ask-card', block: card('card_00000009', 'applied', { type: 'receipt' }) }], 1);
  const want = { runId: '0f0f0f0f-0000-4000-8000-000000000001', pipelineId: 'aaaa1111' };
  assert.deepEqual(c.runLinkFor({ pipelineId: 'aaaa1111' }), want);
  assert.deepEqual(c.runLinkFor({ cardId: 'card_00000002' }), want);
  assert.deepEqual(c.runLinkFor({ runId: '0f0f0f0f-0000-4000-8000-000000000001' }), want);
  assert.equal(c.runLinkFor({ cardId: 'card_ffffffff' }), null);
  assert.equal(c.runLinkFor({}), null);
});

test('ctx.postCard POSTs the card route and resolves its body; a refusal throws with status and body', async () => {
  let c = null;
  registerChatCard('receipt', (block, cc) => { c = cc; return { el: cc.doc.createElement('div') }; });
  const rec = {};
  const ctx = await openThread(rec);
  const block = card('card_00000005', 'applied', { type: 'receipt' });
  push(ctx, [START, { type: 'ask-card', block }], 1);
  const out = await c.postCard(block, { state: 'reverted' });
  assert.deepEqual(rec.cardBodies, [{ state: 'reverted' }]);
  assert.ok(rec.calls.includes(`POST /api/ask/threads/${TID}/cards/card_00000005`));
  assert.deepEqual(out, { ok: true, echo: { state: 'reverted' } });
  rec.cardResponse = { ok: false, status: 409, json: async () => ({ error: 'Changed since — not reverted', code: 'CHANGED_SINCE' }) };
  await assert.rejects(c.postCard(block, { state: 'reverted' }),
    (e) => e.status === 409 && e.body.code === 'CHANGED_SINCE' && /Changed since/.test(e.message));
  rec.cardThrows = true;
  await assert.rejects(c.postCard(block, { state: 'reverted' }),
    (e) => e.status === 0 && e.body === null && e.message === 'network error', 'offline: the same error shape, the built-in cards\' word');
});

test('s5: ctx.postChanges POSTs the thread\'s changes route with the ref and the text; a refusal throws with status and body', async () => {
  let c = null;
  registerChatCard('receipt', (block, cc) => { c = cc; return { el: cc.doc.createElement('div') }; });
  const rec = {};
  const ctx = await openThread(rec);
  push(ctx, [START, { type: 'ask-card', block: card('card_00000006', 'applied', { type: 'receipt' }) }], 1);
  await c.postChanges({ pipelineId: 'aaaa1111' }, 'make it blue');
  assert.deepEqual(rec.changesBodies, [{ pipelineId: 'aaaa1111', text: 'make it blue' }]);
  rec.changesResponse = { ok: false, status: 409, json: async () => ({ error: 'the run is still going' }) };
  await assert.rejects(c.postChanges({ featureId: 'feat_1' }, 'x'), (e) => e.status === 409 && e.body.error === 'the run is still going');
});

test('a registered card follows a same-state change of its block: rebuilt (the old one disposed), or handed to handle.blockChanged when the handle has one', async () => {
  const built = [];
  const disposed = [];
  registerChatCard('receipt', (block, c) => {
    const el = c.doc.createElement('div');
    el.className = 'x-receipt';
    el.textContent = String(block.card.result.length);
    built.push(el.textContent);
    return { el, dispose: () => disposed.push(el.textContent) };
  });
  const seen = [];
  registerChatCard('pr', (block, c) => {
    const el = c.doc.createElement('div');
    el.className = 'x-pr';
    return { el, handle: { blockChanged: (b) => { seen.push(b.card.members.length); el.textContent = String(b.card.members.length); } } };
  });
  const ctx = await openThread();
  push(ctx, [START,
    { type: 'ask-card', block: card('card_00000001', 'applied', { type: 'receipt', result: ['a'] }) },
    { type: 'ask-card', block: card('card_00000002', 'applied', { type: 'pr', members: ['m1'] }) }], 1);
  const pr = ctx.doc.querySelector('.x-pr');
  push(ctx, [{ type: 'ask-card', block: card('card_00000001', 'applied', { type: 'receipt', result: ['a', 'b'] }) }], 4);
  assert.equal(ctx.doc.querySelector('.x-receipt').textContent, '2', 'the new payload reached the card');
  assert.deepEqual(built, ['1', '2']);
  assert.deepEqual(disposed, ['1']);
  push(ctx, [{ type: 'ask-card', block: card('card_00000002', 'applied', { type: 'pr', members: ['m1', 'm2'] }) }], 5);
  assert.equal(ctx.doc.querySelector('.x-pr'), pr, 'blockChanged absorbed it: the same element');
  assert.deepEqual(seen, [2]);
  assert.equal(pr.textContent, '2');
  push(ctx, [{ type: 'ask-block', block: { kind: 'notice', id: 'n_1', text: 'a note' } }], 6);
  assert.deepEqual(built, ['1', '2'], 'an unrelated change rebuilds nothing');
  assert.deepEqual(seen, [2]);
});

test('a registered type with no built-in card whose builder throws shows a plain stub, never the run-proposal form', async () => {
  registerChatCard('run-stop', () => { throw new Error('boom'); });
  const ctx = await openThread();
  push(ctx, [START, { type: 'ask-card', block: card('card_00000003', 'proposed', { type: 'run-stop', summary: 'Stop "Fix the login bug"' }) }], 1);
  assert.equal(ctx.doc.querySelector('[data-ask-card-start]'), null, 'no Start button');
  assert.equal(ctx.doc.querySelector('.ask-card-stub').textContent, 'Stop "Fix the login bug"');
});

test('a builder that throws falls back to the built-in card, and is not retried while the state holds', async () => {
  let n = 0;
  registerChatCard('away', () => { n += 1; throw new Error('boom'); });
  const ctx = await openThread();
  push(ctx, [START, { type: 'ask-card', block: card('card_00000002', 'proposed', AWAY_CARD) }], 1);
  const el = ctx.doc.querySelector('.ask-card.ask-awcard');
  assert.ok(el, 'the built-in Away card');
  push(ctx, [{ type: 'ask-block', block: { kind: 'notice', id: 'n_1', text: 'a note' } }], 3);
  assert.equal(n, 1);
  assert.equal(ctx.doc.querySelector('.ask-card.ask-awcard'), el);
});

test('composer add-ons: mounted once into the lead row with the CONTRACT ctx, update(thread) on renders, beforeSend true takes the send', async () => {
  const log = [];
  let actx = null;
  let lead = null;
  let take = true;
  let mounts = 0;
  registerComposerAddon({
    id: 'probe',
    mount(leadEl, c) {
      mounts += 1;
      lead = leadEl;
      actx = c;
      const chip = c.doc.createElement('button');
      chip.className = 'x-chip';
      leadEl.appendChild(chip);
      return {
        update: (thread) => log.push(['update', thread ? thread.id : null]),
        beforeSend: async (text) => { log.push(['send', text]); return take; },
        destroy: () => log.push(['destroy']),
      };
    },
  });
  const rec = {};
  const ctx = await openThread(rec);
  assert.equal(mounts, 1);
  assert.ok(lead && lead.matches('.ask-composer-box > [data-chat-composer-lead].chat-composer-lead'));
  assert.ok(lead.querySelector('.x-chip'));
  for (const k of ['doc', 'fetch', 'threadId', 'thread', 'runStore', 'setPlaceholder', 'focus', 'announce']) assert.ok(k in actx, `ctx.${k}`);
  assert.equal(actx.threadId(), TID);
  assert.equal(actx.thread().id, TID);
  assert.deepEqual(actx.thread().runLinks, []);
  assert.equal(actx.thread().live, false);
  assert.ok(log.some(([k, id]) => k === 'update' && id === TID), 'update(thread) ran on a render');
  const input = ctx.doc.querySelector('.ask-input');
  actx.setPlaceholder('Tell the run what to change');
  assert.equal(input.placeholder, 'Tell the run what to change');
  actx.setPlaceholder(null);
  assert.equal(input.placeholder, 'Ask about any run, agent, or project…');
  input.value = 'go left';
  ctx.doc.querySelector('.ask-send').click();
  await ctx.tick(); await ctx.tick();
  assert.deepEqual(log.filter(([k]) => k === 'send'), [['send', 'go left']]);
  assert.equal(input.value, '', 'a taken send clears the input');
  assert.ok(!rec.calls.some((x) => x.endsWith('/messages')), 'and no Ask turn starts');
  take = 'keep';                                                          // handled, but the input stays (a refusal)
  input.value = 'go right';
  ctx.doc.querySelector('.ask-send').click();
  await ctx.tick(); await ctx.tick();
  assert.equal(input.value, 'go right', "'keep': the text stays for another try");
  assert.ok(!rec.calls.some((x) => x.endsWith('/messages')), "'keep' starts no Ask turn either");
  take = 'yes';                                                           // anything but true / 'keep' is not handled
  input.value = 'hello';
  ctx.doc.querySelector('.ask-send').click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  assert.ok(rec.calls.includes(`POST /api/ask/threads/${TID}/messages`), 'false: the Ask send goes ahead');
  ctx.panel.destroy();
  assert.deepEqual(log.at(-1), ['destroy']);
});

test('transformSend (lead amendment): when no add-on takes the send, the add-ons reword it in registration order; a throw, a non-string or an empty result keeps the text; the reworded text is sent and shown', async () => {
  registerComposerAddon({ id: 'intent', mount: () => ({ transformSend: (t) => `Start a run: ${t}` }) });
  registerComposerAddon({ id: 'broken', mount: () => ({ transformSend: () => { throw new Error('boom'); } }) });
  registerComposerAddon({ id: 'number', mount: () => ({ transformSend: () => 42 }) });
  registerComposerAddon({ id: 'empty', mount: () => ({ transformSend: () => '   ' }) });
  registerComposerAddon({ id: 'suffix', mount: () => ({ beforeSend: () => false, transformSend: (t) => `${t} (worca-cc)` }) });
  const rec = {};
  const ctx = await openThread(rec);
  const input = ctx.doc.querySelector('.ask-input');
  input.value = 'fix the flaky upload test';
  ctx.doc.querySelector('.ask-send').click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  ctx.flush();
  assert.equal(rec.messageBodies.at(-1).text, 'Start a run: fix the flaky upload test (worca-cc)');
  assert.equal(ctx.doc.querySelector('.ask-user-bubble').textContent, 'Start a run: fix the flaky upload test (worca-cc)', 'the bubble shows what was sent');
  assert.equal(input.value, '');
});

test('transformSend runs only for a send that goes ahead: never while a reply streams', async () => {
  let n = 0;
  registerComposerAddon({ id: 'intent', mount: () => ({ transformSend: (t) => { n += 1; return `Start a run: ${t}`; } }) });
  const rec = {};
  const ctx = await openThread(rec);
  push(ctx, [START, { type: 'ask-delta', text: 'thinking' }], 1);
  const input = ctx.doc.querySelector('.ask-input');
  input.value = 'fix the flaky upload test';
  ctx.doc.querySelector('.ask-send').click();
  await ctx.tick(); await ctx.tick();
  assert.equal(n, 0, 'queued under a streaming reply: nothing reworded yet (the reword runs when the queue sends it)');
  assert.ok(!(rec.calls || []).some((x) => x.endsWith('/messages')), 'and nothing sent');
  assert.equal(input.value, '', 'the draft moved into the queue');
  assert.deepEqual([...ctx.doc.querySelectorAll('[data-ask-queue-item] .ask-queue-text')].map((b) => b.textContent), ['fix the flaky upload test']);
});

test('New chat hands the add-ons the empty chat at once (update(null)), before any render', async () => {
  const seen = [];
  registerComposerAddon({ id: 'probe', mount: () => ({ update: (thread) => seen.push(thread ? thread.id : null) }) });
  const ctx = await openThread();
  assert.equal(seen.at(-1), TID);
  ctx.doc.querySelector('.chat-head [data-ask-new-btn]').click();
  assert.equal(seen.at(-1), null, 'the add-ons see the new (empty) chat');
});

// The composer's role picker (ui/public/chat/role-picker.mjs) in the real panel, registered after the intent chip as
// app.js does, on a new chat's home (where a Shaper pin lives). It uses the app's own profile loader and saver, so
// every /api/answerer request, from the panel's fetch or the page's, is recorded.
const SHAPER_TEXT = 'Uploads fail on large files';

const GUIDE_READ = Object.freeze({ model: { id: 'claude-haiku-5-5', label: 'Haiku 5.5' }, on: true, offerSeen: false, rowsOpen: false });
// The Refiner switch (ui/public/chat/guide-line.mjs) is registered after the picker; every request is recorded, the
// panel's and the page's. A timer the test drives (wait) stands in for the add-on's own.
function manualTimers() {
  let now = 0;
  let ids = 0;
  const queued = new Map();
  return {
    setTimeout(fn, ms = 0) { ids += 1; queued.set(ids, { fn, at: now + ms }); return ids; },
    clearTimeout(id) { queued.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...queued].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && queued.delete(id)) t.fn();
      }
    },
  };
}
/** `probe(addonCtx)` runs when an add-on registered ahead of Refiner mounts; `innerWidth` fixes the window's width. */
async function composer(t, { lead = null, flag = true, picker = true, guide = picker, pin = 'shape', guideOn = true, model = GUIDE_READ.model, probe = null, innerWidth = null } = {}) {
  _resetChatExtensions();
  _resetAnswerer();
  const rec = {};
  const requests = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    requests.push(`${init?.method || 'GET'} ${url}`);
    return { ok: true, status: 200, json: async () => ({ lead }) };
  };
  t.after(() => { globalThis.fetch = realFetch; _resetAnswerer(); });
  const intent = installIntentAddon();
  const timers = manualTimers();
  if (picker) {
    const { installRolePicker } = await import('../ui/public/chat/role-picker.mjs');
    installRolePicker({ intent, flagOn: () => flag, onFlagChange: () => () => {} });
  }
  if (probe) registerComposerAddon({ id: 'probe', mount: (_lead, c) => { probe(c); return {}; } });
  if (guide) {
    const { installGuideLine, loadGuide, saveGuidePrefs } = await import('../ui/public/chat/guide-line.mjs');
    const record = async (url, init) => {
      requests.push(`${init?.method || 'GET'} ${url}`);
      return { ok: true, status: 200, json: async () => ({ ...GUIDE_READ, model, on: guideOn }) };
    };
    installGuideLine({
      intent, flagOn: () => flag, onFlagChange: () => () => {}, load: () => loadGuide(record), save: (patch) => saveGuidePrefs(patch, record),
      timers,
    });
  }
  const panelApi = api(rec);
  const ctx = makePanel({
    ...(innerWidth ? { innerWidth } : {}),
    fetchHandler: (url, opts) => {
      requests.push(`${(opts.method || 'GET').toUpperCase()} ${url}`);
      if (url === '/api/ask/threads' && opts.method === 'POST') return { ok: true, status: 201, json: async () => ({ thread: THREAD }) };
      return panelApi(url, opts);
    },
  });
  const settle = async () => { for (let i = 0; i < 4; i += 1) await ctx.tick(); ctx.flush(); };
  ctx.panel.open();
  await settle();
  if (pin) intent.set(pin, { focus: false });
  await settle();
  const lead0 = ctx.doc.querySelector('[data-chat-composer-lead]');
  const send = async (text) => {
    const input = ctx.doc.querySelector('.ask-input');
    input.value = text;
    input.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
    assert.equal(ctx.doc.querySelector('.ask-send').disabled, false, 'Send is enabled with text');
    const leadHtml = lead0.innerHTML;
    ctx.doc.querySelector('.ask-send').click();
    await settle();
    return leadHtml;
  };
  /** The person types in the field. */
  const type = (text) => {
    const input = ctx.doc.querySelector('.ask-input');
    input.value = text;
    input.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
  };
  /** Let `ms` pass on the injected timer, then let the panel settle. */
  const wait = async (ms = 2000) => { timers.advance(ms); await settle(); };
  return { ...ctx, rec, requests, intent, lead: lead0, send, settle, type, wait };
}

for (const [row, saved, want] of [
  ['a role picked', 'compliance', `${INTENT_LEADS.shape}\n\nAsking as: compliance.\n\n${SHAPER_TEXT}`],
  ['no role', null, `${INTENT_LEADS.shape}\n\n${SHAPER_TEXT}`],
]) {
  test(`R-qa-13: a Shaper send with ${row} goes out exactly once, writes no profile and shows only the person's words`, async (t) => {
    const c = await composer(t, { lead: saved });
    const picker = c.lead.querySelector('.ask-asker-pick');
    assert.ok(picker, 'the picker is in the lead row');
    assert.equal(picker.previousElementSibling, c.lead.querySelector('.chat-intent'));
    assert.equal(picker.querySelector('.ask-asker-l').textContent, saved ? 'As Compliance' : 'Your role');
    await c.send(SHAPER_TEXT);
    assert.equal(c.rec.messageBodies?.length, 1, 'exactly one message');
    assert.equal(c.rec.messageBodies[0].text, want);
    assert.deepEqual(c.requests.filter((r) => r.includes('/api/answerer')), ['GET /api/answerer'], 'the send writes no profile');
    assert.equal(c.doc.querySelector('.ask-user-bubble').textContent, SHAPER_TEXT);
    assert.ok(c.doc.querySelector('.ask-user-intent'), 'the Shaper chip on the bubble');
    assert.doesNotMatch(c.panel.root.textContent, /Asking as:/);
  });
}

test('R-arch-1 example: an ordinary chat with the flag on and no Shaper pin shows no picker, no switch, no line and asks for nothing', async (t) => {
  const c = await composer(t, { lead: 'qa', pin: null });
  assert.equal(c.lead.childElementCount, 0);
  await c.send('why did the last run fail?');
  assert.equal(c.doc.querySelector('.ask-asker-pick'), null);
  assert.equal(c.doc.querySelector('.ask-guide, .ask-guide-sw, .chat-composer-lead [role="switch"]'), null);
  assert.deepEqual(c.requests.filter((r) => /answerer|guide/i.test(r)), []);
  assert.equal(c.rec.messageBodies.at(-1).text, 'why did the last run fail?');
});

test('R-arch-1: with the flag off, even with the Shaper pin, the lead row, the requests and the sent text are as without the picker', async (t) => {
  const walk = async (picker) => {
    const c = await composer(t, { lead: 'qa', flag: false, picker });
    const leadHtml = await c.send(SHAPER_TEXT);
    return { leadHtml, requests: c.requests, text: c.rec.messageBodies.at(-1).text, pickers: c.doc.querySelectorAll('.ask-asker-pick').length,
      guide: c.doc.querySelectorAll('.ask-guide, .ask-guide-sw').length };
  };
  const without = await walk(false);
  const withPicker = await walk(true);
  assert.deepEqual(withPicker, without);
  assert.equal(withPicker.pickers, 0);
  assert.equal(withPicker.text, `${INTENT_LEADS.shape}\n\n${SHAPER_TEXT}`);
});

/** The side column takes the one chat page, as app.js moves it. */
async function dock(c) {
  const host = c.doc.createElement('div');
  c.doc.body.appendChild(host);
  host.appendChild(c.panel.root);
  c.panel.setHost('dock');
  await c.settle();
}
const guideReads = (c) => c.requests.filter((r) => r === 'GET /api/shape/guide').length;
const refinerRoutes = (c) => c.requests.filter((r) => /\/api\/shape\/guide\/(check|write)/.test(r));
const barSwitch = (c) => c.doc.querySelector('.ask-composer-row[data-bar="compact"] > .ask-guide-sw');
/** Three lines as a person types them. */
const THREE_LINES = 'Uploads of large files fail.\nThe progress bar stops at 90%.\nPeople retry and lose the file.';

test('R-po-2 / R-qa-5: flag on, Shaper pin, main composer: three lines typed and 3 s waited make no request at all, the box and the field height are as without the add-on, and the thread shows exactly the three lines', async (t) => {
  /** The composer box's markup without the switch, whatever the panel's random ids. */
  const boxOf = (c) => {
    const box = c.doc.querySelector('.ask-composer-box').cloneNode(true);
    for (const sw of box.querySelectorAll('.ask-guide-sw')) sw.remove();
    return box.innerHTML.replace(/ask-suggest-[a-z0-9]+/g, 'ask-suggest');
  };
  const height = (c) => c.doc.querySelector('.ask-input').style.height;
  const plain = await composer(t, { guide: false });
  plain.type(THREE_LINES);
  await plain.settle();
  const c = await composer(t, {});
  const before = [...c.requests];
  t.mock.timers.enable({ apis: ['setTimeout'] });   // a timer of the add-on's own, not only the injected one
  c.type(THREE_LINES);
  t.mock.timers.tick(3000);
  t.mock.timers.reset();
  await c.wait(3000);
  assert.deepEqual(c.requests, before, 'typing made no request');
  assert.deepEqual(refinerRoutes(c), []);
  assert.equal(boxOf(c), boxOf(plain), 'the box is as without the add-on');
  assert.equal(height(c), height(plain), 'the field keeps its height');
  assert.equal(c.doc.querySelector('.ask-send').disabled, false);
  c.doc.querySelector('.ask-send').click();
  await c.settle();
  assert.equal(c.rec.messageBodies?.length, 1, 'exactly one message');
  assert.equal(c.rec.messageBodies[0].text, `${INTENT_LEADS.shape}\n\n${THREE_LINES}`);
  assert.equal(c.doc.querySelector('.ask-user-bubble').textContent, THREE_LINES);
  await c.wait(3000);
  assert.deepEqual(refinerRoutes(c), []);
});

test('R-ux-1 / 360px: main and docked, the bar reads switch then model picker, and the lead row holds no switch', async (t) => {
  const c = await composer(t, { lead: 'product', innerWidth: 360 });
  const check = (where) => {
    assert.equal(c.intent.current(), 'shape', where);
    assert.equal(c.doc.querySelectorAll('.ask-guide-sw').length, 1, `${where}: one switch`);
    const model = c.doc.querySelector('.ask-composer-row[data-bar="compact"] > [data-ask-model-btn]');
    assert.ok(model.previousElementSibling === barSwitch(c), `${where}: the switch right before the model picker`);
    assert.equal(c.lead.querySelector('.ask-guide-sw, [role="switch"]'), null, `${where}: no switch in the lead row`);
    assert.equal(guideReads(c), 1, `${where}: one read`);
  };
  check('main');
  const kids = [...c.lead.children];
  assert.equal(kids.length, 2, 'main: the lead row holds the pin and the picker');
  assert.ok(kids[0].matches('.chat-intent') && kids[1].matches('.ask-asker-pick'), 'main: in that order');
  await dock(c);
  check('docked');
  await c.send(SHAPER_TEXT);
  assert.equal(c.rec.messageBodies.length, 1, 'the switch never holds a send');
  assert.equal(c.rec.messageBodies[0].text, `${INTENT_LEADS.shape}\n\nAsking as: product.\n\n${SHAPER_TEXT}`);
  assert.deepEqual(c.requests.filter((r) => /guide/i.test(r)), ['GET /api/shape/guide'], 'the one read, and nothing more');
});

test('R-ux-1: inserting the switch refits the bar once, through the one new add-on ctx member', async (t) => {
  let actx = null;
  let keys = null;
  let refits = 0;
  const c = await composer(t, {
    pin: null,
    probe: (ctx) => {
      actx = ctx;
      keys = Object.keys(ctx).sort();
      const fit = ctx.refit;
      if (typeof fit === 'function') ctx.refit = () => { refits += 1; fit(); };
    },
  });
  assert.deepEqual(keys, ['announce', 'attachedFileData', 'attachedFiles', 'clearAttachedFiles', 'doc', 'fetch', 'focus', 'refit', 'runStore', 'scope', 'setPlaceholder', 'thread', 'threadId']);
  const set = async () => { c.intent.set('shape', { focus: false }); await c.settle(); };
  refits = 0;   // count from here: only inserts and removals matter
  await set();
  assert.ok(barSwitch(c), 'inserted');
  assert.equal(refits, 1, 'once per insertion');
  c.type(SHAPER_TEXT);
  await c.settle();
  assert.equal(refits, 1, 'a render that moves nothing does not refit');
  c.intent.clear();
  await c.settle();
  assert.equal(c.doc.querySelector('.ask-guide-sw'), null);
  assert.equal(refits, 2, 'and after the removal');
  await set();
  assert.equal(refits, 3);
  // The member is the bar's own fit: it measures again, so a stale tier goes.
  const row = c.doc.querySelector('.ask-composer-row[data-bar="compact"]');
  row.dataset.fit = '3';
  actx.refit();
  assert.equal(row.dataset.fit, undefined);
});

test('R-qa-2 example: 40 characters and 3 seconds ask for no check with the flag off, with no Shaper pin (main and docked), with Guide off after a reload, or with the Shaper pin and Refiner on', async (t) => {
  const forty = 'Uploads of large files fail with no word';
  assert.equal(forty.length, 40);
  for (const [row, opts, docked, wanted] of [
    ['control: with the Shaper pin and Refiner on: no check either', {}, false, ['GET /api/shape/guide']],
    ['flag off, main', { flag: false }, false, []],
    ['flag off, docked', { flag: false }, true, []],
    ['no pin, main', { pin: null }, false, []],
    ['no pin, docked', { pin: null }, true, []],
    ['Guide off after a reload', { guideOn: false }, false, ['GET /api/shape/guide']],
    ['Guide off after a reload, docked', { guideOn: false }, true, ['GET /api/shape/guide']],
  ]) {
    const c = await composer(t, opts);
    if (docked) await dock(c);
    c.type(forty);
    await c.settle();
    await c.wait(3000);
    assert.deepEqual(c.requests.filter((r) => /guide/i.test(r)), wanted, row);
    assert.equal(c.doc.querySelector('.ask-guide'), null, row);
  }
});

test('R-arch-1: with the flag off the docked composer with the Shaper pin has no switch, no line and no Guide request', async (t) => {
  const c = await composer(t, { flag: false });
  await dock(c);
  await c.send(SHAPER_TEXT);
  assert.equal(c.doc.querySelector('.ask-guide, .ask-guide-sw'), null);
  assert.deepEqual(c.requests.filter((r) => /guide/i.test(r)), []);
});

// Ask screens slice 9 (R-ux-6): the composer names no number of runs. That number is on the Start card.
/** "small runs", and a number of runs in digits or words. */
const RUN_NUMBERS = [/small runs/i, /\b\d+\s+runs?\b/i, /about \w+ runs?\b/i, /\b(two|three|four|five|six|seven|eight|nine|ten)\s+runs\b/i];
/** No "small runs" and no number of runs in the composer's text (whole, and node by node), in any title, aria label,
 *  placeholder, styled tip or description in the panel, or in what the panel last announced. */
function noRunNumber(c, state) {
  const composerEl = c.doc.querySelector('.ask-composer');
  const walker = c.doc.createTreeWalker(composerEl, c.window.NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode.nodeValue);
  const attrs = ['title', 'aria-label', 'aria-description', 'placeholder', 'data-tip']
    .flatMap((a) => [...c.panel.root.querySelectorAll(`[${a}]`)].map((el) => el.getAttribute(a)));
  const described = [...c.panel.root.querySelectorAll('[aria-describedby]')]
    .flatMap((el) => el.getAttribute('aria-describedby').split(/\s+/).map((id) => c.doc.getElementById(id)?.textContent ?? ''));
  const said = c.doc.querySelector('.sr-only[aria-live="polite"]')?.textContent ?? '';
  const found = [composerEl.textContent, nodes.join(' '), ...attrs, ...described, said]
    .filter((t) => RUN_NUMBERS.some((re) => re.test(t)));
  assert.deepEqual(found, [], state);
}

test('R-ux-6 docked: the docked composer holds no "small runs" and no number of runs', async (t) => {
  const c = await composer(t, { lead: 'product' });
  await dock(c);
  assert.match(c.doc.querySelector('.ask-guide-sw-tip')?.getAttribute('data-tip') ?? '', /^Refiner fills in /, 'the switch and its tip');
  noRunNumber(c, 'the switch');
  c.type('Export runs as CSV');
  await c.wait();
  noRunNumber(c, 'typed');
  c.doc.querySelector('.ask-guide-sw input').click();
  await c.settle();
  noRunNumber(c, 'switched off');
});

// ── sendFields: the Refiner switch's state travels with the message, as it was at Send ───────────────────────────────
const DONE = { type: 'ask-done', text: 'ok', blocks: [], usage: null, costUsd: 0, durationMs: 5, model: 'm', status: 'done', threadTotals: {} };

/** A stand-in add-on under `id` whose sendFields() answers `box.fields` as it is at the moment of the call. */
function fieldsAddon(box, id = 'guide') {
  registerComposerAddon({ id, mount: () => ({ sendFields: () => box.fields }) });
}
const sendTyped = async (ctx, text) => {
  const input = ctx.doc.querySelector('.ask-input');
  input.value = text;
  input.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
  ctx.doc.querySelector('.ask-send').click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  ctx.flush();
};
/** A reply runs: a send now joins the queue. */
const replyRuns = (ctx) => push(ctx, [START, { type: 'ask-delta', text: 'thinking' }], 1);
/** The reply ends cleanly: the queue drains. */
const replyEnds = async (ctx) => {
  push(ctx, [DONE], 3);
  for (let i = 0; i < 4; i += 1) await ctx.tick();
  ctx.flush();
};

test('R-sec-2: an add-on\'s sendFields storySwitch rides the POST; with {} the body has no storySwitch key', async () => {
  const box = { fields: { storySwitch: true } };
  fieldsAddon(box);
  const rec = {};
  const ctx = await openThread(rec);
  await sendTyped(ctx, 'sent with the switch on');
  assert.equal(rec.messageBodies.at(-1).storySwitch, true);
  box.fields = {};
  await sendTyped(ctx, 'sent with the switch off');
  assert.equal(rec.messageBodies.at(-1).text, 'sent with the switch off');
  assert.equal(Object.hasOwn(rec.messageBodies.at(-1), 'storySwitch'), false, 'no key at all');
});

test('R-sec-2: only storySwitch:true is taken from the add-on: no other value and no other field reaches the POST', async () => {
  const box = { fields: { storySwitch: 'true', blocks: [{ kind: 'story-switch', on: true }] } };
  fieldsAddon(box);
  const rec = {};
  const ctx = await openThread(rec);
  await sendTyped(ctx, 'not the boolean');
  assert.equal(Object.hasOwn(rec.messageBodies.at(-1), 'storySwitch'), false, 'the string "true" counts as off');
  assert.equal(Object.hasOwn(rec.messageBodies.at(-1), 'blocks'), false);
  box.fields = { storySwitch: true, text: 'FORGED', handsFree: true };
  await sendTyped(ctx, 'the person\'s words');
  assert.equal(rec.messageBodies.at(-1).storySwitch, true);
  assert.equal(rec.messageBodies.at(-1).text, 'the person\'s words');
  assert.equal(Object.hasOwn(rec.messageBodies.at(-1), 'handsFree'), false);
});

test('R-sec-2: a draft queued with the switch off and drained after it is turned on POSTs no storySwitch key', async () => {
  const box = { fields: {} };
  fieldsAddon(box);
  const rec = {};
  const ctx = await openThread(rec);
  replyRuns(ctx);
  await sendTyped(ctx, 'queued while off');
  assert.equal(rec.messageBodies, undefined, 'queued, not posted');
  box.fields = { storySwitch: true };
  await replyEnds(ctx);
  assert.deepEqual(rec.messageBodies?.map((b) => b.text), ['queued while off']);
  assert.equal(Object.hasOwn(rec.messageBodies[0], 'storySwitch'), false);
});

test('R-sec-2: a draft queued with the switch on and drained after it is turned off still POSTs storySwitch:true', async () => {
  const box = { fields: { storySwitch: true } };
  fieldsAddon(box);
  const rec = {};
  const ctx = await openThread(rec);
  replyRuns(ctx);
  await sendTyped(ctx, 'queued while on');
  assert.equal(rec.messageBodies, undefined, 'queued, not posted');
  box.fields = {};
  await replyEnds(ctx);
  assert.deepEqual(rec.messageBodies?.map((b) => [b.text, b.storySwitch]), [['queued while on', true]]);
});

test('R-arch-9: a send answered 409 "turn in flight" is re-queued and keeps the state it had at Send', async () => {
  const box = { fields: { storySwitch: true } };
  fieldsAddon(box);
  const posted = [];
  const base = api({});
  const ctx = makePanel({ fetchHandler: (url, opts) => {
    if (url === `/api/ask/threads/${TID}/messages` && (opts.method || 'GET').toUpperCase() === 'POST') {
      posted.push(JSON.parse(opts.body));
      return posted.length === 1
        ? { ok: false, status: 409, json: async () => ({ error: 'turn in flight' }) }
        : { ok: true, status: 202, json: async () => ({ userMessageId: 'askm_u0000009', attachments: [], contexts: [] }) };
    }
    return base(url, opts);
  } });
  ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  ctx.flush();
  await sendTyped(ctx, 'met a running turn');
  assert.equal(ctx.doc.querySelectorAll('[data-ask-queue-item]').length, 1, 're-queued');
  box.fields = {};
  replyRuns(ctx);
  await replyEnds(ctx);
  assert.deepEqual(posted.map((b) => [b.text, b.storySwitch]), [['met a running turn', true], ['met a running turn', true]]);
});

test('R-sec-2: a throwing sendFields counts as off and the message is still sent', async (t) => {
  let asked = 0;
  t.mock.method(console, 'warn', () => {});
  registerComposerAddon({ id: 'guide', mount: () => ({ sendFields: () => { asked += 1; throw new Error('boom'); } }) });
  const rec = {};
  const ctx = await openThread(rec);
  await sendTyped(ctx, 'still goes');
  assert.ok(asked > 0, 'the panel asked the add-on');
  assert.deepEqual(rec.messageBodies?.map((b) => b.text), ['still goes']);
  assert.equal(Object.hasOwn(rec.messageBodies[0], 'storySwitch'), false);
});

test('R-sec-2: only the add-on with id \'guide\' sets storySwitch: another id adds no key to the POST', async () => {
  // The control first: the same hook under 'guide' does set it, so the second half proves the id gate.
  fieldsAddon({ fields: { storySwitch: true } });
  const control = {};
  await sendTyped(await openThread(control), 'from the guide add-on');
  assert.equal(control.messageBodies.at(-1).storySwitch, true);
  _resetChatExtensions();
  fieldsAddon({ fields: { storySwitch: true } }, 'probe');
  const rec = {};
  await sendTyped(await openThread(rec), 'from another add-on');
  assert.equal(rec.messageBodies.at(-1).text, 'from another add-on');
  assert.equal(Object.hasOwn(rec.messageBodies.at(-1), 'storySwitch'), false);
});

for (const [name, guideOn] of [['on', true], ['off', false]]) {
  test(`R-sec-2: the real Refiner switch ${name}: a Shaper send ${guideOn ? 'carries storySwitch:true' : 'carries no storySwitch key'}`, async (t) => {
    const c = await composer(t, { guideOn });
    await c.send(SHAPER_TEXT);
    assert.equal(c.rec.messageBodies?.length, 1);
    if (guideOn) assert.equal(c.rec.messageBodies[0].storySwitch, true);
    else assert.equal(Object.hasOwn(c.rec.messageBodies[0], 'storySwitch'), false);
  });
}

test('addonCtx.attachedFileData returns copies of the chips\' files as { name, dataBase64 }; clearAttachedFiles empties the chips', async (t) => {
  let actx = null;
  const c = await composer(t, { pin: null, picker: false, guide: false, probe: (ctx) => { actx = ctx; } });
  const files = [new c.window.File(['one'], 'a.md', { type: 'text/plain' }), new c.window.File(['two'], 'b.txt', { type: 'text/plain' })];
  const input = c.doc.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new c.window.Event('change'));
  for (let i = 0; i < 6; i += 1) await c.tick();
  assert.equal(actx.attachedFiles(), 2);
  const data = actx.attachedFileData();
  assert.deepEqual(data.map((f) => Object.keys(f).sort()), [['dataBase64', 'name'], ['dataBase64', 'name']]);
  assert.deepEqual(data.map((f) => f.name), ['a.md', 'b.txt']);
  assert.equal(Buffer.from(data[0].dataBase64, 'base64').toString(), 'one');
  data[0].name = 'changed';
  assert.equal(actx.attachedFileData()[0].name, 'a.md', 'a fresh array of copies each time');
  actx.clearAttachedFiles(actx.attachedFileData().slice(0, 1));
  assert.deepEqual(actx.attachedFileData().map((f) => f.name), ['b.txt'], 'only the sent file goes: the other stays');
  actx.clearAttachedFiles();
  assert.equal(actx.attachedFiles(), 0);
  assert.deepEqual([...c.doc.querySelectorAll('.ask-chip-name')], [], 'the chips go');
  assert.deepEqual(actx.attachedFileData(), []);
});
