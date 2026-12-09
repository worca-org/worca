// test/ui-chat-run-card-view.test.mjs — a followed run's card beside the chat (chat flow plan C12; the square card of the
// redesign, 2026-12-09): the painter alone, in its own JSDOM, over RunCards from src/shared/run-card.mjs (the run line's
// own fixtures) and hand-made ones. The top row (the run's name is the card's heading and its fold button), the state in
// the large type, six states, the one action at the card's foot in each of its forms, the folded card (its top row
// alone), the card with no facts yet and the repaint that writes nothing.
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
  const handlers = Object.fromEntries(['answer', 'resume', 'open', 'viewPr', 'createPr', 'openFile', 'fold']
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
/** The three faces of the actions' row, as [Open, the main action, the link]: true where one shows. */
const acts = (el) => ['.chat-run-act-open', '.chat-run-act-main', '.chat-run-act-link'].map((sel) => shown(el, sel));
/** Everything a card holds under its top row. */
const UNDER_TOP = ['.chat-run-word', '.chat-run-sub', '.chat-run-line', '.chat-run-strip', '.chat-run-wait', '.chat-run-foot'];
/** What the square card dropped: the old head and its words, the avatars, an agent's own clock, the wait's button and
 *  the result's row. */
const GONE = ['.chat-run-head', '.chat-run-words', '.chat-run-ava', '.chat-run-agent-top', '.chat-run-agent-time',
  '.chat-run-wait-act', '.chat-run-result', '.chat-run-result-link', '.chat-run-result-act', '.chat-run-result-open',
  '.chat-run-result-text', '.chat-run-sum'];

test('clockWords: m:ss under an hour, then 1h 12m; a finished run 31m 02s', () => {
  assert.equal(clockWords({ ms: 65000, since: null }, { now: NOW }), '1:05');
  assert.equal(clockWords({ ms: 60000, since: NOW - 5000 }, { now: NOW }), '1:05', 'a ticking clock adds the time since');
  assert.equal(clockWords({ ms: 0, since: NOW - 4320000 }, { now: NOW }), '1h 12m');
  assert.equal(clockWords({ ms: 1862000, since: null }, { now: NOW, ended: true }), '31m 02s');
  assert.equal(clockWords({ ms: 42000, since: null }, { now: NOW, ended: true }), '42s');
  assert.equal(clockWords(null), '');
});

test('working, one agent: the top row (name and clock), the state in the large type over its sub-line, the line, and at the foot the agent row and what waits; nothing else shows', () => {
  const m = mount();
  const el = paint(m, cardOf(3));
  assert.equal(el.tagName, 'SECTION');
  assert.equal(el.className, 'chat-run-card');
  assert.equal(el.getAttribute('aria-label'), 'Fix the login');
  assert.equal(el.dataset.state, 'working');
  assert.equal(el.hasAttribute('data-folded'), false);
  assert.equal(el.hasAttribute('data-empty'), false);
  assert.deepEqual([...el.children].map((n) => n.className),
    ['chat-run-top', 'chat-run-word', 'chat-run-sub', 'chat-run-line', 'chat-run-strip', 'chat-run-wait', 'chat-run-foot'],
    'the card, top to foot');
  // The top row: the run's name (the heading, the fold button) and the clock.
  assert.equal(q(el, '.chat-run-top > h3.chat-run-title .chat-run-name').textContent, 'Fix the login');
  assert.equal(q(el, '.chat-run-top > span.chat-run-time').textContent, '0:00');
  assert.equal(shown(el, '.chat-run-time'), true);
  // The state word and its sub-line are paragraphs of their own: the sub-line carries no " · " before it now.
  const word = q(el, 'p.chat-run-word');
  assert.equal(word.textContent, 'Building');
  assert.equal(word.hasAttribute('data-tone'), false, 'a working word is in --ink');
  assert.equal(q(el, 'p.chat-run-sub').textContent, 'task 3 of 8');
  assert.equal(shown(el, '.chat-run-sub'), true);
  // The state's mark and short word are the folded card's: painted, not shown.
  assert.equal(q(el, '.chat-run-mark > .status-dot').dataset.state, 'working');
  assert.equal(shown(el, '.chat-run-mark'), false);
  assert.equal(shown(el, '.chat-run-short'), false);
  assert.ok(q(el, '.chat-run-line .rl'), 'the run page\'s own status line');
  assert.equal(shown(el, '.chat-run-line'), true);
  // The foot: who works on what, on one line (the doing carries its own space after the name).
  assert.equal(shown(el, '.chat-run-foot'), true);
  const rows = [...el.querySelectorAll('.chat-run-foot > .chat-run-agent')];
  assert.deepEqual(rows.map((r) => r.hidden), [false, true], 'one agent row');
  assert.equal(q(rows[0], 'b.chat-run-agent-name').textContent, 'Implementation');
  assert.equal(q(rows[0], '.chat-run-agent-doing').textContent, ' Working');
  assert.equal(q(rows[0], '.chat-run-agent-words').textContent, 'Implementation Working');
  assert.equal(q(rows[0], '.chat-run-agent-dot').getAttribute('aria-hidden'), 'true');
  assert.equal(q(el, '.chat-run-foot > .chat-run-more').textContent, '5 tasks wait');
  for (const sel of ['.chat-run-wait', '.chat-run-acts', '.chat-run-file', '.chat-run-strip']) {
    assert.equal(shown(el, sel), false, `${sel} has nothing to show`);
  }
  for (const sel of GONE) assert.equal(el.querySelector(sel), null, `${sel} left with the square card`);
});

test('an agent row has no avatar and no clock of its own (both left with the square card): a family and a glyph handed in are never painted; idle is a class; every word is text', () => {
  const m = mount();
  const el = paint(m, card({ agents: [
    { key: 'a', name: '<img src=x>Odd', doing: '<i>x</i>', time: { ms: 5000, since: null }, fam: 'h-evil x', icon: '<script>1</script><path d="M1 1"/>', idle: true },
    { key: 'b', name: 'Review', doing: '', time: null, fam: 'blue', icon: '', idle: false },
    { key: 'c', name: 'Third', doing: 'never drawn', time: null, fam: 'blue', icon: '', idle: false }] }));
  const rows = [...el.querySelectorAll('.chat-run-agent')];
  assert.equal(rows.length, 2, 'two rows at most: the card counts the rest in its more line');
  assert.deepEqual(rows.map((r) => r.hidden), [false, false]);
  // The removed avatar: no family class, no glyph, nothing of the agent's `fam` and `icon` reaches the card.
  assert.equal(el.querySelector('.chat-run-ava'), null);
  for (const sel of ['script', 'img', 'i', '.chat-run-agent svg', '.chat-run-agent-time', '.chat-run-agent-top']) {
    assert.equal(el.querySelector(sel), null, sel);
  }
  assert.ok(!el.innerHTML.includes('h-evil'), 'the family is not a class anywhere');
  assert.deepEqual([...rows[0].children].map((n) => n.className), ['chat-run-agent-dot', 'chat-run-agent-words']);
  assert.equal(q(rows[0], '.chat-run-agent-name').textContent, '<img src=x>Odd', 'through textContent');
  assert.equal(q(rows[0], '.chat-run-agent-doing').textContent, ' <i>x</i>');
  assert.ok(!rows[0].textContent.includes('0:05'), 'no time of its own: the card\'s clock is the one clock');
  assert.equal(rows[0].classList.contains('is-idle'), true, 'idle is dimmed, with a still dot');
  assert.equal(rows[1].classList.contains('is-idle'), false);
  assert.equal(q(rows[1], '.chat-run-agent-doing').textContent, '', 'nothing done yet adds no space after the name');
  assert.ok(!el.textContent.includes('Third'));
  // An agent that left takes its row; one that woke loses the class.
  paint(m, card({ agents: [{ key: 'a', name: 'Odd', doing: 'x', time: null, fam: 'blue', icon: '', idle: false }] }), {}, el);
  assert.deepEqual(rows.map((r) => r.hidden), [false, true]);
  assert.equal(rows[0].classList.contains('is-idle'), false);
});

test('needs you: the wait block asks and holds no button now; Answer is the card\'s action at its foot, with its arrow, and calls answer; the word is the asking ink', () => {
  const m = mount();
  const el = paint(m, card({ state: 'needs-you', word: 'Needs you',
    wait: { kind: 'ask', title: 'Plan asks', text: 'Which database?', act: { id: 'answer', label: 'Answer' } } }));
  assert.equal(q(el, '.chat-run-word').dataset.tone, 'ask');
  assert.equal(shown(el, '.chat-run-wait'), true);
  assert.equal(q(el, '.chat-run-wait-dot').dataset.kind, 'ask');
  assert.equal(q(el, '.chat-run-wait-dot').textContent, '?');
  assert.equal(q(el, '.chat-run-wait-dot').getAttribute('aria-hidden'), 'true');
  assert.equal(q(el, '.chat-run-wait-title').textContent, 'Plan asks');
  assert.equal(q(el, '.chat-run-wait-text').textContent, 'Which database?');
  // The wait's button left the block (.chat-run-wait-act): what it waits on has the card's one action, at the foot.
  assert.equal(el.querySelector('.chat-run-wait button, .chat-run-wait a, .chat-run-wait-act'), null);
  const row = q(el, '.chat-run-foot > .chat-run-acts');
  assert.equal(row.hidden, false);
  assert.equal(row.dataset.act, 'answer');
  assert.deepEqual(acts(el), [false, true, false], 'the main action alone');
  const btn = q(row, 'button.chat-run-act-main');
  assert.equal(btn.className, 'btn btn-primary chat-run-act chat-run-act-main');
  assert.equal(btn.type, 'button');
  assert.equal(q(btn, '.chat-run-act-label').textContent, 'Answer');
  assert.equal(btn.textContent, 'Answer', 'the arrow is a picture, not a word');
  assert.equal(btn.hasAttribute('data-min-level'), false, 'for every level');
  const go = q(btn, '.chat-run-act-go');
  assert.equal(go.hidden, false, 'Answer carries its arrow');
  assert.equal(go.getAttribute('aria-hidden'), 'true');
  assert.ok(go.querySelector('svg'));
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

test('paused: the pause icon, Resume at the foot calls resume and carries no arrow', () => {
  const m = mount();
  const el = paint(m, card({ state: 'paused', word: 'Paused',
    wait: { kind: 'pause', title: 'Paused by you', text: 'Nothing runs until you resume', act: { id: 'resume', label: 'Resume' } } }));
  assert.equal(q(el, '.chat-run-wait-dot').dataset.kind, 'pause');
  assert.ok(q(el, '.chat-run-wait-dot svg'), 'an icon, not a letter');
  assert.equal(q(el, '.chat-run-wait-dot').textContent, '');
  assert.equal(q(el, '.chat-run-acts').dataset.act, 'resume');
  assert.deepEqual(acts(el), [false, true, false]);
  const btn = q(el, '.chat-run-act-main');
  assert.equal(q(btn, '.chat-run-act-label').textContent, 'Resume');
  assert.equal(shown(btn, '.chat-run-act-go'), false, 'the arrow is Answer\'s alone');
  assert.equal(btn.hasAttribute('data-min-level'), false);
  click(m, btn);
  assert.deepEqual(m.calls, [['resume']]);
});

test('waiting for a slot: the clock icon, no action: the card has no actions row', () => {
  const m = mount();
  const el = paint(m, card({ wait: { kind: 'clock', title: 'Waiting for a free slot', text: '', act: null } }));
  assert.ok(q(el, '.chat-run-wait-dot svg'));
  assert.equal(q(el, '.chat-run-wait-title').textContent, 'Waiting for a free slot');
  assert.equal(shown(el, '.chat-run-acts'), false);
  assert.equal(shown(el, '.chat-run-wait-text'), false, 'no text, no line');
  // A wait that goes takes its block; one that gains an action gains the row.
  paint(m, card(), {}, el);
  assert.equal(shown(el, '.chat-run-wait'), false);
  paint(m, card({ state: 'paused', wait: { kind: 'pause', title: 'Paused', text: '', act: { id: 'resume', label: 'Resume' } } }), {}, el);
  assert.equal(shown(el, '.chat-run-wait'), true);
  assert.equal(shown(el, '.chat-run-acts'), true);
});

test('failed: "!" in the wait mark, the word names its tone (ink, not red: the card is grey scale), Open stands alone at the foot and calls open', () => {
  const m = mount();
  const el = paint(m, card({ state: 'failed', word: 'Failed', clock: { ms: 1862000, since: null },
    wait: { kind: 'failed', title: 'npm test exited 1', text: '', act: { id: 'open', label: 'Open' } } }));
  assert.equal(el.dataset.state, 'failed', 'the stylesheet draws a failed run\'s Open in ink by this');
  assert.equal(q(el, '.chat-run-word').dataset.tone, 'failed');
  assert.equal(q(el, '.chat-run-wait-dot').dataset.kind, 'failed');
  assert.equal(q(el, '.chat-run-wait-dot').textContent, '!');
  assert.equal(q(el, '.chat-run-time').textContent, '31m 02s', 'a failed run has ended');
  assert.equal(q(el, '.chat-run-acts').dataset.act, 'open');
  assert.deepEqual(acts(el), [true, false, false], 'Open alone');
  const open = q(el, 'button.chat-run-act-open');
  assert.equal(open.className, 'btn chat-run-act chat-run-act-open');
  assert.equal(open.type, 'button');
  assert.equal(open.textContent, 'Open');
  click(m, open);
  assert.deepEqual(m.calls, [['open']]);
});

test('done: the actions row links the pull request and holds nothing else; viewPr gets its address and the link does not navigate', () => {
  const m = mount();
  const el = paint(m, card({ state: 'in-review', word: 'In review', clock: { ms: 1862000, since: null },
    result: { text: 'Opened pull request 1852', act: { id: 'view-pr', label: 'View PR', href: URL_PR } } }));
  assert.equal(q(el, '.chat-run-word').dataset.tone, 'done');
  assert.equal(q(el, '.chat-run-time').textContent, '31m 02s');
  // The row holds its action and nothing else: no words beside it, whatever the result carries.
  const row = q(el, '.chat-run-foot > .chat-run-acts');
  assert.equal(row.hidden, false);
  assert.equal(row.dataset.act, 'view-pr');
  assert.equal(row.textContent, 'OpenView PR', 'the hidden Open, the hidden main action (no label), the link: no other text');
  assert.ok(!el.textContent.includes('Opened pull request'), 'the result\'s words are never painted');
  assert.deepEqual(acts(el), [false, false, true], 'the link alone: Open only beside an Advanced action');
  const a = q(row, 'a.chat-run-act-link');
  assert.equal(a.className, 'btn chat-run-act chat-run-act-link');
  assert.deepEqual([a.hidden, a.getAttribute('href'), a.target, a.rel, a.textContent],
    [false, URL_PR, '_blank', 'noopener noreferrer', 'View PR']);
  assert.equal(q(a, '.chat-run-act-label').textContent, 'View PR');
  assert.ok(q(a, '.chat-run-act-label + .ic svg'), 'the mark of a link that leaves the app, after its words');
  const ev = new m.win.MouseEvent('click', { bubbles: true, cancelable: true });
  a.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(m.calls, [['viewPr', URL_PR]]);
  // Without a viewPr handler the link opens the pull request itself.
  const m2 = mount();
  delete m2.handlers.viewPr;
  const el2 = paint(m2, card({ result: { act: { id: 'view-pr', label: 'View PR', href: URL_PR } } }));
  const ev2 = new m2.win.MouseEvent('click', { bubbles: true, cancelable: true });
  q(el2, '.chat-run-act-link').dispatchEvent(ev2);
  assert.equal(ev2.defaultPrevented, false);
  assert.deepEqual(m2.calls, []);
});

test('Create PR and Fix conflicts are Advanced, with Open beside them at every level; a plain Open stands alone', () => {
  const m = mount();
  const el = paint(m, card({ state: 'ready', word: 'Ready to ship',
    result: { act: { id: 'create-pr', label: 'Create PR' } } }));
  const row = q(el, '.chat-run-acts');
  const btn = q(el, '.chat-run-act-main');
  const open = q(el, '.chat-run-act-open');
  assert.equal(row.dataset.act, 'create-pr');
  assert.deepEqual([btn.hidden, q(btn, '.chat-run-act-label').textContent, btn.dataset.minLevel], [false, 'Create PR', 'advanced']);
  assert.equal(btn.className, 'btn btn-primary chat-run-act chat-run-act-main');
  assert.equal(shown(btn, '.chat-run-act-go'), false, 'no arrow: it is Answer\'s');
  // O6: at Simple the Advanced action is not drawn, so the row still ends in an action for every level.
  assert.equal(open.hidden, false);
  assert.equal(open.hasAttribute('data-min-level'), false);
  assert.deepEqual([...row.children], [open, btn, q(el, '.chat-run-act-link')], 'Open first, the main action at the right');
  assert.deepEqual(acts(el), [true, true, false]);
  click(m, btn);
  click(m, open);
  assert.deepEqual(m.calls, [['createPr'], ['open']]);
  m.calls.length = 0;
  paint(m, card({ state: 'needs-you', word: 'Conflicts', result: { act: { id: 'fix-conflicts', label: 'Fix conflicts' } } }), {}, el);
  assert.equal(row.dataset.act, 'fix-conflicts');
  assert.deepEqual([q(btn, '.chat-run-act-label').textContent, btn.dataset.minLevel], ['Fix conflicts', 'advanced']);
  assert.deepEqual(acts(el), [true, true, false]);
  click(m, btn);
  assert.deepEqual(m.calls, [['open']], 'Fix conflicts opens the run');
  m.calls.length = 0;
  // A plain Open is the Open button alone, for every level: the main action goes and loses its level.
  paint(m, card({ state: 'stopped', word: 'Stopped', result: { act: { id: 'open', label: 'Open' } } }), {}, el);
  assert.equal(row.dataset.act, 'open');
  assert.deepEqual(acts(el), [true, false, false]);
  assert.equal(btn.hasAttribute('data-min-level'), false, 'no Advanced mark left on the hidden button');
  assert.equal(open.hasAttribute('data-min-level'), false);
  click(m, open);
  assert.deepEqual(m.calls, [['open']]);
});

test('a result with words and no action shows no actions row: the row is for the action alone', () => {
  const m = mount();
  const el = paint(m, card({ state: 'stopped', word: 'Stopped', result: { text: 'You stopped it', act: null } }));
  assert.equal(shown(el, '.chat-run-acts'), false);
  paint(m, card({ state: 'stopped', word: 'Stopped', result: { text: 'You stopped it', act: { id: 'open', label: 'Open' } } }), {}, el);
  assert.equal(shown(el, '.chat-run-acts'), true);
  assert.deepEqual(acts(el), [true, false, false]);
  assert.equal(q(el, '.chat-run-act-open').textContent, 'Open');
  assert.ok(!el.textContent.includes('You stopped it'), 'the words are never painted');
});

test('one action per card: what the run waits on has it (Answer, Resume, a failed run\'s Open), else the result\'s', () => {
  const m = mount();
  const result = { act: { id: 'create-pr', label: 'Create PR' } };
  const el = paint(m, card({ state: 'needs-you', word: 'Needs you', result,
    wait: { kind: 'ask', title: 'Plan asks', text: '', act: { id: 'answer', label: 'Answer' } } }));
  const btn = q(el, '.chat-run-act-main');
  assert.equal(q(el, '.chat-run-acts').dataset.act, 'answer');
  assert.deepEqual(acts(el), [false, true, false], 'Answer alone: no Open beside it, no second action');
  assert.equal(q(btn, '.chat-run-act-label').textContent, 'Answer');
  assert.equal(btn.hasAttribute('data-min-level'), false, 'the result\'s Advanced mark is not on the wait\'s action');
  click(m, btn);
  assert.deepEqual(m.calls, [['answer']]);
  m.calls.length = 0;
  // A wait with no action of its own leaves the row to the result.
  paint(m, card({ state: 'ready', word: 'Ready to ship', result,
    wait: { kind: 'clock', title: 'Waiting for checks', text: '', act: null } }), {}, el);
  assert.equal(q(el, '.chat-run-acts').dataset.act, 'create-pr');
  assert.deepEqual(acts(el), [true, true, false]);
  assert.equal(shown(btn, '.chat-run-act-go'), false, 'the arrow left with Answer');
  click(m, btn);
  assert.deepEqual(m.calls, [['createPr']]);
  m.calls.length = 0;
  // A failed run's Open wins over a result's link.
  paint(m, card({ state: 'failed', word: 'Failed', result: { act: { id: 'view-pr', label: 'View PR', href: URL_PR } },
    wait: { kind: 'failed', title: 'npm test exited 1', text: '', act: { id: 'open', label: 'Open' } } }), {}, el);
  assert.deepEqual(acts(el), [true, false, false]);
  // No action anywhere: no row.
  paint(m, card(), {}, el);
  assert.equal(shown(el, '.chat-run-acts'), false);
});

test('the newest file: a pill at the foot with the file\'s bare name, "Open {name}" as its label for a reader, "+{more}", and openFile gets its path', () => {
  const m = mount();
  const el = paint(m, card({ file: { path: 'docs/plan.md', name: 'plan.md', more: 2 } }));
  const pill = q(el, '.chat-run-foot > button.chat-run-file');
  assert.equal(pill.className, 'row-btn chat-run-file');
  assert.equal(pill.type, 'button');
  assert.equal(pill.hidden, false);
  // The name alone is drawn; "Open" moved into the pill's accessible name.
  assert.equal(q(pill, '.chat-run-file-name').textContent, 'plan.md');
  assert.equal(pill.getAttribute('aria-label'), 'Open plan.md');
  assert.equal(q(pill, '.chat-run-file-more').textContent, '+2');
  assert.deepEqual([...pill.children].map((n) => n.className),
    ['ic chat-run-file-ic', 'chat-run-file-name', 'chat-run-file-more', 'ic chat-run-file-go'], 'the file icon, the name, the count, a chevron');
  assert.ok(q(pill, '.chat-run-file-ic svg') && q(pill, '.chat-run-file-go svg'));
  click(m, pill);
  assert.deepEqual(m.calls, [['openFile', 'docs/plan.md']]);
  paint(m, card({ file: { path: 'a.md', name: 'a.md', more: 0 } }), {}, el);
  assert.equal(q(pill, '.chat-run-file-name').textContent, 'a.md');
  assert.equal(pill.getAttribute('aria-label'), 'Open a.md');
  assert.equal(shown(el, '.chat-run-file-more'), false);
  // No file, or one with no path: no pill.
  paint(m, card({ file: { path: '', name: 'ghost.md', more: 0 } }), {}, el);
  assert.equal(pill.hidden, true);
  paint(m, card(), {}, el);
  assert.equal(pill.hidden, true);
});

test('the checks strip: one cell per check, in its state; what the run waits on is the note under the cells, and the wait block is then not drawn', () => {
  const m = mount();
  const wait = { kind: 'clock', title: 'Waiting for checks', text: '2 of 4 passed', act: null };
  const el = paint(m, card({ state: 'in-review', strip: ['done', 'done', 'work', 'failed'], wait }));
  assert.equal(shown(el, '.chat-run-strip'), true);
  const cells = [...el.querySelectorAll('.chat-run-strip > .chat-cells > .chat-cell')];
  assert.deepEqual(cells.map((c) => c.dataset.state), ['done', 'done', 'work', 'failed']);
  assert.equal(q(el, '.chat-cells').getAttribute('aria-label'), '2 of 4 checks passed');
  assert.equal(q(el, '.chat-cells').getAttribute('role'), 'img');
  // The note: the wait's title · its text. The block that would say the same is hidden.
  assert.equal(q(el, '.chat-run-strip > .chat-run-strip-note').textContent, 'Waiting for checks · 2 of 4 passed');
  assert.equal(shown(el, '.chat-run-wait'), false);
  paint(m, card({ state: 'in-review', strip: ['done', 'work'], wait: { ...wait, text: '' } }), {}, el);
  assert.equal(q(el, '.chat-run-strip-note').textContent, 'Waiting for checks', 'no text, no dot');
  paint(m, card({ strip: ['done', 'done'] }), {}, el);
  assert.equal(el.querySelectorAll('.chat-cell').length, 2, 'cells go with the checks');
  assert.equal(q(el, '.chat-run-strip-note').textContent, '', 'nothing waits: an empty note (the stylesheet hides it)');
  // The wait's action is still the card's: the note takes the block's words, not its button.
  paint(m, card({ state: 'failed', strip: ['done', 'failed'],
    wait: { kind: 'failed', title: 'A check failed', text: '', act: { id: 'open', label: 'Open' } } }), {}, el);
  assert.equal(shown(el, '.chat-run-wait'), false);
  assert.deepEqual(acts(el), [true, false, false]);
  // No checks: no strip, and the wait block is drawn again.
  paint(m, card({ wait }), {}, el);
  assert.equal(shown(el, '.chat-run-strip'), false);
  assert.equal(shown(el, '.chat-run-wait'), true);
  assert.equal(q(el, '.chat-run-wait-title').textContent, 'Waiting for checks');
  paint(m, card({ strip: [], wait }), {}, el);
  assert.equal(shown(el, '.chat-run-strip'), false, 'an empty list is no strip');
  assert.equal(shown(el, '.chat-run-wait'), true);
});

test('the fold button: the run\'s name is the card\'s heading and its fold; it says Fold or Unfold with the name, a press calls fold, and it is one button across repaints', () => {
  const m = mount();
  const c = cardOf(3);
  const el = paint(m, c);
  const fold = q(el, '.chat-run-top > h3.chat-run-title > button.chat-run-fold');
  assert.ok(fold, 'the heading holds the button');
  assert.equal(fold.type, 'button');
  assert.deepEqual([...fold.children].map((n) => n.className),
    ['chat-run-mark', 'chat-run-name', 'chat-run-short', 'ic chat-run-chev'], 'the mark, the name, the short word, the chevron');
  assert.equal(q(fold, '.chat-run-mark').getAttribute('aria-hidden'), 'true', 'the short word beside the mark names the state');
  assert.ok(q(fold, '.chat-run-chev svg'));
  assert.equal(q(fold, '.chat-run-name').textContent, 'Fix the login');
  assert.deepEqual([fold.getAttribute('aria-expanded'), fold.getAttribute('aria-label')], ['true', 'Fold Fix the login']);
  click(m, fold);
  assert.deepEqual(m.calls, [['fold']], 'the column folds the group: the card only says it was pressed');
  assert.equal(el.hasAttribute('data-folded'), false, 'a press alone folds nothing: the next paint says so');
  // Folded by the next paint: the same button, so the focus stays on it.
  fold.focus();
  paint(m, c, { folded: true }, el);
  assert.equal(q(el, '.chat-run-fold'), fold);
  assert.equal(m.doc.activeElement, fold);
  assert.deepEqual([fold.getAttribute('aria-expanded'), fold.getAttribute('aria-label')], ['false', 'Unfold Fix the login']);
  click(m, fold);
  assert.deepEqual(m.calls, [['fold'], ['fold']], 'one handler for both ways');
  // A new title renames the card, its heading and the button.
  paint(m, c, { title: 'Team invites' }, el);
  assert.equal(el.getAttribute('aria-label'), 'Team invites');
  assert.equal(q(fold, '.chat-run-name').textContent, 'Team invites');
  assert.equal(fold.getAttribute('aria-label'), 'Fold Team invites');
  // No title: the card is named by its word, the heading reads Run.
  paint(m, c, { title: '' }, el);
  assert.equal(el.getAttribute('aria-label'), 'Building');
  assert.equal(q(fold, '.chat-run-name').textContent, 'Run');
  assert.equal(fold.getAttribute('aria-label'), 'Fold run');
  // No fold handler: a press does nothing and throws nothing.
  const m2 = mount();
  delete m2.handlers.fold;
  click(m2, q(paint(m2, c), '.chat-run-fold'));
  assert.deepEqual(m2.calls, []);
});

test('folded: the top row alone (this replaces "the head, the line, the wait and the result stay"): the state\'s mark, the name and the state\'s short word; the clock and everything under the row go; no line names the widgets it hides', () => {
  const m = mount();
  const c = { ...cardOf(3), sub: 'task 3 of 8', wait: { kind: 'clock', title: 'Waiting for checks', text: '', act: null },
    file: { path: 'a.md', name: 'a.md', more: 0 }, result: { act: { id: 'open', label: 'Open' } } };
  const el = paint(m, c, { folded: true, sum: 'Plans 1 of 4 built · Tests 212 of 214 pass' });
  assert.equal(el.dataset.folded, 'true');
  assert.equal(el.hasAttribute('data-empty'), false);
  assert.equal(shown(el, '.chat-run-top'), true);
  assert.equal(q(el, '.chat-run-fold').getAttribute('aria-expanded'), 'false');
  // The row: the mark (the state's own dot), the name, the short word.
  assert.equal(shown(el, '.chat-run-mark'), true);
  assert.equal(q(el, '.chat-run-mark > .status-dot').dataset.state, 'working');
  assert.equal(q(el, '.chat-run-name').textContent, 'Fix the login');
  assert.equal(shown(el, '.chat-run-short'), true);
  assert.equal(q(el, '.chat-run-short').textContent, 'Working', 'the state\'s short word, not the card\'s large one (Building)');
  assert.equal(shown(el, '.chat-run-time'), false, 'no clock on a folded card');
  for (const sel of UNDER_TOP) assert.equal(shown(el, sel), false, `${sel} is hidden`);
  assert.equal(el.querySelector('.chat-run-sum'), null);
  assert.ok(!el.textContent.includes('Plans 1 of 4 built'), 'a sum handed in is not painted');
  // The strip is under the row too.
  const el2 = paint(m, { ...c, strip: ['done', 'work'] }, { folded: true });
  for (const sel of UNDER_TOP) assert.equal(shown(el2, sel), false, `${sel} is hidden`);
  // Unfolded again: the card comes back whole, and the mark and the short word go.
  paint(m, c, { folded: false }, el);
  assert.equal(el.hasAttribute('data-folded'), false);
  assert.equal(q(el, '.chat-run-fold').getAttribute('aria-expanded'), 'true');
  for (const sel of ['.chat-run-time', ...UNDER_TOP.filter((s) => s !== '.chat-run-strip'), '.chat-run-more', '.chat-run-file', '.chat-run-acts']) {
    assert.equal(shown(el, sel), true, `${sel} shows`);
  }
  assert.equal(shown(el, '.chat-run-mark'), false);
  assert.equal(shown(el, '.chat-run-short'), false);
});

test('the folded card\'s mark and short word, by state: the check for a run that ended well, else the state\'s own dot; Needs you in the asking tone; a state with no dot has no mark', () => {
  const m = mount();
  let el = null;
  const fold = (over) => { el = paint(m, card(over), { folded: true }, el); return el; };
  // [state, the short word, its tone, a check]
  const rows = [
    ['working', 'Working', undefined, false], ['paused', 'Paused', undefined, false], ['stopped', 'Stopped', undefined, false],
    ['needs-you', 'Needs you', 'ask', false], ['failed', 'Failed', 'failed', false],
    ['ready', 'Ready', 'done', true], ['in-review', 'In review', 'done', true], ['merged', 'Merged', 'done', true],
    ['done', 'Done', 'done', true],
  ];
  for (const [state, word, tone, check] of rows) {
    fold({ state, word: 'A longer word' });
    const dot = q(el, '.chat-run-mark > .status-dot');
    assert.equal(shown(el, '.chat-run-mark'), true, state);
    assert.equal(dot.dataset.state, state);
    assert.equal(dot.classList.contains('is-done-check'), check, `${state}: ${check ? 'the done check' : 'its own dot'}`);
    assert.equal(dot.dataset.symbol === 'check', check, state);
    assert.deepEqual([shown(el, '.chat-run-short'), q(el, '.chat-run-short').textContent, q(el, '.chat-run-short').dataset.tone],
      [true, word, tone], state);
  }
  assert.equal(q(el, '.chat-run-mark').getAttribute('aria-hidden'), 'true', 'the check is not read twice: Done stands beside it');
  // A state the app does not know: no dot, no word; the row is the name.
  fold({ state: 'odd', word: 'Odd' });
  assert.equal(shown(el, '.chat-run-mark'), false);
  assert.equal(shown(el, '.chat-run-short'), false);
  assert.equal(q(el, '.status-dot').className, 'status-dot');
  assert.equal(q(el, '.chat-run-short').hasAttribute('data-tone'), false);
});

test('no facts yet ({}): the card is its top row alone, the run\'s name and the fold; the facts fill the same card', () => {
  const m = mount();
  const el = paint(m, {});
  assert.equal(el.dataset.empty, 'true');
  assert.equal(el.dataset.state, '');
  assert.equal(el.hasAttribute('data-folded'), false);
  assert.equal(el.getAttribute('aria-label'), 'Fix the login');
  assert.equal(shown(el, '.chat-run-top'), true);
  assert.equal(q(el, '.chat-run-name').textContent, 'Fix the login');
  for (const sel of ['.chat-run-mark', '.chat-run-short', '.chat-run-time', ...UNDER_TOP]) assert.equal(shown(el, sel), false, `${sel} is hidden`);
  assert.equal(q(el, '.status-dot').className, 'status-dot', 'no state, no dot');
  assert.equal(el.textContent, 'Fix the loginOpen', 'the name, and the hidden Open\'s fixed word: nothing else');
  click(m, q(el, '.chat-run-fold'));
  assert.deepEqual(m.calls, [['fold']], 'it folds before its facts come');
  // Folded with no facts: both marks, still the row alone.
  paint(m, {}, { folded: true }, el);
  assert.deepEqual([el.dataset.empty, el.dataset.folded], ['true', 'true']);
  assert.equal(shown(el, '.chat-run-mark'), false);
  // Not an object: the same card.
  const el2 = paint(m, null);
  assert.equal(el2.dataset.empty, 'true');
  // The facts come: the same element, no longer empty.
  assert.equal(paint(m, cardOf(3), {}, el), el);
  assert.equal(el.hasAttribute('data-empty'), false);
  assert.equal(el.dataset.state, 'working');
  for (const sel of ['.chat-run-time', '.chat-run-word', '.chat-run-sub', '.chat-run-line', '.chat-run-foot']) {
    assert.equal(shown(el, sel), true, `${sel} shows`);
  }
});

test('the state word\'s fit: up to 13 characters it takes the large type on one line (data-fit="l"); a longer one steps down ("s")', () => {
  const m = mount();
  const el = paint(m, card({ word: 'Building' }));
  const word = q(el, '.chat-run-word');
  const fit = (w) => { paint(m, card({ word: w }), {}, el); return word.dataset.fit; };
  assert.equal(word.dataset.fit, 'l');
  assert.equal('Ready to ship'.length, 13);
  assert.equal(fit('Ready to ship'), 'l', '13 still fits');
  assert.equal('Needs a review'.length, 14);
  assert.equal(fit('Needs a review'), 's', '14 does not');
  assert.equal(fit('Waiting for your answer'), 's');
  assert.equal(word.textContent, 'Waiting for your answer');
  assert.equal(fit('Merged'), 'l', 'a shorter word takes the large type back');
  // The tone and the fit are two marks of one word.
  paint(m, card({ state: 'needs-you', word: 'Waiting for your answer' }), {}, el);
  assert.deepEqual([word.dataset.tone, word.dataset.fit], ['ask', 's']);
});

test('a repaint with nothing new writes nothing; a new now moves the clock alone', () => {
  const m = mount();
  const c = { ...cardOf(3), clock: { ms: 60000, since: NOW - 5000 }, file: { path: 'a.md', name: 'a.md', more: 1 },
    wait: { kind: 'pause', title: 'Paused', text: 't', act: { id: 'resume', label: 'Resume' } },
    strip: ['done', 'work'] };
  const ended = { ...c, state: 'ready', clock: { ms: 1862000, since: null }, result: { act: { id: 'create-pr', label: 'Create PR' } } };
  const asks = { ...cardOf(3), state: 'needs-you', word: 'Waiting for your answer',
    wait: { kind: 'ask', title: 'Plan asks', text: 'Which database?', act: { id: 'answer', label: 'Answer' } } };
  const el2 = paint(m, ended, { folded: true });
  const el3 = paint(m, {});
  const el4 = paint(m, asks);
  const el = paint(m, c);
  const mo = new m.win.MutationObserver(() => {});
  mo.observe(m.host, { subtree: true, childList: true, attributes: true, characterData: true });
  assert.equal(paint(m, c, {}, el), el, 'the same element');
  paint(m, { ...c }, {}, el);
  paint(m, { ...ended }, { folded: true }, el2);
  paint(m, {}, {}, el3);
  paint(m, { ...asks }, {}, el4);
  assert.deepEqual(mo.takeRecords(), [], 'an equal paint queues no record');
  paint(m, c, { now: NOW + 1000 }, el);
  const recs = mo.takeRecords();
  assert.ok(recs.length > 0);
  assert.ok(recs.every((r) => r.target === q(el, '.chat-run-time') || r.target.parentNode === q(el, '.chat-run-time')),
    'only the clock changed');
  assert.equal(q(el, '.chat-run-time').textContent, '1:06');
  // A folded card's clock is not shown, and a tick still writes nothing but its text.
  paint(m, { ...ended, clock: { ms: 60000, since: NOW - 5000 } }, { folded: true }, el2);
  mo.takeRecords();
  paint(m, { ...ended, clock: { ms: 60000, since: NOW - 5000 } }, { folded: true, now: NOW + 1000 }, el2);
  assert.ok(mo.takeRecords().every((r) => r.target === q(el2, '.chat-run-time') || r.target.parentNode === q(el2, '.chat-run-time')));
  assert.equal(shown(el2, '.chat-run-time'), false);
});

test('a card with no state and no clock still paints: it is named by its word, with no clock and a bare dot', () => {
  const m = mount();
  const el = paint(m, { word: 'Run' }, { title: '' });
  assert.equal(el.getAttribute('aria-label'), 'Run');
  assert.equal(el.hasAttribute('data-empty'), false, 'a word is a fact');
  assert.equal(q(el, '.chat-run-word').textContent, 'Run');
  assert.equal(shown(el, '.chat-run-word'), true);
  assert.equal(shown(el, '.chat-run-time'), false);
  assert.equal(shown(el, '.chat-run-sub'), false);
  assert.equal(q(el, '.status-dot').className, 'status-dot');
});

test('a card with no line hides the line host, folded or not: the status line\'s painter hides a host it has no line for, and the card does not show it again', () => {
  // An empty host that shows would hold the line's own space between the sub-line and what follows.
  const m = mount();
  const el = paint(m, { word: 'Run' }, { title: '' });
  assert.equal(q(el, '.chat-run-line').children.length, 0, 'precondition: no line is drawn');
  assert.equal(shown(el, '.chat-run-line'), false, 'no line, no host');
  const el2 = paint(m, card({ line: null }));
  assert.equal(shown(el2, '.chat-run-line'), false, 'a working card whose line has not come');
  // Folded and unfolded again, it stays hidden; a line that comes shows it.
  paint(m, card({ line: null }), { folded: true }, el2);
  paint(m, card({ line: null }), { folded: false }, el2);
  assert.equal(shown(el2, '.chat-run-line'), false);
  paint(m, cardOf(3), {}, el2);
  assert.equal(shown(el2, '.chat-run-line'), true);
  paint(m, card({ line: null }), {}, el2);
  assert.equal(shown(el2, '.chat-run-line'), false, 'the line left: the host hides again');
});

test('the fold button is described by the short word, so a folded card\'s state is spoken though the button\'s name stands in for its content; every card has an id of its own', () => {
  const m = mount();
  const a = paint(m, card({ state: 'needs-you', word: 'Waiting for your answer' }), { folded: true });
  const b = paint(m, card({ state: 'ready', word: 'Ready to ship' }), { folded: true });
  for (const [el, word] of [[a, 'Needs you'], [b, 'Ready']]) {
    const fold = q(el, '.chat-run-fold');
    const short = q(el, '.chat-run-short');
    assert.equal(fold.getAttribute('aria-label'), 'Unfold Fix the login', 'the name replaces the content');
    assert.ok(short.id, 'the short word has an id');
    assert.equal(fold.getAttribute('aria-describedby'), short.id);
    assert.equal(short.textContent, word, 'what a screen reader says after the name');
  }
  assert.notEqual(q(a, '.chat-run-short').id, q(b, '.chat-run-short').id);
});
