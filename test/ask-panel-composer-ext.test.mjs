// test/ask-panel-composer-ext.test.mjs — the chat composer's extension (ask-panel setComposerExt, docs/design.md "In the
// chat"): a new design and a chat's design use the chat's own composer. Their pills open the composer's own menu, their
// buttons and lead join its row and lead row; a new design's send takes the message, a chat's design only adds its
// payload to the chat's own message.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makePanel, openChat } from './helpers/ask-panel-harness.mjs';

const opened = [];
afterEach(() => { for (const c of opened.splice(0)) { try { c.panel.destroy(); } catch { /* gone */ } c.window.close(); } });

const THREAD = { id: 'ask_0000000a', title: 'A tea shop', designId: 'd_00000000000a', context: { pinned: false }, engine: 'claude' };
const snapshot = { thread: THREAD, messages: [], attachments: [], runLinks: [], inFlight: null };

/** A panel whose designChat lends `ext` (made per mount from the slot it gets) to the composer; `deps`: more panel deps. */
function rig(makeExt, deps = {}) {
  const sent = [];
  const handles = [];
  const designChat = {
    enabled: () => true,
    mountStart(slot, { setComposer }) {
      const composerSlot = slot.ownerDocument.createElement('div');
      slot.replaceChildren(composerSlot);
      handles.push(setComposer(makeExt({ doc: slot.ownerDocument, composerSlot, sent })));
    },
    mount(slot, { setComposer }) { handles.push(setComposer(makeExt({ doc: slot.ownerDocument, sent }))); },
    unmount() {},
  };
  const ctx = makePanel({ deps: { designChat, ...deps }, fetchHandler: (url, opts) => (url === '/api/ask/threads/ask_0000000a/messages' && opts.method === 'POST'
    ? { ok: true, status: 202, json: async () => ({ userMessageId: 'msg_1', assistantMessageId: 'msg_2' }) }
    : { ok: true, status: 200, json: async () => (url.startsWith('/api/ask/threads/ask_0000000a') ? snapshot : {}) }) });
  opened.push(ctx);
  ctx.panel.open();
  return { ...ctx, sent, handles };
}
const type = (ctx, text) => {
  const input = ctx.doc.querySelector('.ask-input');
  input.value = text;
  input.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
};

test('a new design: the composer goes under its heading with its pill, buttons and placeholder; a pick repaints the pill; the send is the view\'s', async () => {
  let kind = 'web';
  const ctx = rig(({ doc, composerSlot, sent }) => ({
    composerSlot, sets: false, placeholder: 'A landing page',
    pills: [{ key: 'kind', caption: 'Kind', label: () => (kind === 'web' ? 'Web page' : 'Video'),
      items: () => [{ text: 'Web page', checked: kind === 'web', pick: () => { kind = 'web'; } }, { text: 'Video', checked: kind === 'video', pick: () => { kind = 'video'; } }] }],
    nodes: [Object.assign(doc.createElement('span'), { className: 'gear' })],
    send: async (m) => { sent.push(m); return sent.length === 1 ? { ok: false, error: 'Could not create the design.' } : { ok: true }; },
  }));
  assert.equal(ctx.panel.startDesign(), true);
  await ctx.tick();
  const { doc } = ctx;
  const composer = doc.querySelector('.ask-composer');
  assert.ok(composer.parentElement.matches('[data-chat-design] div'), 'the composer sits in the view\'s slot');
  const row = composer.querySelector('.ask-composer-row');
  const pill = row.querySelector('[data-ask-composer-ext] [data-ask-ext-pill="kind"]');
  assert.deepEqual([pill.textContent, pill.getAttribute('aria-label'), !!row.querySelector('[data-ask-composer-ext] .gear')], ['Web page', 'Kind: Web page', true]);
  assert.equal(row.dataset.extSets, 'off', 'Sets leave the row');
  assert.equal(doc.querySelector('.ask-input').placeholder, 'A landing page');
  pill.click();
  const items = [...doc.querySelectorAll('.ask-pop-ext [role="menuitemradio"]')];
  assert.deepEqual(items.map((b) => [b.textContent, b.getAttribute('aria-checked')]), [['Web page', 'true'], ['Video', 'false']]);
  items[1].click();
  assert.deepEqual([pill.textContent, doc.querySelector('.ask-pop-ext')], ['Video', null]);
  type(ctx, 'A tea shop page');
  doc.querySelector('[data-ask-send]').click();
  await ctx.tick();
  assert.deepEqual(ctx.sent[0], { text: 'A tea shop page', files: [], pick: ctx.sent[0].pick, projectKey: null });
  assert.equal(typeof ctx.sent[0].pick.model, 'string');
  assert.deepEqual([doc.querySelector('.ask-input').value, doc.querySelector('.ask-composer-msg').textContent], ['A tea shop page', 'Could not create the design.'],
    'a refusal keeps the words and says why');
  doc.querySelector('[data-ask-send]').click();
  await ctx.tick();
  assert.equal(doc.querySelector('.ask-input').value, '', 'a sent message clears the composer');
  assert.equal(ctx.fetchCalls.some((c) => c.url === '/api/ask/threads' || /\/messages$/.test(c.url)), false, 'no Ask turn');
});

test('a chat with a design is a chat: its transcript stays, its pins ride the chat\'s own message (payload), and another chat gives everything back', async () => {
  let sentCalls = 0;
  const ctx = rig(({ doc }) => ({
    lead: Object.assign(doc.createElement('div'), { className: 'pins' }),
    nodes: [Object.assign(doc.createElement('span'), { className: 'gear' })],
    payload: () => ({ design: { designId: THREAD.designId, pins: [{ id: 'hero', path: 'h1', tag: 'h1', text: 'Hi', html: '' }] } }),
    sent: () => { sentCalls += 1; },
  }));
  await openChat(ctx, THREAD.id);
  const { doc } = ctx;
  assert.equal(doc.querySelector('.chat-page').dataset.view, 'thread', 'no design view: the chat keeps its transcript');
  assert.equal(doc.querySelector('[data-chat-design]').hasAttribute('data-inline'), true, 'the design sits above the composer');
  assert.equal(doc.querySelector('[data-ask-scope-btn]').disabled, false, 'the scope is the chat\'s own');
  assert.equal(doc.querySelector('.ask-composer-row').dataset.extSets, undefined, 'Sets stay');
  assert.ok(doc.querySelector('[data-chat-composer-lead] > .pins'), 'the lead row holds the design\'s pins');
  assert.ok(doc.querySelector('[data-ask-composer-ext] .gear'), 'the gear joins the row');
  type(ctx, 'Make the hero darker');
  doc.querySelector('[data-ask-send]').click();
  await ctx.tick();
  await ctx.tick();
  const post = ctx.fetchCalls.find((c) => c.url === `/api/ask/threads/${THREAD.id}/messages`);
  assert.ok(post, 'an Ask message, not the design\'s own send');
  const body = JSON.parse(post.opts.body);
  assert.equal(body.text, 'Make the hero darker');
  assert.deepEqual(body.design, { designId: THREAD.designId, pins: [{ id: 'hero', path: 'h1', tag: 'h1', text: 'Hi', html: '' }] });
  assert.equal(sentCalls, 1, 'the pins clear once the message is in');
  ctx.panel.open({ threadId: null });
  await ctx.tick();
  ctx.flush();
  assert.deepEqual([doc.querySelector('[data-chat-composer-lead] > .pins'), doc.querySelector('[data-ask-composer-ext]').hidden], [null, true], 'a plain chat gets its composer back');
});

test('the end slot: the gear sits after the model; lent titles become tips and come back when the composer is cleared', async () => {
  let gear, gearBtn, point;
  const ctx = rig(({ doc }) => {
    gear = Object.assign(doc.createElement('span'), { className: 'dz-set' });
    gearBtn = Object.assign(doc.createElement('button'), { title: 'Models and Build fast' }); gear.append(gearBtn);
    point = Object.assign(doc.createElement('button'), { className: 'dsc-point', title: 'Point at the page' });
    return { payload: () => ({}), nodes: [point], endNodes: [gear] };
  }, { createVoice: () => ({ active: () => false, preload() {}, destroy() {} }) });   // a voice control in the row, as in the app
  await openChat(ctx, THREAD.id);
  const row = ctx.doc.querySelector('.ask-composer-row');
  const end = row.querySelector('[data-ask-composer-ext-end]');
  assert.deepEqual([end.hidden, end.contains(gear), row.querySelector('[data-ask-composer-ext]').contains(point)], [false, true, true]);
  assert.equal(end.previousElementSibling, row.querySelector('[data-ask-model-btn]'));
  assert.ok(end.nextElementSibling.matches('.ask-voice, [data-ask-send]'));
  assert.deepEqual([gearBtn.dataset.tip, gearBtn.hasAttribute('title'), point.dataset.tip], ['Models and Build fast', false, 'Point at the page']);
  ctx.panel.open({ threadId: null }); await ctx.tick(); ctx.flush();
  assert.deepEqual([end.hidden, end.childElementCount, gearBtn.title, point.title, 'tip' in point.dataset], [true, 0, 'Models and Build fast', 'Point at the page', false]);
});

// Several designs per chat: the slot follows the chat's active design. `switchRig` records every mount and unmount;
// the thread GET answers the thread set when it was asked (`setThread`), and `hold()` keeps the next GET waiting.
const A = 'd_00000000000a';
const B = 'd_00000000000b';
const TWO = [{ id: A, title: 'Page', kind: 'web' }, { id: B, title: 'Deck', kind: 'presentation' }];
function switchRig({ patch = null } = {}) {
  const mounts = [];
  let unmounts = 0;
  const lists = [];
  const designChat = {
    enabled: () => true,
    mountStart() {},
    mount(slot, opts) { mounts.push(opts); },
    unmount() { unmounts += 1; },
    setDesigns(list) { lists.push(list); },
  };
  let current = { ...THREAD, designId: A, designs: TWO };
  let holding = null;
  const ctx = makePanel({ deps: { designChat }, fetchHandler: (url, opts) => {
    const method = String(opts.method || 'GET').toUpperCase();
    if (method === 'PATCH' && patch) return patch(url, JSON.parse(opts.body));
    if (method === 'GET' && /^\/api\/ask\/threads\/ask_0000000[ab]$/.test(url)) {
      const id = url.split('/').pop();
      const body = { thread: id === THREAD.id ? structuredClone(current) : { id, title: 'Other', context: { pinned: false }, engine: 'claude' }, messages: [], attachments: [], runLinks: [], inFlight: null };
      const res = { ok: true, status: 200, json: async () => body };
      const held = holding;
      holding = null;
      return held ? held.then(() => res) : res;
    }
    return { ok: true, status: 200, json: async () => ({}) };
  } });
  opened.push(ctx);
  ctx.panel.open();
  const hold = () => { let release; holding = new Promise((r) => { release = r; }); return () => release(); };
  const settle = async () => { for (let i = 0; i < 4; i += 1) await ctx.tick(); ctx.flush(); };
  return { ...ctx, mounts, unmounts: () => unmounts, lists, hold, settle, setThread: (t) => { current = { ...THREAD, ...t }; } };
}

test('a thread switching its active design remounts the slot with the new design', async () => {
  const ctx = switchRig();
  await openChat(ctx, THREAD.id);
  assert.deepEqual(ctx.mounts.map((m) => [m.threadId, m.designId]), [[THREAD.id, A]]);
  assert.deepEqual(ctx.mounts[0].designs, TWO, 'the mount gets the chat\'s designs');
  ctx.setThread({ designId: B, designs: TWO });
  ctx.panel.setDesign(THREAD.id, B);
  await ctx.settle();
  assert.equal(ctx.unmounts(), 1, 'the first design\'s dock goes');
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A, B]);
});

test('the same design with a new list repaints the head without a remount', async () => {
  const ctx = switchRig();
  ctx.setThread({ designId: A, designs: [TWO[0]] });
  await openChat(ctx, THREAD.id);
  ctx.setThread({ designId: A, designs: TWO });
  ctx.panel.setDesign(THREAD.id, A);
  await ctx.settle();
  assert.deepEqual([ctx.mounts.length, ctx.unmounts()], [1, 0]);
  assert.deepEqual(ctx.lists, [TWO]);
  ctx.panel.setDesign(THREAD.id, A);
  await ctx.settle();
  assert.equal(ctx.lists.length, 1, 'the same list repaints nothing');
});

test('an older refresh answer paints nothing', async () => {
  const ctx = switchRig();
  await openChat(ctx, THREAD.id);
  ctx.setThread({ designId: B, designs: TWO });
  const release = ctx.hold();
  ctx.panel.setDesign(THREAD.id, B);       // held: answers B when released
  ctx.setThread({ designId: A, designs: TWO });
  ctx.panel.setDesign(THREAD.id, A);       // newer: answers A (no change)
  await ctx.settle();
  release();
  await ctx.settle();
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A], 'the older answer (B) never mounts');
});

test('a refresh for a chat that is no longer on screen paints nothing', async () => {
  const ctx = switchRig();
  await openChat(ctx, THREAD.id);
  ctx.setThread({ designId: B, designs: TWO });
  const release = ctx.hold();
  ctx.panel.setDesign(THREAD.id, B);
  ctx.panel.open({ threadId: 'ask_0000000b' });   // another chat loads meanwhile (its load is newer too)
  await ctx.settle();
  const before = ctx.mounts.length;
  release();
  await ctx.settle();
  assert.equal(ctx.mounts.length, before);
  assert.equal(ctx.mounts.some((m) => m.designId === B), false);
});

test('a refresh asked before a thread reload paints nothing over the reload', async () => {
  const ctx = switchRig();
  await openChat(ctx, THREAD.id);
  ctx.setThread({ designId: B, designs: TWO });
  const release = ctx.hold();
  ctx.panel.setDesign(THREAD.id, B);        // held, answers B
  ctx.setThread({ designId: A, designs: TWO });
  ctx.panel.onHello([]);                    // the same chat reloads: its load answers A
  await ctx.settle();
  release();
  await ctx.settle();
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A]);
});

test('a late setComposer from the replaced studio is ignored', async () => {
  const ctx = switchRig();
  await openChat(ctx, THREAD.id);
  const first = ctx.mounts[0];
  for (const next of [B, A]) {
    ctx.setThread({ designId: next, designs: TWO });
    ctx.panel.setDesign(THREAD.id, next);
    await ctx.settle();
  }
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A, B, A], 'A → B → A');
  const lead = Object.assign(ctx.doc.createElement('div'), { className: 'late-lead' });
  assert.equal(first.setComposer({ lead, nodes: [], payload: () => ({}), sent: () => {} }), null, 'the first studio is gone');
  assert.equal(ctx.doc.querySelector('.late-lead'), null);
  const live = Object.assign(ctx.doc.createElement('div'), { className: 'live-lead' });
  ctx.mounts.at(-1).setComposer({ lead: live, nodes: [], payload: () => ({}), sent: () => {} });
  assert.ok(ctx.doc.querySelector('.live-lead'), 'the mounted one still lends its controls');
});

test('the switch\'s onSwitch PATCHes activeDesignId and follows the answer; a 409 leaves the design and shows the server\'s error', async () => {
  let answer = null;
  const patches = [];
  const ctx = switchRig({ patch: (url, body) => { patches.push([url, body]); return answer; } });
  await openChat(ctx, THREAD.id);
  answer = { ok: true, status: 200, json: async () => ({ thread: { ...THREAD, designId: B, designs: TWO } }) };
  await ctx.mounts[0].onSwitch(B);
  await ctx.settle();
  assert.deepEqual(patches, [[`/api/ask/threads/${THREAD.id}`, { activeDesignId: B }]]);
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A, B]);
  ctx.doc.getElementById('toasts')?.replaceChildren();
  answer = { ok: false, status: 409, json: async () => ({ error: 'Wait for the reply to finish, then switch designs.', code: 'TURN_IN_FLIGHT' }) };
  await ctx.mounts[1].onSwitch(A);
  await ctx.settle();
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A, B], 'the design that shows stays');
  const toasts = ctx.doc.getElementById('toasts');
  assert.equal(toasts.children.length, 1);
  assert.match(toasts.textContent, /Could not switch the design/);
  assert.match(toasts.textContent, /Wait for the reply to finish, then switch designs\./);
});

// Only the newest design answer paints (I9): a switch's PATCH answer, a refresh's GET and a New chat in between.
const C = 'd_00000000000c';
const THREE = [...TWO, { id: C, title: 'Poster', kind: 'image' }];
const threadOn = (designId) => ({ ok: true, status: 200, json: async () => ({ thread: { ...THREAD, designId, designs: THREE } }) });
const heldAnswer = (designId) => { let release; const p = new Promise((r) => { release = () => r(threadOn(designId)); }); return { p, release }; };

test('two quick picks: the older pick\'s late answer paints nothing over the newer one', async () => {
  const b = heldAnswer(B);
  const answers = [b.p, threadOn(C)];
  const ctx = switchRig({ patch: () => answers.shift() });
  await openChat(ctx, THREAD.id);
  const pickB = ctx.mounts[0].onSwitch(B);
  await ctx.mounts[0].onSwitch(C);
  await ctx.settle();
  b.release();
  await pickB;
  await ctx.settle();
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A, C]);
});

test('a switch\'s late answer paints nothing over a refresh that answered after it was asked', async () => {
  const b = heldAnswer(B);
  const ctx = switchRig({ patch: () => b.p });
  await openChat(ctx, THREAD.id);
  const pickB = ctx.mounts[0].onSwitch(B);
  ctx.setThread({ designId: C, designs: THREE });
  ctx.panel.setDesign(THREAD.id, C);         // a design-attached frame: the refresh answers C
  await ctx.settle();
  b.release();
  await pickB;
  await ctx.settle();
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A, C]);
});

test('a refresh asked before a switch paints nothing over the switch\'s answer', async () => {
  const ctx = switchRig({ patch: () => threadOn(B) });
  await openChat(ctx, THREAD.id);
  const release = ctx.hold();
  ctx.panel.setDesign(THREAD.id, A);         // held: answers A
  await ctx.mounts[0].onSwitch(B);
  await ctx.settle();
  release();
  await ctx.settle();
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A, B]);
});

test('a New chat in between: a held refresh of the old chat mounts nothing', async () => {
  const ctx = switchRig();
  await openChat(ctx, THREAD.id);
  ctx.setThread({ designId: B, designs: TWO });
  const release = ctx.hold();
  ctx.panel.setDesign(THREAD.id, B);         // held: answers B
  ctx.panel.open({ threadId: null });
  await ctx.settle();
  release();
  await ctx.settle();
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A], 'the old chat\'s design never mounts on the New chat screen');
});

test('a New chat in between: a held switch of the old chat mounts nothing', async () => {
  const b = heldAnswer(B);
  const ctx = switchRig({ patch: () => b.p });
  await openChat(ctx, THREAD.id);
  const pickB = ctx.mounts[0].onSwitch(B);
  ctx.panel.open({ threadId: null });
  await ctx.settle();
  b.release();
  await pickB;
  await ctx.settle();
  assert.deepEqual(ctx.mounts.map((m) => m.designId), [A]);
});

test('a held refresh paints nothing after the chat\'s last design went', async () => {
  const ctx = switchRig();
  await openChat(ctx, THREAD.id);
  ctx.setThread({ designId: B, designs: TWO });
  const release = ctx.hold();
  ctx.panel.setDesign(THREAD.id, B);         // held: answers B
  ctx.panel.setDesign(THREAD.id, null);      // the delete's frame: the design goes at once
  await ctx.settle();
  release();
  await ctx.settle();
  assert.deepEqual([ctx.mounts.map((m) => m.designId), ctx.unmounts()], [[A], 1], 'the deleted design never comes back');
});
