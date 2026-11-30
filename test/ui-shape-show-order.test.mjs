// test/ui-shape-show-order.test.mjs — Shaper small runs slice 10 (R-ux-3, R-qa-3): when the feature page offers
// "Show order" (showOrderOffered, beside the run order layout), and the styles and design-system rows of the toggle.
// From "the map fits its width": the feature page feeds the drawing its card's width, each row's word and the wording.
// Literal featureView slice rows: no database, no server. The module is imported inside each test, so each behaviour
// fails on its own until it exists.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { SIXTEEN_RUN_LINKS } from './helpers/shape-sixteen-runs.mjs';
import { sixteenSlices, slicesOf } from './helpers/shape-order-slices.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { groupModel } from '../src/shared/run-model.mjs';
import { memberStatusOf } from '../src/shared/shape/run-status.mjs';
import { memberShortWord } from '../src/shared/shape/run-agents.mjs';

const load = () => import('../ui/public/shape/run-order-map.mjs');
const offered = async (slices) => (await load()).showOrderOffered(slices);

/** Slice rows from `[run, buildsOn]` pairs; `done` run numbers are finished, every other run is planned. */
const rows = (pairs, done = []) => pairs.map(([index, buildsOn]) => ({ index, title: `Run ${index}`, kind: null,
  buildsOn: [...buildsOn], state: done.includes(index) ? 'done' : 'planned' }));
const SIXTEEN = SIXTEEN_RUN_LINKS.map(({ run, dependsOn }) => [run, dependsOn]);
const FOUR_BRANCHING = [[1, []], [2, [1]], [3, [1]], [4, [2, 3]]];
const chain = (n, from = 1) => Array.from({ length: n }, (_, i) => [from + i, i ? [from + i - 1] : []]);

// ---- the threshold (D2, D3) -----------------------------------------------------------------------------------------
test('showOrderOffered: it needs at least SHOW_ORDER_MIN_RUNS = 5 runs', async () => {
  assert.equal((await load()).SHOW_ORDER_MIN_RUNS, 5);
});

test('showOrderOffered: the 16-run feature is offered', async () => {
  assert.equal(await offered(rows(SIXTEEN)), true);
});

test('showOrderOffered: a 4-run branching feature is not offered', async () => {
  assert.equal(await offered(rows(FOUR_BRANCHING)), false);
});

test('showOrderOffered: a 6-run plain chain is not offered', async () => {
  const six = rows(chain(6));
  assert.equal(await offered(six), false);
  assert.equal(await offered([3, 0, 5, 1, 4, 2].map((i) => six[i])), false, 'the same rows shuffled');
});

test('showOrderOffered: 5 runs with one join is offered; 5 runs in a chain is not', async () => {
  assert.equal(await offered(rows([[1, []], [2, []], [3, [1, 2]], [4, [3]], [5, [4]]])), true, 'run 3 joins runs 1 and 2');
  assert.equal(await offered(rows(chain(5))), false);
});

test('showOrderOffered: no links, or two separate chains, is not offered', async () => {
  assert.equal(await offered(rows([1, 2, 3, 4, 5, 6].map((i) => [i, []]))), false, 'no links');
  assert.equal(await offered(rows([...chain(3), ...chain(3, 4)])), false, 'chains 1-2-3 and 4-5-6');
});

test('showOrderOffered: a fork (two runs on one) is offered', async () => {
  assert.equal(await offered(rows([[1, []], [2, [1]], [3, [1]], [4, [3]], [5, [4]]])), true);
});

test('showOrderOffered: unknown builds-on indexes and duplicates are ignored', async () => {
  assert.equal(await offered(rows([[1, []], [2, [1]], [3, [2, 2]], [4, [3]], [5, [4]]])), false, '[2, 2] is one link');
  assert.equal(await offered(rows([[1, []], [2, [1]], [3, [2, 99]], [4, [3]], [5, [4, 99]]])), false, '99 is no run');
});

test('showOrderOffered: the 5 runs are distinct run numbers', async () => {
  const four = rows(FOUR_BRANCHING);
  assert.equal(await offered([...four, { ...four[3] }, { ...four[2] }]), false, '6 rows, 4 runs');
  assert.equal(await offered(rows(FOUR_BRANCHING).concat({ title: 'no index', buildsOn: [1, 2] })), false,
    'a row without an integer index is not a run');
});

test('showOrderOffered: all done keeps the answer', async () => {
  const all = SIXTEEN.map(([run]) => run);
  assert.equal(await offered(rows(SIXTEEN, all)), true);
  assert.equal(await offered(rows(SIXTEEN).map(({ index, buildsOn }) => ({ index, buildsOn }))), true,
    'only index and buildsOn are read');
  assert.equal(await offered(rows(chain(6), [1, 2, 3, 4, 5, 6])), false);
});

test('showOrderOffered: bad input', async () => {
  const { showOrderOffered } = await load();
  for (const bad of [null, undefined, {}, [], 'runs', 7, [null, 7, 'x'], [{}, {}, {}, {}, {}, {}]]) {
    assert.equal(showOrderOffered(bad), false, JSON.stringify(bad));
  }
  const odd = rows(chain(6)).map((s, i) => ({ ...s, buildsOn: [null, 'x', 3, {}, undefined, 7][i] }));
  assert.equal(showOrderOffered(odd), false, 'a buildsOn that is no list is no link');
});

// ---- styles (D9, D10; direction d8cc388ff: the hint and the map's run numbers in --ink-2) ---------------------------
const shapeCss = () => readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8');
/** The rules of shape-it.css whose selector list names the class `cls`. */
function rulesFor(cls) {
  const own = new RegExp(`\\.${cls}(?![\\w-])`);
  const found = cssRules(shapeCss()).filter((r) => r.sel.split(',').some((s) => own.test(s)));
  assert.ok(found.length, `shape-it.css has a .${cls} rule`);
  return found;
}
/** Every value the rules declare for `prop`. */
const declared = (rules, prop) => rules.flatMap((r) => [...r.body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))]
  .map((m) => m[1].trim()));

test('Show order styles: the hint is caption size in --ink-2, as in the mock', () => {
  const rules = rulesFor('gpage-order-hint');
  assert.deepEqual(declared(rules, 'color'), ['var(--ink-2)']);
  assert.match(rules.map((r) => r.body).join(';'), /var\(--fs-caption\)/);
});

test('Show order styles: the map\'s run numbers are --ink-2', () => {
  assert.deepEqual(declared(rulesFor('rom-n'), 'color'), ['var(--ink-2)']);
});

test('Show order styles: the toggle bar is right-aligned, with no new colour and no motion', () => {
  const bar = rulesFor('gpage-order-bar');
  assert.deepEqual(declared(bar, 'display'), ['flex']);
  assert.deepEqual(declared(bar, 'justify-content'), ['flex-end']);
  rulesFor('gpage-order');
  for (const r of cssRules(shapeCss()).filter((x) => x.sel.includes('.gpage-order'))) {
    assert.doesNotMatch(r.body, /(?:^|;)\s*(?:transition|animation)[\w-]*\s*:/, `${r.sel}: still`);
    assert.doesNotMatch(r.body, /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(/, `${r.sel}: tokens only`);
  }
});

// ---- the design system (D10, Step 4) --------------------------------------------------------------------------------
const designDoc = () => readFileSync(new URL('../docs/design-system.md', import.meta.url), 'utf8');
const tableRow = (cls) => designDoc().split('\n').find((l) => l.startsWith('|') && l.includes(`\`.${cls}\``)) || '';

test('Show order design system: the five classes have rows, and the map\'s number row reads --ink-2', () => {
  for (const cls of ['gpage-order', 'gpage-order-bar', 'gpage-order-toggle', 'gpage-order-body', 'gpage-order-hint']) {
    assert.ok(tableRow(cls), `docs/design-system.md has a row for .${cls}`);
  }
  assert.match(tableRow('gpage-order-hint'), /--ink-2/);
  const number = tableRow('rom-n');
  assert.match(number, /--ink-2/);
  assert.doesNotMatch(number, /--ink-3/);
});

test('Show order design system: it says where the map is placed', () => {
  const para = designDoc().split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' '))
    .find((p) => p.includes('Show order') && p.includes('Hide order')) || '';
  assert.ok(para, 'a paragraph that names Show order and Hide order');
  for (const term of [/Runs tab/, /\bclosed\b/i, /\b(?:5|five)\b/i]) assert.match(para, term);
});

// ── the feature page feeds the map its width, its rows' words and the wording ──────────────────────────────────────
const trackDom = useDomRelease(afterEach);
const HINT = 'A run sits to the right of every run it builds on. While a run is held back, only the links holding it are drawn; once none is, every link is drawn faint.';
const NOOP = { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountOverview: () => {}, mountDecisions: () => {}, logsHref: (mb) => `${mb.href}/details/logs` };
const NOW = Date.parse('2026-11-30T12:00:00Z');
const memberOf = (s) => (s.state === 'done' ? { status: 'done', endReached: true }
  : ['planned', 'held'].includes(s.state) ? { ticket: { status: 'scheduled' } }
    : s.state === 'paused' ? { status: 'paused' } : { status: 'running' });
/** A live run's snapshot with the Implementer working: its row reads `building`, which the layout alone cannot know. */
const snapAt = (nodeId) => ({ status: 'running', active: [{ nodeId }],
  stepper: { careRun: { planReviewers: [], testWriter: true }, graph: { nodes: [{ id: nodeId }] } } });
/** The feature group row app.js hands the page: one member per slice, `snaps[run]` its live snapshot. */
function featureRow(slices, snaps = {}, groupId = 'feat_1') {
  const model = groupModel({ kind: 'feature', title: 'F', planning: { status: 'done', endReached: true }, members: slices.map(memberOf) }, { now: NOW });
  return { kind: 'chain', groupKind: 'feature', groupId, title: 'F', model, costUsd: 0,
    planning: { title: 'Planning', href: '#running/r0', model: model.planning, cost: 0 },
    members: model.members.map((m, i) => ({ position: slices[i].index, pipelineId: `p${slices[i].index}`, title: slices[i].title,
      href: `#running/r${slices[i].index}`, model: m, slice: slices[i], snap: snaps[slices[i].index] || null })) };
}
/** The 16 runs in `base` (3 working), run 10 working with no snapshot, and run 7 titled. */
const pageSlices = (states = {}) => sixteenSlices('base').map((s) => {
  const { waitsFor, ...rest } = s;
  if (s.index === 7) return { ...s, title: 'Email preferences page' };
  if (s.index === 10) return { ...rest, state: 'running' };
  return states[s.index] ? { ...rest, ...states[s.index] } : s;
});
/** Run 10's word comes from the page's `shortState` alone, as a row whose status has no word. */
const shortState = (mb) => (mb.position === 10 ? 'writing tests' : memberShortWord(mb));

/** The feature page in a document whose Show order block is `width` px wide, with a ResizeObserver the test fires. */
async function fitPage({ width = 312, slices = pageSlices(), snaps = { 3: snapAt('n_impl') }, view = {} } = {}) {
  const { buildGroupPage, paintGroupPage } = await import('../ui/public/group-page.mjs');
  const win = trackDom(new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true })).window;
  const doc = win.document;
  const size = { width };
  Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true,
    get() { return this.classList.contains('gpage-order') ? size.width : 0; } });
  const observers = [];
  win.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.targets = new Set(); observers.push(this); }
    observe(el) { this.targets.add(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
  };
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const paint = ({ order = slices, live = snaps, groupId = 'feat_1', ...more } = {}) => {
    const row = featureRow(order, live, groupId);
    paintGroupPage(root, { row, project: 'p', tab: 'runs', overview: true, requirements: true, order,
      status: memberStatusOf(row.members), shortState, ...view, ...more }, NOOP);
  };
  paint();
  const q = (sel) => root.querySelector(sel);
  const toggle = () => {
    const t = q('.gpage-order-toggle');
    assert.ok(t, 'the Runs tab offers Show order');
    return t;
  };
  return {
    doc, win, root, q, paint, toggle,
    open: () => toggle().click(),
    /** The block takes a new width and its observers hear of it. */
    resize: (w) => {
      size.width = w;
      for (const o of observers) if (o.targets.size) o.cb([...o.targets].map((target) => ({ target, contentRect: { width: w } })), o);
    },
    plotWidth: () => Number.parseFloat(q('.rom-plot').style.width),
    lefts: () => [...root.querySelectorAll('.rom-run')].map((r) => [Number(r.dataset.run), Number.parseFloat(r.style.left)]).sort((a, b) => a[0] - b[0]),
    point: (n) => q(`.rom-run[data-run="${n}"]`),
    // Slice 8 (R-po-5): a done row draws no word; its link is named "…, done", and its point still says done.
    rowWord: (n) => {
      const li = q(`.gpage-runs .run-member[data-key="p${n}"]`);
      return li.querySelector('.run-member-state')?.textContent
        ?? (/, done$/.test(li.querySelector('a.run-member-title').getAttribute('aria-label') || '') ? 'done' : '');
    },
  };
}
/** Today's column spacing: run lefts of the 16 runs at 64px. */
async function wideLefts(slices) {
  const { runOrderLayout } = await load();
  return runOrderLayout(slices).runs.map((r) => [r.index, 24 + r.col * 64]).sort((a, b) => a[0] - b[0]);
}

test('R-po-1 example: a 40-run feature on a 360px card shows all 40 points, labelled 1, 5, 10 … 40 plus the current run 23, and has no scroll bar', async () => {
  // 39 columns: runs 22 and 23 both build on run 21 and share its next column; run 24 joins them. Run 23 is working.
  const links = Array.from({ length: 40 }, (_, k) => k + 1).map((i) => [i, i === 1 ? [] : i === 23 ? [21] : i === 24 ? [22, 23] : [i - 1]]);
  const slices = slicesOf(links, { done: Array.from({ length: 22 }, (_, k) => k + 1), states: { 23: { state: 'running' } } });
  const p = await fitPage({ width: 360, slices, snaps: { 23: snapAt('n_impl') }, view: { shortState: memberShortWord } });
  p.open();
  const points = [...p.root.querySelectorAll('.rom-run')];
  assert.deepEqual(points.map((r) => Number(r.dataset.run)).sort((a, b) => a - b), links.map(([run]) => run), 'all 40 points');
  assert.deepEqual([...p.root.querySelectorAll('.rom-n')].map((n) => Number(n.textContent)).sort((a, b) => a - b),
    [1, 5, 10, 15, 20, 23, 25, 30, 35, 40]);
  // No scroll bar: nothing is wider than the card. The plot, its links, every 12px dot and every number lie inside it.
  assert.ok(p.plotWidth() <= 360, `plot ${p.plotWidth()}`);
  assert.ok(Number(p.q('svg.rom-links').getAttribute('width')) <= 360, 'the links svg');
  for (const [run, left] of p.lefts()) assert.ok(left - 6 >= 0 && left + 6 <= 360, `run ${run}'s dot at ${left}`);
  for (const n of p.root.querySelectorAll('.rom-n')) {
    const left = Number.parseFloat(n.closest('.rom-run').style.left);
    const half = (7 * n.textContent.length) / 2;
    assert.ok(left - half >= 0 && left + half <= 360, `number ${n.textContent} at ${left}`);
  }
  assert.equal(p.point(23).getAttribute('aria-label'), 'Run 23 · Run 23 · building');
  for (const r of points) assert.equal(r.getAttribute('title'), r.getAttribute('aria-label'), `run ${r.dataset.run}`);
});

test('fit on the page: the drawing fits its block\'s width, and a wider block restores 64px spacing with the pointed run still lit', async () => {
  const slices = pageSlices();
  const p = await fitPage({ width: 312, slices });
  p.open();
  assert.ok(p.plotWidth() <= 312, `plot ${p.plotWidth()}`);
  assert.equal(p.root.querySelectorAll('.rom-run').length, 16);
  assert.equal(p.q('.gpage-order-hint').textContent, HINT, 'the caption is unchanged');
  assert.equal(p.toggle().textContent, 'Hide order');
  const target = p.q('.gpage-runs .run-member[data-run="3"] .run-member-num');
  const fire = (Type, name, init = {}) => target.dispatchEvent(new p.win[Type](name, { bubbles: true, cancelable: true, ...init }));
  fire('PointerEvent', 'pointerover');
  fire('MouseEvent', 'click', { button: 0 });
  assert.ok(p.point(3).classList.contains('is-lit'), 'the kept run is lit');
  const before = p.q('.rom');
  p.resize(1280);
  assert.notEqual(p.q('.rom'), before, 'drawn again at the new width');
  assert.equal(p.plotWidth(), 48 + 7 * 64);
  assert.deepEqual(p.lefts(), await wideLefts(slices), 'today\'s 64px columns');
  assert.ok(p.point(3).classList.contains('is-lit'), 'still lit after the resize');
  assert.ok(p.root.querySelector('.rom path.rom-link.is-lit[data-from="3"]'), 'and its links');
  assert.equal(p.root.querySelectorAll('.rom').length, 1);
  assert.equal(p.q('.gpage-order-hint').textContent, HINT);
});

test('fit on the page: an unchanged width repaints nothing, and a zero width is ignored', async () => {
  const p = await fitPage({ width: 312 });
  p.open();
  assert.ok(p.plotWidth() <= 312, `plot ${p.plotWidth()}`);
  const map = p.q('.rom');
  p.resize(312);
  p.resize(312);
  assert.equal(p.q('.rom'), map, 'the same width twice');
  p.resize(0);
  assert.equal(p.q('.rom'), map, 'a hidden block reports 0');
  p.paint();
  assert.equal(p.q('.rom'), map, 'a repaint with the same runs and words');
});

test('fit on the page: a width heard while closed is used when the order opens, and a repaint keeps it', async () => {
  const slices = pageSlices();
  const p = await fitPage({ width: 1280, slices });
  p.resize(312);
  assert.equal(p.root.querySelectorAll('.rom').length, 0, 'closed: nothing is drawn');
  p.open();
  assert.ok(p.plotWidth() <= 312, `plot ${p.plotWidth()}`);
  p.paint({ order: slices.map((s) => (s.index === 2 ? { ...s, state: 'done' } : s)) });
  assert.ok(p.plotWidth() <= 312, `after a repaint: plot ${p.plotWidth()}`);
});

test('fit on the page: another feature shown on the same page fits the same card', async () => {
  const p = await fitPage({ width: 312 });
  p.open();
  p.paint({ groupId: 'feat_2' });
  p.open();
  assert.equal(p.toggle().textContent, 'Hide order');
  assert.ok(p.plotWidth() <= 312, `plot ${p.plotWidth()}`);
});

test('names on the page: each point carries its title and the word its row shows', async () => {
  const slices = pageSlices();
  const p = await fitPage({ slices });
  p.open();
  assert.deepEqual([p.rowWord(3), p.rowWord(10), p.rowWord(4)], ['building', 'writing tests', 'waits for run 3'], 'the fixture\'s rows');
  for (const s of slices) {
    const want = [`Run ${s.index}`, s.title, p.rowWord(s.index)].filter(Boolean).join(' · ');
    assert.equal(p.point(s.index).getAttribute('aria-label'), want, `run ${s.index}`);
    assert.equal(p.point(s.index).getAttribute('title'), want, `run ${s.index}`);
  }
  assert.equal(p.point(7).getAttribute('title'), `Run 7 · Email preferences page · ${p.rowWord(7)}`);
});

test('names on the page: a paused run\'s point says the word its row shows', async () => {
  const slices = pageSlices({ 13: { state: 'paused' } });
  const p = await fitPage({ slices });
  p.open();
  const word = p.rowWord(13);
  assert.match(word, /paused/i, 'the fixture: the row reads dev\'s paused text');
  assert.equal(p.point(13).getAttribute('aria-label'), `Run 13 · Run 13 · ${word}`);
});

test('names on the page: a row\'s new word reaches its point', async () => {
  const p = await fitPage();
  p.open();
  assert.equal(p.point(3).getAttribute('aria-label'), 'Run 3 · Run 3 · building');
  p.paint({ live: { 3: snapAt('n_review') } });
  assert.equal(p.rowWord(3), 'reviewing', 'the fixture\'s row');
  assert.equal(p.point(3).getAttribute('aria-label'), 'Run 3 · Run 3 · reviewing');
});

test('names on the page: plain wording leaves out the run number, and the page follows a change of wording', async () => {
  const p = await fitPage({ view: { plain: true } });
  p.open();
  assert.equal(p.point(3).getAttribute('aria-label'), 'Run 3 · building');
  assert.equal(p.point(7).getAttribute('title'), `Email preferences page · ${p.rowWord(7)}`);
  p.paint({ plain: false });
  assert.equal(p.point(7).getAttribute('title'), `Run 7 · Email preferences page · ${p.rowWord(7)}`);
});

test('syncShowOrder: the words and the wording it is given reach the points', async () => {
  const { syncShowOrder } = await import('../ui/public/group-page.mjs');
  const p = await fitPage();
  p.open();
  const slices = pageSlices();
  syncShowOrder(p.root, slices, 'feat_1', { words: new Map([[7, 'next']]), plain: false });
  assert.equal(p.point(7).getAttribute('aria-label'), 'Run 7 · Email preferences page · next');
  syncShowOrder(p.root, slices, 'feat_1', { words: new Map([[7, 'next']]), plain: true });
  assert.equal(p.point(7).getAttribute('aria-label'), 'Email preferences page · next');
  assert.ok(p.plotWidth() <= 312, `plot ${p.plotWidth()}`);
});
