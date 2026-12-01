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
  // Slice 9 (G9): the one motion is the checking shield's pulse, `.vmark.is-pulse`; every other .vmark rule stays still.
  assert.deepEqual(said(VMARK.filter((r) => r.sel.trim() !== '.vmark.is-pulse' && /(?:^|;)\s*animation[-\w]*\s*:/.test(r.body))), [], 'no other motion');
  assert.deepEqual(said(VMARK.filter((r) => /(?:^|;)\s*(?:transition|background)[-\w]*\s*:/.test(r.body))), [], 'no transition, no ground');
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

// ── Slice 9 of the small runs (G9, R-arch-10): the checking shield pulses like a working dot ───────────────────────
/** A document whose window answers `(prefers-reduced-motion: reduce)` with `reduce`; null: no matchMedia at all. */
const motionDoc = (reduce) => {
  const doc = newDoc();
  if (reduce !== null) doc.defaultView.matchMedia = (q) => ({ matches: /prefers-reduced-motion:\s*reduce/.test(q) && reduce, media: q });
  return doc;
};
const pulses = (el) => el.classList.contains('is-pulse');

test('s9 verifierMark: with pulse, a checking shield has is-pulse; none under reduced motion', async () => {
  const { verifierMark } = await load();
  assert.equal(pulses(verifierMark(motionDoc(false), 'checking', null, { pulse: true })), true, 'no preference');
  assert.equal(pulses(verifierMark(motionDoc(null), 'checking', 'Checking', { pulse: true })), true, 'no matchMedia: not reduced');
  assert.equal(pulses(verifierMark(motionDoc(true), 'checking', null, { pulse: true })), false, 'reduced motion');
});

test('s9 verifierMark: no pulse without the option, and none in another tone', async () => {
  const { verifierMark } = await load();
  assert.equal(pulses(verifierMark(motionDoc(false), 'checking', null, { pulse: true })), true, 'the positive control');
  assert.equal(pulses(verifierMark(motionDoc(false), 'checking')), false, 'no option');
  assert.equal(pulses(verifierMark(motionDoc(false), 'checking', null, { pulse: false })), false);
  for (const [tone] of TONES.filter(([t]) => t !== 'checking')) {
    assert.equal(pulses(verifierMark(motionDoc(false), tone, null, { pulse: true })), false, tone);
  }
});

test('s9 verifierRunRow: the checking row\'s shield pulses, except under reduced motion; a waiting one never', async () => {
  const { verifierRunRow } = await load();
  const mark = (doc, row) => verifierRunRow(doc, row).querySelector('.vmark');
  assert.equal(pulses(mark(motionDoc(false), { state: 'verifying', word: 'round 1', tone: 'checking' })), true);
  assert.equal(pulses(mark(motionDoc(true), { state: 'verifying', word: 'round 1', tone: 'checking' })), false);
  assert.equal(pulses(mark(motionDoc(false), { state: 'asking', word: 'waiting for you', tone: 'waiting' })), false);
});

test('s9 Runs list: a flag-started checking row\'s shield pulses; a group without smallRuns keeps a still one', () => {
  const smallRuns = checkRowOf({ state: 'verifying', gaps: null });
  assert.equal(smallRuns.querySelector('.vmark').classList.contains('is-pulse'), true);
  for (const state of ['asking', 'passed', 'paused']) assert.equal(checkRowOf({ state, gaps: 0 }).querySelector('.vmark.is-pulse'), null, state);
});

test('s9 vmark css: .vmark.is-pulse runs the status dot\'s own wr-pulse, still under reduced motion, with no new keyframes', () => {
  const pulse = VMARK.filter((r) => r.sel.trim() === '.vmark.is-pulse');
  const moving = pulse.filter((r) => !r.media);
  assert.equal(moving.length, 1, 'one .vmark.is-pulse rule outside a media query');
  assert.match(moving[0].body.replace(/\s+/g, ' '), /animation:\s*wr-pulse 1\.6s ease-in-out infinite/);
  const dot = ALL.find((r) => !r.media && r.sel.split(',').some((x) => x.trim() === '.status-dot.is-pulse'));
  assert.ok(dot && /wr-pulse 1\.6s ease-in-out infinite/.test(dot.body), 'the same animation as a working dot');
  const reduced = pulse.filter((r) => /prefers-reduced-motion:\s*reduce/.test(r.media));
  assert.equal(reduced.length, 1, 'its reduced-motion rule');
  assert.match(reduced[0].body.replace(/\s+/g, ''), /animation:none/);
  assert.doesNotMatch(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'), /@keyframes\s+[-\w]*(?:vmark|verif)/i, 'no new keyframes');
});

// ── Slice 11 of the small-runs story (R-rel-2): what happened to a round's gaps, and why a fix run is there ──────────
// A namespace read, so a missing new export (fixCauseText) fails only its own test.
import * as VERIFIER from '../src/shared/shape/verifier.mjs';
import { buildRunsModel, renderRunsList } from '../ui/public/runs-list.mjs';

const NOW = Date.parse('2026-10-18T12:00:00Z');
const histOf = (id) => ({ id, projectKey: 'k', title: id, status: 'done', run: { status: 'done' }, pr: null });
/** The Runs list of one marked feature, open: 2 done runs and the Verifier round `check`. Its check row. */
function checkRowOf(check) {
  const doc = newDoc();
  const group = { id: 'feat_v', groupKind: 'feature', title: 'Sign-up', smallRuns: true, cost: { usd: 3, byPipeline: { r1: 1, r2: 1, v1: 1 } },
    members: ['r1', 'r2'].map((id, i) => ({ position: i + 1, title: `Slice ${i + 1}`, pipelineId: id, kind: 'hist', href: `#history/k/${id}`, run: { status: 'done' } })),
    checks: [{ kind: 'check', round: 2, pipelineId: 'v1', runId: '', href: '#history/k/v1', cost: 1, ...check }] };
  const model = buildRunsModel({ history: ['r1', 'r2', 'v1'].map(histOf), groups: [group], toggled: new Map([[`chain:${group.id}`, true]]), now: NOW });
  const host = doc.createElement('div');
  host.append(...renderRunsList(doc, model));
  const rows = host.querySelectorAll('.runs-item[data-level="check"]');
  assert.equal(rows.length, 1, 'one check row');
  return rows[0];
}

test('R-rel-2 example: a round that found 2 gaps reads "2 gaps · 1 fixed by run 22, 1 shipped with a reason" with a grey shield', () => {
  const outcome = { fixed: [{ run: 22, done: true }], changed: [], shipped: 1, reason: true };
  for (const state of ['gaps', 'passed']) {   // answered with a fix run, and (all else shipped) accepted
    const item = checkRowOf({ state, gaps: 2, outcome });
    assert.equal(item.querySelector('.runs-row-sub').textContent, '2 gaps · 1 fixed by run 22, 1 shipped with a reason', state);
    const a = item.querySelector(':scope > a.runs-row');
    assert.equal(a.dataset.line, 'Verifier · round 2 · 2 gaps · 1 fixed by run 22, 1 shipped with a reason', state);
    const mark = item.querySelector(':scope > .runs-pick > .vmark');
    assert.equal(mark.dataset.tone, 'other', `${state}: grey, never the green of a clean round`);
    assert.equal(mark.getAttribute('aria-hidden'), 'true', `${state}: the row's words name the state`);
    assert.equal(item.getAttribute('data-mark'), null, `${state}: plain word ink`);
  }
  const clean = checkRowOf({ state: 'passed', gaps: 0 });
  assert.equal(clean.querySelector('.vmark').dataset.tone, 'done', 'green only for a round with no gaps');
  assert.equal(clean.querySelector('.runs-row-sub').textContent, 'passed');
});

const FIX = "fix from the Verifier's round 3 · R-po-5";
const FIX_PLAIN = "fix from the Verifier's round 3";
const FIX_ROW = { groupKind: 'feature', members: [
  { position: 1, title: 'Slice 1', pipelineId: 'p1', href: '#running/r1', model: { state: 'working', ...RUN_STATES.working } },
  { position: 2, title: 'Close R-po-5', pipelineId: 'p2', href: '#running/r2', model: { state: 'working', ...RUN_STATES.working } },
] };
const fixRows = (opts = {}) => renderMemberRows(newDoc(), FIX_ROW, { oneLine: true, shortState: () => 'working', ...opts });

test('D8 fixCause: one span.run-member-cause with the text, and the full text as its tooltip', async () => {
  const mod = await load();
  assert.equal(typeof mod.fixCause, 'function', 'verifier-mark.mjs exports fixCause');
  const el = mod.fixCause(newDoc(), FIX);
  assert.equal(el.tagName, 'SPAN');
  assert.equal(el.className, 'run-member-cause');
  assert.equal(el.textContent, FIX);
  assert.equal(el.title, FIX);
  assert.equal(el.children.length, 0);
});

test('R-rel-2 example: a fix run row reads "fix from the Verifier\'s round 3 · R-po-5" after its title, plain without the id', async () => {
  const mod = await load();
  assert.equal(typeof mod.fixCause, 'function', 'verifier-mark.mjs exports fixCause');
  assert.equal(typeof VERIFIER.fixCauseText, 'function', 'verifier.mjs exports fixCauseText');
  for (const [plain, said] of [[false, FIX], [true, FIX_PLAIN]]) {
    const doc = newDoc();
    const ol = renderMemberRows(doc, FIX_ROW, { oneLine: true, shortState: () => 'working', suffix: (mb) => (mb.position === 2
      ? mod.fixCause(doc, VERIFIER.fixCauseText({ round: 3, id: 'R-po-5' }, { plain })) : null) });
    const [first, second] = ol.querySelectorAll('li');
    const cause = second.querySelector('.run-member-main > .run-member-cause');
    assert.ok(cause, `plain ${plain}: the suffix is in the row's main`);
    assert.equal(cause.textContent, said);
    assert.equal(cause.previousElementSibling, second.querySelector('.run-member-title'), 'right after the title');
    assert.equal(first.querySelector('.run-member-cause'), null, 'a row the suffix answers null for has none');
  }
});

test('R-arch-10: without a suffix, and for a row the suffix answers null for, the rows are today\'s node for node', () => {
  const today = fixRows().outerHTML;
  assert.equal(fixRows({ suffix: null }).outerHTML, today);
  assert.equal(fixRows({ suffix: () => null }).outerHTML, today);
  let asked = 0;
  fixRows({ suffix: () => { asked += 1; return null; } });
  assert.equal(asked, 2, 'the suffix is asked once per member');
});

test('D14 css: the cause is one quiet line cut with an ellipsis, in tokens only, and stays on the title\'s line on the chat card', () => {
  const rules = ALL.filter((r) => /\.run-member-cause(?![-\w])/.test(r.sel) && !r.sel.includes(':not('));
  assert.ok(rules.length, 'a .run-member-cause rule');
  const body = rules.map((r) => r.body).join(';').replace(/\s+/g, '');
  for (const decl of ['color:var(--ink-2)', 'font-size:var(--fs-meta)', 'min-width:0', 'overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap']) {
    assert.ok(body.includes(decl), decl);
  }
  assert.deepEqual(said(rules.filter((r) => /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|light-dark)\(/i.test(r.body))), [], 'no raw colour');
  assert.deepEqual(said(rules.filter((r) => /(?:^|;)\s*(?:animation|transition|background|border-radius)[-\w]*\s*:/.test(r.body))), [], 'no motion, ground or radius');
  // Scoped to its two hosts: a line starting with .run-member falls to runs/group-page in the CSS split.
  const scoped = rules.filter((r) => /text-overflow\s*:\s*ellipsis/.test(r.body));
  assert.ok(scoped.length, 'the six-declaration cause rule');
  for (const r of scoped) {
    for (const host of ['.chat-rc-members', '.gpage-runs']) assert.ok(r.sel.includes(host), `${r.sel}: names ${host}`);
  }
  assert.deepEqual(said(rules.filter((r) => r.sel.trim() === '.run-member-cause')), [], 'no bare cause rule');
  const ownLine = ALL.filter((r) => r.sel.includes('.chat-rc-members') && r.sel.includes('.is-one-line') && /\.run-member-main\s*>\s*:not\(/.test(r.sel)
    && /flex-basis\s*:\s*100%/.test(r.body));
  assert.ok(ownLine.length, 'the chat card\'s own-line rule');
  for (const r of ownLine) assert.match(r.sel, /:not\([^)]*\.run-member-cause[^)]*\)/, `${r.sel}: the cause is excluded`);
});

test('css: a check row keeps its name; a long outcome is what gets cut', () => {
  const of = (part) => ALL.filter((r) => r.sel.trim() === `.srows.runs-members .runs-item.is-check ${part}`).map((r) => r.body.replace(/\s+/g, ''));
  assert.deepEqual(of('.runs-row-title'), ['flex:none;']);
  assert.deepEqual(of('.runs-row-sub'), ['flex:01auto;min-width:0;']);
});

