// test/ask-panel-anchors.test.mjs — the anchor track in the Chat page (ask-panel.mjs over chat/anchors.mjs): which
// anchors a chat gets, jumping and pinning, the [ and ] keys, Escape. jsdom lays nothing out, so the boxes are stubbed:
// every element sits 10px further down than the one before it in the transcript.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makePanel, key, userScroll } from './helpers/ask-panel-harness.mjs';
import { applyFlags } from '../ui/public/flags.mjs';

const TID = 'ask_00000001';
const LIVE = 'askm_00000009';
const AT = new Date(1_000_000 - 120_000).toISOString();   // "2m ago" at the harness's now()
const cmd = (n, over = {}) => ({ kind: 'card', id: `card_0000000${n}`, state: 'command', textAt: 0,
  card: { type: 'command', blockId: `t-000000000${n}:${n}`, sessionId: `t-000000000${n}`, seq: n, command: `step ${n}`, folder: 'demo', cwd: '/w', warning: null }, ...over });
const model = (id, state, summary) => ({ kind: 'card', id, state, card: { type: 'model', summary } });
const row = (id, seq, role, text, blocks = [], over = {}) => ({ id, threadId: TID, seq, role, text, blocks, status: role === 'user' ? null : 'done', createdAt: AT, ...over });
const CHAT = () => [
  row('askm_u0000001', 1, 'user', 'Run the tests'),
  row('askm_00000001', 2, 'assistant', 'ok then', [model('card_000000aa', 'proposed', 'Add a model'), cmd(1), cmd(2),
    model('card_000000ab', 'applied', 'Save a model'), model('card_000000bb', 'declined', 'Not that one')]),
  row('askm_u0000002', 3, 'user', 'And again'),
  row('askm_00000002', 4, 'assistant', '', [{ kind: 'notice', text: 'The endpoint was unreachable.', errorClass: 'network' }], { status: 'error' }),
];
const LABELS = ['Add a model, Proposed', 'Save a model, Proposal', 'The endpoint was unreachable., Failed · 2m ago'];
const cards = (c) => [...c.doc.querySelectorAll('.ask-transcript-col .ask-card:not(.ask-cmd)')];

const opened = [];
afterEach(() => { for (const c of opened.splice(0)) { try { c.panel.destroy(); } catch { /* gone */ } c.window.close(); } });

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

async function openAnchors({ messages = CHAT(), threadOver = {}, deps = {}, flags = null } = {}) {
  const thread = { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {}, ...threadOver };
  const snap = { thread, messages, attachments: [], runLinks: [], worktrees: [], inFlight: null };
  const ctx = makePanel({ resizeObserver: true, deps, fetchHandler: (url, opts) => {
    if (url === `/api/ask/threads/${TID}` && (opts.method || 'GET') === 'GET') return { ok: true, status: 200, json: async () => snap };
    if (url.includes('/commands/')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({}) };
  } });
  opened.push(ctx);
  if (flags) applyFlags(flags, ctx.doc);
  const geo = { scrollHeight: 1000, top: 0, writes: [], jumps: [] };
  const win = ctx.window;
  win.Element.prototype.getBoundingClientRect = function box() {
    if (this.classList.contains('chat-convo')) return rect(100, 50, 1000, 700);
    if (this.classList.contains('ask-transcript')) return rect(100, 102, 1000, 560);
    if (this.classList.contains('ask-transcript-col')) return rect(220, 102, 760, 1000);
    if (this.classList.contains('chat-dock')) return rect(100, 662, 1000, 88);
    const all = [...ctx.doc.querySelectorAll('.ask-transcript-col *')];
    const i = all.indexOf(this);
    return i < 0 ? rect(0, 0, 0, 0) : rect(220, 102 + i * 10 - geo.top, 760, 10);
  };
  win.Element.prototype.scrollIntoView = function into(opts) { geo.jumps.push({ el: this, opts }); };
  const t = ctx.doc.querySelector('.ask-transcript');
  Object.defineProperty(t, 'scrollHeight', { get: () => geo.scrollHeight, configurable: true });
  Object.defineProperty(t, 'clientHeight', { value: 200, configurable: true });
  Object.defineProperty(t, 'scrollTop', { get: () => geo.top, set: (v) => { geo.writes.push(v); geo.top = Math.min(v, geo.scrollHeight - 200); }, configurable: true });
  ctx.storage.setItem('worca-cc.ask.thread', TID);
  ctx.panel.open();
  const settle = async () => { for (let i = 0; i < 8; i++) await ctx.tick(); ctx.flush(); };
  await settle();
  const $ = (s) => ctx.doc.querySelector(s);
  const track = () => $('.chat-anchors');
  const ticks = () => [...ctx.doc.querySelectorAll('.chat-anchors button.chat-anchor')];
  const labels = () => ticks().map((b) => b.getAttribute('aria-label'));
  let seq = 0;
  const push = (bare) => { seq += 1; ctx.panel.pushServerFrame({ ...bare, threadId: TID, messageId: LIVE, seq }); ctx.flush(); };
  const start = () => push({ type: 'ask-start', userMessageId: 'askm_u0000009', model: 'm', effort: 'high', startedAt: AT });
  const press = (k, target = ctx.doc.body, init = {}) => key(win, target, k, init);
  return { ...ctx, geo, t, $, track, ticks, labels, push, start, press, settle };
}

test('anchors are the events, in transcript order: cards and the failed reply; no message, command or declined card', async () => {
  const c = await openAnchors();
  assert.equal(c.track().hidden, false);
  assert.deepEqual(c.labels(), LABELS);
  assert.deepEqual(c.ticks().map((b) => b.dataset.tone), ['wait', 'ok', 'fail']);
  c.panel.onHello([]);                                              // a structural repaint
  await c.settle();
  assert.equal(c.track().parentNode, c.$('.chat-convo'), 'the track stays in the conversation, never in the column');
  assert.equal(c.$('.ask-transcript-col .chat-anchors'), null);
  assert.deepEqual(c.labels(), LABELS);
});

test('a tick jumps to what shows its event: the card, or the failed reply\'s notice', async () => {
  const c = await openAnchors();
  c.ticks()[1].click();
  assert.equal(c.geo.jumps.at(-1).el, cards(c)[1]);
  c.ticks()[2].click();
  assert.equal(c.geo.jumps.at(-1).el, c.$('.ask-notice'));
});

test('an unclassified failed reply anchors on its error line', async () => {
  const c = await openAnchors({ messages: [row('askm_00000001', 1, 'assistant', 'ok', [model('card_000000aa', 'proposed', 'Add a model')]),
    row('askm_00000002', 2, 'assistant', '', [], { status: 'error' })] });
  assert.deepEqual(c.labels(), ['Add a model, Proposed', 'This turn ended with an error., Failed · 2m ago']);
  c.ticks()[1].click();
  assert.equal(c.geo.jumps.at(-1).el, c.$('.ask-error-line'));
});

test('dock host and design threads draw no track', async () => {
  const c = await openAnchors();
  c.panel.setHost('dock');
  c.flush();
  assert.equal(c.track().hidden, true);
  assert.equal(c.press(']', c.$('.ask-transcript')).defaultPrevented, false);
  assert.equal(c.geo.jumps.length, 0);
  c.panel.setHost('page');
  c.flush();
  assert.equal(c.track().hidden, false);

  const d = await openAnchors({ threadOver: { designId: 'd_00000000000a' },
    deps: { designChat: { enabled: () => true, mountStart() {}, mount() {}, unmount() {} } } });
  assert.equal(d.track().hidden, true);
  assert.equal(d.press(']').defaultPrevented, false);
});

test('a new chat, and a chat with fewer than 2 events, draw no track', async () => {
  const c = await openAnchors({ messages: [row('askm_u0000001', 1, 'user', 'Go'), row('askm_u0000002', 2, 'user', 'And again'),
    row('askm_00000001', 3, 'assistant', 'ok', [cmd(1), model('card_000000aa', 'proposed', 'Add a model')])] });
  assert.equal(c.track().hidden, true);
  const d = await openAnchors();
  d.panel.open({ threadId: null });
  await d.settle();
  assert.equal(d.track().hidden, true);
});

test('a tick click unpins: streaming does not snap back, Jump to latest shows', async () => {
  const c = await openAnchors();
  c.start();
  assert.equal(c.geo.top, 800, 'pinned at the end');
  c.ticks()[0].click();
  assert.equal(c.$('.ask-jump').hidden, false);
  c.geo.top = 300;                                                  // the smooth scroll, part way
  c.t.dispatchEvent(new c.window.Event('scroll'));
  c.geo.scrollHeight = 1400;
  c.geo.writes.length = 0;
  c.push({ type: 'ask-delta', text: 'more words' });
  assert.deepEqual(c.geo.writes, []);
  assert.equal(c.geo.top, 300);
  assert.equal(c.$('.ask-jump').hidden, false);
});

test('a wheel over the track scrolls the transcript as the reader\'s own scroll', async () => {
  const c = await openAnchors();
  c.start();
  assert.equal(c.geo.top, 800, 'pinned at the end');
  c.track().dispatchEvent(new c.window.WheelEvent('wheel', { deltaY: -120, bubbles: true }));
  assert.equal(c.geo.top, 680);
  c.t.dispatchEvent(new c.window.Event('scroll'));
  assert.equal(c.$('.ask-jump').hidden, false, 'unpinned');
  c.track().dispatchEvent(new c.window.WheelEvent('wheel', { deltaY: 3, deltaMode: 1, bubbles: true }));
  assert.equal(c.geo.top, 728, 'a line-mode wheel counts 16px a line');
  c.track().dispatchEvent(new c.window.WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true }));
  assert.equal(c.geo.top, 728, 'a pinch zoom is not a scroll');
});

test('the jump focuses and highlights for 1.2s', async (t) => {
  const c = await openAnchors();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const target = cards(c)[0];
  c.ticks()[0].click();
  assert.equal(c.doc.activeElement, target);
  assert.equal(target.getAttribute('tabindex'), '-1');
  assert.deepEqual(c.geo.jumps.at(-1).opts, { block: 'center', behavior: 'smooth' });
  assert.equal(target.classList.contains('chat-anchor-hit'), true);
  t.mock.timers.tick(1199);
  assert.equal(target.classList.contains('chat-anchor-hit'), true);
  t.mock.timers.tick(1);
  assert.equal(target.classList.contains('chat-anchor-hit'), false);
  c.ticks()[0].click();
  c.ticks()[2].click();
  assert.equal(c.doc.querySelectorAll('.chat-anchor-hit').length, 1, 'one ring at a time');
});

test('reduced motion jumps without a smooth scroll', async () => {
  const c = await openAnchors();
  c.window.matchMedia = (q) => ({ matches: /reduce/.test(q) });
  c.ticks()[0].click();
  assert.equal(c.geo.jumps.at(-1).opts.behavior, 'auto');
});

test('] and [ step through the anchors', async () => {
  const c = await openAnchors();
  Object.defineProperty(c.t, 'clientHeight', { value: 5000, configurable: true });   // every event on screen
  c.geo.top = 0;
  const order = [...cards(c), c.$('.ask-notice')];
  const last = () => c.geo.jumps.at(-1).el;
  c.ticks()[1].click();
  assert.equal(c.press(']').defaultPrevented, true);
  assert.equal(last(), order[2], '] goes one event on from the last jump');
  assert.equal(c.press('[').defaultPrevented, true);
  assert.equal(last(), order[1]);
  assert.equal(c.press('[').defaultPrevented, true);
  assert.equal(last(), order[0]);
  assert.equal(c.press('[').defaultPrevented, false, 'nothing before the first');
});

test('[ typed in the composer is not prevented and does not scroll', async () => {
  const c = await openAnchors();
  const input = c.$('.ask-input');
  input.focus();
  for (const k of ['[', ']']) assert.equal(c.press(k, input).defaultPrevented, false, k);
  assert.equal(c.geo.jumps.length, 0);
});

test('modifier combos are ignored', async () => {
  const c = await openAnchors();
  for (const m of ['metaKey', 'ctrlKey', 'altKey']) assert.equal(c.press('[', c.doc.body, { [m]: true }).defaultPrevented, false, m);
  assert.equal(c.geo.jumps.length, 0);
});

test('Esc dismisses the card first, then the open overlay', async () => {
  const c = await openAnchors();
  c.$('[data-chat-history-toggle], .chat-history-toggle').click();
  c.ticks()[0].dispatchEvent(new c.window.Event('pointerover', { bubbles: true }));
  assert.ok(c.$('.chat-anchor-card.is-open'));
  const esc = () => new c.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  assert.equal(c.panel.ownsKey(esc()), true);
  assert.equal(c.press('Escape').defaultPrevented, true);
  assert.equal(c.$('.chat-anchor-card.is-open'), null);
  assert.equal(c.$('.chat-page').dataset.history, 'open', 'one Escape closes one thing');
  c.press('Escape');
  assert.equal(c.$('.chat-page').dataset.history, 'closed');
  assert.equal(c.panel.ownsKey(esc()), false);
});

test('a new card refreshes the ticks without moving the scroll', async () => {
  const c = await openAnchors();
  c.start();
  userScroll(c, c.t, 120);
  assert.equal(c.$('.ask-jump').hidden, false);
  c.geo.writes.length = 0;
  const before = c.ticks();
  c.push({ type: 'ask-card', block: model('card_000000cc', 'proposed', 'Another model') });
  assert.equal(c.ticks().length, before.length + 1);
  assert.deepEqual(c.geo.writes, []);
  assert.equal(c.geo.top, 120);
});

test('a scroll moves the band; a conversation resize redraws the track; destroy disconnects', async () => {
  const c = await openAnchors();
  const band = c.$('.chat-anchors-band');
  const was = band.style.top;
  userScroll(c, c.t, 100);
  assert.notEqual(band.style.top, was);
  const ro = c.resizeObservers.find((r) => r.targets.includes(c.$('.chat-convo')) && r.targets.includes(c.t));
  assert.ok(ro, 'the track observes the conversation');
  c.window.Element.prototype.getBoundingClientRect = () => rect(0, 0, 0, 0);
  c.geo.writes.length = 0;
  ro.cb([]);
  c.flush();
  assert.equal(c.track().hidden, true);
  assert.deepEqual(c.geo.writes, []);
  c.panel.destroy();
  assert.equal(ro.disconnected, true);
});
