// test/chat-anchors.test.mjs — the chat's anchor track (ui/public/chat/anchors.mjs): which transcript items are anchors
// and how each reads, the track's geometry and keys, and the track's DOM (jsdom with stubbed layout).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { ANCHOR_TYPES, NOT_ANCHOR_TYPES, anchorOf, collectAnchors, trackGeometry, trackRoom, anchorKeyAction, stepTarget, mountAnchorTrack } from '../ui/public/chat/anchors.mjs';
import { cardTypeNames } from '../src/core/house-brief.mjs';
import { RUN_STATES } from '../src/shared/run-model.mjs';

const page = new JSDOM('<!doctype html><html><body></body></html>').window.document;
const node = (html = '<div></div>') => { const t = page.createElement('template'); t.innerHTML = html; return t.content.firstElementChild; };
const when = (iso) => (iso ? `at ${iso}` : '');
const of = (item) => anchorOf(item, { when });
const row = (over = {}) => ({ id: 'm1', role: 'assistant', text: '', blocks: [], status: 'done', createdAt: 't', ...over });
const card = (type, state, over = {}) => ({ kind: 'card', id: 'c1', state, card: { ...(type ? { type } : {}), ...over } });
const cardItem = (block, el = node()) => ({ kind: 'card', row: row(), block, el });
const runEl = (state, text) => node(`<div class="ask-card ask-rc"><div class="run-status" data-state="${state}" data-text="${text}"></div></div>`);

// ---- anchorOf ---------------------------------------------------------------------------------------------------

test('anchorOf: user: the first non-empty line, collapsed; "You · time"; no state mark', () => {
  const a = of({ kind: 'user', row: row({ id: 'u1', role: 'user', text: '\n\n  Fix   the\tlogin  \nsecond line' }), el: node() });
  assert.deepEqual([a.key, a.kind, a.tone, a.name, a.line, a.label, a.mark],
    ['u:u1', 'you', 'you', 'Fix the login', 'You · at t', 'Fix the login, You · at t', null]);
  assert.equal(of({ kind: 'user', row: row({ role: 'user', text: '  ' }), el: node() }).name, 'Your message');
  assert.equal(anchorOf({ kind: 'user', row: row({ role: 'user', text: 'x' }), el: node() }).line, 'You', 'no time, no dangling separator');
});

test('anchorOf: user: the name is the words the bubble shows, never the intent lead or the quoted block', async () => {
  const { intentText } = await import('../ui/public/chat/intent.mjs');
  const { formatQuotedMessage } = await import('../ui/public/pinpoint-model.mjs');
  const name = (text) => of({ kind: 'user', row: row({ role: 'user', text }), el: node() }).name;
  assert.equal(name(intentText('shape', 'A tea shop')), 'A tea shop');
  assert.equal(name(formatQuotedMessage({ text: 'old words', src: 'Run' }, 'Why this?')), 'Why this?');
  assert.equal(name(formatQuotedMessage({ text: 'old words' }, '')), 'Your message');
});

test('anchorOf: a synthetic row (a notice in a user row) is not an anchor, quiet or not', () => {
  for (const quiet of [true, false]) {
    const r = row({ role: 'user', text: 'The card was saved.', blocks: [{ kind: 'notice', synthetic: true, quiet, text: 'Saved' }] });
    assert.equal(of({ kind: 'user', row: r, el: node() }), null);
  }
});

test('anchorOf: run: tone follows .run-status data-state, line is its data-text', () => {
  const tones = { 'needs-you': 'wait', failed: 'fail', ready: 'ok', 'in-review': 'ok', merged: 'ok', working: 'other', paused: 'other', stopped: 'other' };
  for (const [state, tone] of Object.entries(tones)) {
    const a = of(cardItem(card('progress', 'tracked', { title: 'Add search' }), runEl(state, `${state} line`)));
    assert.deepEqual([a.key, a.kind, a.tone, a.name, a.line], ['c:c1', 'run', tone, 'Add search', `${state} line`], state);
    assert.deepEqual(a.mark, { state, ...RUN_STATES[state] }, state);
  }
});

test('anchorOf: run: before the first paint the line is the kind word, tone other, no mark', () => {
  const a = of(cardItem(card('progress', 'tracked', {})));
  assert.deepEqual([a.name, a.line, a.tone, a.mark], ['Run', 'Run', 'other', null]);
});

test('anchorOf: feature: named by the feature, "Feature" before the first paint', () => {
  const a = of(cardItem(card('progress', 'tracked', { title: 'Run 1', feature: { title: 'Billing' } })));
  assert.deepEqual([a.kind, a.name, a.line], ['feature', 'Billing', 'Feature']);
});

test('anchorOf: run: a started or failed-with-runId run proposal (no card type) is the run card', () => {
  for (const block of [card(null, 'started', { title: 'Add search' }), { ...card(null, 'failed', { title: 'Add search' }), runId: 'r1' }]) {
    const a = of(cardItem(block, runEl('working', 'Working · Plan')));
    assert.deepEqual([a.kind, a.name, a.line], ['run', 'Add search', 'Working · Plan'], block.state);
  }
});

test('anchorOf: proposal kinds: a run proposal (no card type)', () => {
  const p = of(cardItem(card(null, 'proposed', { brief: 'Add search' })));
  assert.deepEqual([p.kind, p.tone, p.name, p.line, p.mark], ['proposed', 'wait', 'Add search', 'Proposed', null]);
  const s = of(cardItem(card(null, 'scheduled', { title: 'Nightly' })));
  assert.deepEqual([s.tone, s.line], ['ok', 'Proposal']);
  const f = of(cardItem(card(null, 'failed', { title: 'Nightly' })));
  assert.deepEqual([f.kind, f.tone], ['failed', 'fail']);
});

test('anchorOf: proposal kinds: every proposing card type', () => {
  const types = ['pull-request', 'run-stop', 'changes', 'route', 'req-change', 'metrics', 'policy', 'proxy', 'away', 'schedule', 'model',
    'web', 'clone', 'project', 'workspace', 'actions', 'mcp', 'workflow', 'agent-draft', 'script-draft', 'script-approval', 'scope-switch', 'environment'];
  for (const type of types) {
    const a = of(cardItem(card(type, 'proposed', { summary: `About ${type}` })));
    assert.deepEqual([a && a.kind, a && a.tone, a && a.name, a && a.line, a && a.mark], ['proposed', 'wait', `About ${type}`, 'Proposed', null], type);
  }
  for (const state of ['applied', 'saved', 'started', 'scheduled', 'answered']) {
    const a = of(cardItem(card('model', state, {})));
    assert.deepEqual([a.tone, a.name, a.line], ['ok', 'Proposal', 'Proposal'], state);
  }
  assert.equal(of(cardItem(card('clone', 'cloning', {}))).tone, 'other');
});

test('anchorOf: workflow-build is a Plan, ship is a Ship with its state', () => {
  const plan = of(cardItem(card('workflow-build', 'proposed', { name: 'Review loop' })));
  assert.deepEqual([plan.kind, plan.tone, plan.name, plan.line, plan.mark], ['plan', 'wait', 'Review loop', 'Plan', null]);
  assert.equal(of(cardItem(card('workflow-build', 'saved', {}))).tone, 'ok');
  const ship = of(cardItem(card('ship', 'proposed', { title: 'Billing' })));
  assert.deepEqual([ship.kind, ship.tone, ship.name, ship.line], ['ship', 'wait', 'Billing', 'Ship']);
  assert.equal(ship.mark.state, 'needs-you');
  const done = of(cardItem(card('ship', 'applied', { feature: { title: 'Billing' } })));
  assert.deepEqual([done.tone, done.name, done.mark.state], ['ok', 'Billing', 'ready']);
});

test('anchorOf: question line Waiting for you · time, answered after', () => {
  const a = of(cardItem(card('question', 'proposed', { question: 'Which database?' })));
  assert.deepEqual([a.kind, a.tone, a.name, a.line, a.mark.state], ['question', 'wait', 'Which database?', 'Waiting for you · at t', 'needs-you']);
  const b = of(cardItem(card('question', 'answered', {})));
  assert.deepEqual([b.tone, b.name, b.line, b.mark.state], ['ok', 'Question', 'Answered · at t', 'ready']);
  const c = of(cardItem(card('question', 'closed', {})));
  assert.deepEqual([c.tone, c.line, c.mark], ['other', 'Not answered · at t', null]);
});

test('anchorOf: failure: a card in a failed state', () => {
  const a = of(cardItem(card('clone', 'failed', { summary: 'Clone repo' })));
  assert.deepEqual([a.kind, a.tone, a.name, a.line, a.mark.state], ['failed', 'fail', 'Clone repo', 'Failed · at t', 'failed']);
});

test('anchorOf: failure: a failed reply is a Failed anchor named by the notice, else the error line, else the stock words', () => {
  const item = (over) => ({ kind: 'reply-error', row: row({ id: 'a1', status: 'error', ...over }), el: node() });
  const n = of(item({ blocks: [{ kind: 'notice', text: 'The endpoint was unreachable.', errorClass: 'network' }], errorMessage: 'ECONNREFUSED' }));
  assert.deepEqual([n.key, n.kind, n.tone, n.name, n.line, n.mark.state],
    ['e:a1', 'failed', 'fail', 'The endpoint was unreachable.', 'Failed · at t', 'failed']);
  assert.equal(of(item({ errorMessage: '\nboom  happened\nstack' })).name, 'boom happened');
  assert.equal(of(item({})).name, 'This turn ended with an error.');
});

test('anchorOf: receipts, files, design cards, notices are not anchors', () => {
  for (const type of [...NOT_ANCHOR_TYPES, 'something-new']) {
    for (const state of ['proposed', 'failed']) assert.equal(of(cardItem(card(type, state, { title: 'x' }))), null, `${type} ${state}`);
  }
  assert.equal(of({ kind: 'notice', row: row(), el: node() }), null);
});

/** Every card type the app declares: what the repo's own scanner finds, plus the type constants of a file that
 *  registers a chat card. The track's own file is left out: it must not vouch for itself. */
function declaredCardTypes() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const found = new Set();
  for (const dir of ['src', 'ui']) {
    for (const rel of readdirSync(`${root}${dir}`, { recursive: true })) {
      const path = `${dir}/${String(rel).replaceAll('\\', '/')}`;
      if (!/\.(mjs|js)$/.test(path) || /\/(node_modules|vendor)\//.test(path)) continue;
      if (path === 'ui/public/chat/anchors.mjs' || path === 'src/core/house-brief.mjs') continue;
      const text = readFileSync(`${root}${path}`, 'utf8');
      for (const type of cardTypeNames(text)) found.add(type);
      if (text.includes('registerChatCard(')) for (const m of text.matchAll(/\b[A-Z_]+_TYPE = '([\w-]+)'/g)) found.add(m[1]);
    }
  }
  return [...found].sort();
}

test('every card type the app declares is marked an anchor or not, once', () => {
  assert.deepEqual([...ANCHOR_TYPES].filter((type) => NOT_ANCHOR_TYPES.has(type)), [], 'in both lists');
  assert.deepEqual([...ANCHOR_TYPES, ...NOT_ANCHOR_TYPES].sort(), declaredCardTypes(),
    'add a new card type to ANCHOR_TYPES or NOT_ANCHOR_TYPES in ui/public/chat/anchors.mjs, and drop a removed one');
});

test('anchorOf: declined cards drop off, and so does a "Not now" run proposal', () => {
  for (const type of [null, 'progress', 'question', 'model', 'ship', 'workflow-build']) {
    assert.equal(of(cardItem(card(type, 'declined', { title: 'x' }))), null, String(type));
    assert.equal(of(cardItem(card(type, 'dismissed', { title: 'x' }))), null, String(type));
  }
});

test('anchorOf: commands: 1 command / 3 commands, named by the first, toned by the views', () => {
  const cmd = (id, over = {}) => ({ kind: 'card', id, state: 'command', card: { type: 'command', blockId: id, command: `run ${id}`, summary: null, ...over } });
  const item = (blocks, views) => ({ kind: 'commands', row: row(), blocks, views, el: node() });
  const ok = { status: 'done', exitCode: 0 };
  const one = of(item([cmd('c1')], [null]));
  assert.deepEqual([one.key, one.kind, one.tone, one.name, one.line, one.mark], ['s:c1', 'commands', 'other', 'run c1', '1 command', null]);
  const three = of(item([cmd('c1', { summary: 'Install' }), cmd('c2'), cmd('c3')], [ok, ok, ok]));
  assert.deepEqual([three.name, three.line, three.tone, three.mark.state], ['Install', '3 commands', 'ok', 'ready']);
  const failed = of(item([cmd('c1'), cmd('c2')], [ok, { status: 'done', exitCode: 1 }]));
  assert.deepEqual([failed.tone, failed.mark.state], ['fail', 'failed']);
  assert.equal(of(item([cmd('c1'), cmd('c2')], [ok, { status: 'running' }])).tone, 'other');
});

test('collectAnchors keeps document order and drops the nulls', () => {
  const items = [
    { kind: 'user', row: row({ id: 'u1', role: 'user', text: 'one' }), el: node() },
    cardItem(card('receipt', 'applied')),
    cardItem(card('question', 'proposed', { question: 'two' })),
  ];
  assert.deepEqual(collectAnchors(items, { when }).map((a) => a.name), ['one', 'two']);
});

// ---- geometry and keys -------------------------------------------------------------------------------------------

test('trackGeometry places ticks by offset, never evenly, clamped to the track', () => {
  const g = trackGeometry({ offsets: [0, 100, 150, 990, 2000, -50], scrollTop: 0, scrollHeight: 1000, clientHeight: 200, trackHeight: 400 });
  assert.deepEqual(g.ticks, [0, 40, 60, 396, 398, 0]);
});

test('trackGeometry: band follows scrollTop and clientHeight, with a minimum height', () => {
  const at = (scrollTop, clientHeight, scrollHeight = 1000) => trackGeometry({ offsets: [], scrollTop, scrollHeight, clientHeight, trackHeight: 400 }).band;
  assert.deepEqual(at(0, 200), { top: 0, height: 80 });
  assert.deepEqual(at(500, 200), { top: 200, height: 80 });
  assert.deepEqual(at(0, 10, 100000), { top: 0, height: 8 });
  assert.deepEqual(at(0, 200, 0), { top: 0, height: 0 });
});

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const room = (over = {}) => trackRoom({ winWidth: 1200, convoRect: rect(100, 50, 1000, 700), scrollerRect: rect(100, 102, 1000, 560),
  colRect: rect(220, 102, 760, 2000), scrollbarW: 14, dockTop: 662, ...over });

test('trackRoom: just right of the column, relative to the conversation, down to above the dock', () => {
  assert.deepEqual(room(), { show: true, left: 892, top: 68, height: 536 });
});

test('trackRoom moves inward left of the scrollbar', () => {
  // 840 wide: the column ends 40px short of the scrollport's right edge, so 12px of gap would run under the bar.
  const r = room({ convoRect: rect(0, 0, 848, 700), scrollerRect: rect(0, 52, 848, 560), colRect: rect(44, 52, 760, 900) });
  assert.deepEqual([r.show, r.left], [true, 848 - 14 - 20 - 4]);
});

test('trackRoom hides at 760px and when the gutter cannot hold it, or the height is too small', () => {
  assert.deepEqual(room({ winWidth: 760 }), { show: false });
  assert.equal(room({ winWidth: 761 }).show, true);
  assert.deepEqual(room({ convoRect: rect(0, 0, 800, 700), scrollerRect: rect(0, 52, 800, 560), colRect: rect(20, 52, 760, 900) }), { show: false });
  assert.deepEqual(room({ dockTop: 102 + 16 + 8 + 47 }), { show: false });
  assert.equal(room({ dockTop: 102 + 16 + 8 + 48 }).height, 48);
});

test('anchorKeyAction: [ and ] only, never in a field or with a modifier', () => {
  assert.equal(anchorKeyAction({ key: '[' }), 'prev');
  assert.equal(anchorKeyAction({ key: ']' }), 'next');
  assert.equal(anchorKeyAction({ key: '[', inField: true }), null);
  for (const m of ['metaKey', 'ctrlKey', 'altKey']) assert.equal(anchorKeyAction({ key: ']', [m]: true }), null, m);
  assert.equal(anchorKeyAction({ key: 'a' }), null);
});

test('stepTarget: from the middle of the view, -1 past either end', () => {
  const offsets = [0, 300, 600, 900];
  const view = { mid: 400, top: 300, bottom: 500 };
  assert.equal(stepTarget(offsets, { ...view, dir: 1, last: null }), 2);
  assert.equal(stepTarget(offsets, { ...view, dir: -1, last: null }), 1);
  assert.equal(stepTarget(offsets, { mid: 950, top: 850, bottom: 1050, dir: 1, last: null }), -1);
  assert.equal(stepTarget(offsets, { mid: 0, top: 0, bottom: 100, dir: -1, last: null }), -1);
});

test('stepTarget: the last jump leads while it is on screen, and the middle rules once it is not', () => {
  const offsets = [0, 40, 600, 900];
  assert.equal(stepTarget(offsets, { mid: 100, top: 0, bottom: 200, dir: 1, last: 0 }), 1);
  assert.equal(stepTarget(offsets, { mid: 100, top: 0, bottom: 200, dir: -1, last: 1 }), 0);
  assert.equal(stepTarget(offsets, { mid: 100, top: 0, bottom: 200, dir: -1, last: 0 }), -1);
  assert.equal(stepTarget(offsets, { mid: 700, top: 600, bottom: 800, dir: 1, last: 0 }), 3);
});

// ---- the track's DOM ---------------------------------------------------------------------------------------------

const opened = [];
afterEach(() => { for (const t of opened.splice(0)) { t.track.destroy(); t.window.close(); } });

/** A 1000px chat in a 200px scrollport, `offsets.length` user messages at `offsets` (content px). */
function rig(offsets = [0, 300, 900], { winWidth = 1200, items = null } = {}) {
  const { window } = new JSDOM('<!doctype html><html><body></body></html>');
  const doc = window.document;
  Object.defineProperty(window, 'innerWidth', { value: winWidth, writable: true, configurable: true });
  const observers = [];
  window.ResizeObserver = class { constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; observers.push(this); }
    observe(t) { this.targets.push(t); } disconnect() { this.disconnected = true; this.targets = []; } };
  const host = doc.body.appendChild(doc.createElement('div'));
  const scroller = host.appendChild(doc.createElement('div'));
  const column = scroller.appendChild(doc.createElement('div'));
  const dock = host.appendChild(doc.createElement('div'));
  const layout = { dockTop: 662, scrollHeight: 1000 };
  host.getBoundingClientRect = () => rect(100, 50, 1000, 700);
  scroller.getBoundingClientRect = () => rect(100, 102, 1000, 560);
  column.getBoundingClientRect = () => rect(220, 102, 760, 1000);
  dock.getBoundingClientRect = () => rect(100, layout.dockTop, 1000, 88);
  Object.defineProperty(scroller, 'scrollHeight', { get: () => layout.scrollHeight, configurable: true });
  Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
  const writes = [];
  let top = 0;
  Object.defineProperty(scroller, 'scrollTop', { get: () => top, set: (v) => { writes.push(v); top = v; }, configurable: true });
  const msg = (offset, i) => {
    const el = column.appendChild(doc.createElement('div'));
    const it = { kind: 'user', row: row({ id: `u${i}`, role: 'user', text: `message ${i}` }), el, offset };
    el.getBoundingClientRect = () => rect(220, 102 + it.offset - top, 760, 20);
    return it;
  };
  const list = items ? items({ doc, column, rect, top: () => top }) : offsets.map(msg);
  const rafQueue = [];
  const revealed = [];
  const track = mountAnchorTrack({ doc, win: window, host, scroller, column, dock, items: () => list,
    reveal: (el) => revealed.push(el), when, now: () => 0, raf: (fn) => rafQueue.push(fn) });
  const flush = () => { while (rafQueue.length) rafQueue.shift()(); };
  const t = { window, doc, host, scroller, column, track, list, layout, observers, rafQueue, revealed, writes, flush,
    scrollTo: (v) => { top = v; }, add: (offset) => { list.push(msg(offset, list.length)); },
    ticks: () => [...track.el.querySelectorAll('button.chat-anchor')],
    card: () => track.el.querySelector('.chat-anchor-card'),
    over: (n) => n.dispatchEvent(new window.Event('pointerover', { bubbles: true })) };
  opened.push(t);
  track.refresh();
  flush();
  return t;
}

test('the track: a labelled group in the host with a hairline, a hidden band, named ticks placed by offset, one card', () => {
  const t = rig();
  assert.equal(t.track.el.parentNode, t.host);
  assert.deepEqual([t.track.el.className, t.track.el.getAttribute('role'), t.track.el.getAttribute('aria-label'), t.track.el.hidden],
    ['chat-anchors', 'group', 'Chat anchors', false]);
  assert.ok(t.track.el.querySelector('.chat-anchors-line'));
  assert.equal(t.track.el.querySelector('.chat-anchors-band').getAttribute('aria-hidden'), 'true');
  assert.deepEqual([t.track.el.style.left, t.track.el.style.top, t.track.el.style.height], ['892px', '68px', '536px']);
  const ticks = t.ticks();
  assert.deepEqual(ticks.map((b) => b.getAttribute('aria-label')), ['message 0, You · at t', 'message 1, You · at t', 'message 2, You · at t']);
  assert.deepEqual(ticks.map((b) => [b.type, b.dataset.tone, b.dataset.key]), [['button', 'you', 'u:u0'], ['button', 'you', 'u:u1'], ['button', 'you', 'u:u2']]);
  assert.deepEqual(ticks.map((b) => b.style.top), ['0px', `${Math.round(0.3 * 536)}px`, `${Math.round(0.9 * 536)}px`]);
  const cards = t.track.el.querySelectorAll('.pp-pop.chat-anchor-card');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute('role'), 'tooltip');
  assert.equal(t.track.cardOpen(), false);
});

test('fewer than 2 anchors hides the track, and so does a narrow window', () => {
  assert.equal(rig([0]).track.el.hidden, true);
  assert.equal(rig([]).track.el.hidden, true);
  const t = rig([0, 300], { winWidth: 700 });
  assert.equal(t.track.el.hidden, true);
  assert.equal(t.track.step(1), false, 'a hidden track does not step');
  t.window.innerWidth = 1200;
  t.track.refresh();
  t.flush();
  assert.equal(t.track.el.hidden, false);
});

test('refresh coalesces to one frame', () => {
  const t = rig();
  t.track.refresh(); t.track.refresh(); t.track.refresh();
  assert.equal(t.rafQueue.length, 1);
});

test('hover keeps tick nodes, shows one card level with the tick and to its left; leaving hides it', () => {
  const t = rig();
  const before = t.ticks();
  before[1].getBoundingClientRect = () => rect(992, 300, 20, 10);
  t.over(before[1]);
  const card = t.card();
  assert.equal(t.track.cardOpen(), true);
  assert.ok(card.classList.contains('is-open'));
  assert.equal(card.querySelector('.chat-anchor-name').textContent, 'message 1');
  assert.equal(card.querySelector('.chat-anchor-line').textContent, 'You · at t');
  assert.equal(card.querySelector('.status-dot'), null, 'a message has no state mark');
  assert.deepEqual([card.style.left, card.style.top], ['984px', '305px'], 'jsdom gives the card no box of its own');
  t.over(before[2]);
  assert.equal(card.querySelector('.chat-anchor-name').textContent, 'message 2');
  assert.deepEqual(t.ticks(), before, 'the same nodes');
  assert.ok(t.ticks().every((n, i) => n === before[i]));
  t.track.el.dispatchEvent(new t.window.Event('pointerleave'));
  assert.equal(t.track.cardOpen(), false);
});

test('focus shows the card, focusout hides it; Esc dismisses the card once', () => {
  const t = rig();
  t.ticks()[0].focus();
  assert.equal(t.track.cardOpen(), true);
  t.ticks()[0].blur();
  assert.equal(t.track.cardOpen(), false);
  t.over(t.ticks()[0]);
  assert.equal(t.track.dismiss(), true);
  assert.equal(t.track.cardOpen(), false);
  assert.equal(t.track.dismiss(), false);
});

test('the card shows the state mark and reads the line again when it opens', () => {
  const t = rig([], { items: ({ doc, column, rect: r }) => [0, 500].map((offset, i) => {
    const el = column.appendChild(doc.createElement('div'));
    el.innerHTML = '<div class="run-status" data-state="working" data-text="Working · Plan"></div>';
    el.getBoundingClientRect = () => r(220, 102 + offset, 760, 20);
    return { kind: 'card', row: row(), block: { kind: 'card', id: `c${i}`, state: 'tracked', card: { type: 'progress', title: `run ${i}` } }, el };
  }) });
  t.list[0].el.firstChild.dataset.text = 'Working · Review';
  t.over(t.ticks()[0]);
  assert.equal(t.card().querySelector('.chat-anchor-line').textContent, 'Working · Review');
  assert.equal(t.card().querySelector('.status-dot').dataset.state, 'working');
  assert.equal(t.ticks()[0].getAttribute('aria-label'), 'run 0, Working · Review');
});

test('a tick click reveals its element', () => {
  const t = rig();
  t.ticks()[2].click();
  assert.deepEqual(t.revealed, [t.list[2].el]);
  assert.deepEqual(t.writes, [], 'the track never writes scrollTop');
});

test('roving tabindex: one tab stop, nearest the middle of the view; the arrows move between ticks', () => {
  const t = rig([0, 300, 900]);
  const stops = () => t.ticks().map((b) => b.tabIndex);
  assert.deepEqual(stops(), [0, -1, -1]);
  t.scrollTo(250);
  t.track.paintBand();
  assert.deepEqual(stops(), [-1, 0, -1]);
  t.ticks()[1].focus();
  const arrow = (k) => { const e = new t.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); t.doc.activeElement.dispatchEvent(e); return e; };
  assert.equal(arrow('ArrowDown').defaultPrevented, true);
  assert.equal(t.doc.activeElement, t.ticks()[2]);
  assert.deepEqual(stops(), [-1, -1, 0]);
  arrow('ArrowDown');
  assert.equal(t.doc.activeElement, t.ticks()[2], 'stops at the end');
  arrow('ArrowUp'); arrow('ArrowUp');
  assert.equal(t.doc.activeElement, t.ticks()[0]);
  t.scrollTo(800);
  t.track.paintBand();
  assert.deepEqual(stops(), [0, -1, -1], 'the focused tick keeps the tab stop');
});

test('scroll moves only the band', () => {
  const t = rig();
  const band = () => t.track.el.querySelector('.chat-anchors-band').style;
  const before = t.ticks();
  const html = before.map((b) => `${b.style.top}|${b.getAttribute('aria-label')}`);
  assert.equal(band().top, '0px');
  t.scrollTo(500);
  t.track.paintBand();
  assert.equal(band().top, '268px');
  assert.equal(band().height, '107.2px');
  assert.ok(t.ticks().every((n, i) => n === before[i]));
  assert.deepEqual(t.ticks().map((b) => `${b.style.top}|${b.getAttribute('aria-label')}`), html);
  assert.deepEqual(t.writes, []);
});

test('ticks change only when the signature does, keyed: a kept anchor keeps its node, its focus and its card', () => {
  const t = rig();
  const before = t.ticks();
  t.track.refresh(); t.flush();
  assert.ok(t.ticks().every((n, i) => n === before[i]), 'same signature, same nodes');
  before[1].focus();
  t.add(950);
  t.layout.scrollHeight = 2000;
  t.track.refresh(); t.flush();
  const after = t.ticks();
  assert.equal(after.length, 4);
  assert.ok(before.every((n, i) => after[i] === n));
  assert.equal(after[1].style.top, `${Math.round(0.15 * 536)}px`);
  assert.equal(t.doc.activeElement, after[1]);
  assert.equal(t.track.cardOpen(), true);
  t.list.splice(1, 1);
  t.track.refresh(); t.flush();
  assert.deepEqual(t.ticks(), [after[0], after[2], after[3]]);
  assert.equal(t.track.cardOpen(), false, 'the card goes with its anchor');
});

test('step jumps to the next and previous anchor from the view, and from the last jump', () => {
  const t = rig([0, 40, 600, 900]);
  assert.equal(t.track.step(-1), true);
  assert.equal(t.revealed.at(-1), t.list[1].el, 'the last one above the middle (100)');
  assert.equal(t.track.step(-1), true);
  assert.equal(t.revealed.at(-1), t.list[0].el, 'from the last jump, still on screen');
  assert.equal(t.track.step(-1), false);
  assert.equal(t.track.step(1), true);
  assert.equal(t.revealed.at(-1), t.list[1].el);
  assert.deepEqual(t.writes, []);
});

test('a data-state change or a host resize refreshes the ticks', async () => {
  const t = rig();
  const ro = t.observers[0];
  assert.deepEqual(ro.targets, [t.host, t.scroller, t.column]);
  const dot = t.list[0].el.appendChild(t.doc.createElement('span'));
  await new Promise((r) => setTimeout(r, 0));
  t.flush();
  dot.setAttribute('data-state', 'failed');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(t.rafQueue.length, 1, 'the MutationObserver asked for a refresh');
  t.list[0].offset = 100;
  t.flush();
  assert.equal(t.ticks()[0].style.top, '54px');
  t.list[0].offset = 200;
  ro.cb([]);
  t.flush();
  assert.equal(t.ticks()[0].style.top, '107px', 'the ResizeObserver asked for a refresh');
});

test('destroy removes the track and disconnects both observers', async () => {
  const t = rig();
  t.track.destroy();
  assert.equal(t.track.el.isConnected, false);
  assert.equal(t.observers[0].disconnected, true);
  t.column.appendChild(t.doc.createElement('span')).setAttribute('data-state', 'x');
  await new Promise((r) => setTimeout(r, 0));
  t.track.refresh();
  assert.equal(t.rafQueue.length, 0);
});

test('mounts without ResizeObserver or MutationObserver', () => {
  const { window } = new JSDOM('<!doctype html><html><body></body></html>');
  const doc = window.document;
  const div = () => doc.body.appendChild(doc.createElement('div'));
  const track = mountAnchorTrack({ doc, win: { innerWidth: 1200 }, host: div(), scroller: div(), column: div(), dock: div(),
    items: () => [], reveal() {}, when, now: () => 0, raf: (fn) => fn() });
  track.refresh();
  assert.equal(track.el.hidden, true);
  track.destroy();
  window.close();
});
