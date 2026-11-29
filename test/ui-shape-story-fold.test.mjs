// test/ui-shape-story-fold.test.mjs — the Story fold on a feature's first step (ui/public/shape/story-fold.mjs, flag
// shaperSmallRuns): the counted head, one row per kept part with its pencil and X, "Fill in again", model text as plain text only, the
// once-only sentence, and the 520px card rule. A pure module in its own JSDOM, no app boot.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { GUIDE_CHECK_LABELS } from '../src/shared/prompt-check/assessment.mjs';
import { ICONS } from '../ui/public/icons.mjs';
import { cssRules } from './helpers/css-rules.mjs';

// Loaded per test, so each test reports the missing module itself.
const foldModule = () => import('../ui/public/shape/story-fold.mjs');

const INTRO = 'Refiner fills in what your message leaves open; the Refiner switch in the chat composer turns it off.';
const X_TIP = 'Remove · the roles will ask about it';
const XSS = '<img src=x onerror=alert(1)>';

const L = GUIDE_CHECK_LABELS.plain;
const part = (id, text, by = 'refiner') => ({ id, label: L[id], text, by });
const gone = (id, by = 'refiner') => ({ id, label: L[id], by });
const STORY = (over = {}) => ({ revision: 1, size: 'large', register: 'plain',
  parts: [part('who', 'Team leads.'), part('trigger', 'Every Monday', 'person')], removed: [gone('limits')], ...over });
const ALL_GONE = (over = {}) => STORY({ parts: [], removed: [gone('who', 'person'), gone('done')], ...over });

const hadObserver = Object.hasOwn(globalThis, 'ResizeObserver');
const realObserver = globalThis.ResizeObserver;
afterEach(() => { if (hadObserver) globalThis.ResizeObserver = realObserver; else delete globalThis.ResizeObserver; });

/** The fold inside a `.qpanel` card whose clientWidth the test sets, with a ResizeObserver the test fires (the observed
 *  content box is narrower than clientWidth, as under the card's padding: the rule reads clientWidth). */
async function mount(story = STORY(), { width = 0, observer = true } = {}) {
  const { renderStoryFold } = await foldModule();
  const dom = new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>');
  const doc = dom.window.document;
  const observers = [];
  class Observer {
    constructor(cb) { this.cb = cb; this.targets = new Set(); observers.push(this); }
    observe(el) { this.targets.add(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
  }
  if (observer) { dom.window.ResizeObserver = Observer; globalThis.ResizeObserver = Observer; }
  else delete globalThis.ResizeObserver;
  const card = doc.body.appendChild(doc.createElement('div'));
  card.className = 'qpanel';
  let now = width;
  Object.defineProperty(card, 'clientWidth', { configurable: true, get: () => now });
  const view = renderStoryFold(doc, story);
  const el = view.el;
  card.appendChild(el);
  return {
    doc, card, el, view, observers,
    fit: () => view.fit(card),
    resize(w) {
      now = w;
      const watching = observers.filter((o) => o.targets.has(card));
      assert.ok(watching.length, 'the fold watches the card\'s size');
      for (const o of watching) o.cb([{ target: card, contentRect: { width: Math.max(0, w - 32) } }], o);
    },
    head: () => el.querySelector('button.plan-check-line'),
    region: () => el.querySelector('.plan-checks'),
    rows: () => [...el.querySelectorAll('.plan-checks dl.rd-kv > .rd-kv-row')],
    narrow: () => el.classList.contains('is-narrow'),
    /** true / false when the head and the rows agree; anything else fails. */
    open() {
      const expanded = this.head().getAttribute('aria-expanded');
      assert.equal(expanded, String(!this.region().hidden), 'aria-expanded says what the rows do');
      return expanded === 'true';
    },
  };
}
const click = (b) => b.dispatchEvent(new b.ownerDocument.defaultView.MouseEvent('click', { bubbles: true }));
const keyOn = (el, key) => { const e = new el.ownerDocument.defaultView.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };

// ── the head and the rows ─────────────────────────────────────────────────────────────────────────────────────────
test('R-ux-4: the Story is a fold, open at first, its head reading the counted text', async () => {
  const f = await mount();
  assert.equal(f.el.tagName, 'SECTION');
  assert.ok(f.el.classList.contains('care-story'));
  assert.equal(f.head().type, 'button');
  assert.ok(f.head().classList.contains('btn') && f.head().classList.contains('plan-fold'), 'the one fold');
  assert.equal(f.head().querySelector('.plan-fold-text').textContent,
    'Story · Refiner filled in 2 parts your message left open · 1 changed by you · 1 open');
  assert.equal(f.open(), true);
});

test('R-ux-4: one shown row per kept part, label and proposal; a removed part draws no row', async () => {
  const f = await mount();
  assert.deepEqual(f.rows().map((r) => r.dataset.fact), ['who', 'trigger']);
  assert.deepEqual(f.rows().map((r) => r.hidden), [false, false], 'every part\'s row is shown');
  assert.deepEqual(f.rows().map((r) => r.querySelector('dt.rd-kv-k').textContent), [L.who, L.trigger]);
  assert.deepEqual(f.rows().map((r) => r.querySelector('dd.rd-kv-v .care-story-text').textContent), ['Team leads.', 'Every Monday']);
  assert.deepEqual(f.rows().map((r) => r.querySelector('.care-story-text').title), ['Team leads.', 'Every Monday']);
});

test('R-qa-1: each row has a pencil "Change: {label}" and an X "Remove: {label}", quiet icon buttons in Tab order', async () => {
  const f = await mount();
  for (const [row, label] of f.rows().map((r, i) => [r, [L.who, L.trigger][i]])) {
    const buttons = [...row.querySelectorAll('dd.rd-kv-v button')];
    assert.deepEqual(buttons.map((b) => b.getAttribute('aria-label')), [`Change: ${label}`, `Remove: ${label}`]);
    assert.deepEqual(buttons.map((b) => b.title), [`Change: ${label}`, X_TIP]);
    for (const [b, name] of [[buttons[0], 'pencil'], [buttons[1], 'x']]) {
      assert.equal(b.type, 'button');
      for (const cls of ['btn', 'btn-sm', 'btn-quiet', 'btn-icon']) assert.ok(b.classList.contains(cls), `${name}: .${cls}`);
      assert.equal(b.disabled, false);
      assert.equal(b.hasAttribute('aria-disabled'), false);
      assert.notEqual(b.getAttribute('tabindex'), '-1');
      assert.equal(b.textContent.trim(), '', `${name}: the glyph alone`);
      assert.ok(Object.hasOwn(ICONS, name), `the ${name} icon is in the one set`);
      const d = /\sd="([^"]+)"/.exec(ICONS[name])[1];
      assert.equal(b.querySelector('svg[aria-hidden="true"] path')?.getAttribute('d'), d, `the set's ${name} glyph`);
    }
  }
});

test('a pencil opens a field in its row; an X calls send with a removal of that part', async () => {
  const { renderStoryFold } = await foldModule();
  const sent = [];
  const dom = new JSDOM('<!doctype html><html data-flags="shaperSmallRuns"><body></body></html>');
  const doc = dom.window.document;
  const view = renderStoryFold(doc, STORY(), { edit: { pipelineId: 'p-fold', send: async (...a) => { sent.push(a); return { ok: true }; } } });
  doc.body.appendChild(view.el);
  const row = (id) => view.el.querySelector(`.rd-kv-row[data-fact="${id}"]`);
  click(row('who').querySelector(`button[aria-label="Change: ${L.who}"]`));
  assert.equal(row('who').querySelector('input')?.value, 'Team leads.');
  assert.equal(sent.length, 0, 'opening a field sends nothing');
  click(row('trigger').querySelector(`button[aria-label="Remove: ${L.trigger}"]`));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent.map((a) => a.slice(0, 2)), [['p-fold', { revision: 1, action: 'remove', id: 'trigger' }]]);
});

test('R-sec-1 (example): a proposal "<img src=x onerror=alert(1)>" shows those characters in the row and its tooltip, and makes no img', async () => {
  const f = await mount(STORY({ parts: [part('who', XSS)] }));
  const text = f.el.querySelector('.care-story-text');
  assert.equal(text.textContent, XSS);
  assert.equal(text.title, XSS);
  assert.equal(f.doc.querySelectorAll('img').length, 0);
  assert.equal(f.doc.querySelector('[onerror]'), null);
});

test('R-sec-1: the fold and its edits write no markup from strings', async () => {
  await foldModule();
  for (const file of ['story-fold.mjs', 'story-edit.mjs']) {
    const src = readFileSync(new URL(`../ui/public/shape/${file}`, import.meta.url), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
    assert.doesNotMatch(code, /\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b/, file);
  }
});

test('R-ux-4 (example): a long proposal is whole in the row and its tooltip', async () => {
  const long = 'Team leads who review the week, '.repeat(6).trim();
  const f = await mount(STORY({ parts: [part('who', long)] }));
  const text = f.el.querySelector('.care-story-text');
  assert.equal(text.textContent, long, 'nothing is cut from the text itself');
  assert.equal(text.title, long);
});

// ── the head by keyboard ──────────────────────────────────────────────────────────────────────────────────────────
test('R-qa-1: the head toggles by Enter and Space (the native button) and exposes its expanded state', async () => {
  const f = await mount();
  f.fit();
  const head = f.head();
  assert.equal(head.tagName, 'BUTTON');
  assert.equal(head.hasAttribute('aria-disabled'), false);
  for (const key of ['Enter', ' ']) {
    assert.equal(keyOn(head, key).defaultPrevented, false, `${JSON.stringify(key)} reaches the native button`);
    const was = f.open();
    head.click();
    assert.equal(f.open(), !was, `${JSON.stringify(key)}: toggled`);
  }
});

// ── the card's width ──────────────────────────────────────────────────────────────────────────────────────────────
test('R-qa-6: at a 520px card the fold is shut and the card narrow (label above the proposal)', async () => {
  const f = await mount(STORY(), { width: 520 });
  f.fit();
  assert.equal(f.open(), false);
  assert.equal(f.narrow(), true);
});

test('R-qa-6: at a 521px card the fold is open and not narrow (label beside the proposal)', async () => {
  const f = await mount(STORY(), { width: 521 });
  f.fit();
  assert.equal(f.open(), true);
  assert.equal(f.narrow(), false);
});

test('R-qa-6: with no width yet the first measured width sets the default', async () => {
  const f = await mount(STORY(), { width: 0 });
  f.fit();
  assert.deepEqual([f.open(), f.narrow()], [true, false], 'nothing measured yet');
  f.resize(520);
  assert.deepEqual([f.open(), f.narrow()], [false, true]);
});

test('a later width moves the label only: it never reopens or shuts the fold', async () => {
  const wide = await mount(STORY(), { width: 800 });
  wide.fit();
  wide.resize(520);
  assert.deepEqual([wide.open(), wide.narrow()], [true, true]);
  wide.resize(521);
  assert.deepEqual([wide.open(), wide.narrow()], [true, false]);
  const narrow = await mount(STORY(), { width: 360 });
  narrow.fit();
  narrow.resize(900);
  assert.deepEqual([narrow.open(), narrow.narrow()], [false, false]);
});

test('the person\'s own toggle wins over the default, before the first width and after it', async () => {
  const early = await mount(STORY(), { width: 0 });
  early.fit();
  click(early.head());
  early.resize(900);
  assert.equal(early.open(), false, 'shut by the person before any width');
  const reopened = await mount(STORY(), { width: 0 });
  reopened.fit();
  click(reopened.head());
  click(reopened.head());
  reopened.resize(400);
  assert.equal(reopened.open(), true, 'opened again by the person before any width');
  const later = await mount(STORY(), { width: 520 });
  later.fit();
  click(later.head());
  later.resize(400);
  assert.deepEqual([later.open(), later.narrow()], [true, true]);
});

test('without ResizeObserver and without a width the fold stays open and wide', async () => {
  const f = await mount(STORY(), { width: 0, observer: false });
  f.fit();
  assert.deepEqual([f.open(), f.narrow()], [true, false]);
});

// ── the once-only sentence ────────────────────────────────────────────────────────────────────────────────────────
test('R-ux-5: a story with intro shows the one sentence once, between the head and the rows, also while the fold is shut', async () => {
  const { STORY_INTRO } = await foldModule();
  assert.equal(STORY_INTRO, INTRO);
  const f = await mount(STORY({ intro: true }), { width: 520 });
  f.fit();
  const notes = [...f.el.querySelectorAll('p.cap.care-story-intro')];
  assert.equal(notes.length, 1);
  assert.equal(notes[0].textContent, INTRO);
  assert.equal(f.el.textContent.split(INTRO).length, 2, 'said once');
  assert.equal(f.open(), false);
  assert.equal(notes[0].closest('[hidden]'), null, 'shown while the fold is shut');
  assert.equal(f.region().contains(notes[0]), false, 'outside the folding rows');
  const following = f.doc.defaultView.Node.DOCUMENT_POSITION_FOLLOWING;
  assert.ok(f.head().compareDocumentPosition(notes[0]) & following, 'after the head');
  assert.ok(notes[0].compareDocumentPosition(f.region()) & following, 'before the rows');
});

test('R-ux-5: a story without intro shows no sentence', async () => {
  const f = await mount(STORY());
  assert.equal(f.el.querySelector('.care-story-intro'), null);
  assert.doesNotMatch(f.el.textContent, /switch/);
});

// ── every part removed ────────────────────────────────────────────────────────────────────────────────────────────
test('with every part removed the head is a plain line with "Fill in again" alone: no chevron, expanded state or rows', async () => {
  const f = await mount(ALL_GONE());
  assert.equal(f.el.querySelector('p.plan-fold-text')?.textContent, 'Story · no parts filled in · 2 open');
  assert.deepEqual([...f.el.querySelectorAll('button')].map((b) => b.textContent.trim()), ['Fill in again']);
  for (const sel of ['[aria-expanded]', '.plan-chev', '.plan-checks', '.rd-kv-row']) assert.equal(f.el.querySelector(sel), null, sel);
});

test('with every part removed the card width still marks the Story narrow, and the sentence still shows', async () => {
  const narrow = await mount(ALL_GONE({ intro: true }), { width: 520 });
  narrow.fit();
  assert.equal(narrow.narrow(), true);
  assert.equal(narrow.el.querySelector('.care-story-intro')?.textContent, INTRO);
  const wide = await mount(ALL_GONE(), { width: 521 });
  wide.fit();
  assert.equal(wide.narrow(), false);
});

// ── the CSS (jsdom lays nothing out, so the rules are read) ───────────────────────────────────────────────────────
const storyRules = () => cssRules(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'))
  .filter((r) => /\.care-story(?![\w])/.test(r.sel));
const declared = (selector, prop) => storyRules()
  .filter((r) => r.sel.split(',').some((s) => selector.test(s.trim())))
  .flatMap((r) => [...r.body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))].map((m) => m[1].replace(/\s+/g, '')));

test('R-ux-4: the proposal is clamped to two lines', async () => {
  const text = /\.care-story-text$/;
  assert.ok(declared(text, '-webkit-line-clamp').includes('2'), '-webkit-line-clamp:2');
  assert.ok(declared(text, 'line-clamp').includes('2'), 'line-clamp:2');
  assert.ok(declared(text, 'display').includes('-webkit-box'));
  assert.ok(declared(text, '-webkit-box-orient').includes('vertical'));
  assert.ok(declared(text, 'overflow').includes('hidden'));
});

test('R-qa-6: the label sits beside the proposal in a column as wide as the longest label, and above it when narrow', async () => {
  const beside = /^\.care-story \.rd-kv-row$/;
  const above = /^\.care-story\.is-narrow \.rd-kv-row$/;
  assert.ok(declared(beside, 'grid-template-columns').includes('max-contentminmax(0,1fr)'), 'beside: max-content minmax(0,1fr)');
  assert.ok(declared(above, 'grid-template-columns').includes('minmax(0,1fr)'), 'narrow: one column');
  assert.ok(declared(/^\.care-story \.rd-kv$/, 'container-type').includes('normal'), 'the 420px rd-kv query does not stack it');
});

test('the Story\'s rules bring no colour, animation or corner of their own', async () => {
  const rules = storyRules();
  assert.ok(rules.length, 'shape-it.css has .care-story rules');
  for (const r of rules) {
    assert.doesNotMatch(r.body, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\btransition\b|\banimation\b|\bborder-radius\b/i, r.sel);
  }
});
