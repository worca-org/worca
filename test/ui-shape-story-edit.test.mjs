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
/** The first step's ask for `story`; `over` replaces care keys, as a later frame of the step does. */
const ASK = (story, over = {}) => ({ id: 'care-1', kind: 'care', care: {
  size: 'large', facts: { touches: ['payments'], requirements: 16, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' },
  positions: { lean: { description: 'Lean does', estimate: careEst(18) }, balanced: { description: 'Balanced does', estimate: careEst(18) },
    thorough: { description: 'Thorough does', estimate: careEst(24) } },
  estimateCap: null, history: {}, names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null, story, ...over } });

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
/** The first step in a `.qpanel` card of `width`, on its own pipeline unless `pid` is given. `version` is the frame
 *  version the card is drawn from (`pq.version`); `card.body` is the drawn card, as app.js keeps it on `panel.__care`. */
function mount(story = STORY(), { width = 800, pid = `p-story-${++pipelines}`, submit, version } = {}) {
  const dom = trackDom(new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>'));
  const doc = dom.window.document;
  const panel = doc.body.appendChild(doc.createElement('div'));
  panel.className = 'qpanel';
  Object.defineProperty(panel, 'clientWidth', { configurable: true, get: () => width });
  const submitted = [];
  const card = { doc, panel, pid, submitted };
  card.paint = (next = story, over = {}, at = version) => {
    panel.replaceChildren();
    card.body = renderCareStart(doc, { ...ASK(next, over), ...(at === undefined ? {} : { version: at }) }, { chip: 'Start', run: { pipelineId: pid },
      submit: submit || ((p) => { submitted.push(p); return true; }) });
    card.body.render(panel);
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
    why: () => q('.care-why'),
    whyText: () => q('.care-why')?.textContent ?? null,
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
  assert.ok(card.status().classList.contains('sr-only'), 'the head is not printed a second time');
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

test('a repaint at the old revision keeps the pending result and moves no focus there; the new revision then applies it once', async () => {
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
  // D13 puts the focus back on a repaint unless the person left the control, so the case leaves it first.
  card.doc.activeElement.blur();   // the person leaves the control, so there is no focus to keep
  await tick();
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
  assert.ok(!card.status().classList.contains('sr-only'), 'any other status stays visible');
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

test('Start names the frame version the card was drawn from; a card with no version sends none', async () => {
  server();
  const card = mount(STORY());
  const submit = (p) => { card.submitted.push(p); return true; };
  for (const frame of [{ ...ASK(STORY()), version: '2.1' }, ASK(STORY())]) {
    card.panel.replaceChildren();
    renderCareStart(card.doc, frame, { chip: 'Start', run: { pipelineId: card.pid }, submit }).render(card.panel);
    click(card.start());
    await tick();
  }
  assert.deepEqual(card.submitted, [{ care: { position: 'thorough', version: '2.1' } }, { care: { position: 'thorough' } }]);
});

// ── Start with a field open ───────────────────────────────────────────────────────────────────────────────────────
test('Start with a changed field open saves the change first, then starts', async () => {
  const s = server();
  s.answer({ ok: true, revision: 2, version: 2 });
  const release = s.hold();
  const card = mount(STORY(), { version: '1.2' });
  click(card.pencil('who'));
  type(card.field(), 'Only finance');
  click(card.start());
  await tick();
  assert.deepEqual(s.bodies(), [{ revision: 1, action: 'change', id: 'who', text: 'Only finance', seen: '1.2' }]);
  assert.deepEqual(card.submitted, [], 'not before the change is saved');
  release();
  await tick(8);
  assert.equal(s.posts.length, 1, 'one story write');
  assert.deepEqual(card.submitted, [{ care: { position: 'thorough', version: 2 } }], 'one press, with the saved change\'s version');
});

test('R-po-5: Start answers with the saved change\'s version when the repaint lands before the server\'s answer', async () => {
  const s = server();
  s.answer({ ok: true, revision: 2, version: 2 });
  const release = s.hold();
  const card = mount(STORY(), { version: '1.2' });
  click(card.pencil('who'));
  type(card.field(), 'Only finance');
  click(card.start());
  await tick();
  card.paint(changedIn(STORY(), 'who', 'Only finance'), {}, 2);
  release();
  await tick(8);
  assert.equal(s.posts.length, 1);
  assert.deepEqual(card.submitted, [{ care: { position: 'thorough', version: 2 } }]);
});

test('R-po-5: a saved change with no version in the reply starts with the card\'s own version', async () => {
  const s = server();   // the reply names no start version
  const card = mount(STORY(), { version: '1.2' });
  click(card.pencil('who'));
  type(card.field(), 'Only finance');
  click(card.start());
  await tick(8);
  assert.deepEqual(s.bodies(), [{ revision: 1, action: 'change', id: 'who', text: 'Only finance', seen: '1.2' }]);
  assert.deepEqual(card.submitted, [{ care: { position: 'thorough', version: '1.2' } }]);
});

test('R-po-5: a change and a removal body carry seen; a Fill in again and a card without a version send no seen', async () => {
  const s = server();
  const versioned = mount(STORY(), { version: 3 });
  click(versioned.pencil('who'));
  type(versioned.field(), 'Only finance');
  key(versioned.field(), 'Enter');
  await tick();
  click(mount(STORY(), { version: '1.2' }).x('who'));
  await tick();
  click(mount(TWO_OPEN(), { version: '1.2' }).fillButton());
  await tick();
  const bare = mount();
  click(bare.x('who'));
  await tick();
  assert.deepEqual(s.bodies(), [
    { revision: 1, action: 'change', id: 'who', text: 'Only finance', seen: 3 },
    { revision: 1, action: 'remove', id: 'who', seen: '1.2' },
    { revision: 1, action: 'fill' },
    { revision: 1, action: 'remove', id: 'who' },
  ]);
});

test('R-po-5: flushOpen resolves { ok, version? }: nothing to save, a saved change, a refused one and a busy Story', async () => {
  const dom = trackDom(new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>'));
  const doc = dom.window.document;
  let reply = { ok: true, version: 2 };
  let n = 0;
  /** A Story fold with the `who` field open on `value` (no field when `value` is undefined). */
  const fold = (value, send = async () => reply) => {
    const view = renderStoryFold(doc, STORY(), { edit: { pipelineId: `p-flush-${++n}`, seen: '1.2', send } });
    doc.body.appendChild(view.el);
    if (value !== undefined) {
      click(view.el.querySelector(`button[aria-label="Change: ${L.who}"]`));
      type(view.el.querySelector('input'), value);
    }
    return view;
  };
  assert.deepEqual(await fold().flushOpen(), { ok: true }, 'no field open');
  assert.deepEqual(await fold('Team leads.').flushOpen(), { ok: true }, 'an unchanged field');
  assert.deepEqual(await fold('Only finance').flushOpen(), { ok: true, version: 2 }, 'a saved change');
  reply = { ok: true };
  assert.deepEqual(await fold('Only finance').flushOpen(), { ok: true }, 'saved, with no start version');
  reply = { ok: false, error: 'That change cannot be made.' };
  assert.equal((await fold('Only finance').flushOpen()).ok, false, 'a refused change');
  const busy = fold('Only finance', () => new Promise(() => {}));
  click(busy.el.querySelector(`button[aria-label="Remove: ${L.trigger}"]`));
  assert.equal((await busy.flushOpen()).ok, false, 'another edit in flight');
});

test('R-po-5: a refused Start after a saved change shows its message on the repainted card', async () => {
  const message = 'Refiner sized the feature again. Check the new size, then start.';
  const s = server();
  s.answer({ ok: true, revision: 2, version: 2 });
  const release = s.hold();
  const answered = [];
  // As app.js does on a 422: the error goes to the card now on the panel, and the send answers false.
  const card = mount(STORY(), { version: '1.2', submit: (p) => {
    answered.push(p);
    card.body.setErrors([{ field: 'care', message }]);
    return false;
  } });
  click(card.pencil('who'));
  type(card.field(), 'Only finance');
  const pressed = card.start();
  click(pressed);
  await tick();
  card.paint(changedIn(STORY(), 'who', 'Only finance'), {}, 2);
  assert.ok(!pressed.isConnected && card.start() !== pressed, 'fixture: the pressed card was replaced');
  release();
  await tick(8);
  assert.deepEqual(answered, [{ care: { position: 'thorough', version: 2 } }]);
  const alert = card.panel.querySelector('.plan-err[role="alert"]');
  assert.ok(alert?.isConnected, 'the card on the page has its error line');
  assert.equal(alert.hidden, false);
  assert.equal(alert.textContent, message);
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
  const card = mount(STORY(), { version: '1.2' });
  click(card.pencil('who'));
  assert.ok(card.field(), 'a field is open');
  click(card.start());
  await tick(8);
  assert.equal(s.posts.length, 0);
  assert.deepEqual(card.submitted, [{ care: { position: 'thorough', version: '1.2' } }], 'the card\'s own version');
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

test('R-po-5: postStoryEdit passes a start version through, a whole number or "N.M", and drops anything else', async () => {
  const { postStoryEdit } = await editModule();
  const post = (version) => postStoryEdit('p', {}, { fetchImpl: async () => response(200, { ok: true, revision: 2, version }) });
  for (const version of [2, '2.1']) assert.deepEqual(await post(version), { ok: true, version });
  for (const version of [undefined, null, 'x', '2', 1.5, {}]) assert.deepEqual(await post(version), { ok: true }, JSON.stringify(version) ?? 'none');
});

// ── sized again after each edit: "Sizing again…", the new sentence, and the focus kept across the repaint ──────────
const SIZING = 'Sizing again…';
const sentence = (size, requirements, runs) =>
  `This is a ${size} task, about ${requirements} story criteria. Worca writes them down first, then builds in about ${runs} runs.`;
const BEFORE = sentence('large', 16, 8);   // Thorough on the first size
/** The care keys of a frame sized `size` with `requirements`. */
const sized = (size = 'medium', requirements = 9, over = {}) => ({
  size, facts: { touches: ['payments'], requirements, subsystems: [], screens: false, size }, ...over });
const resizedStory = (story, size = 'medium') => ({ ...story, size });

test('R-qa-1 / R-qa-10: a sizing frame\'s polite live region is connected empty, reads "Sizing again…" a task later, and the next frame the new sentence', async () => {
  server();
  const card = mount();
  await tick();
  assert.equal(card.whyText(), BEFORE);
  const next = removedFrom(STORY(), 'who');
  card.paint(next, { sizing: true });
  const why = card.why();
  assert.equal(why.tagName, 'P');
  assert.equal(why.getAttribute('role'), 'status');
  assert.equal(why.getAttribute('aria-live'), 'polite');
  assert.equal(why.textContent, '', 'connected empty, so the text that follows is announced');
  await tick();
  assert.equal(card.why(), why);
  assert.equal(why.textContent, SIZING);
  assert.equal(card.panel.querySelectorAll('.care-why').length, 1);
  assert.ok(why.nextElementSibling.matches('.care-story'), 'above the Story, the Effort line below');
  assert.equal(card.panel.querySelectorAll('.effort-line').length, 1);
  card.paint(resizedStory(next), sized());
  assert.deepEqual([card.why().getAttribute('role'), card.why().getAttribute('aria-live')], ['status', 'polite']);
  assert.equal(card.whyText(), '', 'the new sentence is announced too');
  await tick();
  assert.equal(card.whyText(), sentence('medium', 9, 5));
});

test('R-po-5 (example): removing "Who receives it" raises the open count to 1, shows "Fill in again", and the sentence reads "Sizing again…" until the new size arrives', async () => {
  // "Who receives it" is the requirement's name for the `who` part, whose plain label today is L.who.
  const s = server();
  const card = mount();
  await tick();
  assert.doesNotMatch(card.head(), /open ·|· \d+ open/, 'nothing open yet');
  assert.equal(card.fillButton(), null);
  click(card.x('who'));
  await tick();
  assert.deepEqual(s.bodies(), [{ revision: 1, action: 'remove', id: 'who' }]);
  const next = removedFrom(STORY(), 'who');
  card.paint(next, { sizing: true });
  await tick();
  assert.ok(card.head().endsWith('· 1 open'), card.head());
  assert.ok(card.fillButton(), '"Fill in again"');
  assert.equal(card.whyText(), SIZING);
  await tick();
  assert.equal(card.whyText(), SIZING, 'until the new size arrives');
  card.paint(resizedStory(next), sized('medium', 9));
  await tick();
  assert.equal(card.whyText(), 'This is a medium task, about 9 story criteria. Worca writes them down first, then builds in about 5 runs.');
});

test('R-qa-1 / R-qa-10: while sizing Start requirements is enabled, has no aria-disabled, takes the focus and starts', async () => {
  server();
  const card = mount();
  card.paint(removedFrom(STORY(), 'who'), { sizing: true });
  await tick();
  assert.equal(card.whyText(), SIZING);
  const go = card.start();
  assert.equal(go.textContent, 'Start requirements');
  assert.equal(go.disabled, false);
  assert.equal(go.hasAttribute('aria-disabled'), false);
  go.focus();
  focused(card, go, 'Start requirements');
  click(go);
  await tick();
  assert.deepEqual(card.submitted, [{ care: { position: 'thorough' } }]);
});

test('an Effort pick on a connected card writes its text at once, and while sizing it keeps "Sizing again…"', async () => {
  server();
  const card = mount();
  card.paint(removedFrom(STORY(), 'who'), { sizing: true });
  await tick();
  click(card.radio('lean'));
  assert.equal(card.whyText(), SIZING);
  card.paint(resizedStory(removedFrom(STORY(), 'who')), sized());
  await tick();
  assert.equal(card.whyText(), sentence('medium', 9, 3), 'at the pick');
  click(card.radio('thorough'));
  assert.equal(card.whyText(), sentence('medium', 9, 5), 'at once, with no wait');
});

test('a card replaced before the task runs writes nothing into the one that left the page', async () => {
  server();
  const card = mount();
  const first = card.why();
  card.paint(removedFrom(STORY(), 'who'), { sizing: true });
  await tick();
  assert.equal(first.textContent, '');
  assert.equal(card.whyText(), SIZING);
});

test('R-po-5: a picked Lean stays checked through a sizing frame and a size frame, and the sentence follows it', async () => {
  server();
  const card = mount();
  await tick();
  click(card.radio('lean'));
  const next = removedFrom(STORY(), 'who');
  card.paint(next, { sizing: true });
  await tick();
  assert.equal(card.radio('lean').getAttribute('aria-checked'), 'true', 'while sizing');
  card.paint(resizedStory(next), sized('medium', 9, { pick: { position: 'balanced', reason: 'Worca picks Balanced' } }));
  await tick();
  assert.equal(card.radio('lean').getAttribute('aria-checked'), 'true', 'after the size');
  assert.equal(card.whyText(), sentence('medium', 9, 3));
});

test('with no pick of the person\'s, Worca\'s pick and the sentence follow the new size', async () => {
  server();
  const balanced = { pick: { position: 'balanced', reason: 'Worca picks Balanced' } };
  const card = mount();
  card.paint(STORY(), balanced);
  assert.equal(card.radio('balanced').getAttribute('aria-checked'), 'true');
  const next = removedFrom(STORY(), 'who');
  card.paint(next, { sizing: true, ...balanced });
  await tick();
  card.paint(resizedStory(next), sized('medium', 9, { pick: { position: 'thorough', reason: 'Worca picks Thorough' } }));
  await tick();
  assert.equal(card.radio('thorough').getAttribute('aria-checked'), 'true');
  assert.equal(card.whyText(), sentence('medium', 9, 5));
});

test('R-qa-8: a failed re-size keeps the sentence as it was and the picked Effort', async () => {
  server();
  const card = mount();
  click(card.radio('lean'));
  await tick();
  const was = card.whyText();
  assert.equal(was, sentence('large', 16, 6));
  const next = removedFrom(STORY(), 'who');
  card.paint(next, { sizing: true });
  await tick();
  assert.equal(card.whyText(), SIZING);
  card.paint(next);   // the failed re-size's frame: the old size, no sizing
  await tick();
  assert.equal(card.whyText(), was);
  assert.equal(card.radio('lean').getAttribute('aria-checked'), 'true');
});

test('R-qa-12: a part changed and then removed is counted in the card\'s head only as open', async () => {
  server();
  const changed = changedIn(STORY(), 'who', 'Only finance');
  const card = mount(changed);
  assert.match(card.head(), /1 changed by you/);
  card.paint(removedFrom(changed, 'who'));
  assert.ok(card.head().endsWith('· 1 open'), card.head());
  assert.doesNotMatch(card.head(), /changed by you/);
});

// The controls a size repaint must keep the focus on, each by its key.
const CONTROLS = [
  ['go', 'Start requirements', (c) => c.start()],
  ['radio:lean', 'the Lean radio', (c) => c.radio('lean')],
  ['radio:thorough', 'the Thorough radio', (c) => c.radio('thorough')],
  ['estimate-fold', 'the Estimate fold', (c) => c.estimate()],
  ['story-head', 'the Story head', (c) => c.toggle()],
  ['fill', '"Fill in again"', (c) => c.fillButton()],
  ['pencil:trigger', 'a pencil', (c) => c.pencil('trigger')],
  ['x:trigger', 'an X', (c) => c.x('trigger')],
];

test('storyFocusKey names each control of the first step, and storyFocusTarget finds it again', async () => {
  const { storyFocusKey, storyFocusTarget } = await editModule();
  assert.equal(typeof storyFocusKey, 'function', 'story-edit.mjs exports storyFocusKey');
  assert.equal(typeof storyFocusTarget, 'function', 'story-edit.mjs exports storyFocusTarget');
  server();
  const card = mount(TWO_OPEN());
  const root = card.panel.querySelector('.care-start');
  for (const [name, what, get] of CONTROLS) {
    assert.equal(storyFocusKey(root, get(card)), name, what);
    assert.ok(storyFocusTarget(root, name) === get(card), `${name}: ${what}`);
  }
  const outside = card.doc.body.appendChild(card.doc.createElement('button'));
  for (const el of [root, outside, card.why(), null]) assert.equal(storyFocusKey(root, el), null);
  for (const bad of [null, 'pencil:who', 'x:done', 'radio:max', 'nope']) assert.equal(storyFocusTarget(root, bad), null, String(bad));
});

for (const [name, what, get] of CONTROLS) {
  test(`R-qa-11: a size repaint with the focus on ${what} puts it on the new card's own (${name})`, async () => {
    server();
    const card = mount(TWO_OPEN());
    await tick();
    const before = get(card);
    before.focus();
    focused(card, before, what);
    card.paint(resizedStory(TWO_OPEN()), sized());
    assert.ok(get(card) !== before, 'a new card');
    focused(card, get(card), what);
    await tick();
    card.paint(resizedStory(TWO_OPEN(), 'large'));
    focused(card, get(card), `${what}, after a second repaint`);
  });
}

/** Chrome's focusout from a control a repaint removes: no relatedTarget. */
const focusoutNowhere = (el) => el.dispatchEvent(new el.ownerDocument.defaultView.FocusEvent('focusout', { bubbles: true, relatedTarget: null }));

test('R-qa-11: a focusout with no relatedTarget from a control the repaint removes keeps the focus to restore', async () => {
  server();
  for (const order of ['fired while still connected', 'fired once removed']) {
    const card = mount();
    await tick();
    const go = card.start();
    go.focus();
    if (order === 'fired while still connected') { focusoutNowhere(go); card.panel.replaceChildren(); }
    else { card.panel.replaceChildren(); focusoutNowhere(go); }
    await tick();
    card.paint(resizedStory(STORY()), sized());
    focused(card, card.start(), `Start requirements (${order})`);
  }
});

test('a person who blurs the page or moves outside the card gets no focus back at the next repaint', async () => {
  server();
  const kept = mount();
  await tick();
  kept.start().focus();
  kept.paint(resizedStory(STORY()), sized());
  focused(kept, kept.start(), 'Start requirements: a repaint keeps it');
  // A blur with the control still on the page.
  kept.start().blur();
  await tick();
  kept.paint(STORY());
  assert.ok(kept.doc.activeElement === kept.doc.body, `no focus after a blur, not ${named(kept.doc.activeElement)}`);
  // A move to a control outside the card.
  const away = mount();
  await tick();
  const outside = away.doc.body.appendChild(away.doc.createElement('button'));
  away.start().focus();
  outside.focus();
  away.paint(resizedStory(STORY()), sized());
  focused(away, outside, 'the control outside the card');
  outside.blur();
  await tick();
  away.paint(STORY());
  assert.ok(away.doc.activeElement === away.doc.body, `no focus back from outside, not ${named(away.doc.activeElement)}`);
});

test('a fill\'s sizing frame says it is filling again and keeps the button; the filled frame then focuses the filled pencil', async () => {
  const s = server();
  s.hold();
  const card = mount(TWO_OPEN());
  await tick();
  click(card.fillButton());
  await tick();
  card.paint(TWO_OPEN(), { sizing: true });
  await tick();
  assert.equal(card.whyText(), SIZING);
  assert.equal(card.said(), 'Refiner fills in the open parts…', 'the rebuilt fold says it again');
  assert.equal(card.fillButton().getAttribute('aria-disabled'), 'true');
  focused(card, card.fillButton(), '"Fill in again"');
  const next = resizedStory(filledIn(TWO_OPEN(), { who: 'Team leads.' }));
  card.paint(next, sized());
  await tick();
  assert.equal(card.whyText(), sentence('medium', 9, 5));
  assert.equal(card.said(), storyHead(next));
  focused(card, card.pencil('who'), 'the filled part\'s pencil: a pending result wins');
});
