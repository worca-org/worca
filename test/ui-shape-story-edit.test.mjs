// test/ui-shape-story-edit.test.mjs — change, remove and Fill in again on the first step's Story
// (ui/public/shape/story-edit.mjs, drawn by story-fold.mjs inside renderCareStart): the field in place, the X, Fill in
// again, the status line, where the focus goes, and what survives the repaint an edit causes. Pure modules in their own
// JSDOM, no app boot. The server is a fetch stub; a repaint is a fresh renderCareStart on the same card with the next
// stored story, as app.js repaints it on the re-emitted frame.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { GUIDE_CHECK_LABELS } from '../src/shared/prompt-check/assessment.mjs';
import { storyHead } from '../src/shared/shape/story.mjs';
import { renderCareStart } from '../ui/public/shape/proposal.mjs';
import { renderStoryFold } from '../ui/public/shape/story-fold.mjs';

// Loaded per test, so each test of the new module reports it missing itself.
const editModule = () => import('../ui/public/shape/story-edit.mjs');

const trackDom = useDomRelease(afterEach);
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const L = GUIDE_CHECK_LABELS.plain;
const part = (id, text, by = 'refiner') => ({ id, label: L[id], text, by });
const gone = (id, by = 'refiner') => ({ id, label: L[id], by });
const STORY = (over = {}) => ({ revision: 1, size: 'large', register: 'plain',
  parts: [part('who', 'Team leads.'), part('trigger', 'Every Monday'), part('limits', 'Only their own runs')], removed: [], ...over });
// The next stored story after each edit, as the engine keeps it.
const removedFrom = (s, id) => ({ ...s, revision: s.revision + 1, parts: s.parts.filter((p) => p.id !== id), removed: [...s.removed, gone(id, 'person')] });
const changedIn = (s, id, text) => ({ ...s, revision: s.revision + 1, parts: s.parts.map((p) => (p.id === id ? part(id, text, 'person') : p)) });
const filledIn = (s, texts) => ({ ...s, revision: s.revision + 1,
  parts: [...s.parts, ...Object.keys(L).filter((id) => texts[id]).map((id) => part(id, texts[id]))],
  removed: s.removed.filter((p) => !texts[p.id]) });

const careEst = (costUsd) => ({ costUsd, minutes: 10, perRun: costUsd });
const ASK = (story) => ({ id: 'care-1', kind: 'care', care: {
  size: 'large', facts: { touches: ['payments'], requirements: 16, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' },
  positions: { lean: { description: 'Lean does', estimate: careEst(18) }, balanced: { description: 'Balanced does', estimate: careEst(18) },
    thorough: { description: 'Thorough does', estimate: careEst(24) } },
  estimateCap: null, history: {}, names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null, story } });

const NOT_WORKED = 'That did not work. Try again.';
const BUSY = 'Refiner is filling in the open parts';

const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
/** The server as a fetch stub: `posts` records each write; `answer` is the next reply; `hold()` keeps replies back. */
function server() {
  const s = { posts: [], status: 200, body: { ok: true, revision: 2 }, held: null };
  s.hold = () => { const gates = []; s.held = gates; return () => { s.held = null; for (const open of gates.splice(0)) open(); }; };
  s.answer = (body, status = 200) => { s.body = body; s.status = status; };
  globalThis.fetch = (url, opts = {}) => {
    s.posts.push({ url: String(url), method: opts.method, headers: opts.headers, body: JSON.parse(opts.body) });
    const { status, body } = s;
    if (s.held) return new Promise((resolve) => s.held.push(() => resolve(response(status, body))));
    return Promise.resolve(response(status, body));
  };
  s.bodies = () => s.posts.map((p) => p.body);
  return s;
}

let pipelines = 0;
/** The first step in a `.qpanel` card of `width`, on its own pipeline unless `pid` is given. */
function mount(story = STORY(), { width = 800, pid = `p-story-${++pipelines}`, submit } = {}) {
  const dom = trackDom(new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>'));
  const doc = dom.window.document;
  const panel = doc.body.appendChild(doc.createElement('div'));
  panel.className = 'qpanel';
  Object.defineProperty(panel, 'clientWidth', { configurable: true, get: () => width });
  const submitted = [];
  const card = { doc, panel, pid, submitted };
  card.paint = (next = story) => {
    panel.replaceChildren();
    renderCareStart(doc, ASK(next), { chip: 'Start', run: { pipelineId: pid },
      submit: submit || ((p) => { submitted.push(p); return true; }) }).render(panel);
    return card;
  };
  const q = (sel) => panel.querySelector(sel);
  const row = (id) => q(`.care-story .rd-kv-row[data-fact="${id}"]`);
  Object.assign(card, {
    row,
    pencil: (id) => q(`.care-story button[aria-label="Change: ${L[id]}"]`),
    x: (id) => q(`.care-story button[aria-label="Remove: ${L[id]}"]`),
    fields: () => [...panel.querySelectorAll('.care-story input')],
    field: () => q('.care-story input'),
    textOf: (id) => row(id)?.querySelector('.care-story-text')?.textContent ?? null,
    head: () => q('.care-story .plan-fold-text')?.textContent ?? null,
    toggle: () => q('.care-story button.plan-check-line'),
    fillButton: () => [...panel.querySelectorAll('.care-story button')].find((b) => b.textContent.trim() === 'Fill in again') ?? null,
    status: () => q('.care-story-status'),
    said: () => q('.care-story-status')?.textContent ?? null,
    radio: (p) => q(`[role="radio"][data-position="${p}"]`),
    estimate: () => q('button.care-fold'),
    start: () => q('.care-go'),
  });
  return card.paint();
}

const click = (el) => {
  assert.ok(el, 'the control to click is on the card');
  el.focus();
  el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true }));
};
const key = (el, k, init = {}) => {
  assert.ok(el, `the element to press ${k} on is on the card`);
  const e = new el.ownerDocument.defaultView.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
};
const type = (el, value) => {
  assert.ok(el, 'a field is open');
  el.value = value;
  el.dispatchEvent(new el.ownerDocument.defaultView.Event('input', { bubbles: true }));
};
const named = (el) => (el ? `${el.tagName.toLowerCase()} "${el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40)}"` : 'nothing');
/** The focus is on `el` (compared by identity: a failing diff of two DOM nodes is unreadable). */
const focused = (card, el, what) => {
  assert.ok(el, `${what} is on the card`);
  assert.ok(card.doc.activeElement === el, `focus on ${what}, not on ${named(card.doc.activeElement)}`);
};

// ── the field in place ────────────────────────────────────────────────────────────────────────────────────────────
test('the pencil turns the proposal into a field in place, named by the part\'s label, focused and selected', () => {
  server();
  const card = mount();
  click(card.pencil('trigger'));
  const field = card.field();
  assert.ok(field, 'a field');
  assert.ok(card.row('trigger').contains(field), 'in that row');
  assert.ok(field.classList.contains('input') && field.classList.contains('input-sm'), 'input.input.input-sm');
  assert.equal(field.value, 'Every Monday');
  assert.equal(field.maxLength, 200);
  assert.equal(card.row('trigger').querySelector('.care-story-text:not([hidden])'), null, 'the field takes the text\'s place');
  focused(card, field, 'the field');
  assert.deepEqual([field.selectionStart, field.selectionEnd], [0, 'Every Monday'.length]);
});

test('R-qa-9: the edit field\'s accessible name is the part\'s label', () => {
  server();
  const card = mount();
  for (const id of ['who', 'trigger', 'limits']) {
    click(card.pencil(id));
    assert.ok(card.field(), `${id}: a field is open`);
    assert.equal(card.field().getAttribute('aria-label'), L[id]);
    assert.equal(card.field().hasAttribute('aria-labelledby'), false, 'nothing overrides the name');
  }
});

test('R-qa-7: Enter saves once, and the focus is on that row\'s pencil after the repaint', async () => {
  const s = server();
  const card = mount();
  click(card.pencil('trigger'));
  type(card.field(), 'Each Friday');
  assert.equal(key(card.field(), 'Enter').defaultPrevented, true);
  await tick();
  assert.deepEqual(s.bodies(), [{ revision: 1, action: 'change', id: 'trigger', text: 'Each Friday' }]);
  assert.deepEqual([s.posts[0].url, s.posts[0].method], [`/api/shape/pipelines/${card.pid}/story`, 'POST']);
  card.paint(changedIn(STORY(), 'trigger', 'Each Friday'));
  assert.equal(card.textOf('trigger'), 'Each Friday');
  assert.equal(card.field(), null);
  focused(card, card.pencil('trigger'), 'the row\'s pencil');
});

test('R-qa-7: Enter with the repaint before the server\'s answer: the pencil keeps the focus when the answer lands', async () => {
  const s = server();
  const release = s.hold();
  const card = mount();
  click(card.pencil('who'));
  type(card.field(), 'Only finance');
  key(card.field(), 'Enter');
  await tick();
  card.paint(changedIn(STORY(), 'who', 'Only finance'));
  focused(card, card.pencil('who'), 'the row\'s pencil');
  release();
  await tick();
  focused(card, card.pencil('who'), 'the row\'s pencil');
});

test('R-qa-7: Escape after typing sends nothing, shows the old text and returns the focus to the pencil', async () => {
  const s = server();
  const card = mount();
  const outside = [];
  card.doc.body.addEventListener('keydown', (e) => outside.push(e.key));
  click(card.pencil('who'));
  type(card.field(), 'Everybody');
  key(card.field(), 'Escape');
  await tick();
  assert.equal(s.posts.length, 0);
  assert.equal(card.field(), null);
  assert.equal(card.textOf('who'), 'Team leads.');
  focused(card, card.pencil('who'), 'the row\'s pencil');
  assert.deepEqual(outside, [], 'the panel and the dialogs never hear that Escape');
  click(card.pencil('who'));
  assert.equal(card.field().value, 'Team leads.', 'the draft is dropped');
  key(card.field(), 'Escape');
  focused(card, card.pencil('who'), 'the pencil after Escape on an untouched field');
});

test('Enter on an empty or unchanged field calls nothing and returns the focus to the pencil', async () => {
  const s = server();
  const card = mount();
  for (const value of ['', '   ', 'Team leads.']) {
    click(card.pencil('who'));
    type(card.field(), value);
    key(card.field(), 'Enter');
    await tick();
    assert.equal(card.field(), null, `"${value}": the field closes`);
    assert.equal(card.textOf('who'), 'Team leads.');
    focused(card, card.pencil('who'), 'the row\'s pencil');
  }
  assert.equal(s.posts.length, 0);
});

test('Enter during IME composition is ignored', async () => {
  const s = server();
  const card = mount();
  click(card.pencil('who'));
  type(card.field(), 'Finance');
  key(card.field(), 'Enter', { isComposing: true });
  await tick();
  assert.equal(s.posts.length, 0);
  assert.equal(card.field()?.value, 'Finance');
});

test('a blur keeps the field and its draft and saves nothing, also across a repaint', async () => {
  const s = server();
  const card = mount();
  click(card.pencil('who'));
  type(card.field(), 'Half a draft');
  card.field().blur();
  await tick();
  assert.equal(s.posts.length, 0);
  assert.equal(card.field()?.value, 'Half a draft');
  card.paint();
  assert.equal(card.field()?.value, 'Half a draft', 'the repaint keeps the open field');
  assert.ok(card.row('who').contains(card.field()), 'in the same row');
  card.paint(removedFrom(STORY(), 'limits'));
  assert.equal(card.field()?.value, 'Half a draft', 'another tab\'s edit keeps the draft too');
  assert.equal(s.posts.length, 0);
});

test('one field at a time: a second pencil closes the first without saving', async () => {
  const s = server();
  const card = mount();
  click(card.pencil('who'));
  type(card.field(), 'Not saved');
  click(card.pencil('limits'));
  await tick();
  assert.equal(card.fields().length, 1);
  assert.ok(card.row('limits').contains(card.field()));
  assert.equal(card.textOf('who'), 'Team leads.');
  assert.equal(s.posts.length, 0);
});

// ── the X ─────────────────────────────────────────────────────────────────────────────────────────────────────────
test('R-qa-8: removing row 1 of 3 sends one removal, then the focus is on row 2\'s pencil', async () => {
  const s = server();
  const card = mount();
  assert.equal(card.status()?.getAttribute('role'), 'status', 'a polite status line');
  assert.equal(card.status().tagName, 'P');
  assert.ok(card.status().classList.contains('cap'));
  assert.equal(card.said(), '', 'empty at first');
  click(card.x('who'));
  await tick();
  assert.deepEqual(s.bodies(), [{ revision: 1, action: 'remove', id: 'who' }]);
  const next = removedFrom(STORY(), 'who');
  card.paint(next);
  focused(card, card.pencil('trigger'), 'row 2\'s pencil');
  assert.equal(card.said(), storyHead(next), 'R-qa-9: the new head text is announced');
});

test('R-qa-4 / R-qa-10: after one removal the head ends "· 1 open" and exactly one "Fill in again" shows; with none open, none', async () => {
  server();
  const card = mount();
  assert.equal(card.fillButton(), null, 'nothing open: no Fill in again');
  click(card.x('who'));
  await tick();
  card.paint(removedFrom(STORY(), 'who'));
  assert.equal(card.head(), 'Story · Refiner filled in 2 parts your message left open · 1 open');
  const buttons = [...card.panel.querySelectorAll('.care-story button')].filter((b) => b.textContent.trim() === 'Fill in again');
  assert.equal(buttons.length, 1);
  const [b] = buttons;
  assert.equal(b.type, 'button');
  for (const cls of ['btn', 'btn-sm', 'btn-quiet']) assert.ok(b.classList.contains(cls), cls);
  assert.equal(b.classList.contains('btn-primary'), false, 'Start requirements stays the one primary');
  assert.equal(b.title, 'Refiner fills in the open parts again');
  const head = card.panel.querySelector('.care-story button.plan-check-line');
  assert.equal(head.contains(b), false, 'never inside the head button');
  assert.ok(b.parentElement === head.parentElement && b.parentElement.matches('.care-story-head'), 'on the head line, beside the head');
  assert.equal(head.nextElementSibling, b, 'at the end of the head line');
  const rows = card.panel.querySelector('.care-story .plan-checks');
  assert.ok(b.compareDocumentPosition(rows) & card.doc.defaultView.Node.DOCUMENT_POSITION_FOLLOWING, 'before the rows in Tab order');
});

test('R-qa-8: removing the last row moves the focus to "Fill in again"; removing a middle row to the next pencil', async () => {
  server();
  const last = mount();
  click(last.x('limits'));
  await tick();
  last.paint(removedFrom(STORY(), 'limits'));
  focused(last, last.fillButton(), '"Fill in again"');
  const middle = mount();
  click(middle.x('trigger'));
  await tick();
  middle.paint(removedFrom(STORY(), 'trigger'));
  focused(middle, middle.pencil('limits'), 'the next row\'s pencil');
});

test('removing the only part reads "Story · no parts filled in · 1 open", draws no row, and focuses "Fill in again"', async () => {
  server();
  const only = STORY({ parts: [part('who', 'Team leads.')] });
  const card = mount(only);
  click(card.x('who'));
  await tick();
  card.paint(removedFrom(only, 'who'));
  const head = card.panel.querySelector('.care-story p.plan-fold-text');
  assert.equal(head?.textContent, 'Story · no parts filled in · 1 open');
  assert.equal(card.panel.querySelector('.care-story .rd-kv-row'), null);
  assert.ok(head.nextElementSibling === card.fillButton() || head.nextElementSibling?.contains(card.fillButton()), 'right after the head');
  focused(card, card.fillButton(), '"Fill in again"');
  assert.equal(card.said(), 'Story · no parts filled in · 1 open');
});

test('a second press while a send is pending is ignored: one send in flight per Story', async () => {
  const s = server();
  s.hold();
  const card = mount();
  const x = card.x('who');
  click(x);
  click(x);
  click(card.x('trigger'));
  await tick();
  assert.equal(s.posts.length, 1);
});

test('a repaint at the old revision keeps the pending result and moves no focus; the new revision then applies it once', async () => {
  const s = server();
  s.hold();
  const card = mount();
  click(card.x('who'));
  await tick();
  card.paint(STORY());
  assert.ok(card.doc.activeElement !== card.pencil('trigger'), 'no focus move at revision 1');
  assert.equal(card.said(), '', 'nothing announced at revision 1');
  const next = removedFrom(STORY(), 'who');
  card.paint(next);
  focused(card, card.pencil('trigger'), 'row 2\'s pencil');
  assert.equal(card.said(), storyHead(next));
  card.paint(next);
  assert.ok(card.doc.activeElement !== card.pencil('trigger'), 'applied once: a later repaint takes no focus');
  assert.equal(card.said(), '');
});

// ── Fill in again ─────────────────────────────────────────────────────────────────────────────────────────────────
const TWO_OPEN = () => STORY({ parts: [part('trigger', 'Every Monday')], removed: [gone('done'), gone('who', 'person')] });

test('while a fill runs only "Fill in again" is busy, the line says so, and a second press sends nothing', async () => {
  const s = server();
  s.hold();
  const card = mount(TWO_OPEN());
  click(card.fillButton());
  click(card.fillButton());
  await tick();
  assert.deepEqual(s.bodies(), [{ revision: 1, action: 'fill' }]);
  const b = card.fillButton();
  assert.deepEqual([b.getAttribute('aria-disabled'), b.title, b.getAttribute('aria-description')], ['true', BUSY, BUSY]);
  assert.equal(b.disabled, false, 'it stays focusable');
  assert.equal(card.said(), 'Refiner fills in the open parts…');
  for (const el of [card.pencil('trigger'), card.x('trigger'), card.start()]) {
    assert.equal(el.disabled, false);
    assert.equal(el.hasAttribute('aria-disabled'), false);
  }
});

test('R-qa-11: a fill of one of two open parts leaves "· 1 open" and the button, and focuses the filled pencil', async () => {
  const s = server();
  s.answer({ ok: true, revision: 2, filled: 1 });
  const card = mount(TWO_OPEN());
  click(card.fillButton());
  await tick();
  const next = filledIn(TWO_OPEN(), { who: 'Team leads.' });
  card.paint(next);
  assert.ok(card.head().endsWith('· 1 open'), card.head());
  assert.ok(card.fillButton(), 'still shown');
  assert.equal(card.fillButton().hasAttribute('aria-disabled'), false, 'no longer busy');
  focused(card, card.pencil('who'), 'the filled part\'s pencil');
  assert.equal(card.said(), storyHead(next));
});

test('a full fill draws no "Fill in again" and focuses the first filled pencil', async () => {
  server().answer({ ok: true, revision: 2, filled: 2 });
  const card = mount(TWO_OPEN());
  click(card.fillButton());
  await tick();
  const next = filledIn(TWO_OPEN(), { done: 'It arrives', who: 'Team leads.' });
  card.paint(next);
  assert.equal(card.fillButton(), null);
  assert.deepEqual(next.parts.map((p) => p.id), ['trigger', 'who', 'done'], 'the fixture: "who" is the first filled row');
  focused(card, card.pencil('who'), 'the first filled pencil');
});

test('a fill that adds nothing keeps the focus on the button and says "Refiner had nothing to add."', async () => {
  const s = server();
  s.answer({ ok: true, filled: 0 });
  const card = mount(TWO_OPEN());
  click(card.fillButton());
  await tick();
  assert.equal(card.said(), 'Refiner had nothing to add.');
  focused(card, card.fillButton(), '"Fill in again"');
  assert.equal(card.fillButton().hasAttribute('aria-disabled'), false);
  card.paint(TWO_OPEN());
  assert.equal(card.said(), '', 'the pending result is gone');
  click(card.fillButton());
  await tick();
  assert.equal(s.posts.length, 2, 'it can be pressed again');
});

// ── a refusal ─────────────────────────────────────────────────────────────────────────────────────────────────────
test('a refused removal writes the reason into the line, returns the focus to the X, and lets a new press send', async () => {
  const s = server();
  const message = 'Only the person who started this run can change its story.';
  s.answer({ error: { code: 'STORY_NOT_YOURS', message } }, 403);
  const card = mount();
  click(card.x('who'));
  await tick();
  assert.equal(card.said(), message);
  focused(card, card.x('who'), 'the X');
  assert.ok(card.row('who'), 'nothing changed');
  click(card.x('who'));
  await tick();
  assert.equal(s.posts.length, 2);
});

test('a refused change keeps the field and its draft and says why', async () => {
  const message = 'The story changed · it is shown as it is now.';
  server().answer({ error: { code: 'STORY_STALE', message } }, 409);
  const card = mount();
  click(card.pencil('who'));
  type(card.field(), 'My draft');
  key(card.field(), 'Enter');
  await tick();
  assert.equal(card.said(), message);
  assert.equal(card.field()?.value, 'My draft');
  focused(card, card.field(), 'the field');
});

test('a refused or failed fill ends the busy state, says why and returns the focus to the button', async () => {
  const message = 'Refiner could not fill it in · try again.';
  server().answer({ error: { code: 'STORY_FILL_REFUSED', message } }, 409);
  const card = mount(TWO_OPEN());
  click(card.fillButton());
  await tick();
  assert.equal(card.said(), message);
  focused(card, card.fillButton(), '"Fill in again"');
  assert.equal(card.fillButton().hasAttribute('aria-disabled'), false);
  globalThis.fetch = () => Promise.reject(new Error('offline'));
  click(card.fillButton());
  await tick();
  assert.equal(card.said(), NOT_WORKED);
});

// ── what survives the repaint ─────────────────────────────────────────────────────────────────────────────────────
const foldState = (card) => [card.toggle().getAttribute('aria-expanded'), card.estimate().getAttribute('aria-expanded')];

test('after a removal the picked Lean stays checked and both folds stay as the person left them', async () => {
  server();
  for (const [width, left] of [[800, 'false'], [500, 'true']]) {   // shut on a wide card; opened on a narrow one
    const card = mount(STORY(), { width });
    click(card.radio('lean'));
    click(card.toggle());
    click(card.estimate());
    assert.deepEqual(foldState(card), [left, 'true'], `${width}px: as the person set them`);
    click(card.x('who'));
    await tick();
    card.paint(removedFrom(STORY(), 'who'));
    assert.equal(card.radio('lean').getAttribute('aria-checked'), 'true', `${width}px: Lean stays picked`);
    assert.deepEqual(foldState(card), [left, 'true'], `${width}px: the folds`);
    click(card.start());
    await tick();
    assert.deepEqual(card.submitted, [{ care: { position: 'lean' } }]);
  }
});

test('R-qa-11: Lean stays checked after a change and after a fill, and another pipeline\'s card keeps Worca\'s pick', async () => {
  const s = server();
  const card = mount(TWO_OPEN());
  click(card.radio('lean'));
  click(card.pencil('trigger'));
  type(card.field(), 'Each Friday');
  key(card.field(), 'Enter');
  await tick();
  const changed = changedIn(TWO_OPEN(), 'trigger', 'Each Friday');
  card.paint(changed);
  assert.equal(card.radio('lean').getAttribute('aria-checked'), 'true', 'after a change');
  s.answer({ ok: true, revision: 3, filled: 1 });
  click(card.fillButton());
  await tick();
  card.paint(filledIn(changed, { who: 'Team leads.' }));
  assert.equal(card.radio('lean').getAttribute('aria-checked'), 'true', 'after a fill');
  assert.equal(mount().radio('thorough').getAttribute('aria-checked'), 'true', 'the state is per pipeline');
});

// ── Start with a field open ───────────────────────────────────────────────────────────────────────────────────────
test('Start with a changed field open saves the change first, then starts', async () => {
  const s = server();
  const release = s.hold();
  const card = mount();
  click(card.pencil('who'));
  type(card.field(), 'Only finance');
  click(card.start());
  await tick();
  assert.deepEqual(s.bodies(), [{ revision: 1, action: 'change', id: 'who', text: 'Only finance' }]);
  assert.deepEqual(card.submitted, [], 'not before the change is saved');
  release();
  await tick(8);
  assert.deepEqual(card.submitted, [{ care: { position: 'thorough' } }]);
});

test('Start with a refused change does not start: the field stays and the line says why', async () => {
  const message = 'That change cannot be made.';
  const s = server();
  s.answer({ error: { code: 'BAD_STORY_EDIT', message } }, 400);
  const card = mount();
  click(card.pencil('who'));
  type(card.field(), 'Only finance');
  click(card.start());
  await tick(8);
  assert.equal(s.posts.length, 1);
  assert.deepEqual(card.submitted, []);
  assert.equal(card.field()?.value, 'Only finance');
  assert.equal(card.said(), message);
  assert.equal(card.start().disabled, false, 'Start can be pressed again');
});

test('Start with an unchanged field open sends no change and starts', async () => {
  const s = server();
  const card = mount();
  click(card.pencil('who'));
  assert.ok(card.field(), 'a field is open');
  click(card.start());
  await tick(8);
  assert.equal(s.posts.length, 0);
  assert.equal(card.submitted.length, 1);
});

// ── names, order, text and the sender ─────────────────────────────────────────────────────────────────────────────
test('R-qa-1 (example): tabbing through the Story reaches "Fill in again" on the head line, then each pencil and X in order, and the X reads "Remove: Who receives it"', () => {
  const dom = trackDom(new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>'));
  const doc = dom.window.document;
  const story = { revision: 1, register: 'plain',
    parts: [{ id: 'who', label: 'Who receives it', text: 'Team leads.', by: 'refiner' }, part('trigger', 'Every Monday')], removed: [gone('limits')] };
  const view = renderStoryFold(doc, story, { edit: { pipelineId: 'p-tab', send: async () => ({ ok: true }) } });
  doc.body.appendChild(view.el);
  const stops = [...view.el.querySelectorAll('button, input, [tabindex]')]
    .filter((el) => !el.disabled && el.getAttribute('tabindex') !== '-1' && !el.closest('[hidden]'));
  assert.ok(stops.every((el) => !(Number(el.getAttribute('tabindex')) > 0)), 'the document order is the Tab order');
  assert.deepEqual(stops.slice(1).map((el) => el.getAttribute('aria-label') || el.textContent.trim()),
    ['Fill in again', 'Change: Who receives it', 'Remove: Who receives it', `Change: ${L.trigger}`, `Remove: ${L.trigger}`]);
  click(view.el.querySelector('button[aria-label="Change: Who receives it"]'));
  assert.equal(view.el.querySelector('input')?.getAttribute('aria-label'), 'Who receives it');
});

test('a typed image tag is saved and shown as text, with no img element', async () => {
  const xss = '<img src=x onerror=alert(1)>';
  const s = server();
  const card = mount();
  click(card.pencil('who'));
  type(card.field(), xss);
  card.field().blur();
  card.paint();
  assert.equal(card.field()?.value, xss);
  key(card.field(), 'Enter');
  await tick();
  assert.equal(s.posts[0]?.body.text, xss);
  card.paint(changedIn(STORY(), 'who', xss));
  assert.equal(card.textOf('who'), xss);
  assert.equal(card.doc.querySelectorAll('img').length, 0);
});

test('without a pipeline the field opens and Escape works, but a save says the story can no longer be changed', async () => {
  const s = server();
  const dom = trackDom(new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>'));
  const doc = dom.window.document;
  const view = renderStoryFold(doc, STORY(), { edit: {} });
  doc.body.appendChild(view.el);
  const pencil = () => view.el.querySelector(`button[aria-label="Change: ${L.who}"]`);
  click(pencil());
  key(view.el.querySelector('input'), 'Escape');
  assert.equal(view.el.querySelector('input'), null);
  assert.ok(doc.activeElement === pencil(), 'back on the pencil');
  click(pencil());
  type(view.el.querySelector('input'), 'Finance');
  key(view.el.querySelector('input'), 'Enter');
  await tick();
  assert.equal(view.el.querySelector('.care-story-status')?.textContent, 'This story can no longer be changed.');
  assert.equal(s.posts.length, 0);
});

test('postStoryEdit posts the edit as JSON and answers ok, the filled count, or the server\'s message', async () => {
  const { postStoryEdit } = await editModule();
  const seen = [];
  const reply = (status, body) => ({ fetchImpl: async (url, opts) => { seen.push([url, opts]); return response(status, body); } });
  const ok = await postStoryEdit('p/1 x', { revision: 2, action: 'fill' }, reply(200, { ok: true, revision: 3, filled: 1 }));
  assert.deepEqual([ok.ok, ok.filled], [true, 1]);
  const [url, opts] = seen[0];
  assert.equal(url, '/api/shape/pipelines/p%2F1%20x/story');
  assert.equal(opts.method, 'POST');
  assert.match(new Headers(opts.headers).get('content-type'), /application\/json/);
  assert.deepEqual(JSON.parse(opts.body), { revision: 2, action: 'fill' });
  assert.deepEqual(await postStoryEdit('p', {}, reply(409, { error: { code: 'STORY_STALE', message: 'It changed.' } })),
    { ok: false, error: 'It changed.' });
  assert.deepEqual(await postStoryEdit('p', {}, reply(500, {})), { ok: false, error: NOT_WORKED });
  assert.deepEqual(await postStoryEdit('p', {}, { fetchImpl: async () => { throw new Error('offline'); } }), { ok: false, error: NOT_WORKED });
});
