// worca Chat P4: how the panel dresses the run screens. Panel and page are one layout (run page restyle run 07, D7): only
// the live screen's waiting question moves under the Details header, answerable (and focused by a Q&A route) there; the
// saved screen gets no panel head. The cost, error and network notices are the Overview's row that needs you, and Time
// and Cost its Progress numerals, as on the page (run 06). A gate pip in the Workflow tab keeps the panel; dots only in
// the Workflow tab's graph well (U8); the style.css section sizes, sheets, pins, keeps the bar on one row and draws no
// edge lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootChat, liveRun, hello, openPanel, panelOf, screenOf, click, ROW } from './helpers/chat-panel-boot.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { moment } from './helpers/run-line-fixtures.mjs';


test('the Time numeral is in the Overview section, as on the page; the panel head follows the Details header', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun()]);
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1');
  const head = screen.querySelector('.rd-details > .crp-head');
  assert.ok(head, 'the panel head follows the Details header');
  assert.equal(head.previousElementSibling, screen.querySelector('.rd-header'));
  assert.ok(screen.querySelector('.rd-sec[data-sec="overview"] > .rd-glance'), 'the card is the Overview tab\'s body (one level)');
  const time = screen.querySelector('.rd-sec[data-sec="overview"] > .rd-glance .rov-lead .rov-nums > .rov-num[data-num="time"]');
  assert.ok(time, 'Time is the Progress card\'s numeral (D7)');
  assert.equal(time.querySelector('dt').textContent, 'Time');
  assert.ok(time.querySelector('dd.rov-num-v').dataset.text, 'painted');
  assert.equal(screen.querySelector('.rd-facts'), null, 'no tile row (run 06)');
  assert.equal(screen.querySelector('.rd-bar .rd-stop').title, 'Stop', 'the icon-only Stop keeps its word as a tooltip');
});

test("the panel's Overview holds the run status line, with its bubble", async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun()]);
  await ctx.settle();
  ctx.dispatch({ type: 'state', runId: 'r1', id: 'p1', ...moment(3) });
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1');
  const line = screen.querySelector('.rd-sec[data-sec="overview"] > .rd-glance .rov-lead > .rov-line > .rl');
  assert.ok(line, 'the line moved with the run card into the panel\'s Overview');
  assert.equal(line.parentElement.hidden, false);
  assert.equal(line.querySelector('.rl-pill.is-cur .rl-nm').textContent, 'Implementation');
});

test('a waiting question shows in the panel head and is answered from there', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun()]);
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1');
  ctx.dispatch({ type: 'question', runId: 'r1', id: 'gate-1', kind: 'gate',
    issues: [{ severity: 'minor', title: 'Naming', detail: 'foo -> bar' }] });
  await ctx.settle();
  const ask = screen.querySelector('.crp-head > .rd-questions');
  assert.ok(ask, 'the waiting question moved under the header');
  assert.equal(ask.hidden, false);
  const go = ask.querySelector('.qpanel .gate-continue');
  assert.ok(go);
  click(ctx, go);
  await ctx.settle();
  assert.equal(ctx.box.answers.length, 1);
  assert.equal(ctx.box.answers[0].id, 'gate-1');
  assert.deepEqual(ctx.box.answers[0].payload, { decision: 'continue' });
});

test('#1747: a plain run\'s question in the panel head leaves the bar without Answer; Stop stays', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun()]);
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1');
  ctx.dispatch({ type: 'question', runId: 'r1', id: 'gate-1', kind: 'gate',
    issues: [{ severity: 'minor', title: 'Naming', detail: 'foo -> bar' }] });
  await ctx.settle();
  const shown = (el) => !el.closest('[hidden], .hidden');
  const ask = screen.querySelector('.crp-head > .rd-questions');
  assert.ok(shown(ask.querySelector('.qpanel')), 'the form is drawn');
  assert.deepEqual([...screen.querySelectorAll('.rd-actions [data-model-action="answer"]')].filter(shown), []);
  assert.equal(shown(screen.querySelector('.rd-stop')), true);
  const primaries = [...screen.querySelectorAll('.btn-primary')].filter(shown);
  assert.equal(primaries.length, 1, primaries.map((b) => b.textContent).join(' | '));
  assert.ok(ask.contains(primaries[0]), 'the form\'s own button');
});

test('the saved screen\'s numerals are in its Overview section too, not the panel head', async () => {
  const ctx = await bootChat({ rows: [ROW] });
  hello(ctx, []);
  await ctx.settle(6);
  const screen = await openPanel(ctx, ROW.id, 8);
  assert.equal(screen.querySelector('.crp-head'), null, 'the saved screen gets no panel head (run 07, D7)');
  assert.equal(screen.querySelector('.rd-facts'), null, 'no tile row (run 06)');
  assert.ok(screen.querySelector('.hd-sec[data-sec="overview"] > .hd-glance .rov-lead .rov-nums'), 'the Progress numerals (D7)');
});

test('U8: the only graph wells (dotted) are in the Workflow tab or the Live workflow card', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun()]);
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1');
  click(ctx, screen.querySelector('.rd-tab[data-sec="workflow"]'));
  await ctx.settle();
  const wells = [...screen.querySelectorAll('.run-flow-wrap')];
  assert.ok(wells.some((w) => w.closest('.rd-sec[data-sec="workflow"]')), 'the Workflow tab has its graph well');
  assert.ok(wells.some((w) => w.closest('.rwf')), 'the Live workflow card has its well');
  for (const w of wells) assert.ok(w.closest('.rd-sec[data-sec="workflow"], .rwf'), 'no dotted well outside the Workflow tab and the card');
});

test('style.css "Chat P4: run panel": width, 900px sheet, pinned tabs, scrolling details, no dots, no edge lines, reduced motion', () => {
  const css = readStyleCss();
  const banner = '/* ===== Chat P4: run panel ===== */';
  const start = css.indexOf(banner);
  assert.ok(start >= 0, 'the P4 section exists');
  const next = css.indexOf('/* ===== Chat P', start + banner.length);
  const sec = next === -1 ? css.slice(start) : css.slice(start, next);
  assert.match(sec, /\.chat-page\[data-panel="open"\] \.chat-panel\{[^}]*width:max\(440px,min\(44%,700px\)\)/);
  assert.match(sec, /@media \(max-width:900px\)\{\s*\.chat-page\[data-panel="open"\] \.chat-panel\{position:fixed;inset:0;/);
  assert.match(sec, /\.crp :is\(\.rd-bar,\.hd-bar\)\{position:static;/);
  assert.match(sec, /\.crp :is\(\.rd-details,\.hd-details\)\{[^}]*overflow-y:auto;/);
  assert.match(sec, /\.crp :is\(\.rd-tabs,\.hd-tabs\)\{top:0;/);
  assert.match(sec, /@media \(prefers-reduced-motion:reduce\)\{\s*\.chat-page\[data-panel="open"\] \.chat-panel\{animation:none;\}/);
  assert.match(sec, /animation:crp-in \.24s cubic-bezier\(\.2,\.7,\.3,1\) backwards;/, 'no transform is kept once the slide-in ends');
  assert.match(sec, /\.crp :is\(\.rd-bar,\.hd-bar\) > \.rd-bar-mid\{display:none;\}/, 'the bar keeps one row');
  assert.match(sec, /\.crp \.rd-questions \.gate-actions \.btn\{flex:0 1 auto;max-width:100%;white-space:normal;/, 'answer buttons wrap inside the card');
  assert.doesNotMatch(sec, /rd-banners|hd-banners/, 'no banners left to dress (run 07)');
  assert.match(sec, /\.chat-page\[data-panel="open"\] \.chat-panel:focus\{outline:none;\}/);
  assert.match(sec, /\.crp \.rd-bar-end\{[^}]*flex-wrap:nowrap;/, 'the bar never wraps, paused (Resume split) included');
  assert.match(sec, /\.crp \.rd-bar-end > \.rd-night-wrap\{flex:0 1 auto;min-width:72px;\}/, 'the Away select gives way first');
  assert.match(sec, /\.crp \.rd-bar \.rd-night\{[^}]*min-width:0;/);
  assert.match(sec, /\.chat-page \.chat-convo\{container:chat-convo \/ inline-size;\}/, 'the conversation is a container whatever squeezes it (the run panel, the tool panel with the chats list)');
  assert.match(sec, /@container chat-convo \(max-width:520px\)\{\s*\.chat-page \.ask-meter-cost,\.chat-page \.ask-voice-caret,\.chat-page \.ask-model-btn-effort\{display:none;\}/, 'its composer drops what a phone drops');
  assert.match(sec, /@container chat-convo \(max-width:420px\)\{[^}]*\}\s*\.chat-page \.ask-composer-row > \.ask-meter\{display:none;\}/);
  assert.match(sec, /@container crp \(max-width:560px\)\{[^@]*\.crp :is\(\.rd-tab,\.hd-tab\) > svg\{display:none;\}/, 'two tab rows, not three, in a narrow panel');
  assert.doesNotMatch(sec, /radial-gradient/, 'U8: no dotted backgrounds in the panel');
  assert.doesNotMatch(sec, /border-left/, 'no coloured left-edge lines');
  assert.doesNotMatch(sec, /!important/);
});

test('a run paused on an error says its cause in the Overview card\'s row, as on the page, not in the panel head', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun({ status: 'paused', pauseReason: 'error', pauseDetail: 'npm test failed' })]);
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1');
  const row = screen.querySelector('.rd-sec[data-sec="overview"] .rd-glance .rov-lead > .rov-need');
  assert.equal(row.dataset.need, 'error-pause', 'the error case of the row that needs you');
  assert.match(row.querySelector('.rov-need-text').textContent, /npm test failed/);
  assert.equal(screen.querySelector('.rd-banners'), null, 'no banners');
  assert.deepEqual([...screen.querySelector('.rd-details > .crp-head').children].map((c) => c.className.split(' ')[0]), ['rd-questions'],
    'the panel head holds only the waiting question');
});

test('panel: .crp-head holds only .rd-questions; the saved panel has none', async () => {
  const ctx = await bootChat({ rows: [ROW] });
  hello(ctx, [liveRun()]);
  await ctx.settle(6);
  const live = await openPanel(ctx, 'r1');
  assert.deepEqual([...live.querySelectorAll('.crp-head')].map((h) => [...h.children].map((c) => c.className.split(' ')[0])), [['rd-questions']]);
  assert.equal(live.querySelector('.rd-details > .crp-head').previousElementSibling, live.querySelector('.rd-header'));
  const saved = await openPanel(ctx, ROW.id, 8);
  assert.equal(saved.querySelector('.crp-head'), null, 'no panel head on the saved screen');
  assert.equal(saved.querySelector('.hd-banners, .rd-banners'), null, 'no banners');
  assert.ok(saved.querySelector('.hd-sec[data-sec="overview"] .hd-glance .rov-lead > .rov-need'), 'its notices are the Overview row\'s');
});

// Run page restyle 10 (C1 row 9): in the panel the bar keeps its row (the tools, the state buttons, ⋯, then Open full page
// and Close) and the finished run's group moves, once, to right under the header's state line, on both screens.
function panelGroup(screen, header, next) {
  const line = screen.querySelector(`${header} > .run-state-line`);
  // The tag line sits right under the state line; the group follows it.
  const tagLine = line.nextElementSibling;
  assert.ok(tagLine && tagLine.matches('.tag-line'), 'the tag line is the state line\'s next sibling');
  const group = tagLine.nextElementSibling;
  assert.ok(group && group.matches('.rd-bar-result'), 'the group follows the tag line');
  assert.equal(group.nextElementSibling, screen.querySelector(`${header} > ${next}`), `then ${next}`);
  assert.equal(group.closest('.rd-bar-end'), null, 'out of the bar\'s row');
  const slots = screen.querySelectorAll('.rd-pr-slot');
  assert.equal(slots.length, 1, 'the screen\'s one PR slot');
  assert.equal(slots[0].parentElement, group, 'in the group');
  assert.equal(screen.querySelectorAll('.rd-bar-result').length, 1);
  const end = screen.querySelector(':is(.rd-bar,.hd-bar) > .rd-bar-end');
  assert.ok(end.lastElementChild.matches('.crp-bar-btns'), 'Open full page and Close end the bar');
  assert.ok(end.querySelector(':scope > .tool-icons'), 'the tools stay in the bar');
  return slots[0];
}
test('panel, run page restyle 10: the finished-run group sits under the state line, out of the bar, live and saved', async () => {
  const ctx = await bootChat({ rows: [ROW] });
  hello(ctx, [liveRun()]);
  await ctx.settle(6);
  const live = await openPanel(ctx, 'r1');
  const slot = panelGroup(live, '.rd-header', '.rd-meta');
  hello(ctx, [liveRun({ status: 'done' })]);
  await ctx.settle(6);
  assert.equal(live.querySelector('.rd-pr-slot'), slot, 'repaints keep the same slot node');
  assert.equal(live.querySelector('.tag-line').nextElementSibling.matches('.rd-bar-result'), true, 'and nothing moves the group back');
  const saved = await openPanel(ctx, ROW.id, 8);
  panelGroup(saved, '.hd-header', '.hd-pr-repos');
});

test('opening a second run in the panel shows no need or numeral of the first', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun({ status: 'paused', pauseReason: 'error', pauseDetail: 'npm test failed' }),
    liveRun({ runId: 'r2', pipelineId: 'p2', title: 'Second run' })]);
  await ctx.settle();
  const first = await openPanel(ctx, 'r1');
  const need = () => first.ownerDocument.querySelector('[data-chat-panel] .crp-host .rov-lead > .rov-need');
  assert.equal(need().dataset.need, 'error-pause');
  const cost = () => first.ownerDocument.querySelector('[data-chat-panel] .crp-host .rov-lead .rov-num[data-num="cost"] dd');
  ctx.dispatch({ type: 'state', runId: 'r1', id: 'p1', status: 'paused', totalCostUsd: 4.25 });
  await ctx.settle();
  assert.equal(cost().dataset.text, '$4.25');
  const second = await openPanel(ctx, 'r2');
  assert.equal(second.dataset.presentation, 'panel');
  assert.equal(need().hidden, true, 'the second run needs nothing: no row of the first');
  assert.equal(need().dataset.need, undefined);
  assert.notEqual(cost() && cost().dataset.text, '$4.25', 'no numeral of the first');
  assert.equal(second.querySelector('.pause-error-banner, .crp-head .rd-banners'), null);
});

test('a Q&A route with a waiting question moves focus to it', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun()]);
  await ctx.settle();
  ctx.dispatch({ type: 'question', runId: 'r1', id: 'gate-1', kind: 'gate', issues: [{ severity: 'minor', title: 'Naming', detail: 'foo -> bar' }] });
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1/qa');
  assert.ok(screen.querySelector('.crp-head > .rd-questions').contains(ctx.window.document.activeElement));
});

test('a gate pip clicked in the panel Workflow tab keeps the panel on Details and its address', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun()]);
  await ctx.settle();
  const agent = (id, key) => ({ id, kind: 'agent', key, x: 0, y: 0, label: key, color: 'violet',
    ports: { inputs: [{ id: 'task', type: 'md', loop: false }], outputs: [{ id: 'out', type: 'md', when: 'always' }], await: true } });
  const stepper = { version: 2, template: { id: 'wf_k', name: 'K' }, graph: {
    nodes: [agent('n_plan', 'planner'), { id: 'n_end', kind: 'end', key: null, x: 0, y: 0, label: 'End', color: '', ports: { inputs: [{ id: 'result', type: 'any' }], outputs: [], await: false } }],
    wires: [{ id: 'w1', from: { node: 'n_plan', port: 'out' }, to: { node: 'n_end', port: 'result' }, loop: false }] } };
  ctx.dispatch({ type: 'state', runId: 'r1', id: 'p1', status: 'running', stepper, steps: [], active: [] });
  ctx.dispatch({ type: 'question', runId: 'r1', id: 'gate-1', kind: 'gate', issues: [{ severity: 'minor', title: 'Naming', detail: 'foo -> bar' }] });
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1/workflow');
  const host = screen.querySelector('.rd-sec[data-sec="workflow"] .run-flow.gv-host');
  assert.ok(host, 'the Workflow graph is mounted');
  const pip = ctx.window.document.createElement('span');
  pip.className = 'ngate';
  pip.dataset.wireId = 'w1';
  host.appendChild(pip);
  click(ctx, pip);
  await ctx.settle();
  assert.equal(screen.dataset.mode, 'details');
  assert.equal(ctx.window.location.hash, '#chat/new/run/r1/workflow');
});

test("the saved screen's numerals in the panel's Overview are painted (Time · Cost), not left empty", async () => {
  const ctx = await bootChat({ rows: [ROW] });
  hello(ctx, []);
  await ctx.settle(6);
  const screen = await openPanel(ctx, ROW.id, 8);
  const nums = screen.querySelector('.hd-sec[data-sec="overview"] > .hd-glance .rov-lead .rov-nums');
  assert.ok(nums, 'precondition: the Progress card is in the Overview section');
  assert.equal(nums.hidden, false, 'shown');
  const values = [...nums.querySelectorAll(':scope > .rov-num')].map((n) => [n.dataset.num, n.querySelector('dd.rov-num-v').dataset.text]);
  assert.deepEqual(values.map(([id]) => id).slice(0, 2), ['time', 'cost']);
  assert.ok(values.every(([, v]) => v), 'every value is painted');
});

test('a routed tab under a waiting question scrolls the Details pane to the tab row (Expand → Workflow shows the graph, not the question)', async () => {
  const ctx = await bootChat();
  hello(ctx, [liveRun()]);
  await ctx.settle();
  ctx.dispatch({ type: 'question', runId: 'r1', id: 'gate-1', kind: 'gate', issues: [{ severity: 'minor', title: 'Naming', detail: 'foo -> bar' }] });
  await ctx.settle();
  const screen = await openPanel(ctx, 'r1');
  const pane = screen.querySelector('.rd-details');
  const tabs = screen.querySelector('.rd-tabs');
  // jsdom has no layout: the question block above the tabs is 1298px tall, the pane starts at 110px.
  let top = 0;
  Object.defineProperty(pane, 'scrollTop', { get: () => top, set: (v) => { top = v; }, configurable: true });
  pane.getBoundingClientRect = () => ({ top: 110 });
  tabs.getBoundingClientRect = () => ({ top: Math.max(110, 1408 - top) });   // sticky at the pane's top once reached
  await openPanel(ctx, 'r1');                        // Open run (no tab) again
  assert.equal(top, 0, 'Open run (no tab) shows the question first');
  await openPanel(ctx, 'r1/workflow');               // P3's Expand
  assert.equal(screen.querySelector('.rd-tab.active').dataset.sec, 'workflow');
  assert.equal(top, 1298, 'the tab row is at the top of the pane');
  await openPanel(ctx, 'r1/logs');                   // already there: the sticky row stays put
  assert.equal(top, 1298);
  ctx.dispatch({ type: 'question-resolved', runId: 'r1', id: 'gate-1' });
  await ctx.settle();
  top = 0;
  await openPanel(ctx, 'r1/diff');                   // no question above the tabs: nothing to scroll past
  assert.equal(top, 0);
});

test('below 900px the panel is a full-screen sheet: the page behind it is inert while it is open, and only what the panel made inert comes back', async () => {
  const sheet = (q) => ({ media: q, matches: q === '(max-width:900px)', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  const ctx = await bootChat({ matchMedia: sheet });
  hello(ctx, [liveRun()]);
  await ctx.settle();
  const doc = ctx.window.document;
  const behind = () => [doc.getElementById('side-rail'), ...doc.querySelectorAll('[data-chat-page] > :not([data-chat-panel])')];
  const topnav = doc.getElementById('topnav');
  topnav.setAttribute('inert', '');                  // inert for its own reason (e.g. the phone drawer)
  await openPanel(ctx, 'r1');
  assert.ok(behind().length >= 3);
  for (const n of behind()) assert.ok(n.hasAttribute('inert'), `${n.className} is inert behind the sheet`);
  assert.equal(panelOf(ctx).closest('[inert]'), null, 'the sheet itself stays live');
  click(ctx, screenOf(ctx).querySelector('.crp-close'));
  await ctx.settle();
  for (const n of behind()) assert.equal(n.hasAttribute('inert'), false, `${n.className} is live again`);
  assert.ok(topnav.hasAttribute('inert'), 'what was inert before the panel stays inert');

  // A wide window has no sheet: nothing behind the panel goes inert.
  const wide = await bootChat();
  hello(wide, [liveRun()]);
  await wide.settle();
  await openPanel(wide, 'r1');
  assert.equal(wide.window.document.getElementById('side-rail').hasAttribute('inert'), false);
  assert.equal(wide.window.document.querySelector('[data-chat-page] .chat-convo').hasAttribute('inert'), false);
});

test('style.css "Chat P4: run panel": the Logs filter row wraps in the panel and its selects keep their width', () => {
  const css = readStyleCss();
  const start = css.indexOf('/* ===== Chat P4: run panel ===== */');
  assert.ok(start >= 0, 'the P4 section exists');
  const sec = css.slice(start);
  assert.match(sec, /\.crp \.log-filters\{flex-wrap:wrap;row-gap:6px;\}/);
  assert.match(sec, /\.crp \.log-filters select\.log-f\{flex:0 0 auto;\}/);
});

test('the window narrowing into the sheet while the composer holds focus moves focus into the panel (inert would drop it to <body>)', async () => {
  let narrow = false;
  const subs = [];
  const mq = (q) => ({
    media: q,
    get matches() { return q === '(max-width:900px)' && narrow; },
    addEventListener(type, fn) { if (q === '(max-width:900px)' && type === 'change') subs.push(fn); },
    removeEventListener() {}, addListener() {}, removeListener() {},
  });
  const ctx = await bootChat({ matchMedia: mq });
  hello(ctx, [liveRun()]);
  await ctx.settle();
  await openPanel(ctx, 'r1');
  const doc = ctx.window.document;
  const input = doc.querySelector('[data-chat-page] textarea.ask-input');
  input.focus();
  assert.equal(doc.activeElement, input, 'the user typed beside the panel');
  narrow = true;
  for (const fn of subs) fn({ matches: true, media: '(max-width:900px)' });
  assert.ok(doc.querySelector('[data-chat-page] .chat-convo').hasAttribute('inert'), 'the conversation is behind the sheet now');
  assert.equal(doc.activeElement, panelOf(ctx), 'focus is in the sheet, not on a control it covers');
  narrow = false;
  for (const fn of subs) fn({ matches: false, media: '(max-width:900px)' });
  assert.equal(doc.querySelector('[data-chat-page] .chat-convo').hasAttribute('inert'), false);
  assert.equal(doc.activeElement, panelOf(ctx));
});

test('opening the sheet from a control behind it still hands focus back to that control on Close', async () => {
  const sheet = (q) => ({ media: q, matches: q === '(max-width:900px)', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  const ctx = await bootChat({ matchMedia: sheet });
  hello(ctx, [liveRun()]);
  await ctx.settle();
  ctx.go('chat');
  await ctx.settle();
  const doc = ctx.window.document;
  const card = doc.createElement('button');            // stands in for the chat card's Open run, behind the sheet
  doc.querySelector('[data-chat-page] .chat-convo').appendChild(card);
  card.focus();
  await openPanel(ctx, 'r1');
  assert.equal(doc.activeElement, panelOf(ctx), 'focus moved into the sheet');
  click(ctx, screenOf(ctx).querySelector('.crp-close'));
  await ctx.settle();
  assert.equal(card.closest('[inert]'), null, 'released before the hand-back');
  assert.equal(doc.activeElement, card, 'focus is back on the opener');
});

test('run page restyle 11 (C13): no rule of the assembled CSS hides a tab count, in the panel at any width or anywhere; Q&A\'s waiting count is amber', () => {
  const rules = cssRules(readStyleCss());
  const hides = rules.filter((r) => /:is\([^)]*\.(?:rd|hd)-tab-badge|\.(?:rd|hd)-tab-badge(?![\w-])/.test(r.sel)
    && /(?:^|;)\s*(?:display:none|visibility:hidden)/.test(r.body));
  assert.deepEqual(hides.map((r) => `${r.media} ${r.sel}`), [], 'a tab count shows at every width');
  const attn = rules.filter((r) => r.media === '' && r.sel === '.rd-tab-badge.is-attn');
  assert.equal(attn.length, 1, 'one amber count rule');
  assert.match(attn[0].body, /background:var\(--amber-bg\);/);
  assert.match(attn[0].body, /color:var\(--amber-ink-strong\);/, 'the checked 4.5 pair (--amber-ink is 3.90:1 in light)');
});
