// test/ui-shape-verifier-mark.test.mjs — the Verifier mark (ui/public/shape/verifier-mark.mjs, slice 14, R-ux-4): a
// shield in the state's colour, in the mark column of every feature run list, and the run-list Verifier row built from
// dev's member rows with that mark in the dot's place. Its rules use the status dot's own tokens and nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { icon } from '../ui/public/icons.mjs';
import { renderMemberRows } from '../ui/public/run-status-card.mjs';
import { RUN_STATES } from '../src/shared/run-model.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';

// Loaded per test, so a missing module fails each test by name instead of the whole file at once.
const load = () => import('../ui/public/shape/verifier-mark.mjs');
const newDoc = () => new JSDOM('<!doctype html><body></body>').window.document;
const TONES = [['done', '--green'], ['checking', '--peach'], ['waiting', '--amber'], ['failed', '--red'], ['other', '--ink-3']];

test('verifierMark: a span.vmark holding the shield icon, with its tone', async () => {
  const { verifierMark } = await load();
  const doc = newDoc();
  const shield = icon(doc, 'shield', 12).querySelector('svg');
  for (const [tone] of TONES) {
    const mark = verifierMark(doc, tone);
    assert.deepEqual([mark.tagName, mark.classList.contains('vmark'), mark.dataset.tone], ['SPAN', true, tone]);
    assert.equal(mark.querySelectorAll('svg').length, 1, tone);
    assert.equal(mark.querySelector('svg').innerHTML, shield.innerHTML, `${tone}: the shield`);
    assert.equal(mark.querySelector('svg').getAttribute('width'), shield.getAttribute('width'), `${tone}: 12px`);
  }
  for (const tone of [undefined, null, '', 'green', 'toString']) assert.equal(verifierMark(doc, tone).dataset.tone, 'other', String(tone));
});

test('verifierMark: with a label it is an image with that name; without one it is hidden from a screen reader', async () => {
  const { verifierMark } = await load();
  const doc = newDoc();
  const named = verifierMark(doc, 'waiting', 'Needs you');
  assert.deepEqual([named.getAttribute('role'), named.getAttribute('aria-label'), named.hasAttribute('aria-hidden')], ['img', 'Needs you', false]);
  for (const label of [undefined, null]) {
    const hidden = verifierMark(doc, 'waiting', label);
    assert.deepEqual([hidden.getAttribute('aria-hidden'), hidden.hasAttribute('aria-label'), hidden.hasAttribute('role')], ['true', false, false], String(label));
  }
});

// The rows as verifierRunRowOf gives them, with the run state each is drawn over and the word's ink.
const ROWS = [
  [{ state: 'verifying', word: 'checking', tone: 'checking' }, 'working', null],
  [{ state: 'asking', word: 'waiting for you', tone: 'waiting' }, 'needs-you', 'ask'],
  [{ state: 'paused', word: 'paused', tone: 'other' }, 'paused', null],
  [{ state: 'failed', word: 'failed', tone: 'failed' }, 'failed', 'failed'],
  [{ state: 'stopped', word: 'stopped', tone: 'other' }, 'stopped', null],
];

test('verifierRunRow: a run row with the mark in the dot\'s place, "Verifier" and the word, unnumbered, with no PR and no cost', async () => {
  const { verifierRunRow } = await load();
  const doc = newDoc();
  const run = renderMemberRows(doc, { groupKind: 'feature', members: [{ position: 1, title: 'Slice 1', href: '#running/r1', model: { state: 'working', ...RUN_STATES.working } }] },
    { oneLine: true, shortState: () => 'working' }).querySelector('li');
  const cells = (li) => [...li.children].map((n) => n.className.split(' ')[0]);
  for (const [row, runState, mark] of ROWS) {
    const li = verifierRunRow(doc, row, { href: '#history/k/v1' });
    const at = row.state;
    assert.deepEqual([li.tagName, li.classList.contains('run-member'), li.dataset.key, li.dataset.line, li.dataset.state],
      ['LI', true, 'verifier', `Verifier · ${row.word}`, runState], at);
    assert.deepEqual(cells(li), ['vmark', ...cells(run).slice(1)], `${at}: the run rows' cells, the mark in the dot's place`);
    assert.equal(li.querySelector('.status-dot'), null, at);
    assert.equal(li.querySelectorAll('.vmark').length, 1, at);
    const vmark = li.firstElementChild;
    assert.deepEqual([vmark.dataset.tone, vmark.getAttribute('aria-hidden'), vmark.hasAttribute('aria-label')], [row.tone, 'true', false], `${at}: the word names the state`);
    const title = li.querySelector('.run-member-title');
    assert.deepEqual([title.tagName, title.textContent, title.getAttribute('href')], ['A', 'Verifier', '#history/k/v1'], at);
    assert.equal(li.querySelector('.run-member-state').textContent, row.word, at);
    assert.deepEqual(['.run-member-num', '.run-member-pr', '.run-member-cost'].map((c) => li.querySelector(c).textContent), ['', '', ''], at);
    assert.equal(li.getAttribute('data-mark'), mark, `${at}: the word's ink`);
  }
  assert.equal(verifierRunRow(doc, ROWS[0][0]).querySelector('.run-member-title').getAttribute('href'), '#runs', 'no href given');
});

test('one painter: the run lists draw no shield of their own', () => {
  const own = ['runs-list.mjs', 'group-page.mjs', 'chat/run-card.mjs']
    .filter((f) => /['"`]shield['"`]/.test(readFileSync(new URL(`../ui/public/${f}`, import.meta.url), 'utf8')));
  assert.deepEqual(own, [], 'the shield of a Verifier row comes from shape/verifier-mark.mjs');
});

// ---- CSS: the mark's box and colours, and its place in the run rows' mark cell ---------------------------------------
const ALL = cssRules(readStyleCss());
const VMARK = ALL.filter((r) => /\.vmark(?![-\w])/.test(r.sel));
const said = (rules) => rules.map((r) => `${r.media} ${r.sel} {${r.body.trim()}}`);

test('vmark css: a centred 16px box', () => {
  const base = VMARK.filter((r) => r.sel === '.vmark').map((r) => r.body).join(';').replace(/\s+/g, '');
  for (const decl of ['display:inline-flex', 'align-items:center', 'justify-content:center', 'width:16px', 'height:16px']) {
    assert.ok(base.includes(decl), `.vmark{${decl}}`);
  }
});

test('vmark css: one colour rule per tone, with the status dot\'s own tokens and no other colour, motion or theme rule', () => {
  for (const [tone, token] of TONES) {
    const rules = VMARK.filter((r) => new RegExp(`\\.vmark\\[data-tone=["']?${tone}["']?\\]`).test(r.sel));
    assert.ok(rules.some((r) => new RegExp(`(?:^|;)\\s*color\\s*:\\s*var\\(${token}\\)`).test(r.body)), `${tone}: color var(${token})`);
  }
  const colours = VMARK.flatMap((r) => [...r.body.matchAll(/(?:^|;)\s*(?:color|fill|stroke)\s*:\s*([^;]+)/g)].map((m) => m[1].trim()));
  assert.deepEqual([...new Set(colours)].sort(), TONES.map(([, token]) => `var(${token})`).sort(), 'exactly the five tokens');
  assert.deepEqual(said(VMARK.filter((r) => /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|light-dark)\(/i.test(r.body))), [], 'no raw colour');
  assert.deepEqual(said(VMARK.filter((r) => /(?:^|;)\s*(?:animation|transition|background)[-\w]*\s*:/.test(r.body))), [], 'no motion, no ground');
  assert.deepEqual(said(VMARK.filter((r) => /data-theme|prefers-color-scheme|data-rail|stillhet/i.test(`${r.sel} ${r.media}`))), [], 'no theme rule');
});

test('vmark css: wherever a run row places its dot, the shield takes the same cell and centre', () => {
  const PLACES = [/(?:^|;)\s*grid-area\s*:\s*dot\b/, /(?:^|;)\s*justify-self\s*:\s*center\b/];
  const missing = [];
  for (const place of PLACES) {
    const dots = ALL.filter((r) => /\.run-member(?![-\w])/.test(r.sel) && r.sel.includes('.status-dot') && place.test(r.body));
    assert.ok(dots.length >= 2, `the run rows place their dot (${place})`);
    for (const r of dots) {
      // Either the one selector covers both, or a twin rule in the same media block places the mark.
      const twin = r.sel.replace('.status-dot', '.vmark');
      if (!r.sel.includes('.vmark') && !ALL.some((o) => o.media === r.media && o.sel.includes(twin) && place.test(o.body))) missing.push(`${r.media} ${r.sel}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('vmark css: the card and the feature page give the 16px mark its own top margin on the one-line row', () => {
  for (const host of ['.chat-rc-members', 'div.gpage-runs']) {
    const own = VMARK.filter((r) => r.sel.includes(host) && r.sel.includes('.is-one-line') && !r.sel.includes('.status-dot') && /(?:^|;)\s*margin-top\s*:/.test(r.body));
    assert.ok(own.length >= 1, `${host}: a margin-top for .vmark alone`);
  }
});
