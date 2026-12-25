// test/ui-design-chat.test.mjs — the Design chat's dock (ui/public/design/chat.mjs, createDesignChat) in jsdom over a
// fake fetch, as a chat with a design on the Chat page holds it: the chat draws the messages, the dock draws the
// design's cards into the hosts the chat hands it, and shows the plan, the mid-build questions and the build's feed;
// its pins, Point and gear sit in the chat's composer.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createDesignChat } from '../ui/public/design/chat.mjs';
import { UNREACHABLE_DETAIL } from '../ui/public/action-errors.mjs';
import { styleRules } from './helpers/css-rules.mjs';
import { createPictureLog } from '../ui/public/design/pictures.mjs';

const doms = [];
const docks = [];
afterEach(() => {
  for (const d of docks.splice(0)) d.destroy();
  for (const d of doms.splice(0)) d.window.close();
});
function rig() { const dom = new JSDOM('<!doctype html><html><body></body></html>'); doms.push(dom); return { doc: dom.window.document, win: dom.window }; }
const settle = async (n = 4) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };

const DID = 'd_00000000a001';
const Q = { id: 'tone', text: 'Which tone?', options: [{ value: 'plain', label: 'Plain' }, { value: 'bold', label: 'Bold', recommended: true }] };
let rowSeq = 0;
/** A finished assistant row holding these blocks. */
const assistantWith = (...blocks) => {
  rowSeq += 1;
  return { id: `msg_a${String(rowSeq).padStart(7, '0')}`, role: 'assistant', text: '', blocks, status: 'done' };
};

/**
 * The dock on a design row of `{id: DID, threadId: 'ask_00000001', kind: 'web', fast: false, status: 'done', version: 2,
 * ...o.design}`, its thread serving `o.messages`. `host` is the page around it: the transcript, one `.dsc-card-host` per
 * design card of those messages (`cardHost(id)`), then the dock's `slot`; and the composer, holding what the dock lends
 * (`lead`, `nodes`, `endNodes`). As on the Chat page, each card is drawn by `paintCard`, and again on every `onCards`
 * (`paints()` counts those: one per repaint of the dock); `pushMessage(row)` is a changed message, in the dock's thread
 * and in its cards. Records `setPicks`, `unpins`, `confirms` (answering yes), `restored`, `busy` (what `onBusy` told) and
 * `givenBack` (the words `restore` handed to the composer); `posts` holds `{url, body}` per POST and `{url, method, body}`
 * per other write, `gets` each GET's url. `o.restoreStatus`/`o.restoreError` refuse the restore, `o.patchError` every
 * PATCH of the design (409 with those words), `o.patchStatus` with that status and a null body, `o.patchThrow` by
 * rejecting; `o.images` is the 200 body of GET /api/images (absent: 404), and `imagesGets()` counts those GETs;
 * `o.confirm(opts)` answers the confirm instead of yes; `o.withPlanList` passes a planList of
 * `{ el: <div class="dz-plan-wrap"> }`. `o.initial` is the design start's first message, and `o.refuse` answers it 409
 * with those words; `o.destroyNow` destroys the dock before its thread loads, and `o.pinNow` is a pin put on before it
 * does (the first message carries it). `o.pictures` is the dock's picture log
 * (absent: none). `o.sound` answers GET /api/design/:id/sound: a 200 body, or a function of `reply` that answers (or
 * throws, or holds) itself (absent: 404); `setSound(v)` changes it and `soundGets()` counts those GETs. `o.soundAsk` is
 * `{status, body}` for POST /api/design/:id/sound/ask (absent: 201 `{cardId}`), or `'throw'`.
 */
async function rigDock(o = {}) {
  const { doc, win } = rig();
  const div = (cls, ...kids) => { const n = doc.createElement('div'); n.className = cls; n.append(...kids); return n; };
  const slot = div('dz-chat-slot');
  const transcript = div('ask-transcript', slot);
  const composer = div('ask-composer');
  const host = div('chat-page', transcript, composer);
  doc.body.appendChild(host);
  const design = { id: DID, threadId: 'ask_00000001', kind: 'web', fast: false, status: 'done', version: 2, ...o.design };
  const messages = (o.messages || []).slice();
  const posts = [];
  const gets = [];
  const setPicks = [];
  const unpins = [];
  const confirms = [];
  const restored = [];
  const busy = [];
  const givenBack = [];
  let sound = o.sound;
  let sent = 0;
  const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (method === 'POST') posts.push({ url, body });
    else if (method !== 'GET') posts.push({ url, method, body });
    else gets.push(url);
    if (method === 'GET' && url === '/api/ask/models') return reply(200, { default: { model: 'm', effort: 'e' }, models: [] });
    if (method === 'GET' && url === '/api/images' && o.images !== undefined) return reply(200, o.images);
    if (method === 'GET' && url === `/api/design/${DID}/sound` && sound !== undefined) return typeof sound === 'function' ? sound(reply) : reply(200, sound);
    if (method === 'POST' && url === `/api/design/${DID}/sound/ask`) {
      if (o.soundAsk === 'throw') throw new TypeError('Failed to fetch');
      return o.soundAsk ? reply(o.soundAsk.status, o.soundAsk.body) : reply(201, { cardId: 'card_00000c09' });
    }
    if (method === 'GET' && url === `/api/ask/threads/${design.threadId}`) {
      return reply(200, { thread: { id: design.threadId, mode: 'design', title: 'Landing page', designId: DID }, messages, attachments: [], runLinks: [], inFlight: null });
    }
    if (method === 'POST' && /\/messages$/.test(url)) {
      if (o.refuse) return reply(409, { error: o.refuse });
      sent += 1;
      return reply(202, { userMessageId: `msg_u${String(sent).padStart(7, '0')}`, assistantMessageId: `msg_b${String(sent).padStart(7, '0')}` });
    }
    if (method === 'POST' && /\/cards\/[^/]+$/.test(url)) return reply(200, { ok: true });
    if (method === 'POST' && /\/builds\/[^/]+\/answer$/.test(url)) return o.answer ? reply(o.answer.status, o.answer.body) : reply(200, { ok: true });
    if (method === 'POST' && /\/versions\/\d+\/restore$/.test(url)) {
      const status = o.restoreStatus || 200;
      return reply(status, status < 300 ? { ok: true, version: 3, restoredFrom: 1 } : { error: o.restoreError });
    }
    if (method === 'PATCH' && url === `/api/design/${DID}`) {
      if (o.patchThrow) throw new TypeError('Failed to fetch');
      if (o.patchStatus) return reply(o.patchStatus, null);
      return o.patchError ? reply(409, { error: o.patchError }) : reply(200, { design: { ...design, ...body } });
    }
    return reply(404, { error: 'no route' });
  };
  const cardHosts = new Map();   // card id -> its element in the transcript
  let dock = null;               // the dock's first repaint comes while it is being made: nothing can be drawn yet
  let paints = 0;
  function drawCards() {
    if (!dock) return;
    for (const b of messages.flatMap((m) => m.blocks).filter((x) => x.kind === 'card')) {
      if (!cardHosts.has(b.id)) { const el = div('dsc-card-host'); slot.before(el); cardHosts.set(b.id, el); }
      dock.paintCard(cardHosts.get(b.id), b);
    }
  }
  const planList = o.withPlanList ? { el: div('dz-plan-wrap') } : null;
  dock = createDesignChat({
    doc, host: slot, design, fetch, sendWs: () => {},
    confirm: async (opts) => { confirms.push(opts); return o.confirm ? o.confirm(opts) : true; },
    setPick: (on) => { setPicks.push(on); },
    onRestored: (r) => { restored.push(r); },
    planList,
    unpin: (id, path) => { unpins.push([id, path]); },
    initial: o.initial,
    onBusy: (on) => { busy.push(on); },
    pictures: o.pictures ?? null,
    onCards: () => { paints += 1; drawCards(); },
    restore: (text) => { givenBack.push(text); },
  });
  docks.push(dock);
  composer.append(dock.composer.lead, ...dock.composer.nodes, ...dock.composer.endNodes);
  drawCards();
  if (o.destroyNow) dock.destroy();
  if (o.pinNow) dock.addPin(o.pinNow);
  await settle();
  async function pushMessage(row) {
    const at = messages.findIndex((m) => m.id === row.id);
    if (at >= 0) messages[at] = row; else messages.push(row);
    dock.pushAskFrame({ type: 'ask-message', threadId: design.threadId, message: row });
    drawCards();
    await settle();
  }
  return { dock, host, slot, doc, win, posts, gets, setPicks, unpins, confirms, restored, busy, givenBack, pushMessage, tick: () => settle(),
    cardHost: (id) => cardHosts.get(id), paints: () => paints,
    imagesGets: () => gets.filter((u) => u === '/api/images').length,
    setSound: (v) => { sound = v; }, soundGets: () => gets.filter((u) => u === `/api/design/${DID}/sound`).length };
}

test('a chat question renders with the real ask-card grammar and answers through the card route', async () => {
  const { dock, host, posts, tick } = await rigDock({ messages: [assistantWith({ kind: 'card', id: 'card_00000001', state: 'asking', card: { type: 'design-questions', heading: 'Your turn', summary: 'Your turn', questions: [Q] } })] });
  const el = host.querySelector('section.chat-rc-q.chat-q');
  assert.equal(el.querySelector(':scope > h3.chat-rc-q-head').textContent, 'Your turn');
  assert.equal(el.querySelector('.qpanel').dataset.kind, 'clarify');
  el.querySelector('.qopt[data-value="plain"]').click();
  el.querySelector('[data-qpanel-submit]').click();
  await tick();
  assert.deepEqual(posts.at(-1), { url: '/api/ask/threads/ask_00000001/cards/card_00000001', body: { answers: [{ id: 'tone', value: 'plain' }] } });
  assert.ok(dock);
});
test('answered keeps the picks; closed reads Not answered', async () => {
  const { host } = await rigDock({ messages: [assistantWith(
    { kind: 'card', id: 'card_1', state: 'answered', card: { type: 'design-questions', heading: 'H', questions: [Q], answers: [{ id: 'tone', value: 'plain' }] } },
    { kind: 'card', id: 'card_2', state: 'closed', card: { type: 'design-questions', heading: 'H', questions: [Q] } })] });
  assert.ok(host.querySelector('.chat-q.is-answered .qopt.sel[data-value="plain"]'));
  assert.equal(host.querySelector('.chat-q.is-closed .chat-rc-receipt').textContent, 'Not answered');
});
test('a mid-build question uses the same card; a pick survives later frames; the answer goes to the build route', async () => {
  const { dock, host, posts, tick } = await rigDock({});
  dock.pushDesignFrame({ type: 'design-question', designId: DID, buildId: 'b_1', agentId: 'a_1', askId: 'as_1', job: 'Hero', heading: 'Hero needs a decision', questions: [Q] });
  await tick();
  const el = host.querySelector('section.chat-rc-q.chat-q');
  assert.equal(el.querySelector('.chat-rc-q-head').textContent, 'Hero needs a decision');
  assert.equal(el.querySelector('[data-qpanel-submit]').textContent, 'Send answer', 'the mockup\'s word for one question');
  el.querySelector('.qopt[data-value="plain"]').click();
  dock.pushDesignFrame({ type: 'design-agent', designId: DID, buildId: 'b_1', agentId: 'a_2', status: 'writing' });
  dock.pushAskFrame({ type: 'ask-title', threadId: 'ask_00000001', title: 'x' });
  await tick();
  assert.equal(host.querySelector('section.chat-rc-q.chat-q'), el, 'same element');
  assert.ok(el.querySelector('.qopt.sel'));
  el.querySelector('[data-qpanel-submit]').click();
  await tick();
  assert.deepEqual(posts.at(-1), { url: `/api/design/${DID}/builds/b_1/answer`, body: { askId: 'as_1', answers: [{ id: 'tone', value: 'plain' }] } });
  dock.pushDesignFrame({ type: 'design-agent', designId: DID, buildId: 'b_1', agentId: 'a_1', status: 'writing' });
  dock.pushDesignFrame({ type: 'design-build', designId: DID, buildId: 'b_1', status: 'done', stats: {} });
  await tick();
  assert.equal(host.querySelector('section.chat-rc-q'), null);
});
test('M1 and M2: the receipt row is one line with one action; no version UI and no Replay anywhere', async () => {
  const { dock, host, posts, confirms, restored, tick } = await rigDock({ messages: [assistantWith(
    { kind: 'card', id: 'card_1', state: 'done', card: { type: 'design-round', round: 1, baseVersion: 0, agents: 3, elapsedMs: 40000, costUsd: 1, costKnown: true, summary: 's' } },
    { kind: 'card', id: 'card_2', state: 'done', card: { type: 'design-round', round: 2, baseVersion: 1, agents: 12, elapsedMs: 374000, costUsd: 4.2, costKnown: true, summary: 's' } })] });
  const rows = host.querySelectorAll('.dsc-round');
  assert.equal(rows[1].querySelector('.dsc-round-text').textContent, 'Built by 12 agents in 6m 14s · $4.20');
  assert.equal(rows[0].querySelector('button'), null, 'nothing before round 1');
  assert.doesNotMatch(host.textContent, /Replay|Versions|Version \d/);
  rows[1].querySelector('button').click();
  await tick();
  assert.equal(confirms[0].confirmLabel, 'Go back');
  assert.deepEqual(posts.at(-1), { url: `/api/design/${DID}/versions/1/restore`, body: { round: 2 } });
  assert.deepEqual(restored, [{ version: 3, restoredFrom: 1 }]);
  dock.pushDesignFrame({ type: 'design-build', designId: DID, buildId: 'b_9', status: 'building', stats: {} });
  await tick();
  assert.equal(host.querySelector('.dsc-round button:not([disabled])'), null, 'no going back during a build');
});
test('a design whose build is open, paused included, offers no going back from the start', async () => {
  const { host } = await rigDock({ design: { status: 'paused' }, messages: [assistantWith({ kind: 'card', id: 'card_2', state: 'done', card: { type: 'design-round', round: 2, baseVersion: 1, agents: 1, elapsedMs: 1, costUsd: 0, costKnown: true, summary: 's' } })] });
  assert.equal(host.querySelector('.dsc-round button:not([disabled])'), null);
});
test('a refused restore shows inside its row', async () => {
  const { host, tick } = await rigDock({ restoreStatus: 404, restoreError: 'That version is no longer kept', messages: [assistantWith({ kind: 'card', id: 'card_2', state: 'done', card: { type: 'design-round', round: 2, baseVersion: 1, agents: 1, elapsedMs: 1, costUsd: 0, costKnown: true, summary: 's' } })] });
  host.querySelector('.dsc-round button').click();
  await tick();
  assert.equal(host.querySelector('.dsc-round .dsc-round-err').textContent, 'That version is no longer kept');
});
test('pins: a click becomes a chip, a hostile text stays text, six at most, cleared from dock and stage only once sent', async () => {
  const { dock, host, tick, setPicks, unpins } = await rigDock({});
  host.querySelector('.dsc-point').click();
  assert.deepEqual(setPicks, [true]);
  dock.addPin({ id: 'hero', path: 'main > h1', tag: 'h1', text: '<img src=x onerror=alert(1)>', html: '<h1>', rect: [1, 2, 3, 4] });
  await tick();
  assert.deepEqual(setPicks, [true, false], 'one click, one pin');
  assert.equal(host.querySelector('.dsc-pin').textContent.includes('hero · h1'), true);
  assert.equal(host.querySelector('.dsc-pin img'), null);
  for (let i = 0; i < 6; i += 1) dock.addPin({ id: `s${i}`, path: 'p', tag: 'div', text: 't', html: 'h' });
  await tick();
  assert.equal(host.querySelectorAll('.dsc-pin').length, 6);
  assert.equal(host.querySelector('.dsc-note').textContent, 'At most 6 pins');
  assert.deepEqual(unpins, [['s5', 'p']], 'the refused seventh leaves the stage too');
  const { design } = dock.composer.payload();
  assert.deepEqual([design.designId, design.pins.length, 'rect' in design.pins[0]], [DID, 6, false]);
  assert.equal(host.querySelectorAll('.dsc-pin').length, 6, 'a message still on its way, or refused, keeps them');
  assert.equal(unpins.length, 1);
  dock.composer.sent();
  assert.equal(host.querySelectorAll('.dsc-pin').length, 0);
  assert.equal(unpins.length, 7, 'a sent pin\'s box leaves the stage: the stage keeps pins until unpin');
});
test('a pin placed while a message is on its way stays for the next one', async () => {
  const { dock, host, unpins } = await rigDock({});
  const pin = (id) => ({ id, path: 'p', tag: 'div', text: 't', html: 'h' });
  dock.addPin(pin('hero'));
  dock.composer.payload();
  dock.addPin(pin('price'));
  dock.composer.sent();
  assert.deepEqual([...host.querySelectorAll('.dsc-pin')].map((n) => n.textContent), ['price · div']);
  assert.deepEqual(unpins, [['hero', 'p']]);
});
test('Build fast is remembered on the design', async () => {
  const { host, posts, tick } = await rigDock({});
  const fast = host.querySelector('.dsc-fast input');
  assert.equal(host.querySelector('.dsc-fast-cap').textContent, 'up to 3', 'shown off too');
  assert.equal(fast.checked, false);
  fast.click();
  await tick();
  assert.deepEqual(posts.at(-1), { url: `/api/design/${DID}`, method: 'PATCH', body: { fast: true } });
  assert.equal(host.querySelector('.dsc-fast-cap').textContent, 'up to 12');
});
test('the Plan list comes first in the dock, a build question after it, and a repaint keeps the same element', async () => {
  const { dock, host, tick, paints } = await rigDock({ withPlanList: true });
  const el = host.querySelector('.dsc-thread > .dz-plan-wrap');
  assert.ok(el);
  const before = paints();
  dock.pushDesignFrame({ type: 'design-question', designId: DID, buildId: 'b_1', agentId: 'a_1', askId: 'as_1', job: 'Hero', heading: 'H1', questions: [Q] });
  await tick();
  assert.ok(paints() > before, 'repainted');
  const kids = [...host.querySelector('.dsc-thread').children];
  assert.deepEqual([kids.length, kids[0] === el, kids[1].matches('section.chat-rc-q')], [2, true, true]);
});
test('removing a pin chip also takes its box off the stage', async () => {
  const { dock, host, tick, unpins } = await rigDock({});
  dock.addPin({ id: 'hero', path: 'main > h1', tag: 'h1', text: 't', html: '<h1>' }); await tick();
  host.querySelector('.dsc-pin button').click(); await tick();
  assert.deepEqual(unpins, [['hero', 'main > h1']]);
  assert.equal(host.querySelector('.dsc-pin'), null);
});
test('a new round clears unsent chips and Point, as the stage does', async () => {
  const { dock, host, tick } = await rigDock({ design: { currentBuild: 'b_1' } });
  dock.addPin({ id: 'hero', path: 'h1', tag: 'h1', text: 't', html: 'h' });
  host.querySelector('.dsc-point').click();
  dock.pushDesignFrame({ type: 'design-build', designId: DID, buildId: 'b_1', status: 'done', stats: {} }); await tick();
  assert.equal(host.querySelectorAll('.dsc-pin').length, 1, 'frames of the build the dock opened on keep them');
  dock.pushDesignFrame({ type: 'design-build', designId: DID, buildId: 'b_2', status: 'planning', stats: {} }); await tick();
  assert.deepEqual([host.querySelector('.dsc-pin'), host.querySelector('.dsc-point').getAttribute('aria-pressed')], [null, 'false']);
});
test('css: no accent left edge on the dock', () => {
  const rules = styleRules().filter((x) => /\.dsc-/.test(x.sel));
  assert.ok(rules.length, 'the dock has rules');
  for (const r of rules) assert.doesNotMatch(r.body, /border-left/, r.sel);
});

// The guards the rows above leave open: each row below goes red when its guard is removed.
const ROUND_2 = { kind: 'card', id: 'card_2', state: 'done', card: { type: 'design-round', round: 2, baseVersion: 1, agents: 1, elapsedMs: 1, costUsd: 0, costKnown: true, summary: 's' } };
test('Back to before this: Stay posts nothing, two presses ask once, and a build that starts meanwhile wins', async () => {
  let answer = false;
  const r = await rigDock({ confirm: () => answer, messages: [assistantWith(ROUND_2)] });
  const restores = () => r.posts.filter((p) => /\/restore$/.test(p.url)).length;
  r.host.querySelector('.dsc-round button').click();
  await r.tick();
  assert.deepEqual([r.confirms.length, restores()], [1, 0], 'Stay');
  assert.ok(r.host.querySelector('.dsc-round button:not([disabled])'), 'the row offers it again');
  answer = true;
  r.host.querySelector('.dsc-round button').click();
  r.host.querySelector('.dsc-round button').click();
  await r.tick();
  assert.deepEqual([r.confirms.length, restores()], [2, 1], 'one question and one restore for two presses');
  let release = null;
  const held = await rigDock({ confirm: () => new Promise((res) => { release = res; }), messages: [assistantWith(ROUND_2)] });
  held.host.querySelector('.dsc-round button').click();
  held.dock.pushDesignFrame({ type: 'design-build', designId: 'd_00000000b002', buildId: 'b_8', status: 'building', stats: {} });
  await held.tick();
  assert.equal(held.host.querySelector('.dsc-round button').disabled, true, 'another design\'s build changes nothing here; the asked row waits');
  held.dock.pushDesignFrame({ type: 'design-build', designId: DID, buildId: 'b_9', status: 'building', stats: {} });
  release(true);
  await held.tick();
  assert.equal(held.posts.length, 0, 'no going back once a build started');
});
test('a pin landing twice stays one chip, with P4\'s label; a landed pin turns Point off', async () => {
  const { dock, host, tick, unpins } = await rigDock({});
  const p = { id: 'hero', path: 'main > h1', tag: 'h1', text: 't', html: '<h1>', label: 'Hero · h1' };
  const point = host.querySelector('.dsc-point');
  const pressed = () => [point.getAttribute('aria-pressed'), point.classList.contains('is-picked')];
  point.click();
  assert.deepEqual(pressed(), ['true', true], 'the library\'s pressed look');
  dock.addPin(p);
  assert.deepEqual(pressed(), ['false', false]);
  dock.addPin({ ...p });
  await tick();
  assert.equal(host.querySelectorAll('.dsc-pin').length, 1);
  assert.equal(host.querySelector('.dsc-pin').textContent, 'Hero · h1');
  assert.deepEqual(unpins, []);
});
test('a refused Build fast flips back and says why', async () => {
  const { host, tick } = await rigDock({ patchError: 'design not found' });
  const fast = host.querySelector('.dsc-fast input');
  fast.click();
  await tick();
  assert.deepEqual([fast.checked, host.querySelector('.dsc-fast-cap').textContent], [false, 'up to 3']);
  assert.equal(host.querySelector('.dsc-note').textContent, 'design not found');
});
test('an answered build question stays answered when its agent moves on; another agent\'s closes as a receipt', async () => {
  const { dock, host, tick } = await rigDock({});
  dock.pushDesignFrame({ type: 'design-question', designId: DID, buildId: 'b_1', agentId: 'a_1', askId: 'as_1', job: 'Hero', heading: 'H1', questions: [Q] });
  dock.pushDesignFrame({ type: 'design-question', designId: DID, buildId: 'b_1', agentId: 'a_2', askId: 'as_2', job: 'Pricing', heading: 'H2', questions: [Q] });
  await tick();
  const first = host.querySelector('section.chat-rc-q');
  first.querySelector('.qopt[data-value="bold"]').click();
  first.querySelector('[data-qpanel-submit]').click();
  await tick();
  dock.pushDesignFrame({ type: 'design-agent', designId: DID, buildId: 'b_1', agentId: 'a_1', status: 'writing' });
  dock.pushDesignFrame({ type: 'design-agent', designId: DID, buildId: 'b_1', agentId: 'a_2', status: 'writing' });
  await tick();
  const cards = host.querySelectorAll('section.chat-rc-q');
  assert.ok(cards[0].matches('.is-answered') && cards[0].querySelector('.qopt.sel[data-value="bold"]'));
  assert.equal(cards[1].querySelector('.chat-rc-receipt').textContent, 'Closed: the agent moved on');
});
test('a build question answered with no key yet stays open and says so (P8 credential-missing)', async () => {
  const { dock, host, posts, tick } = await rigDock({ answer: { status: 409, body: { error: 'You have not added your key yet.', code: 'credential-missing' } } });
  dock.pushDesignFrame({ type: 'design-question', designId: DID, buildId: 'b_1', agentId: 'a_1', askId: 'as_1', job: 'Hero', heading: 'H1', questions: [Q] });
  await tick();
  const card = host.querySelector('section.chat-rc-q');
  card.querySelector('.qopt[data-value="bold"]').click();
  card.querySelector('[data-qpanel-submit]').click();
  await tick();
  assert.ok(posts.some((p) => /\/builds\/b_1\/answer$/.test(p.url)), 'the answer was sent');
  const now = host.querySelector('section.chat-rc-q');
  assert.equal(now.querySelector('.chat-rc-receipt'), null, 'not closed');
  const err = now.querySelector('.chat-rc-q-err');
  assert.deepEqual([err.hidden, err.textContent], [false, 'You have not added your key yet.']);
});
test('the chat\'s own turn is the chat\'s to show: the dock\'s line stays away, the stage hears it, and its end is said once', async () => {
  const { dock, host, busy, tick } = await rigDock({});
  dock.pushAskFrame({ type: 'ask-start', threadId: 'ask_00000001', messageId: 'msg_b0000009', userMessageId: 'msg_u0000009', seq: 1 });
  await tick();
  assert.equal(host.querySelector('.dsc-act').hidden, true);
  assert.deepEqual(busy, [false, true], 'the empty stage can say the chat is at work');
  dock.pushAskFrame({ type: 'ask-done', threadId: 'ask_00000001', messageId: 'msg_b0000009', seq: 2, text: 'ok', blocks: [], status: 'done', costUsd: 0.5 });
  await tick();
  assert.deepEqual(busy, [false, true, false]);
  assert.equal(host.querySelector('.dsc-sr').textContent, 'Reply finished.');
});
test('in the real app: a design with no thread GETs nothing for it, and odd answers never throw', async () => {
  const { doc, win } = rig();
  const errors = [];
  win.addEventListener('error', (e) => { errors.push(e.message); });
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const urls = [];
  const fetch = async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ config: { projects: [] } }) }; };
  const dock = createDesignChat({ doc, host, design: { id: DID, threadId: null, kind: 'web', status: 'done' }, fetch, sendWs: () => {}, initial: { text: 'Hi' } });
  docks.push(dock);
  await settle();
  dock.onHello();
  dock.pushAskFrame({ type: 'ask-history-cleared' });
  dock.pushDesignFrame({ type: 'design-build', designId: DID, buildId: 7, status: null });
  dock.addPin(null);
  await settle();
  assert.equal(urls.some((u) => /\/api\/ask\/threads\/null/.test(u)), false);
  assert.equal(host.querySelector('.dsc-note').hidden, false, 'the refusal shows in the dock');
  assert.equal(dock.composer.endNodes[0].querySelector('.dz-pics').hidden, true);
  assert.deepEqual(errors, []);
});
test('cards survive frames that change nothing they show; a design-delta repaints nothing; hello reloads the thread', async () => {
  const { dock, host, tick, gets, paints } = await rigDock({ messages: [assistantWith(
    { kind: 'card', id: 'card_1', state: 'asking', card: { type: 'design-questions', heading: 'H', questions: [Q] } }, ROUND_2)] });
  const q = host.querySelector('section.chat-rc-q');
  const round = host.querySelector('.dsc-round');
  q.querySelector('.qopt[data-value="plain"]').click();
  let before = paints();
  dock.pushAskFrame({ type: 'ask-title', threadId: 'ask_00000001', title: 'x' });
  await tick();
  assert.ok(paints() > before, 'repainted');
  assert.equal(host.querySelector('section.chat-rc-q'), q, 'the same card');
  assert.equal(host.querySelector('.dsc-round'), round, 'the same receipt row');
  assert.ok(q.querySelector('.qopt.sel'));
  before = paints();
  dock.pushDesignFrame({ type: 'design-delta', designId: DID, buildId: 'b_1', agentId: 'a_1', sectionId: 'hero', text: 'x' });
  await tick();
  assert.equal(paints(), before, 'no repaint');
  const loads = gets.filter((u) => u === '/api/ask/threads/ask_00000001').length;
  dock.onHello();
  await tick();
  assert.equal(gets.filter((u) => u === '/api/ask/threads/ask_00000001').length, loads + 1);
});
test('a running build is told in sentences: milestones in the thread, what happens now on the composer line', async () => {
  const { host, dock, tick } = await rigDock({ design: { status: 'planning', currentBuild: 'b_1' }, messages: [] });
  const f = { designId: DID, buildId: 'b_1' };
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'planning', kind: 'first', waiting: 0 });
  dock.pushDesignFrame({ ...f, type: 'design-agent', agentId: 'a_l', role: 'lead', job: 'Lead', status: 'thinking' });
  await tick();
  assert.equal(host.querySelector('.dsc-act').hidden, false);
  assert.equal(host.querySelector('.dsc-act-l').textContent, 'The lead is planning the page…');
  assert.equal(host.querySelector('.dsc-build'), null, 'no milestone yet');
  dock.pushDesignFrame({ ...f, type: 'design-plan', planRev: 1, sections: [
    { id: 'hero', job: 'Hero', status: 'planned', parts: ['html'] }, { id: 'pricing', job: 'Pricing', status: 'planned', parts: ['html'] }] });
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'building', kind: 'first', waiting: 0 });
  dock.pushDesignFrame({ ...f, type: 'design-agent', agentId: 'a_1', role: 'builder', job: 'Hero', sectionId: 'hero', status: 'writing' });
  dock.pushDesignFrame({ ...f, type: 'design-section', sectionId: 'pricing', status: 'done', agentId: 'a_2', summary: 'Three tiers on a quiet grid' });
  await tick();
  assert.deepEqual([...host.querySelectorAll('.dsc-build-line')].map((n) => n.textContent),
    ['The lead planned 2 sections: Hero and Pricing.', 'Pricing: Three tiers on a quiet grid.']);
  assert.equal(host.querySelector('.dsc-act-l').textContent, 'One agent is working on Hero · 1 of 2 done…');
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'done', kind: 'first', waiting: 0 });
  await tick();
  assert.equal(host.querySelector('.dsc-build'), null, 'the receipt row speaks for a finished round');
  assert.equal(host.querySelector('.dsc-act').hidden, true);
});
test('css: the mockup chat column\'s head gap, and the ask card\'s block padding and question size', () => {
  const rules = styleRules();
  const body = (sel) => rules.find((r) => r.sel === sel)?.body ?? '';
  assert.match(body('.dz-chat .chat-head'), /gap:6px;/, 'canvas-src-design.css:17');
  assert.match(body('.dz-chat .chat-rc-q .qblock'), /padding:14px;/, 'canvas-src-design.css:132');
  assert.match(body('.dz-chat .chat-rc-q .qtext'), /font-size:var\(--fs-body\);/, 'canvas-src-design.css:133');
});

/** A build question of agent `a_9` in the dock, and its card once it is painted. */
async function askedBy9({ dock, host, tick }) {
  dock.pushDesignFrame({ type: 'design-question', designId: DID, buildId: 'b_1', agentId: 'a_9', askId: 'as_9', job: 'Hero', heading: 'Hero needs a decision', questions: [Q] });
  await tick();
  return host.querySelector('section.chat-rc-q');
}
/** Frames of a building design that change nothing the dock shows: the thread, its question and the focus in it stay as
 *  they are, and the chat's cards are not asked to paint. `extra` adds to the dock's options. */
async function untouched(extra = {}) {
  const r = await rigDock({ design: { status: 'building', currentBuild: 'b_1' }, ...extra });
  const { dock, host, doc, win, tick, paints } = r;
  const card = await askedBy9(r);
  const pick = card.querySelector('.qopt[data-value="plain"]');
  pick.focus();
  const before = paints();
  let touched = 0;
  const mo = new win.MutationObserver((rs) => { touched += rs.length; });   // counted here: a callback takes the records
  mo.observe(host.querySelector('.dsc-thread'), { childList: true, subtree: true });
  const f = { designId: DID, buildId: 'b_1' };
  dock.pushDesignFrame({ ...f, type: 'design-file', path: 'index.html', sectionId: 'hero', part: 'html', rev: 2, sha256: 'x', bytes: 4, text: '<h1>' });
  dock.pushDesignFrame({ ...f, type: 'design-agent', agentId: 'a_1', status: 'writing' });
  dock.pushDesignFrame({ ...f, type: 'design-section', sectionId: 'hero', status: 'building', agentId: 'a_1', summary: '' });
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'building', stats: { agentsNow: 2 } });
  await tick();
  touched += mo.takeRecords().length;
  mo.disconnect();
  assert.equal(touched, 0, 'the thread was not touched');
  assert.equal(paints(), before, 'nothing repainted');
  assert.equal(host.querySelector('section.chat-rc-q'), card);
  assert.equal(doc.activeElement, pick, 'the focus stays on the option');
}
test('build frames that change nothing the dock shows leave the thread, its question and the focus in it alone', () => untouched());
test('with a picture log: an empty log adds no repaint to the same frames', () => untouched({ pictures: createPictureLog({ designId: DID }) }));
test('a repaint keeps what is already in the thread: the node, a selection and the focus in it', async () => {
  const r = await rigDock({ withPlanList: true });
  const card = await askedBy9(r);
  const pick = card.querySelector('.qopt[data-value="plain"]');
  pick.focus();
  r.doc.getSelection().selectAllChildren(card.querySelector('.chat-rc-q-head'));
  const before = r.paints();
  r.dock.pushDesignFrame({ type: 'design-question', designId: DID, buildId: 'b_1', agentId: 'a_2', askId: 'as_2', job: 'Pricing', heading: 'H2', questions: [Q] });
  await r.tick();
  assert.ok(r.paints() > before, 'repainted');
  assert.deepEqual([...r.host.querySelectorAll('section.chat-rc-q .chat-rc-q-head')].map((n) => n.textContent), ['Hero needs a decision', 'H2']);
  assert.equal(r.host.querySelector('section.chat-rc-q'), card);
  assert.equal(r.doc.activeElement, pick);
  assert.equal(String(r.doc.getSelection()), 'Hero needs a decision', 'a repaint keeps a reader\'s selection');
});
test('M5: a frame that changes what the dock shows still repaints: a build that ends brings Back, and so does a snapshot (minor 1)', async () => {
  const r = await rigDock({ design: { status: 'building', currentBuild: 'b_1' }, messages: [assistantWith(ROUND_2)] });
  assert.equal(r.host.querySelector('.dsc-back'), null);
  r.dock.pushDesignFrame({ type: 'design-build', designId: DID, buildId: 'b_1', status: 'done', stats: {} });
  await r.tick();
  assert.ok(r.host.querySelector('.dsc-back'), 'Back once the build ended');
  const s = await rigDock({ design: { status: 'building', currentBuild: 'b_1' }, messages: [assistantWith(ROUND_2)] });
  s.dock.pushDesignFrame({ type: 'design-snapshot', designId: DID, buildId: 'b_1', seq: 0, build: { status: 'done' }, questions: [] });
  await s.tick();
  assert.ok(s.host.querySelector('.dsc-back'), 'the snapshot\'s build.status counts');
});
test('a pick in a question card survives a change to the message around it; an answer or a close draws the card again', async () => {
  const card = { kind: 'card', id: 'card_1', state: 'asking', card: { type: 'design-questions', heading: 'H', summary: 'H', questions: [Q] } };
  const row = { id: 'msg_a0000902', role: 'assistant', text: 'Pick one', blocks: [card], status: 'done' };
  const { host, pushMessage } = await rigDock({ messages: [row] });
  const q = host.querySelector('section.chat-rc-q');
  q.querySelector('.qopt[data-value="plain"]').click();
  await pushMessage({ ...row, costUsd: 0.05 });
  assert.equal(host.querySelector('section.chat-rc-q'), q, 'the same card element');
  assert.ok(q.querySelector('.qopt.sel'));
  await pushMessage({ ...row, blocks: [{ ...card, state: 'answered', card: { ...card.card, answers: [{ id: 'tone', value: 'bold' }] } }] });
  assert.ok(host.querySelector('.chat-q.is-answered .qopt.sel[data-value="bold"]'), 'answered: its pick shows');
  assert.equal(host.querySelector('[data-qpanel-submit]'), null, 'and no live buttons are left');
  await pushMessage({ ...row, blocks: [{ ...card, state: 'closed' }] });
  assert.equal(host.querySelector('.chat-q.is-closed .chat-rc-receipt')?.textContent, 'Not answered');
});
test('a snapshot of another build changes nothing', async () => {
  const { dock, host, tick } = await rigDock({ design: { status: 'building', currentBuild: 'b_1' }, messages: [assistantWith(ROUND_2)] });
  dock.pushDesignFrame({ type: 'design-snapshot', designId: DID, buildId: 'b_0', seq: 0, build: { status: 'done' }, questions: [] });
  await tick();
  assert.equal(host.querySelector('.dsc-back'), null, 'an older build\'s snapshot says nothing of this round');
});
test('initial: the first message and its files go up once, and nothing comes back; a dock destroyed before its thread loads sends nothing', async () => {
  const file = { name: 'logo.png', bytes: 3, dataBase64: 'UE5H', attKind: 'image', mime: 'image/png' };
  const { host, posts, givenBack, tick } = await rigDock({ initial: { text: 'A page', files: [file, { name: 'no-bytes.png' }] } }); await tick();
  assert.deepEqual(posts.filter((p) => /\/messages$/.test(p.url)).map((p) => [p.body.text, p.body.attachments]), [['A page', [{ name: 'logo.png', dataBase64: 'UE5H' }]]]);
  assert.deepEqual([givenBack, host.querySelector('.dsc-note').hidden], [[], true]);
  const gone = await rigDock({ initial: { text: 'A page', files: [] }, destroyNow: true }); await gone.tick();
  assert.deepEqual([gone.posts, gone.givenBack], [[], []]);
});
test('a pin on the first message goes up with it and is cleared from dock and stage once it is in; a refusal keeps it', async () => {
  const pinNow = { id: 'hero', path: 'main > h1', tag: 'h1', text: 'Hi', html: '<h1>' };
  const sent = await rigDock({ initial: { text: 'A page', files: [] }, pinNow }); await sent.tick();
  assert.deepEqual(sent.posts.filter((p) => /\/messages$/.test(p.url)).map((p) => p.body.design.pins.map((x) => x.id)), [['hero']]);
  assert.deepEqual([sent.host.querySelectorAll('.dsc-pin').length, sent.unpins], [0, [['hero', 'main > h1']]]);
  const refused = await rigDock({ initial: { text: 'A page', files: [] }, pinNow, refuse: 'Not now.' }); await refused.tick();
  assert.deepEqual([refused.host.querySelectorAll('.dsc-pin').length, refused.unpins], [1, []]);
});

test('a refused first message gives its words back to the chat\'s composer, and the note says why', async () => {
  const { host, givenBack, tick } = await rigDock({ initial: { text: 'A page', files: [] }, refuse: 'You have not added your key yet.' }); await tick();
  assert.deepEqual(givenBack, ['A page']);
  assert.equal(host.querySelector('.dsc-note').textContent, 'You have not added your key yet.');
});
test('the focus never falls to the page: the last pin\'s ×, a closed question and a viewer whose tile is gone hand it to the thread', async () => {
  const pictures = createPictureLog({ designId: DID });
  const r = await rigDock({ design: { status: 'building', currentBuild: 'b_1' }, pictures });
  const { dock, host, doc, win, tick } = r;
  const thread = host.querySelector('.dsc-thread');
  const x = () => host.querySelector('.dsc-pin-x');
  dock.addPin({ id: 'hero', path: 'p', tag: 'h1', text: 't', html: 'h' });
  dock.addPin({ id: 'price', path: 'p', tag: 'h2', text: 't', html: 'h' });
  x().focus(); x().click();
  assert.equal(doc.activeElement, x(), 'the × now in its place');
  x().click();
  assert.equal(doc.activeElement, thread, 'the last pin went');
  const card = await askedBy9(r);
  card.querySelector('.qopt').focus();
  dock.pushDesignFrame({ type: 'design-agent', designId: DID, buildId: 'b_1', agentId: 'a_9', status: 'writing' }); await tick();
  assert.equal(card.isConnected, false);
  assert.equal(doc.activeElement, thread, 'the question closed under the focus');
  const f = { designId: DID, buildId: 'b_1', round: 1 };
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'building', kind: 'first', waiting: 0 });
  const made = { ...f, type: 'design-picture', id: 1, name: 'hero-studio', shape: 'wide', state: 'made', prompt: 'p', file: 'assets/made/hero-studio.png', w: 384, h: 256, model: 'm', costUsd: 0.04, ms: 5 };
  pictures.push(made); dock.pushDesignFrame(made); await tick();
  const tile = host.querySelector('.dsc-build button.dsc-pic');
  tile.focus(); tile.click();
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'done', kind: 'first', waiting: 0 }); await tick();
  assert.equal(tile.isConnected, false);
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.deepEqual([doc.querySelector('.dz-pic-modal'), doc.activeElement === thread], [null, true]);
});

// 2026-11-10: design_questions' `fields` shape. The card is the ask-forms renderer inside the ask-card grammar.
const FORM = {
  answerSchema: { type: 'object', required: ['name', 'tone'], properties: {
    name: { type: 'string', maxLength: 2000 }, tone: { type: 'string', enum: ['calm', 'bold'] }, dark: { type: 'boolean', default: false } } },
  layout: [
    { widget: 'text', field: 'name', label: 'Product name' },
    { widget: 'select', field: 'tone', label: 'Tone', labels: { calm: 'Calm', bold: 'Bold' } },
    { widget: 'toggle', field: 'dark', label: 'Dark theme' },
    { widget: 'callout', text: 'You can change this later.', tone: 'info' },
  ],
};
test('a fields card: components in the ask-card grammar; local marks before it posts; then the values go up', async () => {
  const { host, win, posts, tick } = await rigDock({ messages: [assistantWith(
    { kind: 'card', id: 'card_00000009', state: 'asking', card: { type: 'design-questions', heading: 'A few things', form: FORM } })] });
  const card = host.querySelector('section.chat-rc-q.dsc-form');
  assert.equal(card.querySelector('.chat-rc-q-head').textContent, 'A few things');
  assert.ok(card.querySelector('.qpanel[data-kind="form"] .af-form'), 'the ask-forms tree, in a panel');
  assert.equal(card.querySelector('.qanswered').textContent, '0 of 2 answered');
  const go = card.querySelector('[data-qpanel-submit]');
  go.click();
  await tick();
  assert.equal(posts.filter((p) => /\/cards\//.test(p.url)).length, 0, 'nothing posted while a required field is empty');
  assert.ok([...card.querySelectorAll('.af-err')].some((n) => !n.hidden), 'the empty required fields are marked');
  const name = card.querySelector('input[type="text"], input:not([type])');
  name.value = 'Worca';
  name.dispatchEvent(new win.Event('input', { bubbles: true }));
  [...card.querySelectorAll('.af-choice, .seg button, button')].find((b) => /Calm/.test(b.textContent)).click();
  await tick();
  assert.equal(card.querySelector('.qanswered').textContent, '2 of 2 answered');
  go.click();
  await tick();
  assert.deepEqual(posts.at(-1), { url: '/api/ask/threads/ask_00000001/cards/card_00000009', body: { answers: { name: 'Worca', tone: 'calm', dark: false } } });
});
test('an answered fields card stays with what was given, read-only, no footer; a closed one is one line', async () => {
  const { host } = await rigDock({ messages: [assistantWith(
    { kind: 'card', id: 'card_00000010', state: 'answered', card: { type: 'design-questions', heading: 'A few things', form: FORM, answers: { name: 'Worca', tone: 'bold', dark: true } } },
    { kind: 'card', id: 'card_00000011', state: 'closed', card: { type: 'design-questions', heading: 'More', form: FORM } })] });
  const [done, closed] = host.querySelectorAll('section.chat-rc-q');
  assert.ok(done.classList.contains('is-answered'));
  assert.ok(done.querySelector('.af-form.af-readonly'));
  assert.equal(done.querySelector('[data-qpanel-submit]'), null);
  assert.equal(done.querySelector('input').value, 'Worca');
  assert.equal(closed.querySelector('.chat-rc-receipt').textContent, 'Not answered');
});

test('Pictures in the dock: asked for when the dock is made and at each open, read from the design row, a change is remembered on the design, a refusal flips back and says why', async () => {
  const images = { configured: true, settable: true, keyMissing: false, model: 'gpt-image-2.6-flare' };
  const { host, posts, tick, imagesGets } = await rigDock({ design: { pictures: true }, images });
  await tick();
  assert.deepEqual([host.querySelector('.dz-pics').hidden, host.querySelector('.dz-pics-on').hidden, imagesGets()], [false, false, 1]);
  host.querySelector('.dz-set-btn').click(); await tick();
  assert.equal(imagesGets(), 2);
  const sw = host.querySelector('.dz-pics-on input[role=switch]');
  assert.equal(sw.checked, true);
  sw.click(); sw.click();                                // the second press finds the switch held: no second PATCH
  assert.equal(sw.disabled, true, 'held while the PATCH is out');
  await tick();
  assert.deepEqual(posts.filter((p) => p.method === 'PATCH'), [{ url: `/api/design/${DID}`, method: 'PATCH', body: { pictures: false } }]);
  assert.deepEqual([sw.checked, sw.disabled, host.querySelector('.dsc-note').hidden], [false, false, true], 'a saved change stays and frees the switch');
  // A refusal flips back, says why and frees the switch: the route's own words (routes.mjs ≈96), the status when the
  // body has none, and a request that never got an answer.
  for (const [o, words] of [[{ patchError: 'design not found' }, 'design not found'], [{ patchStatus: 502 }, 'The Pictures switch was not saved (HTTP 502).'],
    [{ patchThrow: true }, `The Pictures switch may not have been saved. ${UNREACHABLE_DETAIL}`]]) {
    const r = await rigDock({ design: { pictures: false }, images, ...o });
    const sw2 = r.host.querySelector('.dz-pics-on input[role=switch]');
    sw2.click();
    assert.equal(sw2.disabled, true, `${words}: held while the PATCH is out`);
    await r.tick();
    assert.deepEqual([sw2.checked, sw2.disabled, r.host.querySelector('.dsc-note').textContent], [false, false, words]);
  }
});

// The gear's Sound row (SPEC U6): after the Pictures row with its own divider, for a video where sound is available.
const ON_CALM = { on: true, voice: { id: 'mock-voice-1', name: 'Ana' }, music: { kind: 'calm' } };
const VIDEO = { kind: 'video' };
const soundBody = (sound) => ({ available: true, sound, tracks: null });
/** The row as a person sees it: [its divider shown, the row shown, label, summary, button]. */
function soundSeen(host) {
  const row = host.querySelector('.dz-sound-row');
  return [!row.previousElementSibling.hidden, !row.hidden, row.querySelector('.switch-label').textContent,
    row.querySelector('.dz-sound-sum').textContent, row.querySelector('.dz-sound-change').textContent];
}

test('the gear\'s Sound row: after the Pictures row with its own divider, the design\'s sound in one line, asked for when the dock is made and at each open', async () => {
  const { host, tick, soundGets } = await rigDock({ design: VIDEO, sound: soundBody(ON_CALM), images: { configured: true, model: 'gpt-image-2.6-flare' } });
  const kids = [...host.querySelector('.dz-set-pop').children];
  const row = host.querySelector('.dz-sound-row');
  assert.deepEqual([kids.at(-1) === row, kids.at(-2).className, kids.at(-3).classList.contains('dz-pics')], [true, 'ask-pop-divider', true]);
  assert.deepEqual(soundSeen(host), [true, true, 'Sound', 'Ana · Calm', 'Change']);
  const change = row.querySelector('.dz-sound-change');
  assert.deepEqual([change.tagName, change.type, change.classList.contains('btn-quiet')], ['BUTTON', 'button', true]);
  assert.equal(soundGets(), 1);
  host.querySelector('.dz-set-btn').click(); await tick();
  assert.equal(soundGets(), 2);
});
test('the Sound row reads Off with no sound; it and its divider stay hidden when sound is not available, on an odd answer, and for another kind, which asks nothing', async () => {
  const off = await rigDock({ design: VIDEO, sound: soundBody(null) });
  assert.deepEqual(soundSeen(off.host), [true, true, 'Sound', 'Off', 'Change']);
  const offToo = await rigDock({ design: VIDEO, sound: soundBody({ ...ON_CALM, on: false }) });
  assert.equal(offToo.host.querySelector('.dz-sound-sum').textContent, 'Off');
  for (const body of [{ available: false, sound: ON_CALM, tracks: null }, { config: { projects: [] } }, null]) {
    const r = await rigDock({ design: VIDEO, sound: body });
    assert.deepEqual(soundSeen(r.host).slice(0, 2), [false, false], JSON.stringify(body));
  }
  const web = await rigDock({ sound: soundBody(ON_CALM) });
  web.host.querySelector('.dz-set-btn').click(); await web.tick();
  assert.deepEqual([...soundSeen(web.host).slice(0, 2), web.soundGets()], [false, false, 0]);
});
test('the Sound row keeps its last good answer through a failed request, paints only the newest answer, and hides on available: false', async () => {
  const r = await rigDock({ design: VIDEO, sound: soundBody(ON_CALM) });
  const gear = r.host.querySelector('.dz-set-btn');
  const toggle = async () => { gear.click(); await r.tick(); };
  for (const fail of [(reply) => reply(500, { error: 'boom' }), () => { throw new TypeError('Failed to fetch'); }, (reply) => reply(200, { config: { projects: [] } })]) {
    r.setSound(fail);
    await toggle(); await toggle();                      // open (asks), close
    assert.deepEqual(soundSeen(r.host), [true, true, 'Sound', 'Ana · Calm', 'Change']);
  }
  let release = null;
  r.setSound((reply) => new Promise((res) => { release = () => res(reply(200, soundBody(null))); }));
  await toggle();                                        // open: the ask is held
  r.setSound(soundBody({ ...ON_CALM, voice: { id: 'mock-voice-2', name: 'Ben' } }));
  await toggle(); await toggle();                        // close, open: a newer ask, answered
  assert.equal(r.host.querySelector('.dz-sound-sum').textContent, 'Ben · Calm');
  release(); await r.tick();
  assert.equal(r.host.querySelector('.dz-sound-sum').textContent, 'Ben · Calm', 'the older answer, landing last, is dropped');
  r.setSound({ available: false, sound: null, tracks: null });
  await toggle(); await toggle();                        // close, open
  assert.deepEqual(soundSeen(r.host).slice(0, 2), [false, false]);
});
test('Change posts once, held while out: a 201 closes the popover, a 409 closes it with the route\'s words in the note, anything else names the status', async () => {
  const r = await rigDock({ design: VIDEO, sound: soundBody(ON_CALM) });
  r.host.querySelector('.dz-set-btn').click(); await r.tick();
  const pop = r.host.querySelector('.dz-set-pop');
  assert.equal(pop.hidden, false);
  const btn = r.host.querySelector('.dz-sound-change');
  btn.click();
  btn.dispatchEvent(new r.win.Event('click'));           // a second press while the first is out: a plain Event reaches a disabled button
  assert.equal(btn.disabled, true, 'held while the POST is out');
  await r.tick();
  assert.deepEqual(r.posts.filter((p) => /\/sound\/ask$/.test(p.url)), [{ url: `/api/design/${DID}/sound/ask`, body: {} }]);
  assert.deepEqual([pop.hidden, btn.disabled, r.host.querySelector('.dsc-note').hidden], [true, false, true]);
  assert.deepEqual(r.posts.filter((p) => p.method === 'PATCH'), [], 'the Sound row never PATCHes the design');
  for (const [soundAsk, words, closes] of [
    [{ status: 409, body: { error: 'A sound card is already open in the chat.' } }, 'A sound card is already open in the chat.', true],
    [{ status: 409, body: {} }, 'Sound was not opened (HTTP 409).', true],
    [{ status: 500, body: { error: 'boom' } }, 'Sound was not opened (HTTP 500).', false],
    ['throw', `Sound may not have been opened. ${UNREACHABLE_DETAIL}`, false],
  ]) {
    const x = await rigDock({ design: VIDEO, sound: soundBody(null), soundAsk });
    x.host.querySelector('.dz-set-btn').click(); await x.tick();
    x.host.querySelector('.dz-sound-change').click(); await x.tick();
    const note = x.host.querySelector('.dsc-note');
    assert.deepEqual([x.host.querySelector('.dz-set-pop').hidden, note.hidden, note.textContent, x.host.querySelector('.dz-sound-change').disabled],
      [closes, false, words, false], words);
  }
});

test('while a round runs its pictures land at the end of the thread: a quiet tile first, the picture once it lands', async () => {
  const pictures = createPictureLog({ designId: DID });
  const { host, dock, tick } = await rigDock({ design: { status: 'planning', currentBuild: 'b_1' }, messages: [], pictures });
  const f = { designId: DID, buildId: 'b_1' };
  const feed = (fr) => { pictures.push(fr); dock.pushDesignFrame(fr); };   // the view's order (pushFrame)
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'planning', round: 1, kind: 'first', waiting: 0 });
  const making = { ...f, type: 'design-picture', round: 1, name: 'hero-studio', shape: 'wide', state: 'making', prompt: 'p' };
  feed(making); await tick();
  assert.equal(host.querySelector('.dsc-act-l').textContent, 'Making a picture: hero-studio…');
  assert.ok(host.querySelector('.dsc-build .dsc-pics .dsc-pic.is-wide.is-making'));
  feed({ ...making, id: 1, state: 'made', file: 'assets/made/hero-studio.png', w: 384, h: 256, model: 'gpt-image-2.6-flare', costUsd: 0.04, ms: 5 }); await tick();
  assert.equal(host.querySelector('.dsc-build .dsc-pic.is-making'), null);
  assert.equal(host.querySelector('.dsc-build button.dsc-pic img').getAttribute('src'), `/api/design/${DID}/pictures/1`);
  feed({ ...making, id: 2, state: 'made', file: 'assets/made/hero-studio.png', w: 384, h: 256, model: 'gpt-image-2.6-flare', costUsd: 0.04, ms: 6 }); await tick();
  assert.match(host.querySelector('.dsc-build button.dsc-pic img').getAttribute('src'), /\/pictures\/2$/, 'a remake in a live round repaints the tile');
});
test('a round that goes live or pauses moves its pictures with no line and no picture frame', async () => {
  const pictures = createPictureLog({ designId: DID });
  pictures.load([{ id: 1, buildId: 'b_1', round: 1, name: 'hero-studio', shape: 'wide', state: 'made', prompt: 'p', file: 'assets/made/hero-studio.png',
    w: 384, h: 256, model: 'gpt-image-2.6-flare', costUsd: 0.04, ms: 5, reason: null, createdAt: '2026-11-11T10:00:01.000Z' }]);
  const { host, dock, tick } = await rigDock({ design: { status: 'building', currentBuild: 'b_1' }, messages: [], pictures });
  assert.equal(host.querySelector('.dsc-build'), null, 'no round is live yet');
  const f = { designId: DID, buildId: 'b_1', type: 'design-build', round: 1, kind: 'first', waiting: 0 };
  dock.pushDesignFrame({ ...f, status: 'building' }); await tick();
  assert.equal(host.querySelectorAll('.dsc-build .dsc-pic').length, 1, 'the live round shows its picture at the end of the thread');
  dock.pushDesignFrame({ ...f, status: 'paused' }); await tick();
  assert.equal(host.querySelector('.dsc-build'), null, 'a paused round takes its pictures out of the feed');
});
test('a live tile opens the viewer, one at a time; Escape gives the focus to the tile painted in its place; the dock going away closes it and moves no focus', async () => {
  const pictures = createPictureLog({ designId: DID });
  let unsubs = 0;
  const subscribe = pictures.subscribe;
  pictures.subscribe = (fn) => { const off = subscribe(fn); return () => { unsubs += 1; off(); }; };
  const { host, doc, win, dock, tick } = await rigDock({ design: { status: 'building', currentBuild: 'b_1' }, messages: [], pictures });
  const f = { designId: DID, buildId: 'b_1' };
  const feed = (fr) => { pictures.push(fr); dock.pushDesignFrame(fr); };
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'building', round: 1, kind: 'first', waiting: 0 });
  const made = { ...f, type: 'design-picture', round: 1, id: 1, name: 'hero-studio', shape: 'wide', state: 'made', prompt: 'p',
    file: 'assets/made/hero-studio.png', w: 384, h: 256, model: 'gpt-image-2.6-flare', costUsd: 0.04, ms: 5 };
  feed(made); await tick();
  const tile = host.querySelector('.dsc-build button.dsc-pic');
  tile.click();
  tile.click();
  assert.equal(doc.querySelectorAll('.dz-pic-modal').length, 1, 'one viewer at a time');
  feed({ ...made, id: 2, ms: 6 }); await tick();
  const twin = host.querySelector('.dsc-build button.dsc-pic');
  assert.notEqual(twin, tile, 'the remake painted the tile again');
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.deepEqual([doc.querySelector('.dz-pic-modal'), doc.activeElement], [null, twin]);
  twin.click();
  let focused = 0;
  twin.addEventListener('focus', () => { focused += 1; });
  dock.destroy();
  assert.deepEqual([doc.querySelector('.dz-pic-modal'), focused, unsubs], [null, 0, 1]);
});

const ROUND = { kind: 'card', id: 'card_1', state: 'done', card: { type: 'design-round', round: 1, kind: 'first', baseVersion: 0, agents: 4, elapsedMs: 220000, costUsd: 1.37, costKnown: true } };
const rowOf = (name, shape, id, o = {}) => ({ id, buildId: 'b_1', round: 1, name, shape, state: 'made', prompt: `${name} scene`, file: `assets/made/${name}.png`,
  w: 384, h: 256, model: 'gpt-image-2.6-flare', costUsd: 0.04, ms: 5, reason: null, createdAt: `2026-11-11T10:00:0${id}.000Z`, ...o });
const loaded = (...rows) => { const p = createPictureLog({ designId: DID }); p.load(rows); return p; };
const FAILED = rowOf('odd-one', 'square', 3, { state: 'failed', file: null, w: null, h: null, costUsd: null, reason: 'the image service refused this description: mock' });
/** The names on the tiles under a round's receipt row, or null while its card is the row alone. */
const tilesUnder = (cardHost) => {
  const box = cardHost.querySelector('.dsc-round-box');
  return box ? [...box.querySelectorAll('.dsc-pics .dsc-pic')].map((n) => n.textContent) : null;
};

test('after the round: its made pictures sit under its receipt row, a failed ask has no tile; a round with none is the row alone', async () => {
  const { cardHost } = await rigDock({ pictures: loaded(rowOf('hero-studio', 'wide', 1), rowOf('team-mood', 'square', 2), FAILED), messages: [assistantWith(ROUND, ROUND_2)] });
  assert.deepEqual([...cardHost('card_1').querySelector('.dsc-round-box').children].map((n) => n.className), ['dsc-round dz-reply dz-reply-meta', 'dsc-pics']);
  assert.deepEqual(tilesUnder(cardHost('card_1')), ['hero-studio', 'team-mood']);
  assert.deepEqual([tilesUnder(cardHost('card_2')), cardHost('card_2').firstElementChild.className], [null, 'dsc-round dz-reply dz-reply-meta']);
});
test('a live round keeps its pictures in the feed; when it ends they move under its receipt row', async () => {
  const { host, dock, tick, cardHost } = await rigDock({ design: { status: 'building', currentBuild: 'b_1' }, pictures: loaded(rowOf('hero-studio', 'wide', 1)), messages: [assistantWith({ ...ROUND, state: 'running' })] });
  const f = { designId: DID, buildId: 'b_1', type: 'design-build', round: 1, kind: 'first', waiting: 0 };
  dock.pushDesignFrame({ ...f, status: 'building' }); await tick();
  assert.deepEqual([tilesUnder(cardHost('card_1')), host.querySelectorAll('.dsc-build .dsc-pic').length], [null, 1]);
  dock.pushDesignFrame({ ...f, status: 'done' }); await tick();
  assert.deepEqual([tilesUnder(cardHost('card_1')), host.querySelector('.dsc-build')], [['hero-studio'], null]);
});
test('a tile under a receipt row opens the viewer; Escape gives the focus back to the tile, which a repaint kept', async () => {
  const { host, doc, win, dock, tick } = await rigDock({ pictures: loaded(rowOf('hero-studio', 'wide', 1)), messages: [assistantWith(ROUND)] });
  const tile = host.querySelector('button.dsc-pic');
  tile.click();
  assert.equal(doc.querySelector('.dz-pic-modal h2').textContent, 'hero-studio');
  dock.pushAskFrame({ type: 'ask-title', threadId: 'ask_00000001', title: 'x' }); await tick();
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.deepEqual([doc.querySelector('.dz-pic-modal'), doc.activeElement === tile], [null, true]);
});
test('a picture row that lands after the round draws its receipt again with the tile', async () => {
  const pictures = loaded();
  const { cardHost, tick } = await rigDock({ pictures, messages: [assistantWith(ROUND)] });
  assert.equal(tilesUnder(cardHost('card_1')), null, 'no picture yet: the row alone');
  pictures.load([rowOf('hero-studio', 'wide', 1, { costUsd: null }), FAILED]);
  await tick();
  assert.deepEqual(tilesUnder(cardHost('card_1')), ['hero-studio']);
});
test('while round 2 runs, round 1 keeps its tiles', async () => {
  const pictures = loaded(rowOf('hero-studio', 'wide', 1));
  const { host, dock, tick, cardHost } = await rigDock({ design: { status: 'building', currentBuild: 'b_2' }, pictures,
    messages: [assistantWith(ROUND), assistantWith({ ...ROUND_2, state: 'running' })] });
  const f = { designId: DID, buildId: 'b_2' };
  dock.pushDesignFrame({ ...f, type: 'design-build', status: 'building', round: 2, kind: 'change', waiting: 0 });
  const making = { ...f, type: 'design-picture', round: 2, name: 'team-mood', shape: 'square', state: 'making', prompt: 'p' };
  pictures.push(making); dock.pushDesignFrame(making); await tick();
  assert.ok(host.querySelector('.dsc-build .dsc-pic.is-making'), 'round 2 is live: its quiet tile is in the feed');
  assert.deepEqual([tilesUnder(cardHost('card_1')), tilesUnder(cardHost('card_2'))], [['hero-studio'], null]);
});

// The sound cards (sound-card.mjs), drawn through `cached` by their state and step only, so a frame that changes
// `keyNeeded` keeps the pick and the typed key; replaced, dropped by the chat or taken down with the dock, a card stops
// its sample.
const SOUND_ASK = { kind: 'card', id: 'card_00000c01', state: 'asking', card: { type: 'design-sound', step: 'ask', designId: DID,
  heading: 'Sound for this video', summary: 'Sound for this video', keyNeeded: false, pending: { kind: 'design-start', brief: 'A film' } } };
const SOUND_PICK = { kind: 'card', id: 'card_00000c02', state: 'asking', card: { type: 'design-sound', step: 'pick', designId: DID,
  heading: 'Voice and music', summary: 'Voice and music', pending: null,
  voices: [{ id: 'mock-voice-1', name: 'Ana', about: 'Warm' }, { id: 'mock-voice-2', name: 'Ben', about: 'Low' }] } };
/** jsdom plays nothing: each play and pause gives the element its own `paused`; `played` lists the elements started. */
function playable(win) {
  const played = [];
  const own = (el, paused) => Object.defineProperty(el, 'paused', { value: paused, writable: true, configurable: true });
  win.HTMLMediaElement.prototype.play = function play() { own(this, false); played.push(this); return Promise.resolve(); };
  win.HTMLMediaElement.prototype.pause = function pause() { own(this, true); };
  return played;
}
const soundTile = (el, label) => [...el.querySelectorAll('.qopt')].find((t) => t.querySelector('.chat-q-opt-label').textContent === label);

test('a design-sound card renders in its host and answers through the card route', async () => {
  const { host, posts, tick } = await rigDock({ design: VIDEO, messages: [assistantWith(SOUND_ASK)] });
  const el = host.querySelector('section.chat-rc-q.chat-q');
  assert.equal(el.querySelector(':scope > h3.chat-rc-q-head').textContent, 'Sound for this video');
  soundTile(el, 'No').click();
  el.querySelector('.qpanel-foot > .btn-primary').click();
  await tick();
  assert.deepEqual(posts.at(-1), { url: '/api/ask/threads/ask_00000001/cards/card_00000c01', body: { answers: { sound: 'no' } } });
});
test('a sound card survives a message that changes only keyNeeded; a new state replaces it and disposes the old one', async () => {
  const row = assistantWith(SOUND_ASK);
  const { host, pushMessage } = await rigDock({ design: VIDEO, messages: [row] });
  const el = host.querySelector('section.chat-rc-q');
  soundTile(el, 'Yes').click();
  const push = (block) => pushMessage({ ...row, blocks: [block] });
  await push({ ...SOUND_ASK, card: { ...SOUND_ASK.card, keyNeeded: true } });
  assert.equal(host.querySelector('section.chat-rc-q'), el, 'the same card element');
  assert.ok(soundTile(el, 'Yes').classList.contains('sel'), 'the pick stays');
  let disposed = 0;
  const own = el.__dispose;
  el.__dispose = () => { disposed += 1; own(); };
  await push({ ...SOUND_ASK, state: 'answered', card: { ...SOUND_ASK.card, keyNeeded: true, pending: null, answers: { sound: 'yes' } } });
  const now = host.querySelector('section.chat-rc-q');
  assert.notEqual(now, el);
  assert.ok(now.classList.contains('is-answered'));
  assert.equal(disposed, 1, 'the replaced card was disposed');
});
test('a playing sample stops when its card is answered, when the chat drops the card, and when the dock is destroyed', async () => {
  const row = assistantWith(SOUND_PICK);
  const { host, win, pushMessage } = await rigDock({ design: VIDEO, messages: [row] });
  const played = playable(win);
  host.querySelector('.dsc-sound-play').click();
  const audio = played.at(-1);
  assert.deepEqual([audio.getAttribute('src'), audio.paused], ['/api/sound/voices/mock-voice-1/sample', false]);
  await pushMessage({ ...row, blocks: [{ ...SOUND_PICK, state: 'answered', card: { ...SOUND_PICK.card, answers: { voiceId: 'mock-voice-1', voiceName: 'Ana', music: { kind: 'calm' } } } }] });
  assert.equal(audio.paused, true, 'the answered block replaced the card');
  assert.equal(host.querySelector('.dsc-sound-said').textContent, 'Ana · Calm');

  for (const [stop, why] of [[(d) => d.dropCard(SOUND_PICK.id), 'no sample outlives its card'], [(d) => d.destroy(), 'no sample outlives the dock']]) {
    const next = await rigDock({ design: VIDEO, messages: [assistantWith(SOUND_PICK)] });
    const playedNext = playable(next.win);
    next.host.querySelectorAll('.dsc-sound-play')[1].click();
    const sample = playedNext.at(-1);
    assert.equal(sample.paused, false);
    stop(next.dock);
    assert.equal(sample.paused, true, why);
  }
});

// Several designs per chat: the mounted dock draws only its own design's cards.
test('paintCard declines a round card of another design (returns false, draws nothing) and draws its own', async () => {
  const { dock, doc } = await rigDock();
  const round = (designId) => ({ kind: 'card', id: `card_${designId.slice(-4)}`, state: 'done',
    card: { type: 'design-round', designId, round: 1, kind: 'first', baseVersion: 0, agents: 1, elapsedMs: 1, costUsd: 0, costKnown: true, summary: 's' } });
  const other = doc.createElement('div');
  assert.equal(dock.paintCard(other, round('d_00000000beef')), false);
  assert.equal(other.children.length, 0, 'nothing drawn');
  const own = doc.createElement('div');
  assert.notEqual(dock.paintCard(own, round(DID)), false);
  assert.deepEqual([...own.children].map((n) => n.className.split(' ')[0]), ['dsc-round', 'dsc-root'], 'its own round is drawn, with the plan and the build under it');
  const legacy = doc.createElement('div');
  assert.notEqual(dock.paintCard(legacy, { kind: 'card', id: 'card_0000a0a0', state: 'asking', card: { type: 'design-questions', heading: 'Pick', questions: [], summary: 'Pick' } }), false);
  assert.equal(legacy.children.length, 1, 'a card naming no design is drawn as before');
});
test('the plan and the build sit under the newest round\'s card; once the chat drops that card, under the one before, then in the dock\'s slot', async () => {
  const { dock, host, slot, cardHost, tick } = await rigDock({ messages: [assistantWith(ROUND), assistantWith(ROUND_2)] });
  const at = () => host.querySelector('.dsc-root').parentNode;
  assert.equal(at(), cardHost('card_2'));
  dock.dropCard('card_2'); await tick();
  assert.equal(at(), cardHost('card_1'));
  dock.dropCard('card_1'); await tick();
  assert.equal(at(), slot);
});
