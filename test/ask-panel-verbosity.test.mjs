// test/ask-panel-verbosity.test.mjs — the composer's reply style (#1230): the `Style · …` picker and /verbosity.
// The command is never posted as a message; a pick PATCHes the chat once it exists, else rides the first send.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makePanel, key } from './helpers/ask-panel-harness.mjs';
import { stampFrames } from './helpers/ask-frames.mjs';
import { composerPopLeft } from '../ui/public/ask-panel.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';

const TID = 'ask_00000001';
const THREAD = { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} };

function handler(state) {
  return (url, opts) => {
    const method = ((opts || {}).method || 'GET').toUpperCase();
    if (url === '/api/ask/threads' && method === 'POST') { state.creates += 1; return { ok: true, status: 201, json: async () => ({ thread: { ...THREAD, title: null } }) }; }
    if (url === `/api/ask/threads/${TID}` && method === 'PATCH') { state.patches.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ thread: { id: TID } }) }; }
    if (url === `/api/ask/threads/${TID}` && method === 'GET' && state.snap) return { ok: true, status: 200, json: async () => state.snap };
    if (url === `/api/ask/threads/${TID}/messages` && method === 'POST') { state.bodies.push(JSON.parse(opts.body)); return { ok: true, status: 202, json: async () => ({ userMessageId: 'askm_u0000001', assistantMessageId: 'askm_00000001' }) }; }
    return { ok: true, status: 200, json: async () => ({}) };
  };
}
const snapOf = (thread = {}) => ({ thread: { ...THREAD, ...thread }, messages: [], attachments: [], runLinks: [], worktrees: [], inFlight: null });
async function setup({ snap = null } = {}) {
  const state = { patches: [], bodies: [], creates: 0, snap };
  const ctx = makePanel({ fetchHandler: handler(state) });
  if (snap) ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  await settle(ctx);
  return { state, ctx };
}
const settle = async (ctx) => { for (let i = 0; i < 6; i++) await ctx.tick(); };
const btn = (ctx) => ctx.doc.querySelector('[data-ask-verbosity-btn]');
const label = (ctx) => btn(ctx).querySelector('.ask-scope-label').textContent;
const input = (ctx) => ctx.doc.querySelector('textarea.ask-input');
const toasts = (ctx) => [...ctx.doc.querySelectorAll('.toast')];
const send = async (ctx, text) => { input(ctx).value = text; ctx.doc.querySelector('[data-ask-send]').click(); await settle(ctx); };
const messagePosts = (ctx) => ctx.fetchCalls.filter((c) => c.url.endsWith('/messages'));

test('/verbosity terse PATCHes the thread, sends no message, clears the input and toasts', async () => {
  const { state, ctx } = await setup({ snap: snapOf() });
  await send(ctx, '/verbosity terse');
  assert.deepEqual(state.patches, [{ verbosity: 'terse' }]);
  assert.equal(messagePosts(ctx).length, 0, 'the command is never posted as a message');
  assert.equal(input(ctx).value, '');
  assert.equal(label(ctx), 'Style · Terse');
  const t = toasts(ctx).at(-1);
  assert.ok(t.classList.contains('ok'));
  assert.match(t.textContent, /Reply style: Terse/);
  assert.match(t.textContent, /Applies from this chat's next reply\./);
  await send(ctx, '/verbosity default');
  assert.deepEqual(state.patches.at(-1), { verbosity: null }, 'default clears the override');
  assert.equal(label(ctx), 'Style · Default');
  assert.match(toasts(ctx).at(-1).textContent, /Reply style: Default/);
  await send(ctx, '/verbosity');
  assert.equal(state.patches.length, 2, 'show changes nothing');
  assert.match(toasts(ctx).at(-1).textContent, /Reply style: Default \(follows settings\)/);
  assert.equal(input(ctx).value, '');
  assert.equal(messagePosts(ctx).length, 0);
  ctx.panel.destroy();
});

test('/verbosity loud keeps the input, posts nothing, shows an error toast', async () => {
  const { state, ctx } = await setup({ snap: snapOf() });
  await send(ctx, '/verbosity loud');
  assert.equal(state.patches.length, 0);
  assert.equal(messagePosts(ctx).length, 0);
  assert.equal(input(ctx).value, '/verbosity loud', 'the input is kept to fix');
  const t = toasts(ctx).at(-1);
  assert.ok(t.classList.contains('err'));
  assert.match(t.textContent, /Unknown style "loud"\. Use \/verbosity detailed \| normal \| concise \| terse \| caveman \| default\./);
  ctx.panel.destroy();
});

test('the picker PATCHes and its label follows', async () => {
  const { state, ctx } = await setup({ snap: snapOf() });
  assert.equal(label(ctx), 'Style · Default');
  btn(ctx).click();
  const items = () => [...ctx.doc.querySelectorAll('.ask-pop-verbosity [role="menuitemradio"]')];
  assert.deepEqual(items().map((i) => i.textContent), ['Default (follows settings)', 'Detailed', 'Normal', 'Concise', 'Terse', 'Caveman']);
  assert.equal(items()[0].getAttribute('aria-checked'), 'true');
  items()[5].click();
  await settle(ctx);
  assert.equal(ctx.doc.querySelector('.ask-pop-verbosity'), null, 'a pick closes the popover');
  assert.deepEqual(state.patches, [{ verbosity: 'caveman' }]);
  assert.equal(label(ctx), 'Style · Caveman');
  btn(ctx).click();
  assert.equal(items()[5].getAttribute('aria-checked'), 'true', 'the current one is marked');
  items()[1].click();
  await settle(ctx);
  assert.deepEqual(state.patches, [{ verbosity: 'caveman' }, { verbosity: 'detailed' }], 'PATCHes land in pick order');
  assert.equal(label(ctx), 'Style · Detailed');
  ctx.panel.destroy();
});

test('a new chat\'s pick rides the first send payload', async () => {
  const { state, ctx } = await setup();
  btn(ctx).click();
  [...ctx.doc.querySelectorAll('.ask-pop-verbosity [role="menuitemradio"]')][4].click();   // Terse
  await settle(ctx);
  assert.equal(state.patches.length, 0, 'no thread yet: nothing to PATCH');
  await send(ctx, 'hello');
  assert.equal(state.creates, 1);
  assert.equal(state.bodies[0].verbosity, 'terse', 'the first message carries the pick');
  await send(ctx, 'again');
  assert.equal('verbosity' in state.bodies[1], false, 'later messages do not');
  assert.equal(state.patches.length, 0);
  ctx.panel.destroy();
});

test('a new chat without a pick sends no verbosity; New chat resets the label', async () => {
  const { state, ctx } = await setup({ snap: snapOf({ verbosity: 'terse' }) });
  assert.equal(label(ctx), 'Style · Terse');
  ctx.doc.querySelector('.chat-head [data-ask-new-btn]').click();
  await settle(ctx);
  assert.equal(label(ctx), 'Style · Default');
  state.snap = null;
  await send(ctx, 'hello');
  assert.equal('verbosity' in state.bodies[0], false);
  ctx.panel.destroy();
});

test('a pick while another chat is loading changes no chat (the one being left keeps its style)', async () => {
  const TID2 = 'ask_00000002';
  let release;
  const held = new Promise((r) => { release = r; });
  const state = { patches: [], bodies: [], creates: 0, snap: snapOf() };
  const base = handler(state);
  const patched = [];
  const ctx = makePanel({ fetchHandler: (url, opts) => {
    const method = ((opts || {}).method || 'GET').toUpperCase();
    if (method === 'PATCH') patched.push(url);
    if (url === `/api/ask/threads/${TID2}` && method === 'GET') return held.then(() => ({ ok: true, status: 200, json: async () => snapOf({ id: TID2, verbosity: 'detailed' }) }));
    return base(url, opts);
  } });
  ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  await settle(ctx);
  assert.equal(label(ctx), 'Style · Default');
  ctx.panel.open({ threadId: TID2 });               // the GET for chat 2 is held: chat 1 is still the loaded one
  await settle(ctx);
  btn(ctx).click();
  [...ctx.doc.querySelectorAll('.ask-pop-verbosity [role="menuitemradio"]')][4].click();   // Terse
  await settle(ctx);
  assert.deepEqual(patched, [], 'no PATCH reaches the chat being left');
  assert.match(toasts(ctx).at(-1).textContent, /Reply style not changed.*still loading/, 'the pick does not vanish silently');
  release();
  await settle(ctx);
  assert.equal(label(ctx), 'Style · Detailed', 'the loaded chat shows its own stored style');
  assert.deepEqual(patched, []);
  ctx.panel.destroy();
});

test('/verbosity while a reply streams applies at once and is not queued as a message', async () => {
  const { state, ctx } = await setup({ snap: { ...snapOf(), inFlight: { assistantMessageId: 'askm_00000009', startedAt: 't' } } });
  await send(ctx, '/verbosity concise');
  assert.deepEqual(state.patches, [{ verbosity: 'concise' }]);
  assert.equal(messagePosts(ctx).length, 0, 'never posted, never queued');
  assert.equal(input(ctx).value, '');
  assert.equal(label(ctx), 'Style · Concise');
  ctx.panel.destroy();
});

// ── design chats keep their own style ────────────────────────────────────────────────────────────────────────────
/** A designChat as app.js lends it: mounts nothing. */
const fakeDesign = () => ({ enabled: () => true, unmount() {}, mount() {} });
/** A voice controller stand-in: `hooks` is what the panel handed it. */
function fakeVoice() {
  const f = { hooks: null, handled: [], failed: [] };
  f.create = (hooks) => {
    f.hooks = hooks;
    return { start: async () => {}, stop: async () => {}, destroy: async () => {}, preload: async () => {}, onFrame() {}, noteSent() {},
      noteHandled: (id) => f.handled.push(id), fail: (m) => f.failed.push(m), active: () => true, mode: () => 'talk', speaks: () => false };
  };
  return f;
}
const held = () => { let release; const p = new Promise((r) => { release = r; }); return { p, release }; };
const ok = (json = {}, status = 200) => ({ ok: true, status, json: async () => json });
/** `setup` with a voice, a design slot and per-test answers: `over(url, method, opts)` wins when it returns something. */
async function rig({ snap = snapOf(), over = () => undefined, designed = false } = {}) {
  const state = { patches: [], bodies: [], creates: 0, snap };
  const base = handler(state);
  const voice = fakeVoice();
  const ctx = makePanel({
    deps: { createVoice: voice.create, ...(designed ? { designChat: fakeDesign() } : {}) },
    fetchHandler: (url, opts) => over(url, ((opts || {}).method || 'GET').toUpperCase(), opts, state) ?? base(url, opts),
  });
  if (snap) ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  await settle(ctx);
  ctx.doc.querySelector('[data-ask-mic]').click();   // builds the controller, so voice.hooks is the panel's
  await settle(ctx);
  const dictate = async (text, meta = {}) => { voice.hooks.onTranscript(text, { autoSend: true }, meta); await settle(ctx); };
  return { state, ctx, voice, dictate };
}
const queued = (ctx) => ctx.doc.querySelectorAll('[data-ask-queue-item]').length;

test('a design chat has no Style button; a typed or dictated /verbosity says it does not apply and goes nowhere', async () => {
  const { state, ctx, dictate } = await rig({ snap: snapOf({ designId: 'd_00000000000a' }), designed: true });
  assert.equal(btn(ctx).hidden, true);
  for (const text of ['/verbosity terse', '/verbosity', '/verbosity loud']) {
    await send(ctx, text);
    assert.match(toasts(ctx).at(-1).textContent, /Reply style does not apply here.*Design chats keep their own style\./, text);
    assert.equal(input(ctx).value, '', text);
  }
  await dictate('/verbosity caveman');
  assert.match(toasts(ctx).at(-1).textContent, /does not apply here/);
  assert.deepEqual([state.patches, messagePosts(ctx).length, queued(ctx)], [[], 0, 0]);
  ctx.doc.querySelector('.chat-head [data-ask-new-btn]').click();
  await settle(ctx);
  assert.equal(btn(ctx).hidden, false, 'a plain chat has it again');
  ctx.panel.destroy();
});

// ── a save that fails ────────────────────────────────────────────────────────────────────────────────────────────
test('a refused or failed PATCH puts the pill back on what the server holds and shows the real error', async () => {
  const replies = [
    () => ok({ thread: { id: TID } }),
    () => ({ ok: false, status: 403, json: async () => ({ error: 'this chat is read-only' }) }),
    () => Promise.reject(new TypeError('Failed to fetch')),
    () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('not JSON'); } }),
  ];
  const { ctx } = await rig({ snap: snapOf({ verbosity: 'concise' }), over: (url, method) => (method === 'PATCH' ? replies.shift()() : undefined) });
  await send(ctx, '/verbosity terse');
  assert.equal(label(ctx), 'Style · Terse');
  for (const [pick, why] of [['caveman', /this chat is read-only/], ['detailed', /Failed to fetch/], ['normal', /request failed \(502\)/]]) {
    await send(ctx, `/verbosity ${pick}`);
    assert.equal(label(ctx), 'Style · Terse', `${pick}: back on the last saved value`);
    const t = toasts(ctx).at(-1);
    assert.ok(t.classList.contains('err'));
    assert.match(t.textContent, /Reply style not saved/);
    assert.match(t.textContent, why);
  }
  ctx.panel.destroy();
});

test('a failed PATCH never rolls back over a newer pick, nor in another chat', async () => {
  const TID2 = 'ask_00000002';
  const gates = [];
  const { ctx } = await rig({ over: (url, method) => {
    if (method === 'PATCH') { const g = held(); gates.push(g); return g.p; }
    if (url === `/api/ask/threads/${TID2}` && method === 'GET') return ok(snapOf({ id: TID2, verbosity: 'detailed' }));
    return undefined;
  } });
  const refused = { ok: false, status: 500, json: async () => ({ error: 'database is locked' }) };
  await send(ctx, '/verbosity terse');
  await send(ctx, '/verbosity caveman');
  gates[0].release(refused);
  await settle(ctx);
  assert.equal(label(ctx), 'Style · Caveman', 'the newer pick stays');
  gates[1].release(ok());
  await settle(ctx);
  assert.equal(label(ctx), 'Style · Caveman');
  assert.equal(toasts(ctx).some((t) => /database is locked/.test(t.textContent)), false, 'the newer pick decides');
  await send(ctx, '/verbosity concise');
  ctx.panel.open({ threadId: TID2 });
  await settle(ctx);
  gates[2].release(refused);
  await settle(ctx);
  assert.equal(label(ctx), 'Style · Detailed', 'the chat now shown keeps its own');
  assert.match(toasts(ctx).at(-1).textContent, /Reply style not saved.*database is locked/);
  ctx.panel.destroy();
});

test('a pick refused while the first send carries an earlier one: the chat keeps what the message carried', async () => {
  const post = held();
  const patched = [];
  const { ctx } = await rig({ snap: null, over: (url, method, opts) => {
    if (method === 'PATCH') { patched.push(JSON.parse(opts.body)); return { ok: false, status: 500, json: async () => ({ error: 'nope' }) }; }
    if (url === `/api/ask/threads/${TID}/messages`) return post.p;
    return undefined;
  } });
  await send(ctx, '/verbosity terse');
  await send(ctx, 'hello');
  btn(ctx).click();
  [...ctx.doc.querySelectorAll('.ask-pop-verbosity [role="menuitemradio"]')][5].click();   // Caveman, the POST still out
  await settle(ctx);
  post.release(ok({ userMessageId: 'askm_u0000001', assistantMessageId: 'askm_00000001' }, 202));
  await settle(ctx);
  assert.equal(label(ctx), 'Style · Terse');
  assert.deepEqual(patched, [{ verbosity: 'caveman' }], 'nothing is re-sent over the stored pick');
  ctx.panel.destroy();
});

// ── dictated and queued commands ─────────────────────────────────────────────────────────────────────────────────
test('a dictated /verbosity runs alone: what is typed stays, nothing is sent and the voice is not failed', async () => {
  const { state, ctx, voice, dictate } = await rig();
  input(ctx).value = 'half a thought';
  await dictate('/verbosity terse');
  assert.deepEqual(state.patches, [{ verbosity: 'terse' }]);
  assert.deepEqual([input(ctx).value, messagePosts(ctx).length, voice.failed], ['half a thought', 0, []]);
  assert.equal(voice.hooks.isCommand('/verbosity concise'), true, 'the controller never merges it');
  assert.equal(voice.hooks.isCommand('show me the runs'), false);
  ctx.panel.destroy();
});

test('a dictated /verbosity while another send is out is not queued', async () => {
  const post = held();
  const { state, ctx, voice, dictate } = await rig({ over: (url) => (url === `/api/ask/threads/${TID}/messages` ? post.p : undefined) });
  await send(ctx, 'first');
  await dictate('/verbosity terse');
  assert.deepEqual(state.patches, [{ verbosity: 'terse' }]);
  assert.deepEqual([queued(ctx), messagePosts(ctx).length, voice.failed], [0, 1, []]);
  post.release(ok({ userMessageId: 'askm_u0000001', assistantMessageId: 'askm_00000001' }, 202));
  await settle(ctx);
  ctx.panel.destroy();
});

for (const busy of [false, true]) {
  test(`a typed "/verbosity" completed by voice is handled and releases the voice send (${busy ? 'another send out' : 'idle'})`, async () => {
    const post = held();
    const { state, ctx, voice, dictate } = await rig({ over: (url) => (busy && url === `/api/ask/threads/${TID}/messages` ? post.p : undefined) });
    if (busy) await send(ctx, 'first');
    input(ctx).value = '/verbosity';
    await dictate('terse', { sendId: 'v7' });
    assert.deepEqual(state.patches, [{ verbosity: 'terse' }]);
    assert.deepEqual([queued(ctx), messagePosts(ctx).length, input(ctx).value, voice.handled, voice.failed], [0, busy ? 1 : 0, '', ['v7'], []]);
    post.release(ok({ userMessageId: 'askm_u0000001', assistantMessageId: 'askm_00000001' }, 202));
    await settle(ctx);
    ctx.panel.destroy();
  });
}

const frames = (list) => stampFrames(list, { threadId: TID, messageId: 'askm_00000001' });
const START = { type: 'ask-start', userMessageId: 'askm_u0000001', model: 'm', effort: 'high', startedAt: 't' };
const DONE = { type: 'ask-done', text: 'Hi.', blocks: [], status: 'done', usage: null, costUsd: 0, durationMs: 1, model: 'm' };

test('/verbosity sent while a reply is streaming applies at once, joins no queue and sends no second message', async () => {
  const { state, ctx } = await rig();
  await send(ctx, 'hello');
  const [start, delta, done] = frames([START, { type: 'ask-delta', text: 'Hi' }, DONE]);
  ctx.panel.pushServerFrame(start);
  ctx.panel.pushServerFrame(delta);
  ctx.flush();
  await send(ctx, '/verbosity concise');
  assert.deepEqual(state.patches, [{ verbosity: 'concise' }]);
  assert.deepEqual([queued(ctx), messagePosts(ctx).length, input(ctx).value, label(ctx)], [0, 1, '', 'Style · Concise']);
  ctx.panel.pushServerFrame(done);
  await settle(ctx);
  assert.equal(messagePosts(ctx).length, 1, 'nothing drains after the reply');
  ctx.panel.destroy();
});

test('a queued message edited into /verbosity runs as the command, and the one behind it is still sent', async () => {
  const { state, ctx } = await rig();
  await send(ctx, 'hello');
  const [start, done] = frames([START, DONE]);
  ctx.panel.pushServerFrame(start);
  ctx.flush();
  await send(ctx, 'second');
  await send(ctx, 'third');
  assert.equal(queued(ctx), 2);
  [...ctx.doc.querySelectorAll('[data-ask-queue-item] .ask-queue-text')].find((c) => c.textContent === 'second').click();   // the next to send
  const edit = ctx.doc.querySelector('textarea.ask-queue-edit');
  edit.value = '/verbosity terse';
  key(ctx.window, edit, 'Enter');
  await settle(ctx);
  input(ctx).value = 'still typing';
  ctx.panel.pushServerFrame(done);
  await settle(ctx);
  assert.deepEqual(state.patches, [{ verbosity: 'terse' }]);
  assert.deepEqual(state.bodies.map((b) => b.text), ['hello', 'third']);
  assert.deepEqual([queued(ctx), input(ctx).value], [0, 'still typing']);
  ctx.panel.destroy();
});

test('loading a thread with verbosity caveman shows Style · Caveman', async () => {
  const { ctx } = await setup({ snap: snapOf({ verbosity: 'caveman' }) });
  assert.equal(label(ctx), 'Style · Caveman');
  assert.equal(btn(ctx).dataset.minLevel, undefined, 'shown at every interface level');
  ctx.panel.destroy();
});

const STYLE_RULES = cssRules(readStyleCss());
const topRules = (sel) => STYLE_RULES.filter((r) => r.sel === sel && r.media === '');
const decl = (r, prop) => {
  const m = r && r.body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));
  return m ? m[1].trim() : null;
};

test('the Style popover opens above the composer box, capped and scrolling like the scope and Sets pickers', () => {
  const rules = topRules('.ask-pop-verbosity');
  assert.equal(rules.length, 1, 'exactly one top-level .ask-pop-verbosity rule');
  const [rule] = rules;
  assert.equal(decl(rule, 'bottom'), 'calc(var(--ask-box-top) + 6px)', 'it opens upward above the box, not below it');
  assert.notEqual(decl(rule, 'left'), null, 'a left fallback is declared (used until ask-panel.mjs measures the Style pill)');
  assert.equal(decl(rule, 'right'), null, 'no right: it would fight the measured left');
  assert.equal(decl(rule, 'max-height'), 'min(420px,70%)', 'all six rows stay reachable');
  assert.equal(decl(rule, 'overflow-y'), 'auto', 'all six rows stay reachable');
  assert.match(decl(rule, 'width') || '', /^\d+px$/, 'a fixed width: the panel never collapses to its content');
  for (const sibling of ['.ask-pop-mcp', '.ask-pop-scope']) {
    const sib = topRules(sibling);
    assert.equal(sib.length, 1, `exactly one top-level ${sibling} rule`);
    for (const prop of ['bottom', 'max-height', 'overflow-y']) {
      assert.equal(decl(rule, prop), decl(sib[0], prop), `${prop} follows ${sibling}`);
    }
  }
});

test('composerPopLeft aligns with the button', () => {
  assert.equal(composerPopLeft({ btnLeft: 200, panelW: 240, boxW: 800, inset: 16 }), 200);
});

test('composerPopLeft clamps at the right edge', () => {
  assert.equal(composerPopLeft({ btnLeft: 700, panelW: 240, boxW: 800, inset: 16 }), 544);
});

test('composerPopLeft never goes below the inset', () => {
  assert.equal(composerPopLeft({ btnLeft: 4, panelW: 240, boxW: 800, inset: 16 }), 16);
  assert.equal(composerPopLeft({ btnLeft: 100, panelW: 240, boxW: 250, inset: 16 }), 16, 'a narrow composer: the inset wins');
  assert.equal(composerPopLeft({ btnLeft: -5, panelW: 240, boxW: 800, inset: 0 }), 0);
  assert.equal(composerPopLeft({ btnLeft: -5, panelW: 240, boxW: 800, inset: -12 }), 0, 'a negative inset is treated as 0');
});

test('composerPopLeft returns null for 0 geometry', () => {
  assert.equal(composerPopLeft({ btnLeft: 200, panelW: 240, boxW: 0, inset: 16 }), null);
  assert.equal(composerPopLeft({ btnLeft: 200, panelW: 0, boxW: 800, inset: 16 }), null);
});

test('composerPopLeft returns null for non-finite input', () => {
  assert.equal(composerPopLeft({ btnLeft: NaN, panelW: 240, boxW: 800, inset: 16 }), null);
  assert.equal(composerPopLeft({ btnLeft: undefined, panelW: 240, boxW: 800, inset: 16 }), null);
});

const rect = ({ left = 0, width = 0 }) => ({ left, right: left + width, width, top: 0, bottom: 0, height: 0, x: left, y: 0 });
/** Stub the composer, the Style pill and (via the prototype: it is created on click) the popover's rects. */
function stubRects(ctx, { box, button, pop }) {
  const proto = ctx.window.HTMLElement.prototype;
  const orig = proto.getBoundingClientRect;
  const geo = { box, button, pop };
  ctx.doc.querySelector('.ask-composer').getBoundingClientRect = () => rect(geo.box);
  btn(ctx).getBoundingClientRect = () => rect(geo.button);
  proto.getBoundingClientRect = function getBoundingClientRect() {
    return this.classList && this.classList.contains('ask-pop-verbosity') ? rect(geo.pop) : orig.call(this);
  };
  return { geo, restore: () => { proto.getBoundingClientRect = orig; } };
}
const pop = (ctx) => ctx.doc.querySelector('.ask-pop-verbosity');
const resize = (ctx) => ctx.window.dispatchEvent(new ctx.window.Event('resize'));

test('the Style popover opens under the Style pill', async () => {
  const { ctx } = await setup({ snap: snapOf() });
  const { geo, restore } = stubRects(ctx, { box: { left: 100, width: 800 }, button: { left: 400 }, pop: { left: 116, width: 240 } });
  try {
    btn(ctx).click();
    assert.equal(pop(ctx).style.left, '300px', 'aligned with the pill, relative to the composer');
    assert.equal(pop(ctx).style.bottom, '', 'the CSS keeps the vertical position');
    assert.equal(pop(ctx).style.right, '');
    btn(ctx).click();                                  // toggle closed
    assert.equal(pop(ctx), null);
    geo.button = { left: 850 };
    btn(ctx).click();
    assert.equal(pop(ctx).style.left, '544px', 'clamped inside the composer\'s right edge');
    btn(ctx).click();
    assert.equal(pop(ctx), null, 'a second click closes it');
    assert.doesNotThrow(() => resize(ctx), 'a resize with no popover open is safe');
  } finally { restore(); ctx.panel.destroy(); }
});

test('the Style popover re-anchors on resize while open', async () => {
  const { ctx } = await setup({ snap: snapOf() });
  const { geo, restore } = stubRects(ctx, { box: { left: 100, width: 800 }, button: { left: 400 }, pop: { left: 116, width: 240 } });
  try {
    btn(ctx).click();
    assert.equal(pop(ctx).style.left, '300px');
    geo.button = { left: 300 };
    resize(ctx);
    assert.equal(pop(ctx).style.left, '200px', 'follows the pill');
    geo.button = { left: 400 };
    resize(ctx);
    assert.equal(pop(ctx).style.left, '300px', 'back to the original geometry: no ratchet');
  } finally { restore(); ctx.panel.destroy(); }
});

test('unmeasured geometry keeps the CSS fallback', async () => {
  const { ctx } = await setup({ snap: snapOf() });
  btn(ctx).click();
  assert.equal(pop(ctx).style.left, '', 'jsdom measures nothing: no inline left');
  ctx.panel.destroy();
});
