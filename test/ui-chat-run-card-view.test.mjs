// test/ui-chat-run-card-view.test.mjs — a followed run's card beside the chat (chat flow plan C12): the painter alone,
// in its own JSDOM, over RunCards from src/shared/run-card.mjs (the run line's own fixtures) and hand-made ones. Six
// states, the actions, the folded card and the repaint that writes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { runModel } from '../src/shared/run-model.mjs';
import { runLine } from '../src/shared/run-line.mjs';
import { lineEndFor, runCardOf } from '../src/shared/run-card.mjs';
import { moment } from './helpers/run-line-fixtures.mjs';
import { paintRunCard, clockWords } from '../ui/public/chat/run-card-view.mjs';

const NOW = Date.parse('2026-12-05T12:00:00.000Z');
const URL_PR = 'https://github.com/acme/app/pull/1852';

/** A moment of the run line's fixture as the column builds its card: the page's model and line. */
function cardOf(n) {
  const run = moment(n);
  const model = runModel(run, { now: NOW });
  const line = runLine({ run, model, end: lineEndFor({ run, model }) });
  return runCardOf({ run, model, line, now: NOW });
}
const BASE = { state: 'working', word: 'Building', sub: '', clock: { ms: 65000, since: null }, line: null, strip: null,
  wait: null, agents: [], agentCount: 0, more: '', file: null, result: null };
const card = (over = {}) => ({ ...BASE, ...over });

function mount() {
  const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
  const doc = dom.window.document;
  const host = doc.body.appendChild(doc.createElement('div'));
  const calls = [];
  const handlers = Object.fromEntries(['answer', 'resume', 'open', 'viewPr', 'createPr', 'openFile']
    .map((k) => [k, (...a) => calls.push([k, ...a])]));
  return { dom, win: dom.window, doc, host, calls, handlers };
}
function paint(m, c, opts = {}, el = null) {
  const out = paintRunCard(m.doc, el, c, m.handlers, { now: NOW, width: 304, title: 'Fix the login', ...opts });
  if (!out.isConnected) m.host.append(out);
  return out;
}
const q = (el, sel) => el.querySelector(sel);
const shown = (el, sel) => { const n = q(el, sel); return !!n && !n.hidden; };
const click = (m, el) => el.dispatchEvent(new m.win.MouseEvent('click', { bubbles: true, cancelable: true }));

test('clockWords: m:ss under an hour, then 1h 12m; a finished run 31m 02s', () => {
  assert.equal(clockWords({ ms: 65000, since: null }, { now: NOW }), '1:05');
  assert.equal(clockWords({ ms: 60000, since: NOW - 5000 }, { now: NOW }), '1:05', 'a ticking clock adds the time since');
  assert.equal(clockWords({ ms: 0, since: NOW - 4320000 }, { now: NOW }), '1h 12m');
  assert.equal(clockWords({ ms: 1862000, since: null }, { now: NOW, ended: true }), '31m 02s');
  assert.equal(clockWords({ ms: 42000, since: null }, { now: NOW, ended: true }), '42s');
  assert.equal(clockWords(null), '');
});

test('working, one agent: the head, the line, the agent row and what waits; nothing else shows', () => {
  const m = mount();
  const el = paint(m, cardOf(3));
  assert.equal(el.tagName, 'SECTION');
  assert.equal(el.className, 'chat-run-card');
  assert.equal(el.getAttribute('aria-label'), 'Fix the login');
  assert.equal(q(el, '.chat-run-word').textContent, 'Building');
  assert.equal(q(el, '.chat-run-word').hasAttribute('data-tone'), false, 'a working word is in --ink');
  assert.equal(q(el, '.chat-run-sub').textContent, ' · task 3 of 8');
  assert.equal(q(el, '.status-dot').dataset.state, 'working');
  assert.ok(q(el, '.chat-run-line .rl'), 'the run page\'s own status line');
  assert.equal(shown(el, '.chat-run-line'), true);
  const rows = [...el.querySelectorAll('.chat-run-agent')];
  assert.deepEqual(rows.map((r) => r.hidden), [false, true], 'one agent row');
  assert.equal(q(rows[0], '.chat-run-agent-name').textContent, 'Implementation');
  assert.equal(q(rows[0], '.chat-run-agent-doing').textContent, 'Working');
  const ava = q(rows[0], '.chat-run-ava');
  assert.equal(ava.className, 'chat-run-ava h-peach', 'the step\'s family');
  assert.ok(ava.querySelector('svg path'), 'the step\'s own glyph');
  assert.equal(q(el, '.chat-run-more').textContent, '5 tasks wait');
  for (const sel of ['.chat-run-wait', '.chat-run-result', '.chat-run-file', '.chat-run-strip']) {
    assert.equal(shown(el, sel), false, `${sel} has nothing to show`);
  }
  assert.equal(el.querySelector('.chat-run-sum'), null, 'no line of the docked widgets\' names');
});

test('an agent glyph is sanitized and an unknown family reads blue', () => {
  const m = mount();
  const el = paint(m, card({ agents: [{ key: 'a', name: 'Odd', doing: 'x', time: null, fam: 'h-evil x', icon: '<script>1</script><path d="M1 1"/>', idle: true }] }));
  const ava = q(el, '.chat-run-ava');
  assert.equal(ava.className, 'chat-run-ava h-blue');
  assert.equal(ava.querySelector('script'), null);
  assert.equal(q(el, '.chat-run-agent').classList.contains('is-idle'), true, 'idle is half opacity');
  assert.equal(shown(el, '.chat-run-agent-time'), false, 'no time, no clock');
});

test('needs you: the wait row asks, its Answer calls answer; the word is the asking ink', () => {
  const m = mount();
  const el = paint(m, card({ state: 'needs-you', word: 'Needs you',
    wait: { kind: 'ask', title: 'Plan asks', text: 'Which database?', act: { id: 'answer', label: 'Answer' } } }));
  assert.equal(q(el, '.chat-run-word').dataset.tone, 'ask');
  assert.equal(q(el, '.chat-run-wait-dot').dataset.kind, 'ask');
  assert.equal(q(el, '.chat-run-wait-dot').textContent, '?');
  assert.equal(q(el, '.chat-run-wait-title').textContent, 'Plan asks');
  assert.equal(q(el, '.chat-run-wait-text').textContent, 'Which database?');
  const btn = q(el, '.chat-run-wait-act');
  assert.equal(btn.className, 'btn btn-sm btn-primary chat-run-wait-act');
  assert.equal(btn.textContent, 'Answer');
  click(m, btn);
  assert.deepEqual(m.calls, [['answer']]);
});

test('sent back: the line draws the way back', () => {
  const m = mount();
  const c = cardOf(5);
  assert.ok(c.line.arrow, 'the fixture sends back');
  const el = paint(m, c);
  assert.equal(q(el, '.chat-run-word').textContent, 'Fixing');
  assert.equal(q(el, '.chat-run-line .rl-arrow').className, 'rl-arrow is-on');
});

test('paused: the pause icon, Resume calls resume', () => {
  const m = mount();
  const el = paint(m, card({ state: 'paused', word: 'Paused',
    wait: { kind: 'pause', title: 'Paused by you', text: 'Nothing runs until you resume', act: { id: 'resume', label: 'Resume' } } }));
  assert.ok(q(el, '.chat-run-wait-dot svg'), 'an icon, not a letter');
  assert.equal(q(el, '.chat-run-wait-dot').textContent, '');
  click(m, q(el, '.chat-run-wait-act'));
  assert.deepEqual(m.calls, [['resume']]);
});

test('waiting for a slot: the clock icon, no button', () => {
  const m = mount();
  const el = paint(m, card({ wait: { kind: 'clock', title: 'Waiting for a free slot', text: '', act: null } }));
  assert.ok(q(el, '.chat-run-wait-dot svg'));
  assert.equal(shown(el, '.chat-run-wait-act'), false);
  assert.equal(shown(el, '.chat-run-wait-text'), false, 'no text, no line');
});

test('failed: "!" on red, the word in red ink, Open calls open', () => {
  const m = mount();
  const el = paint(m, card({ state: 'failed', word: 'Failed', clock: { ms: 1862000, since: null },
    wait: { kind: 'failed', title: 'npm test exited 1', text: '', act: { id: 'open', label: 'Open' } } }));
  assert.equal(q(el, '.chat-run-word').dataset.tone, 'failed');
  assert.equal(q(el, '.chat-run-wait-dot').textContent, '!');
  assert.equal(q(el, '.chat-run-time').textContent, '31m 02s', 'a failed run has ended');
  click(m, q(el, '.chat-run-wait-act'));
  assert.deepEqual(m.calls, [['open']]);
});

test('done: the result links the pull request; viewPr gets its address and the link does not navigate', () => {
  const m = mount();
  const el = paint(m, card({ state: 'in-review', word: 'In review', clock: { ms: 1862000, since: null },
    result: { act: { id: 'view-pr', label: 'View PR', href: URL_PR } } }));
  assert.equal(q(el, '.chat-run-word').dataset.tone, 'done');
  assert.equal(q(el, '.chat-run-time').textContent, '31m 02s');
  // The row holds its action and nothing else: no words beside it, whatever the result carries.
  assert.equal(el.querySelector('.chat-run-result-text'), null);
  assert.equal(q(el, '.chat-run-result').textContent, 'View PROpen', 'the link, and the hidden Open: no other text');
  const a = q(el, '.chat-run-result-link');
  assert.deepEqual([a.hidden, a.getAttribute('href'), a.target, a.rel, a.textContent],
    [false, URL_PR, '_blank', 'noopener noreferrer', 'View PR']);
  assert.equal(shown(el, '.chat-run-result-act'), false);
  assert.equal(shown(el, '.chat-run-result-open'), false, 'Open only beside an Advanced action');
  const ev = new m.win.MouseEvent('click', { bubbles: true, cancelable: true });
  a.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(m.calls, [['viewPr', URL_PR]]);
  // Without a viewPr handler the link opens the pull request itself.
  const m2 = mount();
  delete m2.handlers.viewPr;
  const el2 = paint(m2, card({ result: { act: { id: 'view-pr', label: 'View PR', href: URL_PR } } }));
  const ev2 = new m2.win.MouseEvent('click', { bubbles: true, cancelable: true });
  q(el2, '.chat-run-result-link').dispatchEvent(ev2);
  assert.equal(ev2.defaultPrevented, false);
});

test('Create PR and Fix conflicts are Advanced, with a quiet Open beside them at every level', () => {
  const m = mount();
  const el = paint(m, card({ state: 'ready', word: 'Ready to ship',
    result: { act: { id: 'create-pr', label: 'Create PR' } } }));
  const btn = q(el, '.chat-run-result-act');
  assert.deepEqual([btn.hidden, btn.textContent, btn.dataset.minLevel], [false, 'Create PR', 'advanced']);
  assert.equal(btn.className, 'btn btn-sm chat-run-result-act');
  const open = q(el, '.chat-run-result-open');
  assert.equal(open.hidden, false);
  assert.equal(open.hasAttribute('data-min-level'), false);
  click(m, btn);
  click(m, open);
  assert.deepEqual(m.calls, [['createPr'], ['open']]);
  m.calls.length = 0;
  paint(m, card({ state: 'needs-you', word: 'Conflicts', result: { act: { id: 'fix-conflicts', label: 'Fix conflicts' } } }), {}, el);
  assert.deepEqual([btn.textContent, btn.dataset.minLevel], ['Fix conflicts', 'advanced']);
  click(m, btn);
  assert.deepEqual(m.calls, [['open']], 'Fix conflicts opens the run');
  m.calls.length = 0;
  paint(m, card({ state: 'stopped', word: 'Stopped', result: { act: { id: 'open', label: 'Open' } } }), {}, el);
  assert.equal(btn.hasAttribute('data-min-level'), false, 'a plain Open is for every level');
  assert.equal(open.hidden, true);
  click(m, btn);
  assert.deepEqual(m.calls, [['open']]);
});

test('a result with words and no action shows no row: the row is for the action alone', () => {
  const m = mount();
  const el = paint(m, card({ state: 'stopped', word: 'Stopped', result: { text: 'Stopped', act: null } }));
  assert.equal(shown(el, '.chat-run-result'), false);
  paint(m, card({ state: 'stopped', word: 'Stopped', result: { text: 'Stopped', act: { id: 'open', label: 'Open' } } }), {}, el);
  assert.equal(shown(el, '.chat-run-result'), true);
  assert.equal(q(el, '.chat-run-result-act').textContent, 'Open');
  assert.ok(!q(el, '.chat-run-result').textContent.includes('Stopped'), 'the words are never painted');
});

test('the newest file: "Open {name}", "+{more}", and openFile gets its path', () => {
  const m = mount();
  const el = paint(m, card({ file: { path: 'docs/plan.md', name: 'plan.md', more: 2 } }));
  assert.equal(q(el, '.chat-run-file').className, 'row-btn chat-run-file');
  assert.equal(q(el, '.chat-run-file-name').textContent, 'Open plan.md');
  assert.equal(q(el, '.chat-run-file-more').textContent, '+2');
  click(m, q(el, '.chat-run-file'));
  assert.deepEqual(m.calls, [['openFile', 'docs/plan.md']]);
  paint(m, card({ file: { path: 'a.md', name: 'a.md', more: 0 } }), {}, el);
  assert.equal(shown(el, '.chat-run-file-more'), false);
});

test('the checks strip: one cell per check, in its state', () => {
  const m = mount();
  const el = paint(m, card({ state: 'in-review', strip: ['done', 'done', 'work', 'failed'],
    wait: { kind: 'clock', title: 'Waiting for checks', text: '2 of 4 passed', act: null } }));
  const cells = [...el.querySelectorAll('.chat-run-strip .chat-cells > .chat-cell')];
  assert.deepEqual(cells.map((c) => c.dataset.state), ['done', 'done', 'work', 'failed']);
  assert.equal(q(el, '.chat-cells').getAttribute('aria-label'), '2 of 4 checks passed');
  paint(m, card({ strip: ['done', 'done'] }), {}, el);
  assert.equal(el.querySelectorAll('.chat-cell').length, 2, 'cells go with the checks');
});

test('folded: the head, the line, the wait and the result stay; the agents, more and file go; no line names the widgets it hides', () => {
  const m = mount();
  const c = { ...cardOf(3), wait: { kind: 'clock', title: 'Waiting for checks', text: '', act: null },
    file: { path: 'a.md', name: 'a.md', more: 0 }, result: { act: { id: 'open', label: 'Open' } } };
  const el = paint(m, c, { folded: true, sum: 'Plans 1 of 4 built · Tests 212 of 214 pass' });
  assert.equal(el.dataset.folded, 'true');
  for (const sel of ['.chat-run-head', '.chat-run-line', '.chat-run-wait', '.chat-run-result']) assert.equal(shown(el, sel), true, sel);
  assert.deepEqual([...el.querySelectorAll('.chat-run-agent')].map((r) => r.hidden), [true, true]);
  assert.equal(shown(el, '.chat-run-more'), false);
  assert.equal(shown(el, '.chat-run-file'), false);
  assert.equal(el.querySelector('.chat-run-sum'), null);
  assert.ok(!el.textContent.includes('Plans 1 of 4 built'), 'a sum handed in is not painted');
  paint(m, c, { folded: false }, el);
  assert.equal(el.hasAttribute('data-folded'), false);
  assert.equal(shown(el, '.chat-run-more'), true);
});

test('a repaint with nothing new writes nothing; a new now moves the clock alone', () => {
  const m = mount();
  const c = { ...cardOf(3), clock: { ms: 60000, since: NOW - 5000 }, file: { path: 'a.md', name: 'a.md', more: 1 },
    wait: { kind: 'pause', title: 'Paused', text: 't', act: { id: 'resume', label: 'Resume' } },
    strip: ['done', 'work'] };
  const ended = { ...c, state: 'ready', clock: { ms: 1862000, since: null }, result: { act: { id: 'create-pr', label: 'Create PR' } } };
  const el2 = paint(m, ended, { folded: true });
  const el = paint(m, c);
  const mo = new m.win.MutationObserver(() => {});
  mo.observe(m.host, { subtree: true, childList: true, attributes: true, characterData: true });
  assert.equal(paint(m, c, {}, el), el, 'the same element');
  paint(m, { ...c }, {}, el);
  paint(m, { ...ended }, { folded: true }, el2);
  assert.deepEqual(mo.takeRecords(), [], 'an equal paint queues no record');
  paint(m, c, { now: NOW + 1000 }, el);
  const recs = mo.takeRecords();
  assert.ok(recs.length > 0);
  assert.ok(recs.every((r) => r.target === q(el, '.chat-run-time') || r.target.parentNode === q(el, '.chat-run-time')),
    'only the clock changed');
  assert.equal(q(el, '.chat-run-time').textContent, '1:06');
});

test('a card with no state, no clock and no line still paints: the line host hides', () => {
  const m = mount();
  const el = paint(m, { word: 'Run' }, { title: '' });
  assert.equal(el.getAttribute('aria-label'), 'Run');
  assert.equal(shown(el, '.chat-run-line'), false);
  assert.equal(shown(el, '.chat-run-time'), false);
  assert.equal(q(el, '.status-dot').className, 'status-dot');
});
