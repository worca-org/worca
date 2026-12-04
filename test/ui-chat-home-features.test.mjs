// test/ui-chat-home-features.test.mjs — the Chat home's feature block: tabs, cards, run pickers, More actions.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import {
  FEATURE_TABS, FEATURE_CARDS, FEATURE_TAB_KEY, STARTER_PROMPTS, PICKER_MAX, createFeatureBlock, readFeatureTab, runMention,
  moreActionItems,
} from '../ui/public/chat/home-features.mjs';

const trackDom = useDomRelease(afterEach);
const made = [];
afterEach(() => { while (made.length) made.pop().destroy(); });

const mapStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
const throwing = { getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); } };

function setup({ storage = mapStorage(), designOn = true, level = 'expert', runs = { live: [], finished: [] }, project = 'demo' } = {}) {
  const dom = trackDom(new JSDOM('<!doctype html><body><div id="host"></div></body>', { pretendToBeVisual: true }));
  const doc = dom.window.document;
  const calls = [];
  const rec = (n) => (...a) => { calls.push([n, ...a]); };
  const deps = {
    setIntent: rec('setIntent'), prefill: rec('prefill'), focusComposer: rec('focusComposer'),
    setDesignFormat: (k) => { calls.push(['setDesignFormat', k]); return designOn; },
    designOn: () => designOn, level: () => level, addProject: rec('addProject'), readinessCheck: rec('readinessCheck'), project: () => project,
  };
  const block = createFeatureBlock({ doc, deps, getRuns: () => runs, storage });
  made.push(block);
  doc.getElementById('host').append(block.el);
  const click = (el) => el.dispatchEvent(new dom.window.Event('click', { bubbles: true }));
  const key = (el, k) => el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const card = (id) => block.el.querySelector(`[data-card="${id}"]`);
  const menuItems = () => [...doc.querySelectorAll('.menu [role=menuitem]')].map((b) => b.textContent);
  return { dom, doc, block, calls, click, key, card, menuItems, deps };
}
const tabsText = (s) => [...s.block.el.querySelectorAll('[role=tab]:not([hidden])')].map((t) => t.textContent);

test('four tabs in order, one selected, roving tabindex', () => {
  const s = setup();
  assert.deepEqual(tabsText(s), ['Build', 'Review', 'Design', 'Automate']);
  const sel = [...s.block.el.querySelectorAll('[role=tab]')].filter((t) => t.getAttribute('aria-selected') === 'true');
  assert.equal(sel.length, 1);
  assert.equal(sel[0].dataset.tab, 'build');
  assert.deepEqual([...s.block.el.querySelectorAll('[role=tab]')].map((t) => t.tabIndex), [0, -1, -1, -1]);
  assert.equal(s.block.el.getAttribute('aria-label'), 'Start something');
  assert.equal(s.block.el.querySelector('[role=tablist]').getAttribute('aria-label'), 'Start something');
  assert.equal(s.block.el.querySelector('#chat-feat-tab-build').getAttribute('aria-controls'), 'chat-feat-panel');
  assert.equal(s.block.el.querySelector('#chat-feat-panel').getAttribute('role'), 'tabpanel');
});

test('arrows wrap, Home / End jump; a key selects, focuses and writes storage', () => {
  const s = setup();
  const t = (n) => s.block.el.querySelector(`#chat-feat-tab-${n}`);
  s.key(t('build'), 'ArrowLeft');
  assert.equal(s.block.tab(), 'automate');
  assert.equal(s.doc.activeElement, t('automate'));
  s.key(t('automate'), 'ArrowRight');
  assert.equal(s.block.tab(), 'build');
  s.key(t('build'), 'End');
  assert.equal(s.block.tab(), 'automate');
  s.key(t('automate'), 'Home');
  assert.equal(s.block.tab(), 'build');
});

test('remembered tab: none → build; review stored → review; garbage → build; throwing storage → build and a click still switches', () => {
  assert.equal(readFeatureTab(mapStorage()), 'build');
  assert.equal(readFeatureTab(mapStorage({ [FEATURE_TAB_KEY]: 'review' })), 'review');
  assert.equal(readFeatureTab(mapStorage({ [FEATURE_TAB_KEY]: 'nope' })), 'build');
  assert.equal(readFeatureTab(throwing), 'build');
  const st = mapStorage();
  const s = setup({ storage: st });
  s.click(s.block.el.querySelector('#chat-feat-tab-review'));
  assert.equal(st.m.get(FEATURE_TAB_KEY), 'review');
  const s2 = setup({ storage: st });
  assert.equal(s2.block.tab(), 'review');
  const s3 = setup({ storage: throwing });
  s3.click(s3.block.el.querySelector('#chat-feat-tab-automate'));
  assert.equal(s3.block.tab(), 'automate');
  assert.ok(s3.card('track'));
});

test('design off: no Design tab; a stored design reads build and is not overwritten; turning it on shows it', () => {
  const st = mapStorage({ [FEATURE_TAB_KEY]: 'design' });
  assert.equal(readFeatureTab(st, { designOn: false }), 'build');
  const s = setup({ storage: st, designOn: false });
  assert.deepEqual(tabsText(s), ['Build', 'Review', 'Automate']);
  assert.equal(s.block.tab(), 'build');
  assert.equal(st.m.get(FEATURE_TAB_KEY), 'design');
  s.block.select('design');
  assert.equal(s.block.tab(), 'build');
  s.block.setDesignOn(true);
  assert.deepEqual(tabsText(s), ['Build', 'Review', 'Design', 'Automate']);
  assert.equal(s.block.tab(), 'design');
  s.block.setDesignOn(false);
  assert.equal(s.block.tab(), 'build');
});

test("each tab's cards: exact label, hint and order; one .chat-ic each; no img, no badge", () => {
  const s = setup();
  for (const t of FEATURE_TABS) {
    s.block.select(t);
    const cards = [...s.block.el.querySelectorAll('.chat-feat-card')];
    assert.deepEqual(cards.map((c) => c.dataset.card), FEATURE_CARDS[t].map((c) => c.id));
    cards.forEach((c, i) => {
      assert.equal(c.querySelector('.chat-feat-card-l').textContent, FEATURE_CARDS[t][i].label);
      assert.equal(c.querySelector('.chat-feat-card-h').textContent, FEATURE_CARDS[t][i].hint);
      assert.equal(c.querySelectorAll('.chat-ic').length, 1);
      assert.ok(c.querySelector('.chat-ic svg'));
    });
    assert.equal(s.block.el.querySelectorAll('img, .badge, .chat-home-act-badge').length, 0);
  }
  assert.deepEqual(FEATURE_CARDS.build.map((c) => c.label), ['New run', 'Shape a plan', 'Build workflow', 'Fix an issue', 'Research']);
  assert.deepEqual(FEATURE_CARDS.automate.map((c) => c.hint), ['Nightly or on a timer', 'Start after another', 'Review new PRs hourly', 'Follow it live', 'Answers while you’re out']);
});

test('never says Shaper (the whole block, every tab, and the menu)', () => {
  const s = setup();
  for (const t of FEATURE_TABS) { s.block.select(t); assert.ok(!/Shaper/.test(s.block.el.textContent), t); }
  s.click(s.block.el.querySelector('.chat-feat-more'));
  assert.ok(!s.menuItems().some((l) => /Shaper/.test(l)));
});

const ACTIONS = [
  ['run', [['setIntent', 'run']]], ['shape', [['setIntent', 'shape']]], ['workflow', [['setIntent', 'workflow']]],
  ['fix', [['prefill', STARTER_PROMPTS.fix], ['focusComposer']]], ['research', [['prefill', STARTER_PROMPTS.research], ['focusComposer']]],
  ['review-pr', [['prefill', STARTER_PROMPTS.reviewPr], ['focusComposer']]], ['security', [['prefill', STARTER_PROMPTS.security], ['focusComposer']]],
  ['review-doc', [['prefill', STARTER_PROMPTS.reviewDoc], ['focusComposer']]],
  ['web', [['setDesignFormat', 'web']]], ['presentation', [['setDesignFormat', 'presentation']]], ['pitch', [['setDesignFormat', 'pitch']]],
  ['video', [['setDesignFormat', 'video']]], ['document', [['setDesignFormat', 'document']]],
  ['schedule', [['setIntent', 'schedule']]], ['chain', [['prefill', STARTER_PROMPTS.chain], ['focusComposer']]], ['watch', [['prefill', STARTER_PROMPTS.watch], ['focusComposer']]],
  ['away', [['setIntent', 'away'], ['prefill', "I'm away now"]]],
];
test("each card's action: the deps calls and their arguments", () => {
  for (const [id, want] of ACTIONS) {
    const s = setup();
    const tab = FEATURE_TABS.find((t) => FEATURE_CARDS[t].some((c) => c.id === id));
    s.block.select(tab);
    s.click(s.card(id));
    assert.deepEqual(s.calls, want, id);
  }
  for (const text of Object.values(STARTER_PROMPTS)) assert.ok(text.endsWith(' '), text);
  const s = setup({ designOn: false });
  s.block.select('automate');
  assert.ok(s.card('away'));
});

test('track: the picker lists at most 8 live runs and an empty row; a pick prefills runMention; setIntent(track,{focus:false}) comes first', () => {
  const live = Array.from({ length: 10 }, (_, i) => ({ title: `Run ${i}`, project: 'p', pipelineId: `pl${i}` }));
  const s = setup({ runs: { live, finished: [] } });
  s.block.select('automate');
  s.click(s.card('track'));
  assert.deepEqual(s.calls[0], ['setIntent', 'track', { focus: false }]);
  assert.equal(s.menuItems().length, PICKER_MAX);
  assert.equal(s.card('track').getAttribute('aria-expanded'), 'true');
  s.click(s.doc.querySelector('.menu [role=menuitem]'));
  assert.deepEqual(s.calls.at(-1), ['prefill', runMention(live[0])]);
  assert.equal(runMention({ title: ' x ', runId: 'r1' }), '“x” (#r1)');
  assert.equal(runMention({}), '“Run”');
  const e = setup();
  e.block.select('automate');
  e.click(e.card('track'));
  assert.deepEqual(e.menuItems(), ['Nothing running']);
});

test('diff: the Finished picker, the same as track', () => {
  const finished = [{ title: 'Done', pipelineId: 'pl1' }];
  const s = setup({ runs: { live: [], finished } });
  s.block.select('review');
  s.click(s.card('diff'));
  assert.deepEqual(s.calls[0], ['setIntent', 'diff', { focus: false }]);
  assert.deepEqual(s.menuItems(), ['Done']);
  assert.equal(s.doc.querySelector('.menu').textContent.includes('Finished'), true);
  const e = setup();
  e.block.select('review');
  e.click(e.card('diff'));
  assert.deepEqual(e.menuItems(), ['No finished runs']);
});

test('Escape on a picker with only the disabled row closes it', () => {
  const s = setup();
  s.block.select('automate');
  s.click(s.card('track'));
  assert.ok(s.doc.querySelector('.menu'));
  s.key(s.card('track'), 'Escape');
  assert.equal(s.doc.querySelector('.menu'), null);
});

test('closeMenu returns focus to the anchor only when focus was inside', () => {
  const live = [{ title: 'R', pipelineId: 'p1' }];
  const s = setup({ runs: { live, finished: [] } });
  s.block.select('automate');
  s.click(s.card('track'));
  s.doc.querySelector('.menu [role=menuitem]').focus();
  s.block.closeMenu();
  assert.equal(s.doc.activeElement, s.card('track'));
  s.click(s.card('track'));
  const outside = s.doc.createElement('button');
  s.doc.body.append(outside);
  outside.focus();
  s.block.closeMenu();
  assert.equal(s.doc.activeElement, outside);
});

test('More actions: D11 order at expert with flags on; simple drops the advanced items; scripts / tasks flags; away never', () => {
  const s = setup();
  s.block.setFlags({ scripts: true, tasks: true });
  s.click(s.block.el.querySelector('.chat-feat-more'));
  assert.deepEqual(s.menuItems(), ['Write a script', 'Add project', 'Readiness check', 'Tidy memory', 'Team metrics', 'Add a model', 'New workspace', 'Remember something', 'Find tasks']);
  const f = s.block.el.querySelector('.chat-feat-more');
  assert.equal(f.getAttribute('aria-haspopup'), 'menu');
  const simple = setup({ level: 'simple' });
  simple.block.setFlags({ scripts: true, tasks: true });
  simple.click(simple.block.el.querySelector('.chat-feat-more'));
  assert.deepEqual(simple.menuItems(), ['Write a script', 'Add project', 'Readiness check', 'Tidy memory']);
  const off = setup();
  off.block.setFlags({ scripts: false, tasks: false });
  off.click(off.block.el.querySelector('.chat-feat-more'));
  assert.ok(!off.menuItems().includes('Write a script') && !off.menuItems().includes('Find tasks'));
  assert.ok(!off.menuItems().includes('Step away'));
});

test('More actions: Pinned lists visible pins without the Shaper pin; a pin arms run with the workflow; items call deps', () => {
  const s = setup();
  s.block.setPins({ pins: ['wf_shape', 'wf_pay'], workflows: [{ id: 'wf_pay', name: 'Payroll close' }, { id: 'wf_shape', name: 'Shape it' }] });
  s.click(s.block.el.querySelector('.chat-feat-more'));
  const labels = s.menuItems();
  assert.deepEqual(labels.slice(-1), ['Payroll close']);
  assert.ok(s.doc.querySelector('.menu').textContent.includes('Pinned'));
  assert.ok(!labels.includes('Shape it') && !labels.includes('Shaper'));
  s.click([...s.doc.querySelectorAll('.menu [role=menuitem]')].at(-1));
  assert.deepEqual(s.calls.at(-1), ['setIntent', 'run', { workflow: { id: 'wf_pay', name: 'Payroll close' } }]);
  const t = setup();
  t.click(t.block.el.querySelector('.chat-feat-more'));
  const byLabel = (l) => [...t.doc.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent === l);
  t.click(byLabel('Add project'));
  t.click(t.block.el.querySelector('.chat-feat-more'));
  t.click(byLabel('Readiness check'));
  assert.deepEqual(t.calls.map((c) => c[0]), ['addProject', 'readinessCheck']);
});

test('Tidy memory: with a project → prefill names it and arms run; without → no "on"', () => {
  for (const [project, text] of [['demo', 'Run Memory defragment on demo'], ['', 'Run Memory defragment']]) {
    const calls = [];
    const deps = { setIntent: (...a) => calls.push(['setIntent', ...a]), prefill: (t) => calls.push(['prefill', t]) };
    const items = moreActionItems({ level: 'expert', flags: {}, project, deps });
    items.find((i) => i.label === 'Tidy memory').onSelect();
    assert.deepEqual(calls, [['setIntent', 'run'], ['prefill', text]]);
  }
});

test('level and git markers', () => {
  const s = setup();
  const all = FEATURE_TABS.flatMap((t) => FEATURE_CARDS[t]);
  const adv = all.filter((c) => c.min === 'advanced').map((c) => c.id).sort();
  assert.deepEqual(adv, ['chain', 'diff', 'schedule', 'watch']);
  s.block.select('review');
  assert.equal(s.card('diff').dataset.minLevel, 'advanced');
  assert.ok('needsGit' in s.card('diff').dataset);
  assert.ok(!('needsGit' in s.card('security').dataset));
  assert.equal(s.card('security').dataset.minLevel, 'simple');
  assert.deepEqual(all.filter((c) => c.needsGit).map((c) => c.id), ['diff']);
});

test('the Design tab ends with a Your designs link to #chat/new/design/all; other tabs and design off have none', () => {
  const s = setup();
  for (const t of ['build', 'review', 'automate']) {
    s.block.select(t);
    assert.equal(s.block.el.querySelector('.chat-feat-designs'), null, t);
  }
  s.block.select('design');
  const a = s.block.el.querySelector('#chat-feat-panel').lastElementChild;
  assert.equal(a.className, 'chat-feat-designs');
  assert.equal(a.tagName, 'A');
  assert.equal(a.textContent, 'Your designs');
  assert.equal(a.getAttribute('href'), '#chat/new/design/all');
  s.block.setDesignOn(false);
  assert.equal(s.block.el.querySelector('.chat-feat-designs'), null);
});
