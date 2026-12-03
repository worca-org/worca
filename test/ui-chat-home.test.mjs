// test/ui-chat-home.test.mjs — the Chat home over P1's [data-chat-home]: the hero around the hero slot, the feature
// block and presets, visits (only while the home shows), late answers from an old visit, the design verb, centring,
// and findFollowingThread.
import { test, afterEach } from 'node:test';
import { VERB_HOLD_MS, FADE_MS, HERO_VERBS } from '../ui/public/chat/home-verbs.mjs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { createChatHome, findFollowingThread, FOLLOW_SCAN_MAX } from '../ui/public/chat/home.mjs';

const trackDom = useDomRelease(afterEach);

const RUNS = (o = {}) => ({ live: [], finished: [], project: 'worca-cc', ...o });
const SHELL = (view) => `<!doctype html><html><body><section class="view" data-view="chat"><div class="chat-page" data-chat-page data-view="${view}">
  <div class="chat-convo"><header class="chat-head"><button type="button" data-ask-new-btn>+</button></header>
    <div class="chat-home" data-chat-home><div class="chat-hero-slot" data-chat-hero-slot>
      <div class="ask-composer"><div class="ask-composer-box"><div class="chat-composer-lead" data-chat-composer-lead></div><textarea class="ask-input"></textarea></div></div>
    </div></div>
    <div class="ask-transcript"></div><div class="chat-dock" data-chat-dock></div></div></div></section></body></html>`;

// holds: names of loaders whose answer the test releases itself (flags, pins, workflows, presets).
function setup({ view = 'home', runs = RUNS(), flags = null, level = 'expert', pins = undefined, holds = [], presets = null, reducedMotion = false } = {}) {
  const dom = trackDom(new JSDOM(SHELL(view), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  if (reducedMotion) window.matchMedia = (q) => ({ matches: /prefers-reduced-motion: reduce/.test(q), addEventListener() {}, removeEventListener() {} });
  const doc = window.document;
  const calls = [];
  const releases = {};
  const held = (name, value) => (holds.includes(name) ? new Promise((r) => { releases[name] = () => r(value); }) : Promise.resolve(value));
  const deps = {
    runs: () => runs,
    workflows: () => held('workflows', { list: [{ id: 'wf_pay', name: 'Payroll close' }] }),
    flags: () => held('flags', flags || { scripts: true, tasks: false }),
    pins: () => held('pins', pins === undefined ? ['wf_shape', 'wf_pay'] : pins),
    presets: () => held('presets', presets || { presets: [], target: null }),
    setIntent: (id, opts) => calls.push(opts === undefined ? ['setIntent', id] : ['setIntent', id, opts]),
    prefill: (text) => calls.push(['prefill', text]),
    focusComposer: () => calls.push(['focusComposer']),
    setDesignFormat: (k) => { calls.push(['setDesignFormat', k]); return true; },
    designOn: () => true,
    navigate: (hash) => calls.push(['navigate', hash]),
    addProject: () => calls.push(['addProject']),
    readinessCheck: () => calls.push(['readinessCheck']),
    project: () => 'demo',
    level: () => level,
  };
  const host = doc.querySelector('[data-chat-home]');
  const home = createChatHome({ doc, host, heroSlot: doc.querySelector('[data-chat-hero-slot]'), deps });
  return {
    window, doc, host, home, calls, releases,
    page: doc.querySelector('[data-chat-page]'), section: doc.querySelector('section[data-view="chat"]'),
  };
}
const settle = async (window, n = 4) => { for (let i = 0; i < n; i++) await new Promise((r) => window.setTimeout(r, 0)); };
const moreItems = (s) => {
  s.doc.querySelector('.chat-feat-more').dispatchEvent(new s.window.Event('click', { bubbles: true }));
  return [...s.doc.querySelectorAll('.menu [role=menuitem]')].map((b) => b.textContent);
};

test('the home holds the hero, the composer slot, the feature block and presets only (no promos, chip row or tabs)', async () => {
  const s = setup();
  await settle(s.window);
  assert.deepEqual([...s.host.children].map((c) => c.className), ['chat-home-title', 'chat-hero-slot', 'chat-home-body']);
  assert.equal(s.host.querySelector('h1.chat-home-title').getAttribute('aria-label'), 'What should worca do?');
  assert.ok(s.host.querySelector('[data-chat-hero-slot] > .ask-composer'), 'the composer stays where P1 put it');
  const body = s.host.querySelector('.chat-home-body');
  assert.deepEqual([...body.children].map((c) => c.className.split(' ')[0]), ['chat-feat', 'chat-home-presets']);
  for (const sel of ['.chat-home-promos', '.chat-home-actions', '.chat-home-tabs', '.chat-run-tile']) assert.equal(s.host.querySelector(sel), null, sel);
  assert.equal(s.host.querySelector('.chat-feat').getAttribute('aria-label'), 'Start something');
  s.home.destroy();
  assert.deepEqual([...s.host.children].map((c) => c.className), ['chat-hero-slot'], 'destroy takes back everything it added');
});

test('the host is never centred: the stack starts at the top', async () => {
  const s = setup();
  assert.ok(!s.host.classList.contains('is-centred'));
  s.home.destroy();
  assert.ok(!s.host.classList.contains('is-centred'));
});

test('a hidden Chat section is not a visit: nothing loads until it shows', async () => {
  const s = setup({ view: 'thread' });
  await settle(s.window);
  assert.equal(moreItems(s).includes('Payroll close'), false);
  s.page.dataset.view = 'home';
  await settle(s.window);
  s.doc.querySelector('.menu')?.remove();
  s.section.classList.add('hidden');
  await settle(s.window);
  s.section.classList.remove('hidden');
  await settle(s.window);
  assert.ok(s.host.querySelector('.chat-feat'));
});

test('the verb follows the format: setDesignVerb names design, off gives the sentence back', async () => {
  const s = setup();
  await settle(s.window);
  const h1 = s.host.querySelector('h1.chat-home-title');
  s.home.setDesignVerb(true);
  assert.equal(h1.getAttribute('aria-label'), 'What should worca design?');
  assert.equal(h1.querySelector('.chat-home-verb-word').textContent, 'design');
  s.home.setDesignVerb(false);
  assert.equal(h1.getAttribute('aria-label'), 'What should worca do?');
});

test('an answer after leave is dropped (flags, pins, presets, each held)', async () => {
  const s = setup({ holds: ['flags', 'pins', 'workflows', 'presets'], flags: { scripts: false, tasks: false },
    presets: { presets: [{ id: 'rp_1', name: 'Nightly', scope: { kind: 'global' } }], target: null } });
  await settle(s.window);
  s.page.dataset.view = 'thread';
  await settle(s.window);
  // loadPins asks workflows() only after pins() answers, so its hold exists only once pins is released: release in
  // two rounds, or the old visit never reaches its token check.
  for (const name of ['flags', 'pins', 'presets']) s.releases[name]();
  await settle(s.window);
  assert.ok(s.releases.workflows, 'precondition: the workflow list was asked after the pins answered');
  s.releases.workflows();
  await settle(s.window);
  assert.equal(s.host.querySelector('.chat-home-presets').hidden, true, 'the late presets painted nothing');
  s.page.dataset.view = 'home';
  await settle(s.window);
  const items = moreItems(s);
  assert.ok(items.includes('Write a script'), 'the late flags (scripts off) were not applied');
  assert.ok(!items.includes('Payroll close'), 'the late pins were not applied');
});

test('a visit applies flags, pins and presets', async () => {
  const s = setup({ flags: { scripts: false, tasks: false }, presets: { presets: [{ id: 'rp_1', name: 'Nightly', scope: { kind: 'global' } }], target: null } });
  await settle(s.window);
  const items = moreItems(s);
  assert.ok(!items.includes('Write a script'));
  assert.ok(items.includes('Payroll close'));
  assert.equal(s.host.querySelector('.chat-home-presets').hidden, false);
});

test('a host scroll closes the open menu', async () => {
  const s = setup();
  await settle(s.window);
  moreItems(s);
  assert.ok(s.doc.querySelector('.menu'));
  s.host.dispatchEvent(new s.window.Event('scroll'));
  assert.equal(s.doc.querySelector('.menu'), null);
});

test('update({flags}) reaches the block; update() with anything else does nothing', async () => {
  const s = setup();
  await settle(s.window);
  s.home.update({ flags: { scripts: false, tasks: true } });
  const items = moreItems(s);
  assert.ok(!items.includes('Write a script') && items.includes('Find tasks'));
  s.doc.querySelector('.menu')?.remove();
  assert.doesNotThrow(() => { s.home.update(); s.home.update({ runs: {} }); });
  assert.equal(s.host.querySelectorAll('[role=tab]:not([hidden])').length, 4);
});

test('armFlip arms only on the home', async () => {
  const s = setup();
  await settle(s.window);
  s.page.dataset.view = 'thread';
  assert.equal(s.home.armFlip(), false);
});

test('findFollowingThread: chats that wait or follow a live run first, at most `max` snapshots, runId or pipelineId', async () => {
  const urls = [];
  const res = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
  const list = { threads: [
    { id: 'ask_00000001', runLinks: 0 },
    { id: 'ask_00000002', runLinks: 2, tracking: false },
    { id: 'ask_00000003', runLinks: 1, tracking: true },
    { id: 'ask_00000004', runLinks: 1, waiting: true },
  ] };
  const snaps = {
    ask_00000002: { runLinks: [{ runId: 'r1', pipelineId: 'p1' }] },
    ask_00000003: { runLinks: [{ runId: 'zz', pipelineId: 'other' }] },
    ask_00000004: { runLinks: [{ runId: 'yy', pipelineId: 'p7' }] },
  };
  const fetchFn = async (url) => {
    urls.push(url);
    if (url === '/api/ask/threads?limit=50') return res(list);
    const id = url.split('/').pop();
    return snaps[id] ? res(snaps[id]) : res({}, false);
  };
  assert.equal(await findFollowingThread(fetchFn, { runId: 'r1' }), 'ask_00000002');
  assert.deepEqual(urls, ['/api/ask/threads?limit=50', '/api/ask/threads/ask_00000004', '/api/ask/threads/ask_00000003', '/api/ask/threads/ask_00000002']);
  urls.length = 0;
  assert.equal(await findFollowingThread(fetchFn, { pipelineId: 'p7' }), 'ask_00000004');
  assert.equal(urls.length, 2);
  urls.length = 0;
  assert.equal(await findFollowingThread(fetchFn, { runId: 'nope' }, { max: 1 }), null);
  assert.equal(urls.length, 2, 'max caps the snapshot reads');
  assert.equal(await findFollowingThread(fetchFn, {}), null, 'no ids: no scan');
  assert.equal(await findFollowingThread(async () => { throw new Error('down'); }, { runId: 'r1' }), null);
  assert.equal(FOLLOW_SCAN_MAX, 8);
});


test('the hero: one steady sentence for screen readers; whole verbs fade one into the next, slowly, through create, design, research, fix, analyse, test, in a slot that never changes width; "do" with reduced motion', async () => {
  const s = setup();
  await settle(s.window);
  s.home.destroy();
  const due = [];
  const waits = [];
  const timers = { setInterval: () => 0, clearInterval() {}, setTimeout: (fn, ms) => { due.push(fn); waits.push(ms); return due.length; }, clearTimeout() {} };
  const home = createChatHome({ doc: s.doc, host: s.host, heroSlot: s.doc.querySelector('[data-chat-hero-slot]'), timers, deps: {
    runs: () => RUNS(), workflows: async () => ({ list: [] }), flags: async () => ({ scripts: true, tasks: false }),
    setIntent() {}, prefill() {}, navigate() {}, level: () => 'expert' } });
  const h1 = s.host.querySelector('h1.chat-home-title');
  const word = () => h1.querySelector('.chat-home-verb-word').textContent;
  const line = h1.querySelector('.chat-home-verb-line');
  assert.equal(h1.getAttribute('aria-label'), 'What should worca do?');
  assert.equal(h1.querySelector('.chat-home-verb').getAttribute('aria-hidden'), 'true');
  assert.equal(h1.querySelector('.chat-home-verb-size').textContent, 'research?', 'the slot is sized by the widest verb: the sentence never moves');
  assert.equal(h1.querySelector('.chat-home-cursor'), null, 'no blinking cursor');
  const states = [word()];
  for (let n = 0; n < 200 && states.filter((t) => t === HERO_VERBS[0]).length < 2; n += 1) {
    due.shift()();
    if (word() !== states.at(-1)) { states.push(word()); assert.equal(line.classList.contains('is-out'), false, 'a new verb shows faded in'); }
  }
  assert.deepEqual(states, [...HERO_VERBS, HERO_VERBS[0]], 'whole verbs only, each in turn, then round again');
  assert.ok(waits.every((ms) => ms === VERB_HOLD_MS || ms === FADE_MS) && waits.includes(FADE_MS), 'held, then faded');
  assert.ok(VERB_HOLD_MS >= 3000, 'each verb stays a few seconds');
  home.destroy();
  const r = setup({ reducedMotion: true });
  await settle(r.window);
  assert.equal(r.host.querySelector('.chat-home-verb-word').textContent, 'do', 'reduced motion: the plain sentence');
  r.home.destroy();
});

test("setVerb('design') stops the rotation and names the sentence; setVerb(null) restores it and rotates on the next start", async () => {
  const win = new JSDOM('<body></body>').window;
  const due = [];
  const clock = { setTimeout: (fn) => { due.push(fn); return fn; }, clearTimeout: (id) => { const i = due.indexOf(id); if (i >= 0) due.splice(i, 1); } };
  const { createHeroTitle } = await import('../ui/public/chat/home-verbs.mjs');
  const hero = createHeroTitle({ doc: win.document, win, clock });
  win.document.body.append(hero.el);
  const word = () => hero.el.querySelector('.chat-home-verb-word').textContent;
  hero.start();
  assert.equal(word(), HERO_VERBS[0]);
  hero.setVerb('design');
  assert.equal(word(), 'design');
  assert.equal(hero.el.getAttribute('aria-label'), 'What should worca design?');
  assert.equal(due.length, 0, 'setVerb cancelled the pending rotation');
  hero.start();
  assert.equal(word(), 'design', 'start() keeps a fixed verb');
  assert.equal(due.length, 0, 'and does not rotate');
  hero.setVerb(null);
  assert.equal(hero.el.getAttribute('aria-label'), 'What should worca do?');
  assert.equal(word(), HERO_VERBS[0], 'visit on: the rotation restarts');
  assert.equal(due.length, 1);
  hero.stop();
  hero.setVerb('design');
  hero.setVerb(null);
  assert.equal(word(), 'do', 'not on a visit: the plain sentence waits for start()');
});
