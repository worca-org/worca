// test/ui-shape-run-order-map.test.mjs — Shaper small runs slice 9 (R-ux-4, R-qa-4): the still run order map, its pure
// layout (runOrderLayout: columns, rows, the links that still hold a run back, routing), its painter
// (renderRunOrderMap) and, from R-ux-6, the marks of a pointed or kept run (markRunOrderMap) with the agreed mock's
// curved routing. Literal featureView slice rows of the 16-run feature; no database, no server.
// The module is imported inside each test, so each behaviour fails on its own until it exists.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { ORDER_STATES, SIXTEEN_PAIRS, sixteenSlices, slicesOf } from './helpers/shape-order-slices.mjs';
import { runStatus } from '../src/shared/shape/run-status.mjs';
import { runModel } from '../src/shared/run-model.mjs';
import { markDot, renderStatusDot } from '../ui/public/status-dot.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';

const MODULE = new URL('../ui/public/shape/run-order-map.mjs', import.meta.url);
const trackDom = useDomRelease(afterEach);
const load = () => import('../ui/public/shape/run-order-map.mjs');
const newDoc = () => trackDom(new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true })).window.document;

const EMPTY = { width: 0, height: 0, runs: [], links: [], implied: [] };
const BASE_LINKS = [[2, 7], [2, 8], [3, 4], [3, 10], [4, 5], [5, 6], [6, 7], [7, 12], [8, 15], [9, 16], [10, 12], [12, 16],
  [13, 14], [14, 15], [15, 16]];
/** Every reduced link of the 16-run feature: the base ones plus those from runs 1 and 11, which base has finished. */
const ALL_LINKS = [...BASE_LINKS, [1, 2], [1, 3], [11, 13]].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const IMPLIED = [[1, 4], [3, 5], [3, 6], [1, 7], [3, 7], [4, 7], [5, 7], [1, 8], [1, 12], [11, 14], [13, 15], [11, 16], [13, 16], [14, 16]];

const pairs = (links) => links.map((l) => [l.from, l.to]);
const sorted = (list) => [...list].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const byRun = (layout) => new Map(layout.runs.map((r) => [r.index, r]));
const has = (layout, from, to) => layout.links.some((l) => l.from === from && l.to === to);
const dotBox = (r) => ({ x0: r.x - 6, y0: r.y - 6, x1: r.x + 6, y1: r.y + 6 });
/** The run number's box: centred above the dot, its bottom 11px (the kept ring's outer radius) above the centre. */
const labelBox = (r) => {
  const w = 7 * String(r.index).length;
  return { x0: r.x - w / 2, x1: r.x + w / 2, y0: r.y - 22, y1: r.y - 11 };
};
/** Every x of a link is rounded to a tenth of a pixel. */
const tenth = (v) => Math.round(v * 10) / 10;
/** A link's segments, which must be there. */
function segmentsOf(link) {
  assert.ok(Array.isArray(link.segments) && link.segments.length, `${link.from}→${link.to} carries its segments`);
  return link.segments;
}
/** The point at `t` of a segment: a cubic (`C`, four points) or a straight line (`L`, two). */
function pointAt({ c, p }, t) {
  const u = 1 - t;
  const w = c === 'C' ? [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3] : [u, t];
  return [0, 1].map((k) => w.reduce((sum, f, i) => sum + f * p[i][k], 0));
}
/** The points a link passes through: n + 1 of them per segment, at t = k/n. */
const sample = (link, n = 200) => segmentsOf(link).flatMap((s) => Array.from({ length: n + 1 }, (_, k) => pointAt(s, k / n)));
/** The distance from point `q` to the straight stretch a–b. */
function distanceTo(q, a, b) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
}
/** How near `link` comes to the centre of `run`'s dot, measured between its sampled points too. */
function nearest(link, run) {
  const points = sample(link);
  return Math.min(...points.slice(1).map((p, i) => distanceTo([run.x, run.y], points[i], p)));
}
/** Every (link, run) pair where a link passes within 7px of the centre of a dot that is not one of its two ends. */
function tooClose(layout) {
  const out = [];
  for (const link of layout.links) {
    for (const r of layout.runs) {
      if (r.index === link.from || r.index === link.to) continue;
      const d = nearest(link, r);
      if (d < 7) out.push(`${link.from}→${link.to} passes ${d.toFixed(1)}px from the centre of run ${r.index}`);
    }
  }
  return out;
}
/** Longest-path depth over `buildsOn`, for an acyclic list. */
function depths(slices) {
  const map = new Map(slices.map((s) => [s.index, s]));
  const memo = new Map();
  const of = (i) => {
    if (!memo.has(i)) memo.set(i, map.get(i).buildsOn.length ? 1 + Math.max(...map.get(i).buildsOn.map(of)) : 0);
    return memo.get(i);
  };
  return new Map(slices.map((s) => [s.index, of(s.index)]));
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** 200 seeded graphs of 6 to 20 runs, each run building on some lower-numbered ones; every run planned. */
function randomGraphs() {
  const rnd = mulberry32(9137);
  return Array.from({ length: 200 }, () => {
    const n = 6 + Math.floor(rnd() * 15);
    const p = 0.05 + rnd() * 0.45;
    const links = Array.from({ length: n }, (_, i) => [i + 1, Array.from({ length: i }, (__, d) => d + 1).filter(() => rnd() < p)]);
    return slicesOf(links);
  });
}
/** Runs 1–5 in a chain, all done unless `five` says otherwise, plus small change run 6 on run 5. */
function changeChain({ five = 'done', six = {} } = {}) {
  const links = [[1, []], [2, [1]], [3, [2]], [4, [3]], [5, [4]], [6, [5]]];
  return slicesOf(links, { done: [1, 2, 3, 4], states: { 5: { state: five }, 6: { kind: 'change', ...six } } });
}
/**
 * The run the feature page row holds for a slice in this state, as runModel reads it (a test-side table, so the map's
 * own mapping is never its oracle). Any other state is a run not started, or one whose mark decides its dot.
 */
const ROW_RUN = {
  paused: { status: 'paused' }, stopped: { status: 'stopped' }, error: { status: 'error' },
  canceled: { ticket: { status: 'canceled' } }, failed: { ticket: { status: 'failed' } },
};
const NOT_STARTED_RUN = { ticket: { status: 'scheduled' } };
/** The class a row's dot takes for slice `index`: the row's run model, repainted by the run's mark. */
function rowDotClass(doc, slices, index) {
  const map = new Map(slices.map((s) => [s.index, s]));
  const slice = map.get(index);
  const st = runStatus({ slice, slices: map, snap: null });
  return renderStatusDot(doc, markDot(runModel(ROW_RUN[slice.state] || NOT_STARTED_RUN), st.mark, st.word)).className;
}
/** Every run of `slices` finished. */
const allDone = (slices) => slices.map(({ waitsFor, ...s }) => ({ ...s, state: 'done' }));
const classesOf = (el) => [...el.classList].filter((c) => c !== 'status-dot').sort();
const runEl = (root, index) => root.querySelector(`.rom-run[data-run="${index}"]`);
const dotOf = (root, index) => runEl(root, index).querySelector('.status-dot');
/** The segments an SVG path's `d` draws: one `M x y`, then `C` (six numbers) and `L` (two), single-spaced. */
function parsePath(d) {
  assert.match(d, /^M/, `"${d}" starts with M`);
  const out = [];
  let at = null;
  for (const [, cmd, args] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    assert.ok('MCL'.includes(cmd), `path command ${cmd} in "${d}" is not an absolute M, C or L`);
    const nums = args.trim().split(' ').map((v) => (/^-?\d+(?:\.\d+)?$/.test(v) ? Number(v) : Number.NaN));
    assert.equal(nums.length, { M: 2, C: 6, L: 2 }[cmd], `"${cmd}${args}" in "${d}"`);
    assert.ok(nums.every(Number.isFinite), `"${cmd}${args}" in "${d}": numbers separated by single spaces`);
    const points = Array.from({ length: nums.length / 2 }, (_, i) => [nums[2 * i], nums[2 * i + 1]]);
    if (cmd === 'M') {
      assert.equal(at, null, `one M in "${d}"`);
      [at] = points;
    } else {
      out.push({ c: cmd, p: [at, ...points] });
      at = points.at(-1);
    }
  }
  return out;
}

// ── layout ──
test('layout: every run\'s column is right of each run it builds on', async () => {
  const { runOrderLayout } = await load();
  const sixteen = byRun(runOrderLayout(sixteenSlices('base')));
  assert.equal(sixteen.size, 16);
  assert.deepEqual([sixteen.get(7).col, sixteen.get(12).col, sixteen.get(16).col], [5, 6, 7]);
  const graphs = [sixteenSlices('none'), ...randomGraphs()];
  assert.equal(graphs.length, 201);
  for (const slices of graphs) {
    const runs = byRun(runOrderLayout(slices));
    const want = depths(slices);
    assert.equal(runs.size, slices.length);
    for (const s of slices) {
      for (const d of s.buildsOn) assert.ok(runs.get(s.index).col > runs.get(d).col, `run ${s.index} is right of run ${d}`);
      assert.equal(runs.get(s.index).col, want.get(s.index), `run ${s.index}: the longest path to it`);
    }
  }
});

test('layout: rows follow run number inside a column', async () => {
  const { runOrderLayout } = await load();
  // The slices arrive out of order: the rows still follow the run numbers.
  const { runs } = runOrderLayout(sixteenSlices('base').reverse());
  const column = (c) => runs.filter((r) => r.col === c).sort((a, b) => a.row - b.row).map((r) => r.index);
  assert.deepEqual(column(2), [4, 8, 10, 14]);
  assert.deepEqual(column(0), [1, 9, 11]);
  assert.deepEqual(runs.filter((r) => r.col === 2).map((r) => r.row).sort(), [0, 1, 2, 3]);
});

test('layout: the pixel geometry places each dot, its label and the drawing\'s size', async () => {
  const { RUN_ORDER_GEOMETRY, runOrderLayout } = await load();
  assert.deepEqual({ ...RUN_ORDER_GEOMETRY },
    { COL_W: 64, ROW_H: 38, PAD: 24, DOT: 12, LABEL_PX: 11, DIGIT_W: 7, LANE_IN: 0.6, PULL: 0.35, LABEL_GAP: 4 });
  assert.ok(Object.isFrozen(RUN_ORDER_GEOMETRY));
  const layout = runOrderLayout(sixteenSlices('base'));
  assert.deepEqual([layout.width, layout.height], [48 + 7 * 64, 48 + 3 * 38]);
  for (const r of layout.runs) {
    assert.deepEqual([r.x, r.y], [24 + r.col * 64, 24 + r.row * 38], `run ${r.index}`);
    assert.deepEqual(r.dot, dotBox(r), `run ${r.index}'s dot box`);
    assert.deepEqual(r.label, { ...labelBox(r), shown: true }, `run ${r.index}'s label box, its number shown`);
  }
  assert.equal(byRun(layout).get(1).label.y0, 2, 'a top-row number stays inside the plot');
});

test('layout: each run carries the row\'s own mark, word and kind', async () => {
  const { runOrderLayout } = await load();
  const slices = sixteenSlices('busy');
  slices.find((s) => s.index === 13).kind = 'change';
  const map = new Map(slices.map((s) => [s.index, s]));
  const runs = byRun(runOrderLayout(slices));
  for (const s of slices) {
    const st = runStatus({ slice: s, slices: map, snap: null });
    const r = runs.get(s.index);
    assert.deepEqual([r.mark, r.word, r.kind], [st.mark, st.word, s.kind], `run ${s.index}`);
  }
});

test('layout: deterministic', async () => {
  const { runOrderLayout } = await load();
  for (const name of Object.keys(ORDER_STATES)) {
    assert.deepEqual(runOrderLayout(sixteenSlices(name)), runOrderLayout(sixteenSlices(name)), name);
  }
});

test('layout: finishing a run never moves a dot', async () => {
  const { runOrderLayout } = await load();
  const places = (spec) => runOrderLayout(sixteenSlices(spec)).runs.map((r) => [r.index, r.col, r.row, r.x, r.y]).sort((a, b) => a[0] - b[0]);
  const none = places('none');
  assert.equal(none.length, 16);
  const allDone = { done: SIXTEEN_PAIRS.map(([run]) => run) };
  for (const spec of ['base', 'busy', 'held', allDone]) assert.deepEqual(places(spec), none, JSON.stringify(spec));
});

// ── which links are drawn ──
test('holding: base draws exactly the 15 links', async () => {
  const { runOrderLayout } = await load();
  assert.deepEqual(pairs(runOrderLayout(sixteenSlices('base')).links), BASE_LINKS);   // sorted (from, to)
});

test('holding: run 2 done draws no link from 2', async () => {
  const { runOrderLayout } = await load();
  const { done, states } = ORDER_STATES.base;
  const { 2: _two, ...rest } = states;
  const layout = runOrderLayout(sixteenSlices({ done: [...done, 2], states: rest }));
  assert.deepEqual(layout.links.filter((l) => l.from === 2), []);
  assert.ok(has(layout, 6, 7), '6→7 stays');
  assert.ok(has(layout, 8, 15), '8→15 stays');
  assert.deepEqual(pairs(layout.links), BASE_LINKS.filter(([from]) => from !== 2));
});

test('holding: a started target draws no incoming link', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(sixteenSlices('busy'));
  assert.equal(has(layout, 5, 6), false, 'run 6 is running, run 5 failed');
  assert.equal(has(layout, 4, 5), false, 'run 5 failed, run 4 is at a stop');
  assert.ok(has(layout, 2, 7) && has(layout, 6, 7), 'run 7 has not started');
  const started = new Set(sixteenSlices('busy').filter((s) => !['planned', 'held'].includes(s.state)).map((s) => s.index));
  assert.deepEqual(layout.links.filter((l) => started.has(l.to) || [1, 3].includes(l.from)), []);
});

test('holding: a held run (not started yet) keeps its incoming link', async () => {
  const { runOrderLayout } = await load();
  const slices = slicesOf([[1, []], [2, [1]]], { states: { 1: { state: 'running' }, 2: { state: 'held' } } });
  assert.deepEqual(pairs(runOrderLayout(slices).links), [[1, 2]]);
});

test('holding: a run whose turn was missed while the run before it stopped keeps its incoming link', async () => {
  const { runOrderLayout } = await load();
  const slices = slicesOf([[1, []], [2, [1]]], { states: { 1: { state: 'stopped' }, 2: { state: 'missed' } } });
  assert.deepEqual(pairs(runOrderLayout(slices).links), [[1, 2]]);
});

test('holding: a stop held until another run finishes keeps its incoming link', async () => {
  const { runOrderLayout } = await load();
  assert.ok(has(runOrderLayout(sixteenSlices('held')), 3, 4), 'run 4 is held after run 3, which is running');
  const atStop = (held) => slicesOf([[1, []], [2, [1]]],
    { states: { 1: { state: 'running' }, 2: { state: 'approval', stop: { reason: 'check', held } } } });
  assert.deepEqual(pairs(runOrderLayout(atStop(true)).links), [[1, 2]]);
  assert.deepEqual(runOrderLayout(atStop(false)).links.map((l) => [l.from, l.to, l.faint]), [[1, 2, true]],
    'a stop that is not held has started, so no link is open: the link is drawn faint');
});

test('holding: a link from a canceled run stays', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const { done, states } = ORDER_STATES.busy;
  const { 6: _six, ...rest } = states;
  const slices = sixteenSlices({ done, states: { ...rest, 5: { state: 'canceled' },
    6: { state: 'planned', waitsFor: [5], cannotStart: { run: 5, reason: 'canceled' } } } });
  const link = runOrderLayout(slices).links.find((l) => l.from === 5 && l.to === 6);
  assert.ok(link, '5→6 stays');
  assert.equal(link.faint, undefined, 'a link that holds a run back is not faint');
  const dot = dotOf(renderRunOrderMap(newDoc(), slices), 5);
  assert.ok(dot.classList.contains('is-dark-grey'), `a canceled run draws its row's dark grey dot (${dot.className})`);
  assert.equal(dot.classList.contains('is-grey-ring'), false, `never the hollow ring (${dot.className})`);
});

// ── no open link: every link, faint ──
test('faint: all done draws every reduced link, each faint', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const slices = sixteenSlices({ done: SIXTEEN_PAIRS.map(([run]) => run) });
  const { links } = runOrderLayout(slices);
  assert.equal(ALL_LINKS.length, 18);
  assert.deepEqual(pairs(links), ALL_LINKS);   // sorted (from, to), implied links left out
  assert.deepEqual(links.map((l) => l.faint), ALL_LINKS.map(() => true));
  const root = renderRunOrderMap(newDoc(), slices);
  assert.equal(root.querySelectorAll('.status-dot.is-green').length, 16);
  assert.equal(root.querySelectorAll('path.rom-link.is-faint').length, 18);
  assert.equal(root.querySelectorAll('path.rom-link:not(.is-faint)').length, 0);
});

test('faint: the faint drawing routes as the all-planned drawing', async () => {
  const { runOrderLayout } = await load();
  const graphs = [sixteenSlices('none'), ...randomGraphs()];
  assert.equal(graphs.length, 201);
  let checked = 0;
  for (const planned of graphs) {
    const name = JSON.stringify(planned.map((s) => [s.index, s.buildsOn]));
    const done = runOrderLayout(allDone(planned));
    assert.ok(done.links.every((l) => l.faint === true), `every link is faint: ${name}`);
    assert.deepEqual(done.links.map(({ faint, ...l }) => l), runOrderLayout(planned).links, name);
    assert.deepEqual(tooClose(done), [], name);
    checked += done.links.length;
  }
  assert.ok(checked > 200, `faint links checked: ${checked}`);
});

test('faint: one open link draws only open links, none faint', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const noneFaint = (slices, want, name) => {
    const { links } = runOrderLayout(slices);
    assert.deepEqual(pairs(links), want, name);
    assert.equal(links.some((l) => 'faint' in l), false, `${name}: no link carries faint`);
    assert.equal(renderRunOrderMap(newDoc(), slices).querySelectorAll('.is-faint').length, 0, `${name}: no faint path`);
  };
  noneFaint(sixteenSlices('base'), BASE_LINKS, 'base');
  noneFaint(sixteenSlices('busy'),
    [[2, 7], [2, 8], [6, 7], [7, 12], [8, 15], [9, 16], [10, 12], [11, 13], [12, 16], [13, 14], [14, 15], [15, 16]],
    'busy: started targets');
  const { done, states } = ORDER_STATES.base;
  const { 2: _two, ...rest } = states;
  noneFaint(sixteenSlices({ done: [...done, 2], states: rest }), BASE_LINKS.filter(([from]) => from !== 2), 'run 2 done');
  noneFaint(slicesOf([[1, []], [2, [1]], [3, [2]], [4, [3]]], { done: [1, 2], states: { 3: { state: 'running' } } }),
    [[3, 4]], 'one open link among met ones');
});

test('faint: every target started and no link open draws every link faint', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const slices = slicesOf([[1, []], [2, [1]], [3, [2]]],
    { done: [1], states: { 2: { state: 'running' }, 3: { state: 'running' } } });
  assert.deepEqual(runOrderLayout(slices).links.map((l) => [l.from, l.to, l.faint]), [[1, 2, true], [2, 3, true]]);
  assert.equal(renderRunOrderMap(newDoc(), slices).querySelectorAll('path.rom-link.is-faint').length, 2);
});

test('faint: a graph with no links at all draws nothing', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const slices = slicesOf([[1, []], [2, []], [3, []]], { done: [1] });
  assert.deepEqual(runOrderLayout(slices).links, []);
  assert.equal(renderRunOrderMap(newDoc(), slices).querySelectorAll('path.rom-link').length, 0);
});

// ── a run with no mark: the row's dot ──
test('marks: a paused, stopped, canceled or failed run carries its row\'s dot, never the hollow ring', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const doc = newDoc();
  const slices = slicesOf([[1, []], [2, [1]], [3, [2]], [4, [3]], [5, [4]], [6, [5]]], { done: [1],
    states: { 2: { state: 'paused' }, 3: { state: 'stopped' }, 4: { state: 'canceled' }, 5: { state: 'error' },
      6: { state: 'failed' } } });
  const root = renderRunOrderMap(doc, slices);
  assert.deepEqual([2, 3, 4, 5, 6].map((n) => classesOf(dotOf(root, n))),
    [['is-grey'], ['is-dark-grey'], ['is-dark-grey'], ['has-sym', 'is-red'], ['has-sym', 'is-red']]);
  for (const n of [2, 3, 4, 5, 6]) {
    assert.equal(dotOf(root, n).classList.contains('is-grey-ring'), false, `run ${n} is not the hollow ring`);
    assert.equal(dotOf(root, n).className, rowDotClass(doc, slices, n), `run ${n}'s dot is the row's dot`);
  }
  assert.deepEqual([2, 3, 4].map((n) => dotOf(root, n).dataset.state), ['paused', 'stopped', 'stopped']);
  assert.deepEqual(runOrderLayout(slices).runs.map((r) => r.rowState),
    ['waiting', 'paused', 'stopped', 'stopped', 'failed', 'failed']);
});

test('marks: a paused run held behind another keeps the dashed ring', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const slices = slicesOf([[1, []], [2, [1]], [3, [1]]],
    { done: [1], states: { 2: { state: 'paused', heldResume: { after: 3 } }, 3: { state: 'running' } } });
  assert.equal(byRun(runOrderLayout(slices)).get(2).rowState, 'paused');
  const dot = dotOf(renderRunOrderMap(newDoc(), slices), 2);
  assert.deepEqual(classesOf(dot), ['is-dashed-ring'], 'the mark wins, as on its row');
  assert.equal(dot.dataset.state, 'paused', 'painted over the paused row\'s model');
});

test('reduction: implied links left out', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(sixteenSlices('none'));
  assert.deepEqual(sorted(pairs(layout.implied)), sorted(IMPLIED));
  const drawn = new Set(pairs(layout.links).map(String));
  assert.deepEqual(IMPLIED.filter((p) => drawn.has(String(p))), [], 'no implied link is drawn');
  const all = SIXTEEN_PAIRS.flatMap(([to, buildsOn]) => buildsOn.map((from) => [from, to]));
  assert.deepEqual(sorted(pairs(layout.links)), sorted(all.filter((p) => !IMPLIED.some((i) => String(i) === String(p)))),
    'every other link is drawn while nothing is done');
  const three = runOrderLayout(slicesOf([[1, []], [2, [1]], [3, [1, 2]]]));
  assert.deepEqual(pairs(three.links), [[1, 2], [2, 3]]);
  assert.deepEqual(pairs(three.implied), [[1, 3]]);
});

// ── routing: the agreed mock's link loop (plans/shaper-refresh/run-order-mock.html paintMap), in centre coordinates ──
/** The 16-run feature in each walked state and all done (every link faint), then the 200 random graphs. */
const routedGraphs = () => [...Object.keys(ORDER_STATES).map((n) => sixteenSlices(n)), allDone(sixteenSlices('none')),
  ...randomGraphs()];
/** Calls `each(link, from, to, name, layout)` for every drawn link of every routed graph. */
async function everyLink(each) {
  const { runOrderLayout } = await load();
  for (const slices of routedGraphs()) {
    const layout = runOrderLayout(slices);
    const runs = byRun(layout);
    for (const link of layout.links) each(link, runs.get(link.from), runs.get(link.to), `${link.from}→${link.to}`, layout);
  }
}

test('routing: 2→7 avoids runs 5, 6 and 8', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(sixteenSlices('base'));
  const link = layout.links.find((l) => l.from === 2 && l.to === 7);
  assert.ok(link, 'the 2→7 link is drawn');
  const runs = byRun(layout);
  for (const n of [5, 6, 8]) assert.ok(nearest(link, runs.get(n)) >= 7, `2→7 passes ${nearest(link, runs.get(n))}px from run ${n}`);
  // Run 2 stands at (88, 24) and run 7 at (344, 24): the lane lies at y = 24 + 13.
  assert.deepEqual(segmentsOf(link), [
    { c: 'C', p: [[94, 24], [116.4, 24], [110, 37], [132.4, 37]] },
    { c: 'L', p: [[132.4, 37], [299.6, 37]] },
    { c: 'C', p: [[299.6, 37], [322, 37], [315.6, 24], [338, 24]] },
  ]);
});

test('routing: no link passes within 7px of the centre of a dot other than its two ends', async () => {
  const { runOrderLayout } = await load();
  let drawn = 0;
  let skips = 0;
  for (const slices of routedGraphs()) {
    const layout = runOrderLayout(slices);
    const runs = byRun(layout);
    drawn += layout.links.length;
    skips += layout.links.filter((l) => runs.get(l.to).col - runs.get(l.from).col > 1).length;
    assert.deepEqual(tooClose(layout).slice(0, 5), [], JSON.stringify(slices.map((s) => [s.index, s.buildsOn])));
  }
  assert.ok(drawn > 200 && skips > 50, `the graphs draw links, skipping columns too (${drawn}, ${skips})`);
});

/** Points of a segment no more than 1px apart: a cubic moves at most 3× its control polygon's length per unit of t. */
function everyPixel(segment) {
  const poly = segment.p.slice(1).reduce((sum, q, i) => sum + Math.hypot(q[0] - segment.p[i][0], q[1] - segment.p[i][1]), 0);
  const n = Math.max(1, Math.ceil(3 * poly));
  return Array.from({ length: n + 1 }, (_, k) => pointAt(segment, k / n));
}
const inside = ([x, y], b) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
/** Every (link, run) pair where a skip link (its two curves, and its straight lane exactly) meets a run number's box (its
 *  own ends' included) or the dot box of a run that is not one of its ends. */
function laneThroughBoxes(layout) {
  const runs = byRun(layout);
  const out = [];
  for (const link of layout.links) {
    if (runs.get(link.to).col - runs.get(link.from).col <= 1) continue;
    const segs = segmentsOf(link);
    const points = segs.filter((s) => s.c === 'C').flatMap(everyPixel);
    const meets = (box) => points.some((q) => inside(q, box)) || segs.filter((s) => s.c === 'L').some(({ p: [a, b] }) =>
      a[1] >= box.y0 && a[1] <= box.y1 && Math.max(a[0], b[0]) >= box.x0 && Math.min(a[0], b[0]) <= box.x1);
    for (const r of layout.runs) {
      if (meets(labelBox(r))) out.push(`${link.from}→${link.to} meets the number of run ${r.index}`);
      if (r.index !== link.from && r.index !== link.to && meets(dotBox(r))) out.push(`${link.from}→${link.to} meets the dot of run ${r.index}`);
    }
  }
  return out;
}

// Direction d8776dd9f replaces slice 14's lane: a link that skips columns never passes through a run's number or dot.
test('routing: on the 16-run data and the random graphs, no skip link meets any run\'s number box or a dot it does not join', async () => {
  const { runOrderLayout } = await load();
  let skips = 0;
  const graphs = routedGraphs();
  for (const [i, slices] of graphs.entries()) {
    const layout = runOrderLayout(slices);
    const runs = byRun(layout);
    skips += layout.links.filter((l) => runs.get(l.to).col - runs.get(l.from).col > 1).length;
    const name = i < Object.keys(ORDER_STATES).length ? `16 runs, ${Object.keys(ORDER_STATES)[i]}` : JSON.stringify(slices.map((s) => [s.index, s.buildsOn]));
    assert.deepEqual(laneThroughBoxes(layout).slice(0, 5), [], name);
  }
  assert.ok(skips > 50, `skip links checked: ${skips}`);
});

test('routing: a link to the next column is one curve', async () => {
  let checked = 0;
  let across = 0;
  await everyLink((link, a, b, name) => {
    if (b.col - a.col !== 1) return;
    checked += 1;
    if (a.y !== b.y) across += 1;
    const [x1, x2] = [a.x + 6, b.x - 6];
    const mid = tenth((x1 + x2) / 2);
    assert.deepEqual(segmentsOf(link), [{ c: 'C', p: [[x1, a.y], [mid, a.y], [mid, b.y], [x2, b.y]] }], name);
  });
  assert.ok(checked > 200 && across > 50, `next-column links checked, across rows too (${checked}, ${across})`);
});

test('routing: every link that skips a column runs along the lane in the gap under its upper row', async () => {
  let checked = 0;
  let down = 0;
  let up = 0;
  await everyLink((link, a, b, name) => {
    if (b.col - a.col <= 1) return;
    checked += 1;
    if (a.y < b.y) down += 1;
    if (a.y > b.y) up += 1;
    const segs = segmentsOf(link);
    assert.deepEqual(segs.map((s) => s.c), ['C', 'L', 'C'], name);
    // The free band between rows: below the upper row's kept ring (+ 11), above the lower row's number box (+ 16).
    const lane = Math.min(a.y, b.y) + 13;
    const [x1, x2] = [a.x + 6, b.x - 6];
    const [ax, bx, pull] = [x1 + 0.6 * 64, x2 - 0.6 * 64, 0.35 * 64];
    assert.deepEqual(segs[1].p, [[tenth(ax), lane], [tenth(bx), lane]], `${name}: the horizontal run`);
    assert.deepEqual(segs[0].p, [[x1, a.y], [tenth(x1 + pull), a.y], [tenth(ax - pull), lane], [tenth(ax), lane]], `${name}: into the lane`);
    assert.deepEqual(segs[2].p, [[tenth(bx), lane], [tenth(bx + pull), lane], [tenth(x2 - pull), b.y], [x2, b.y]], `${name}: out of the lane`);
  });
  assert.ok(checked > 50 && down > 0 && up > 0, `skip links checked, both ways (${checked}, ${down} down, ${up} up)`);
});

test('routing: every link leaves the source dot\'s right edge and enters the target\'s left edge, and d parses back to segments', async () => {
  let checked = 0;
  await everyLink((link, a, b, name) => {
    checked += 1;
    const segs = segmentsOf(link);
    assert.deepEqual(segs[0].p[0], [a.x + 6, a.y], `${name} leaves the source dot's right edge`);
    assert.deepEqual(segs.at(-1).p.at(-1), [b.x - 6, b.y], `${name} enters the target dot's left edge`);
    for (const [i, s] of segs.entries()) {
      assert.equal(s.p.length, s.c === 'C' ? 4 : 2, `${name}: a ${s.c} segment`);
      if (i) assert.deepEqual(s.p[0], segs[i - 1].p.at(-1), `${name}: segment ${i} starts where the one before ends`);
      for (const [x, y] of s.p) assert.ok(x === tenth(x) && Number.isInteger(y), `${name}: x to 0.1px and a whole y (${x}, ${y})`);
    }
    assert.equal('points' in link, false, `${name}: no polyline points`);
    assert.deepEqual(parsePath(link.d), segs, `${name}: d`);
  });
  assert.ok(checked > 200, `links checked: ${checked}`);
});

// Slice 9's "links that share no run never run together" is retired: the lane, y = the upper row's centre + 13, puts
// every skip link under one row on the same line. A person traces one link by pointing at its run (below): it is drawn
// last, thicker, and the other links dim.

// ── change run ──
test('change run: placed right of its builds-on run and drawn with the ink ring', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const slices = changeChain({ six: { nextTurn: true } });
  const layout = runOrderLayout(slices);
  const six = byRun(layout).get(6);
  assert.deepEqual([six.col, six.kind], [5, 'change']);
  assert.deepEqual(layout.links.filter((l) => l.to === 6).map((l) => [l.from, l.faint]), [[5, true]],
    'run 5 is done and no link is open: the link into run 6 is drawn faint');
  const root = renderRunOrderMap(newDoc(), slices);
  assert.ok(dotOf(root, 6).classList.contains('is-ink-ring'), dotOf(root, 6).className);
  assert.equal(runEl(root, 6).dataset.kind, 'change');
  assert.equal(root.querySelectorAll('[data-kind]').length, 1, 'only the change run carries data-kind');
});

test('change run: a link is drawn into a waiting change run', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const slices = changeChain({ five: 'running' });
  assert.deepEqual(slices.find((s) => s.index === 6).waitsFor, [5]);
  const layout = runOrderLayout(slices);
  assert.deepEqual(pairs(layout.links), [[5, 6]]);
  const six = byRun(layout).get(6);
  assert.deepEqual(segmentsOf(layout.links[0]).at(-1).p.at(-1), [six.x - 6, six.y], 'it ends at the change run\'s left edge');
  assert.deepEqual(tooClose(layout), []);
  const root = renderRunOrderMap(newDoc(), slices);
  assert.ok(dotOf(root, 6).classList.contains('is-grey-ring'), dotOf(root, 6).className);
  assert.equal(runEl(root, 6).dataset.kind, 'change');
});

// ── later runs (R-arch-5): since s8 a Verifier fix or change run carries buildsOn [the last run before it] ──
test('later runs: a fix run and a change run whose buildsOn is [5] stand in the column after run 5\'s', async () => {
  const { runOrderLayout } = await load();
  const chain = [[1, []], [2, [1]], [3, [2]], [4, [3]], [5, [4]]];
  const later = byRun(runOrderLayout(slicesOf([...chain, [6, [5]], [7, [5]]],
    { done: [1, 2, 3, 4, 5], states: { 6: { kind: 'change', nextTurn: true }, 7: { kind: 'change' } } })));
  const after = later.get(5).col + 1;
  assert.deepEqual([later.get(6).col, later.get(7).col], [after, after]);
  assert.deepEqual([later.get(6).row, later.get(7).row], [0, 1]);
  assert.notEqual(after, 0, 'never in the first column');

  const sixteen = byRun(runOrderLayout(slicesOf([...SIXTEEN_PAIRS, [17, [16]]],
    { done: SIXTEEN_PAIRS.map(([run]) => run), states: { 17: { kind: 'change' } } })));
  assert.deepEqual([sixteen.get(17).col, sixteen.get(16).col + 1], [8, 8]);

});

// A change run from the chat card or a run's stop carries buildsOn [] (no s8 dependsOn). The drawing still stands it in
// the column after the last run before it; the first run of a feature (also buildsOn []) stays in the first column.
test('later runs: a change run whose buildsOn is empty stands in the column after the last run before it, the first run stays in the first', async () => {
  const { runOrderLayout } = await load();
  const chain = [[1, []], [2, [1]], [3, [2]], [4, [3]], [5, [4]]];
  const chat = byRun(runOrderLayout(slicesOf([...chain, [6, []]],
    { done: [1, 2, 3, 4, 5], states: { 6: { kind: 'change' } } })));
  assert.equal(chat.get(1).col, 0, 'the first run stays in the first column');
  assert.equal(chat.get(6).col, chat.get(5).col + 1, 'run 6 stands after run 5');
  assert.notEqual(chat.get(6).col, 0, 'never in the first column');

  // After a Verifier run ([5]) and another empty one: each stands after the run just before it.
  const mixed = byRun(runOrderLayout(slicesOf([...chain, [6, [5]], [7, []], [8, []]],
    { done: [1, 2, 3, 4, 5], states: { 6: { kind: 'change' }, 7: { kind: 'change' }, 8: { kind: 'change' } } })));
  assert.deepEqual([6, 7, 8].map((n) => mixed.get(n).col), [5, 6, 7]);
  const shown = runOrderLayout(slicesOf([...chain, [6, []]], { done: [1, 2, 3, 4, 5], states: { 6: { kind: 'change' } } }));
  assert.deepEqual(shown.links.filter((l) => l.to === 6), [], 'no link is drawn: run 6 builds on nothing');

  // In the 16-run feature the last run before run 17 is run 16 (column 7), not the deepest run.
  const sixteen = byRun(runOrderLayout(slicesOf([...SIXTEEN_PAIRS, [17, []]], { states: { 17: { kind: 'change' } } })));
  assert.equal(sixteen.get(17).col, sixteen.get(16).col + 1);

  // A first run that is a change run, and outline runs that build on nothing, stay in the first column.
  const first = byRun(runOrderLayout(slicesOf([[1, []], [2, []], [3, [1]]], { states: { 1: { kind: 'change' } } })));
  assert.deepEqual([1, 2, 3].map((n) => first.get(n).col), [0, 0, 1]);
});

// An extra run (added from the chat card, kind 'extra') chains after the last run in the runner but is stored with
// buildsOn []. The drawing stands it after the last run before it, as it does a change run. A follow-up starts from the
// feature base and follows no run, so it keeps its column.
test('later runs: an extra run whose buildsOn is empty stands in the column after the last run before it; a follow-up does not move', async () => {
  const { runOrderLayout } = await load();
  const chain = [[1, []], [2, [1]], [3, [2]], [4, [3]], [5, [4]]];
  const slices = slicesOf([...chain, [6, []]], { done: [1, 2, 3, 4, 5], states: { 6: { kind: 'extra' } } });
  const layout = runOrderLayout(slices);
  const extra = byRun(layout);
  assert.equal(extra.get(6).col, extra.get(5).col + 1, 'extra run 6 stands after run 5');
  assert.notEqual(extra.get(6).col, 0, 'never in the first column');
  assert.deepEqual(layout.links.filter((l) => l.to === 6), [], 'no link is drawn: run 6 builds on nothing');

  // A Verifier run ([5]), then an extra and a change run on nothing: each stands after the run just before it.
  const mixed = byRun(runOrderLayout(slicesOf([...chain, [6, [5]], [7, []], [8, []]],
    { done: [1, 2, 3, 4, 5], states: { 6: { kind: 'change' }, 7: { kind: 'extra' }, 8: { kind: 'change' } } })));
  assert.deepEqual([6, 7, 8].map((n) => mixed.get(n).col), [5, 6, 7]);

  const sixteen = byRun(runOrderLayout(slicesOf([...SIXTEEN_PAIRS, [17, []]], { states: { 17: { kind: 'extra' } } })));
  assert.equal(sixteen.get(17).col, sixteen.get(16).col + 1);

  const follow = byRun(runOrderLayout(slicesOf([...chain, [6, []]],
    { done: [1, 2, 3, 4, 5], states: { 6: { kind: 'follow-up' } } })));
  assert.equal(follow.get(6).col, 0, 'a follow-up follows no run');

  const first = byRun(runOrderLayout(slicesOf([[1, []], [2, [1]]], { states: { 1: { kind: 'extra' } } })));
  assert.equal(first.get(1).col, 0, 'a first run stays in the first column');

  // Painted: the extra run keeps the plain dot (no data-kind), and pointing at it lights the run but no link.
  const p = await painted(slices);
  assert.equal(runEl(p.map, 6).dataset.kind, undefined);
  const drawn = pathsOf(p.map).length;
  assert.ok(drawn > 0, 'the chain links are drawn');
  assert.equal(p.mark(6), 0, 'no link starts or ends at run 6');
  assert.deepEqual(marksOf(p.map), { runs: [6], lit: [], dim: drawn });
});

// ── painter ──
test('render: root a named group, every dot class from markDot and in the CSS dot set', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const doc = newDoc();
  const slices = sixteenSlices('busy');
  const root = renderRunOrderMap(doc, slices);
  assert.equal(root.tagName, 'DIV');
  assert.equal(root.ownerDocument, doc);
  assert.ok(root.classList.contains('rom'));
  assert.equal(root.getAttribute('aria-hidden'), null, 'the points name themselves: the map is not hidden');
  assert.equal(root.getAttribute('role'), 'group');
  assert.equal(root.getAttribute('aria-label'), 'Run order');
  assert.equal(root.getAttribute('tabindex'), '-1');
  const svg = root.querySelector('.rom-plot > svg.rom-links');
  assert.ok(svg, 'the links svg is in the plot');
  assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(svg.getAttribute('focusable'), 'false');
  assert.equal(svg.getAttribute('aria-hidden'), 'true', 'the links are drawing only');
  assert.equal(root.querySelectorAll('a, button, input, [tabindex]').length, 0, 'nothing inside takes focus');
  assert.equal(root.querySelectorAll('.rom-run').length, 16);
  const cssDots = new Set([...readStyleCss().matchAll(/\.status-dot\.(is-[a-z][a-z-]*)/g)].map((m) => m[1]));
  const layout = byRun(runOrderLayout(slices));
  for (const s of slices) {
    const el = runEl(root, s.index);
    assert.equal(el.tagName, 'SPAN');
    assert.equal(el.querySelectorAll('.status-dot').length, 1, `run ${s.index} has one dot`);
    const dot = dotOf(root, s.index);
    assert.equal(dot.className, rowDotClass(doc, slices, s.index), `run ${s.index}'s dot is the row's dot`);
    assert.deepEqual([...dot.classList].filter((c) => c.startsWith('is-') && !cssDots.has(c)), [], `run ${s.index}`);
    assert.equal(el.dataset.mark, layout.get(s.index).mark, `run ${s.index}'s data-mark`);
    assert.equal(el.querySelector('span.rom-n.num').textContent, String(s.index));
  }
  const classes = (n) => [...dotOf(root, n).classList].filter((c) => c !== 'status-dot').sort();
  assert.deepEqual(classes(1), ['is-green']);
  assert.deepEqual(classes(2), ['has-sym', 'is-amber']);
  assert.deepEqual(classes(5), ['has-sym', 'is-red']);
  assert.deepEqual(classes(6), ['is-peach', 'is-pulse']);
  assert.deepEqual(classes(9), ['is-ink-ring']);
  assert.deepEqual([...root.querySelectorAll('.is-pulse')].map((d) => d.closest('.rom-run').dataset.mark), ['live']);
  const held = renderRunOrderMap(doc, sixteenSlices('held'));
  assert.ok(dotOf(held, 4).classList.contains('is-dashed-ring'), dotOf(held, 4).className);
});

test('render: the map is dots, numbers and links only, at the layout\'s pixels, a new element each call', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const doc = newDoc();
  const slices = sixteenSlices('base');
  const layout = runOrderLayout(slices);
  const root = renderRunOrderMap(doc, slices);
  const plot = root.querySelector(':scope > .rom-plot');
  assert.deepEqual([Number.parseFloat(plot.style.width), Number.parseFloat(plot.style.height)], [layout.width, layout.height]);
  for (const r of layout.runs) {
    const el = runEl(root, r.index);
    assert.deepEqual([Number.parseFloat(el.style.left), Number.parseFloat(el.style.top)], [r.x, r.y], `run ${r.index}`);
  }
  const text = [...root.querySelectorAll('.rom-n')].map((n) => n.textContent).join('');
  assert.equal(root.textContent, text, 'no caption, legend or word');
  assert.equal(root.querySelectorAll('animate, animateTransform, animateMotion').length, 0, 'a still drawing');
  const again = renderRunOrderMap(doc, slices);
  assert.notEqual(again, root);
  assert.equal(root.parentNode, null, 'the caller places it');
});

test('render: one path per drawn link', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const doc = newDoc();
  const slices = sixteenSlices('base');
  const layout = runOrderLayout(slices);
  const root = renderRunOrderMap(doc, slices);
  const paths = [...root.querySelectorAll('.rom-links path.rom-link')];
  assert.equal(paths.length, layout.links.length);
  assert.equal(paths.length, 15);
  for (const link of layout.links) {
    const path = root.querySelector(`path.rom-link[data-from="${link.from}"][data-to="${link.to}"]`);
    assert.ok(path, `${link.from}→${link.to}`);
    assert.equal(path.namespaceURI, 'http://www.w3.org/2000/svg');
    assert.equal(path.getAttribute('d'), link.d, `${link.from}→${link.to}`);
    assert.deepEqual(parsePath(path.getAttribute('d')), link.segments, `${link.from}→${link.to}`);
  }
  assert.ok(root.querySelector('[data-from="2"]'));
  const { done, states } = ORDER_STATES.base;
  const { 2: _two, ...rest } = states;
  const after = renderRunOrderMap(doc, sixteenSlices({ done: [...done, 2], states: rest }));
  assert.equal(after.querySelectorAll('[data-from="2"]').length, 0, 'run 2 is done: its links are gone');
  // Each path's classes follow its layout link: faint ones carry is-faint, and nothing else is added.
  for (const [list, drawn] of [[slices, BASE_LINKS.length], [allDone(slices), ALL_LINKS.length]]) {
    const painted = renderRunOrderMap(doc, list);
    assert.equal(painted.querySelectorAll('path.rom-link').length, drawn);
    for (const link of runOrderLayout(list).links) {
      const path = painted.querySelector(`path.rom-link[data-from="${link.from}"][data-to="${link.to}"]`);
      assert.deepEqual([...path.classList], link.faint ? ['rom-link', 'is-faint'] : ['rom-link'], `${link.from}→${link.to}`);
    }
  }
});

// ── malformed input, imports ──
test('malformed input: a non-array or empty input gives the empty layout and an empty map', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  for (const bad of [null, undefined, {}, 'runs', []]) {
    for (const opts of [undefined, { width: 312 }]) {
      const { colW, ...rest } = runOrderLayout(bad, opts);
      assert.deepEqual(rest, EMPTY, JSON.stringify(bad));
      assert.ok(colW === undefined || colW === 64, `an empty drawing's spacing (${colW})`);
    }
  }
  const doc = newDoc();
  for (const bad of [[], null]) {
    const root = renderRunOrderMap(doc, bad);
    assert.ok(root.classList.contains('rom'));
    assert.equal(root.getAttribute('aria-hidden'), null);
    assert.equal(root.getAttribute('role'), 'group');
    assert.equal(root.querySelectorAll('.rom-run, path.rom-link').length, 0);
  }
});

test('malformed input: a cycle, a link to a missing run and a repeated run number never throw', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const cycle = slicesOf([[1, [2]], [2, [1]]]);
  const loop = runOrderLayout(cycle);
  assert.equal(loop.runs.length, 2);
  assert.deepEqual(loop.runs.map((r) => r.col).sort(), [0, 1]);
  assert.equal(loop.links.length, 1, 'the edge that closes the cycle is not drawn');
  assert.ok(byRun(loop).get(loop.links[0].to).col > byRun(loop).get(loop.links[0].from).col);
  assert.equal(renderRunOrderMap(newDoc(), cycle).querySelectorAll('.rom-run').length, 2);
  assert.deepEqual(runOrderLayout(allDone(cycle)).links.map((l) => [l.from, l.to, l.faint]),
    [[loop.links[0].from, loop.links[0].to, true]], 'the closing edge stays out of the faint drawing too');

  const missing = runOrderLayout(slicesOf([[1, []], [2, [1, 99]]]));
  assert.deepEqual(missing.runs.map((r) => [r.index, r.col]).sort(), [[1, 0], [2, 1]]);
  assert.deepEqual(pairs(missing.links), [[1, 2]]);
  assert.deepEqual(missing.implied, []);

  const twice = slicesOf([[1, []], [2, [1]]], { done: [1] });
  twice.push({ index: 2, title: 'Run 2 again', state: 'done', kind: 'change', buildsOn: [] });
  const kept = runOrderLayout(twice);
  assert.equal(kept.runs.length, 2);
  assert.deepEqual([byRun(kept).get(2).col, byRun(kept).get(2).kind, byRun(kept).get(2).mark], [1, null, 'ring'], 'the first slice is kept');
});

test('the module imports only run-status, run-model and status-dot, reuses namedWaits, and lays out with no DOM', async () => {
  const { runOrderLayout } = await load();
  assert.deepEqual(Object.keys(await load()).sort(),
    ['RUN_ORDER_GEOMETRY', 'SHOW_ORDER_MIN_RUNS', 'markRunOrderMap', 'renderRunOrderMap', 'runOrderLayout', 'showOrderOffered'],
    'markRunOrderMap is the one new export');
  const src = readFileSync(MODULE, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  const allowed = ['../src/shared/shape/run-status.mjs', '../src/shared/run-model.mjs', '../ui/public/status-dot.mjs']
    .map((p) => new URL(p, import.meta.url).href);
  const specs = [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(specs.length > 0);
  assert.deepEqual(specs.filter((s) => !allowed.includes(new URL(s, MODULE).href)), []);
  assert.match(src, /\bnamedWaits\s*\(/, 'implied links come from namedWaits');
  assert.equal(typeof globalThis.document, 'undefined');
  assert.equal(runOrderLayout(sixteenSlices('base')).runs.length, 16);
});

// ── R-ux-6: the marks of a pointed or kept run (markRunOrderMap), driven by the rows' own binder (run-links.mjs) ──
/** In base run 1 is done, so 1→3 is not drawn: run 3's drawn links are 3→4 and 3→10. */
const THREE = { runs: [3], lit: ['3→4', '3→10'], dim: 13 };
const UNMARKED = { runs: [], lit: [], dim: 0 };
const keyOf = (path) => `${path.dataset.from}→${path.dataset.to}`;
const pathsOf = (root) => [...root.querySelectorAll('svg.rom-links > path.rom-link')];
const drawnOrder = (root) => pathsOf(root).map(keyOf);
const asKeys = (links) => links.map(([from, to]) => `${from}→${to}`);
/** What the map marks: the lit runs, the lit links and how many links are dimmed. No other element carries a mark. */
function marksOf(root) {
  const lit = [...root.querySelectorAll('.is-lit')];
  const dim = [...root.querySelectorAll('.is-dim')];
  assert.equal(root.matches('.is-lit, .is-dim'), false, 'the root takes no mark');
  assert.deepEqual(lit.filter((e) => !e.matches('.rom-run, path.rom-link')), [], 'only a run or a link is lit');
  assert.deepEqual(dim.filter((e) => !e.matches('path.rom-link')), [], 'only a link is dimmed');
  assert.deepEqual(dim.filter((e) => e.classList.contains('is-lit')), [], 'no link is both');
  return {
    runs: lit.filter((e) => e.matches('.rom-run')).map((e) => Number(e.dataset.run)),
    lit: lit.filter((e) => e.matches('path')).map(keyOf).sort((p, q) => p.localeCompare(q, 'en', { numeric: true })),
    dim: dim.length,
  };
}
/** A painted map of `spec` (a 16-run state, or literal slice rows) in its own document, and markRunOrderMap. */
async function painted(spec = 'base') {
  const { renderRunOrderMap, markRunOrderMap } = await load();
  assert.equal(typeof markRunOrderMap, 'function', 'run-order-map.mjs exports markRunOrderMap');
  const doc = newDoc();
  const slices = Array.isArray(spec) ? spec : sixteenSlices(spec);
  const map = renderRunOrderMap(doc, slices);
  doc.body.append(map);
  return { doc, slices, map, renderRunOrderMap, mark: (run) => markRunOrderMap(map, run), markRunOrderMap };
}
/** The map beside the run rows as the feature page wires them: the rows' binder reports the run it shows to the map. */
async function pointing(spec = 'base') {
  const { bindRunLinks } = await import('../ui/public/run-links.mjs');
  const p = await painted(spec);
  const list = p.doc.createElement('ol');
  for (const s of p.slices) {
    const li = p.doc.createElement('li');
    li.dataset.run = String(s.index);
    li.dataset.buildsOn = s.buildsOn.join(' ');
    li.tabIndex = 0;
    li.textContent = s.title;
    list.append(li);
  }
  p.doc.body.append(list);
  const links = bindRunLinks(list, { onShow: (run) => p.mark(run) });
  const win = p.doc.defaultView;
  const fire = (el, Type, name, init = {}) => el.dispatchEvent(new win[Type](name, { bubbles: true, cancelable: true, ...init }));
  return {
    ...p, list, links,
    row: (n) => list.querySelector(`li[data-run="${n}"]`),
    over: (el) => fire(el, 'PointerEvent', 'pointerover'),
    out: (el) => fire(el, 'PointerEvent', 'pointerout', { relatedTarget: p.doc.body }),
    click: (el) => fire(el, 'MouseEvent', 'click', { button: 0 }),
    esc: (el) => fire(el, 'KeyboardEvent', 'keydown', { key: 'Escape' }),
  };
}

test('hover: pointing at run 3\'s row lights run 3 and exactly 3→4 and 3→10, and dims the other 13', async () => {
  const p = await pointing();
  assert.equal(pathsOf(p.map).length, 15, 'the fixture: base draws 15 links');
  assert.deepEqual(marksOf(p.map), UNMARKED, 'nothing is marked before pointing');
  p.over(p.row(3));
  assert.deepEqual(marksOf(p.map), THREE);
  assert.equal(p.map.querySelectorAll('.is-lit').length, 3, 'the run and its two links, no other element');
  p.out(p.row(3));
  assert.deepEqual(marksOf(p.map), UNMARKED, 'leaving clears the marks');
});

test('R-ux-6 example: a Verifier fix run that follows run 5 is drawn after run 5, and hovering run 3 marks run 3 and its two links', async () => {
  const { runOrderLayout } = await load();
  const slices = slicesOf([[1, []], [2, [1]], [3, [2]], [4, [3]], [5, [4]], [6, [5]]],
    { done: [1], states: { 6: { kind: 'change' } } });
  const runs = byRun(runOrderLayout(slices));
  assert.equal(runs.get(6).col, runs.get(5).col + 1, 'the fix run stands after run 5');
  assert.notEqual(runs.get(6).col, 0, 'not in the first column');
  const p = await pointing(slices);
  p.over(p.row(3));
  assert.deepEqual(marksOf(p.map), { runs: [3], lit: ['2→3', '3→4'], dim: 2 });
});

test('keep: clicking run 3 then pointerout keeps the same marks; focusing row 3 shows them too; Esc clears every mark', async () => {
  const p = await pointing();
  p.over(p.row(3));
  p.click(p.row(3));
  p.out(p.row(3));
  assert.deepEqual(marksOf(p.map), THREE, 'kept after the pointer left');
  p.esc(p.doc.body);
  assert.deepEqual(marksOf(p.map), UNMARKED, 'Esc clears every mark');
  p.row(3).focus();
  assert.deepEqual(marksOf(p.map), THREE, 'focus points too');
  p.row(3).blur();
  assert.deepEqual(marksOf(p.map), UNMARKED, 'focus left, nothing kept');
});

test('keep: pointing at another row wins over the kept run, and leaving goes back to it', async () => {
  const p = await pointing();
  p.click(p.row(3));
  p.over(p.row(12));
  assert.deepEqual(marksOf(p.map), { runs: [12], lit: ['7→12', '10→12', '12→16'], dim: 12 });
  p.out(p.row(12));
  assert.deepEqual(marksOf(p.map), THREE, 'the kept run again');
});

test('pointing at run 1 in base lights its dot and 0 links', async () => {
  const p = await pointing();
  p.over(p.row(1));
  assert.deepEqual(marksOf(p.map), { runs: [1], lit: [], dim: 15 }, 'run 1 is done: none of its links is drawn');
  assert.equal(p.mark(1), 0, 'the number of lit links');
});

test('markRunOrderMap returns the number of lit links, marks faint links too, and a second call changes nothing', async () => {
  const p = await painted();
  assert.equal(p.mark(3), 2);
  const once = p.map.outerHTML;
  assert.equal(p.mark(3), 2);
  assert.equal(p.map.outerHTML, once, 'idempotent');
  const finished = await painted({ done: SIXTEEN_PAIRS.map(([run]) => run) });
  assert.equal(finished.mark(3), 3, 'every link is drawn, faint: run 3\'s are 1→3, 3→4 and 3→10 (the implied ones are not)');
  assert.deepEqual(marksOf(finished.map), { runs: [3], lit: ['1→3', '3→4', '3→10'], dim: 15 });
});

test('lit paths are the last children of svg.rom-links; clearing restores the (from, to) order', async () => {
  const p = await painted();
  const order = asKeys(BASE_LINKS);
  assert.deepEqual(drawnOrder(p.map), order, 'the fixture: layout order');
  const nodes = new Set(pathsOf(p.map));
  const litLast = (lit) => [...order.filter((k) => !lit.includes(k)), ...lit];
  assert.equal(p.mark(7), 3);
  assert.deepEqual(drawnOrder(p.map), litLast(['2→7', '6→7', '7→12']));
  assert.equal(p.mark(3), 2);
  assert.deepEqual(drawnOrder(p.map), litLast(['3→4', '3→10']), 'the run marked before is back in its place');
  assert.deepEqual([...p.map.querySelector('svg.rom-links').children].slice(-2).map(keyOf), ['3→4', '3→10']);
  p.mark(null);
  assert.deepEqual(drawnOrder(p.map), order);
  assert.ok(pathsOf(p.map).every((n) => nodes.has(n)), 'the same path nodes, moved and not redrawn');
});

test('markRunOrderMap without a map is a no-op, and an unknown run lights and dims nothing (returns 0)', async () => {
  const p = await painted();
  for (const root of [null, undefined]) assert.equal(p.markRunOrderMap(root, 3), 0, String(root));
  for (const run of [null, undefined, 99, 0, 1.5, '3', Number.NaN, {}]) {
    p.mark(3);
    assert.equal(p.mark(run), 0, `run ${String(run)}`);
    assert.deepEqual(marksOf(p.map), UNMARKED, `run ${String(run)} clears the marks and lights nothing`);
  }
});

test('marks change no d and no position', async () => {
  const p = await painted();
  const places = () => ({
    d: pathsOf(p.map).map((n) => [keyOf(n), n.getAttribute('d')]).sort(),
    runs: [...p.map.querySelectorAll('.rom-run')].map((r) => [r.dataset.run, r.getAttribute('style'), r.innerHTML]),
    plot: p.map.querySelector('.rom-plot').getAttribute('style'),
    links: p.map.querySelector('svg.rom-links').getAttribute('width'),
  });
  const before = places();
  assert.equal(before.d.length, 15);
  for (const run of [3, 12, 1]) {
    p.mark(run);
    assert.deepEqual(places(), before, `run ${run} marked`);
  }
  p.mark(null);
  assert.deepEqual(places(), before, 'cleared');
});

test('still: the .rom-* rules carry no transition or animation, no is-lit rule selects .status-dot, the ring is 22px with a 2px --ink border, and the map holds no animate element', async () => {
  const rules = cssRules(readStyleCss());
  const rom = rules.filter((r) => /\.rom(?:-[a-z]+)?(?![-\w])/.test(r.sel));
  assert.ok(rom.length, 'the .rom rules exist');
  assert.deepEqual(rom.filter((r) => /(?:^|;)\s*(?:transition|animation)[\w-]*\s*:/.test(r.body)).map((r) => r.sel), []);
  assert.deepEqual(rom.filter((r) => /\.is-lit/.test(r.sel) && /status-dot/.test(r.sel)).map((r) => r.sel), []);
  const ring = rom.filter((r) => !r.media && r.sel.split(',').some((s) => s.trim() === '.rom-run.is-lit::before'))
    .map((r) => r.body).join(';');
  assert.ok(ring, 'shape-it.css draws the kept ring on .rom-run.is-lit::before');
  const value = (prop) => [...ring.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))].map((m) => m[1].trim()).at(-1);
  assert.match(value('content') || '', /^(?:""|'')$/);
  assert.deepEqual([value('width'), value('height'), value('box-sizing'), value('border-radius')],
    ['22px', '22px', 'border-box', '50%']);
  assert.equal(value('border'), '2px solid var(--ink)');
  // The ring's inner radius (9px) stays at least 2px clear of the largest map dot.
  const largest = Number(rules.find((r) => r.sel === '.status-dot.has-ic')?.body.match(/(?:^|;)\s*width\s*:\s*(\d+)px/)?.[1]);
  assert.equal(largest, 14);
  assert.ok((22 - 2 * 2) / 2 - largest / 2 >= 2);
  const p = await painted('busy');
  p.mark(6);
  assert.equal(p.map.querySelectorAll('animate, animateTransform, animateMotion, set').length, 0);
});

test('render: the map binds no listener', async () => {
  const { renderRunOrderMap, markRunOrderMap } = await load();
  assert.equal(typeof markRunOrderMap, 'function', 'run-order-map.mjs exports markRunOrderMap');
  const doc = newDoc();
  const proto = doc.defaultView.EventTarget.prototype;
  const real = proto.addEventListener;
  const bound = [];
  proto.addEventListener = function add(type, ...rest) { bound.push(type); return real.call(this, type, ...rest); };
  try {
    const map = renderRunOrderMap(doc, sixteenSlices('base'));
    doc.body.append(map);
    markRunOrderMap(map, 3);
    markRunOrderMap(map, null);
    assert.deepEqual(bound, []);
    assert.equal(map.querySelectorAll('[onclick], [onpointerover], [onfocus], [onkeydown]').length, 0);
  } finally { proto.addEventListener = real; }
});

// ── the map fits its width (item B): opts.width narrows the column spacing, never stretches it ─────────────────────
/** Today's `base` drawing, captured before the map learned its width: runs [index, col, row, x, y, mark, word, kind,
 *  rowState], links [from, to, d] and the implied pairs. */
const BASE_TODAY = {
  width: 496, height: 162,
  runs: [[1, 0, 0, 24, 24, 'done', 'done', null, 'waiting'], [2, 1, 0, 88, 24, 'ask', 'waiting for you', null, 'waiting'],
    [3, 1, 1, 88, 62, 'live', null, null, 'waiting'], [4, 2, 0, 152, 24, 'faint', 'waits for run 3', null, 'waiting'],
    [5, 3, 0, 216, 24, 'faint', 'waits for run 4', null, 'waiting'], [6, 4, 0, 280, 24, 'faint', 'waits for run 5', null, 'waiting'],
    [7, 5, 0, 344, 24, 'faint', 'waits for run 2 (needs you), 6', null, 'waiting'],
    [8, 2, 1, 152, 62, 'faint', 'waits for run 2 (needs you)', null, 'waiting'], [9, 0, 1, 24, 62, 'ring', 'next', null, 'waiting'],
    [10, 2, 2, 152, 100, 'faint', 'waits for run 3', null, 'waiting'], [11, 0, 2, 24, 100, 'done', 'done', null, 'waiting'],
    [12, 6, 0, 408, 24, 'faint', 'waits for run 7, 10', null, 'waiting'], [13, 1, 2, 88, 100, 'ring', '', null, 'waiting'],
    [14, 2, 3, 152, 138, 'faint', 'waits for run 13', null, 'waiting'],
    [15, 3, 1, 216, 62, 'faint', 'waits for run 8, 14', null, 'waiting'],
    [16, 7, 0, 472, 24, 'faint', 'waits for run 9, 12, 15', null, 'waiting']],
  links: [[2, 7, 'M 94 24 C 116.4 24 110 37 132.4 37 L 299.6 37 C 322 37 315.6 24 338 24'], [2, 8, 'M 94 24 C 120 24 120 62 146 62'],
    [3, 4, 'M 94 62 C 120 62 120 24 146 24'], [3, 10, 'M 94 62 C 120 62 120 100 146 100'], [4, 5, 'M 158 24 C 184 24 184 24 210 24'],
    [5, 6, 'M 222 24 C 248 24 248 24 274 24'], [6, 7, 'M 286 24 C 312 24 312 24 338 24'], [7, 12, 'M 350 24 C 376 24 376 24 402 24'],
    [8, 15, 'M 158 62 C 184 62 184 62 210 62'], [9, 16, 'M 30 62 C 52.4 62 46 37 68.4 37 L 427.6 37 C 450 37 443.6 24 466 24'],
    [10, 12, 'M 158 100 C 180.4 100 174 37 196.4 37 L 363.6 37 C 386 37 379.6 24 402 24'], [12, 16, 'M 414 24 C 440 24 440 24 466 24'],
    [13, 14, 'M 94 100 C 120 100 120 138 146 138'], [14, 15, 'M 158 138 C 184 138 184 62 210 62'],
    [15, 16, 'M 222 62 C 244.4 62 238 37 260.4 37 L 427.6 37 C 450 37 443.6 24 466 24']],
  implied: [[1, 4], [1, 7], [1, 8], [1, 12], [3, 5], [3, 6], [3, 7], [4, 7], [5, 7], [11, 14], [11, 16], [13, 15], [13, 16], [14, 16]],
};
const near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.051, `${why}: ${a} ≈ ${b}`);
/** Every link set fixture: the walked states, and every run done (every link faint). */
const everyOrderState = () => [...Object.keys(ORDER_STATES).map((n) => [n, sixteenSlices(n)]), ['all done', allDone(sixteenSlices('none'))]];
const maxColOf = (layout) => Math.max(0, ...layout.runs.map((r) => r.col));
/** `n` runs in a chain, all planned. */
const chainRuns = (n) => slicesOf(Array.from({ length: n }, (_, i) => [i + 1, i ? [i] : []]));
const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);
/** A 40-run feature in 39 columns: runs 2 and 3 both build on run 1 and share a column (3 in row 1), run 4 joins them,
 *  then a chain. Run 23 (row 0, column 21) is two columns from run 25. `states` per run; `done` run numbers. */
const fortyEarlyBranch = ({ done = upTo(22), states = { 23: { state: 'running' } } } = {}) =>
  slicesOf(upTo(40).map((i) => [i, i === 1 ? [] : i === 3 ? [1] : i === 4 ? [2, 3] : [i - 1]]), { done, states });
const shownOf = (layout) => layout.runs.filter((r) => r.label.shown).map((r) => r.index).sort((a, b) => a - b);
const currentOf = (layout) => layout.runs.filter((r) => r.current).map((r) => r.index).sort((a, b) => a - b);
/** Every pair of shown numbers in one row that stand closer than 4px. */
function crowded(layout) {
  const out = [];
  const shown = layout.runs.filter((r) => r.label.shown);
  for (const a of shown) {
    for (const b of shown) {
      if (a.row === b.row && a.col < b.col && b.label.x0 - a.label.x1 < 4 - 1e-6) out.push([a.index, b.index]);
    }
  }
  return out;
}

test('layout: no width keeps today\'s geometry (only colW, label.shown, current, title and name are added)', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(sixteenSlices('base'));
  assert.equal(layout.colW, 64);
  assert.deepEqual([layout.width, layout.height], [BASE_TODAY.width, BASE_TODAY.height]);
  assert.deepEqual(Object.keys(layout).sort(), ['colW', 'height', 'implied', 'links', 'runs', 'width']);
  assert.deepEqual(layout.runs.map(({ current, title, name, label: { shown, ...label }, ...r }) => ({ ...r, label })),
    BASE_TODAY.runs.map(([index, col, row, x, y, mark, word, kind, rowState]) => ({
      index, col, row, x, y, mark, word, kind, rowState, dot: dotBox({ x, y }), label: labelBox({ index, x, y }) })));
  for (const r of layout.runs) {
    assert.equal(r.label.shown, true, `run ${r.index}'s number`);
    assert.equal(r.title, `Run ${r.index}`, `run ${r.index}'s title is the slice's`);
    assert.equal(typeof r.current, 'boolean', `run ${r.index}`);
    assert.equal(typeof r.name, 'string', `run ${r.index}`);
  }
  assert.deepEqual(layout.links.map((l) => [l.from, l.to, l.d]), BASE_TODAY.links);
  assert.deepEqual(pairs(layout.implied), BASE_TODAY.implied);
});

test('fit: an unusable width (none, not finite, not a number, 48 or less) keeps today\'s drawing', async () => {
  const { runOrderLayout } = await load();
  const slices = sixteenSlices('base');
  const today = runOrderLayout(slices);
  for (const width of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, '312', {}, 48, 0, -1]) {
    const layout = runOrderLayout(slices, { width });
    assert.deepEqual([layout.colW, layout.width], [64, 496], String(width));
    assert.deepEqual(layout, today, String(width));
  }
});

test('fit: a one-column feature keeps today\'s drawing at any width', async () => {
  const { runOrderLayout } = await load();
  const slices = slicesOf([[1, []], [2, []], [3, []]]);
  for (const width of [0, 49, 312, 1280]) {
    const layout = runOrderLayout(slices, { width });
    assert.deepEqual([layout.colW, layout.width, layout.height], [64, 48, 48 + 2 * 38], String(width));
    assert.deepEqual(layout.runs.map((r) => [r.x, r.y]), [[24, 24], [24, 62], [24, 100]], String(width));
  }
});

test('fit: the spacing is a share of the width, to a tenth below, and the drawing is never wider than the width', async () => {
  const { runOrderLayout } = await load();
  assert.equal(runOrderLayout(sixteenSlices('base'), { width: 312 }).colW, 37.7);
  assert.equal(runOrderLayout(fortyEarlyBranch(), { width: 312 }).colW, 6.9);
  assert.equal(runOrderLayout(fortyEarlyBranch(), { width: 360 }).colW, 8.2);
  const graphs = [...everyOrderState().map(([, s]) => s), ...randomGraphs(), fortyEarlyBranch()];
  for (const slices of graphs) {
    const today = runOrderLayout(slices);
    const cols = maxColOf(today);
    for (const width of [49, 100, 200, 312, 360, 496, 1280]) {
      const layout = runOrderLayout(slices, { width });
      const where = `${slices.length} runs, ${cols + 1} columns at ${width}`;
      assert.ok(layout.width <= width + 1e-6, `${where}: drawn ${layout.width} wide`);
      assert.ok(layout.colW <= 64, `${where}: spacing ${layout.colW}`);
      if (cols) {
        const share = Math.min(64, (width - 48) / cols);
        assert.ok(layout.colW <= share + 1e-6 && layout.colW > share - 0.1 - 1e-6, `${where}: spacing ${layout.colW} for a share of ${share}`);
      }
      near(layout.width, 48 + cols * layout.colW, where);
      assert.equal(layout.height, today.height, `${where}: rows keep their height`);
      assert.equal(layout.runs.length, slices.length, where);
      for (const [i, r] of layout.runs.entries()) {
        near(r.x, 24 + r.col * layout.colW, `${where}: run ${r.index}'s x`);
        assert.equal(r.y, today.runs[i].y, `${where}: run ${r.index}'s y`);
        near(r.dot.x0, r.x - 6, `${where}: run ${r.index}'s dot`);
        near(r.dot.x1, r.x + 6, `${where}: run ${r.index}'s dot`);
        near(r.label.x0, labelBox(r).x0, `${where}: run ${r.index}'s number`);
        near(r.label.x1, labelBox(r).x1, `${where}: run ${r.index}'s number`);
      }
    }
  }
});

test('fit: spacing is never stretched past 64px, so a wide card draws today\'s drawing', async () => {
  const { runOrderLayout } = await load();
  const slices = sixteenSlices('base');
  for (const width of [496, 1280]) {
    const layout = runOrderLayout(slices, { width });
    assert.deepEqual([layout.colW, layout.width], [64, 496], String(width));
    assert.deepEqual(layout, runOrderLayout(slices), String(width));
  }
});

test('fit: a 40-run, 39-column feature at 312px draws all 40 runs inside the width', async () => {
  const { runOrderLayout, showOrderOffered } = await load();
  const slices = fortyEarlyBranch();
  assert.equal(showOrderOffered(slices), true, 'the fixture: the map is offered');
  const layout = runOrderLayout(slices, { width: 312 });
  assert.equal(maxColOf(layout), 38, 'the fixture: 39 columns');
  assert.equal(layout.runs.length, 40);
  assert.ok(layout.width <= 312, `${layout.width}`);
  for (const r of layout.runs) assert.ok(r.dot.x0 >= 0 && r.dot.x1 <= layout.width, `run ${r.index}'s dot (${r.dot.x0}–${r.dot.x1})`);
  const at = byRun(layout);
  for (const s of slices) for (const d of s.buildsOn) assert.ok(at.get(s.index).x > at.get(d).x, `run ${s.index} right of ${d}`);
});

test('fit: from 14px spacing no two dots in a row touch (19 columns on a 312px card)', async () => {
  const { runOrderLayout } = await load();
  for (const [slices, width, colW] of [[sixteenSlices('base'), 146, 14], [chainRuns(19), 312, 14.6]]) {
    const layout = runOrderLayout(slices, { width });
    assert.equal(layout.colW, colW);
    for (const a of layout.runs) {
      for (const b of layout.runs) {
        if (a.row === b.row && a.col < b.col) assert.ok(b.dot.x0 - a.dot.x1 >= 2 - 1e-6, `runs ${a.index} and ${b.index} (${b.dot.x0 - a.dot.x1})`);
      }
    }
  }
});

test('fit: at 28px spacing no link passes through a number or within 7px of a dot it does not join', async () => {
  const { runOrderLayout } = await load();
  for (const [name, slices] of everyOrderState()) {
    const layout = runOrderLayout(slices, { width: 244 });
    assert.equal(layout.colW, 28, name);
    assert.ok(layout.links.length > 0, name);
    assert.deepEqual(tooClose(layout), [], name);
    assert.deepEqual(laneThroughBoxes(layout), [], name);
  }
  let checked = 0;
  for (const slices of randomGraphs()) {
    const cols = maxColOf(runOrderLayout(slices));
    if (!cols) continue;
    const layout = runOrderLayout(slices, { width: 48 + 28 * cols });
    near(layout.colW, 28, 'spacing');
    assert.deepEqual(tooClose(layout).slice(0, 5), [], JSON.stringify(slices.map((s) => [s.index, s.buildsOn])));
    checked += layout.links.length;
  }
  assert.ok(checked > 200, `links checked: ${checked}`);
});

test('fit: a narrow link starts and ends min(6, colW / 4) from its dots and its lane follows the spacing', async () => {
  const { runOrderLayout } = await load();
  for (const [width, colW, e] of [[244, 28, 6], [160, 16, 4]]) {
    const layout = runOrderLayout(sixteenSlices('base'), { width });
    assert.equal(layout.colW, colW);
    const runs = byRun(layout);
    let skips = 0;
    for (const link of layout.links) {
      const [a, b] = [runs.get(link.from), runs.get(link.to)];
      const segs = segmentsOf(link);
      const name = `${link.from}→${link.to} at ${colW}px`;
      const [x1, x2] = [a.x + e, b.x - e];
      near(segs[0].p[0][0], x1, `${name}: starts`);
      near(segs.at(-1).p.at(-1)[0], x2, `${name}: ends`);
      assert.deepEqual([segs[0].p[0][1], segs.at(-1).p.at(-1)[1]], [a.y, b.y], name);
      if (b.col - a.col <= 1) {
        assert.equal(segs.length, 1, name);
        near(segs[0].p[1][0], (x1 + x2) / 2, `${name}: the mid x`);
        continue;
      }
      skips += 1;
      near(segs[0].p[1][0], x1 + 0.35 * colW, `${name}: the pull`);
      near(segs[1].p[0][0], x1 + 0.6 * colW, `${name}: into the lane`);
      near(segs[1].p[1][0], x2 - 0.6 * colW, `${name}: out of the lane`);
      assert.deepEqual(parsePath(link.d), segs, `${name}: d`);
    }
    assert.ok(skips > 0, 'the fixture draws skip links');
  }
});

test('fit: every link runs left to right from its source to its target at any spacing', async () => {
  const { runOrderLayout } = await load();
  for (const slices of [...everyOrderState().map(([, s]) => s), ...randomGraphs().slice(0, 60), fortyEarlyBranch()]) {
    for (const width of [60, 200, 312]) {
      const layout = runOrderLayout(slices, { width });
      assert.ok(layout.width <= width + 1e-6, `drawn ${layout.width} wide at ${width}`);
      for (const link of layout.links) {
        const xs = sample(link).map((p) => p[0]);
        const back = xs.findIndex((x, i) => i && x < xs[i - 1] - 0.11);
        assert.equal(back, -1, `${link.from}→${link.to} at ${width}: turns back at x ${xs[back]}`);
      }
    }
  }
});

test('fit: links and holding do not change with width', async () => {
  const { runOrderLayout } = await load();
  const sets = (l) => ({ links: l.links.map((x) => [x.from, x.to, x.faint === true]), implied: pairs(l.implied),
    runs: l.runs.map((r) => [r.index, r.col, r.row, r.mark, r.word, r.rowState]) });
  for (const [name, slices] of everyOrderState()) {
    const narrow = runOrderLayout(slices, { width: 312 });
    assert.ok(narrow.width <= 312, `${name}: the narrow drawing is narrow (${narrow.width})`);
    assert.deepEqual(sets(narrow), sets(runOrderLayout(slices)), name);
  }
});

// ── numbers thin out when they would touch (item B2) ───────────────────────────────────────────────────────────────
test('thinning: at 64px spacing every number is shown', async () => {
  const { runOrderLayout } = await load();
  for (const opts of [undefined, { width: 1280 }]) {
    for (const [name, slices] of [...everyOrderState(), ['40 runs', fortyEarlyBranch()]]) {
      const layout = runOrderLayout(slices, opts);
      assert.deepEqual(shownOf(layout), slices.map((s) => s.index), name);
    }
  }
});

test('thinning: the smallest step that leaves 4px is used, and a step multiple next to the current run is dropped', async () => {
  const { runOrderLayout } = await load();
  // 312px (6.9px a column): step 5. Run 25 stands two columns from run 23, so 25 goes and 23 stays.
  const narrow = runOrderLayout(fortyEarlyBranch(), { width: 312 });
  assert.deepEqual(currentOf(narrow), [23]);
  assert.deepEqual(shownOf(narrow), [1, 5, 10, 15, 20, 23, 30, 35, 40]);
  assert.deepEqual(crowded(narrow), []);
  // 428px (10px a column): step 2 leaves 4px between two 2-digit numbers. Run 2 (next to run 1), 22 and 24 (next to
  // the current run 23) go.
  const wider = runOrderLayout(fortyEarlyBranch(), { width: 428 });
  assert.equal(wider.colW, 10);
  assert.deepEqual(shownOf(wider), [1, 4, 6, 8, 10, 12, 14, 16, 18, 20, 23, 26, 28, 30, 32, 34, 36, 38, 40]);
  assert.deepEqual(crowded(wider), []);
});

test('thinning: every working, asking and failed run keeps its number', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(fortyEarlyBranch({ done: upTo(12), states: { 13: { state: 'error' }, 23: { state: 'running' },
    33: { state: 'approval', stop: { reason: 'check', held: false } } } }), { width: 312 });
  assert.deepEqual([13, 23, 33].map((n) => byRun(layout).get(n).mark), ['failed', 'live', 'ask'], 'the fixture\'s marks');
  assert.deepEqual(currentOf(layout), [13, 23, 33]);
  assert.deepEqual(shownOf(layout), [1, 5, 10, 13, 20, 23, 30, 33, 40]);
  assert.deepEqual(crowded(layout), []);
});

test('thinning: a paused or stopped run counts as current, ahead of the run whose turn is next', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(fortyEarlyBranch({ done: upTo(12), states: { 13: { state: 'paused' }, 33: { state: 'stopped' },
    23: { state: 'planned', waitsFor: [], nextTurn: true } } }), { width: 312 });
  assert.equal(byRun(layout).get(23).mark, 'ring', 'the fixture: run 23 is next');
  assert.deepEqual(currentOf(layout), [13, 33]);
  assert.deepEqual(shownOf(layout), [1, 5, 10, 13, 20, 25, 30, 33, 40]);
});

test('thinning: with no run working, waiting, failed, paused or stopped, the run whose turn is next keeps its number', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(fortyEarlyBranch({ states: { 23: { nextTurn: true } } }), { width: 312 });
  assert.equal(byRun(layout).get(23).mark, 'ring', 'the fixture: run 23 is next');
  assert.deepEqual(currentOf(layout), [23]);
  assert.deepEqual(shownOf(layout), [1, 5, 10, 15, 20, 23, 30, 35, 40]);
});

test('thinning: with every run done there is no current run, and the first and last numbers stay', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(fortyEarlyBranch({ done: upTo(40), states: {} }), { width: 312 });
  assert.deepEqual(currentOf(layout), []);
  assert.deepEqual(shownOf(layout), [1, 5, 10, 15, 20, 25, 30, 35, 40]);
  // 41 runs: the last one is no multiple of the step, and the multiple beside it gives way.
  const odd = runOrderLayout(chainRuns(41).map(({ waitsFor, ...s }) => ({ ...s, state: 'done' })), { width: 312 });
  assert.deepEqual(shownOf(odd), [1, 5, 10, 15, 20, 25, 30, 35, 41]);
});

test('thinning: two numbers that must stay are both shown even when they touch', async () => {
  const { runOrderLayout } = await load();
  const layout = runOrderLayout(fortyEarlyBranch({ done: [1], states: { 2: { state: 'running' } } }), { width: 312 });
  const at = byRun(layout);
  assert.deepEqual([at.get(1).label.shown, at.get(2).label.shown], [true, true]);
  assert.ok(at.get(2).label.x0 - at.get(1).label.x1 < 4, 'the fixture: runs 1 and 2 stand closer than 4px');
  assert.deepEqual(crowded(layout), [[1, 2]], 'only the two forced numbers are that close');
});

// ── every point names its run and state (item B2) ──────────────────────────────────────────────────────────────────
const TITLE_7 = 'Email preferences page';
const withTitle = (title, slices = sixteenSlices('base')) => slices.map((s) => (s.index === 7 ? { ...s, title } : s));
const nameOf = async (slices, opts, run = 7) => byRun((await load()).runOrderLayout(slices, opts)).get(run).name;

test('names: technical wording reads "Run 7 · title · word", plain wording "title · word", with the row\'s word', async () => {
  const slices = withTitle(TITLE_7);
  const words = new Map([[7, 'next']]);
  assert.equal(await nameOf(slices, { words }), 'Run 7 · Email preferences page · next');
  assert.equal(await nameOf(slices, { words, plain: false }), 'Run 7 · Email preferences page · next');
  assert.equal(await nameOf(slices, { words, plain: true }), 'Email preferences page · next');
  assert.equal(await nameOf(slices, { words, width: 60 }), 'Run 7 · Email preferences page · next', 'at any width');
});

test('names: a run missing from the words, or words that are no Map, use the layout\'s word', async () => {
  const slices = withTitle(TITLE_7);
  const want = 'Run 7 · Email preferences page · waits for run 2 (needs you), 6';
  assert.equal(await nameOf(slices, undefined), want);
  assert.equal(await nameOf(slices, { words: new Map([[2, 'next']]) }), want);
  for (const words of [null, 'next', { 7: 'next' }, [[7, 'next']]]) assert.equal(await nameOf(slices, { words }), want, JSON.stringify(words));
});

test('names: a missing word or title is left out with its separator', async () => {
  assert.equal(await nameOf(sixteenSlices('base'), undefined, 3), 'Run 3 · Run 3', 'a working run has no word without a snapshot');
  assert.equal(await nameOf(sixteenSlices('base'), undefined, 13), 'Run 13 · Run 13', 'a deliberately empty word');
  for (const title of [undefined, null, '']) {
    const slices = withTitle(title);
    const words = new Map([[7, 'next']]);
    assert.equal(await nameOf(slices, { words }), 'Run 7 · next', String(title));
    assert.equal(await nameOf(slices, { words, plain: true }), 'next', String(title));
  }
  const { runOrderLayout } = await load();
  assert.equal(byRun(runOrderLayout(withTitle(undefined))).get(7).title, null, 'a slice without a title has title null');
});

test('names: every rendered point at 312px is an image named by its title and label; a thinned one draws no number', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const slices = fortyEarlyBranch();
  const words = new Map([[23, 'building'], [25, 'waits for run 24']]);
  for (const plain of [false, true]) {
    const opts = { width: 312, words, plain };
    const layout = runOrderLayout(slices, opts);
    const root = renderRunOrderMap(newDoc(), slices, opts);
    assert.equal(root.querySelectorAll('.rom-run').length, 40);
    for (const r of layout.runs) {
      const point = runEl(root, r.index);
      assert.equal(point.getAttribute('role'), 'img', `run ${r.index}`);
      assert.equal(point.getAttribute('aria-label'), r.name, `run ${r.index}`);
      assert.equal(point.getAttribute('title'), r.name, `run ${r.index}`);
      assert.equal(point.querySelectorAll('.status-dot').length, 1, `run ${r.index} keeps its dot`);
      assert.equal(point.querySelectorAll('[title]').length, 0, `run ${r.index}: nothing inside hides the point's tooltip`);
      const number = point.querySelector('.rom-n');
      if (!r.label.shown) { assert.equal(number, null, `run ${r.index} draws no number`); continue; }
      assert.equal(number.textContent, String(r.index));
      assert.equal(number.getAttribute('aria-hidden'), 'true', `run ${r.index}: the name already says the number`);
    }
    assert.equal(root.querySelectorAll('.rom-n').length, shownOf(layout).length);
    assert.equal(runEl(root, 23).getAttribute('title'), plain ? 'Run 23 · building' : 'Run 23 · Run 23 · building');
    assert.equal(runEl(root, 25).getAttribute('title'), plain ? 'Run 25 · waits for run 24' : 'Run 25 · Run 25 · waits for run 24',
      'a thinned point is named too');
  }
});

test('names: the map is a group named "Run order", never hidden, with hidden links and nothing that takes focus', async () => {
  const { renderRunOrderMap } = await load();
  const root = renderRunOrderMap(newDoc(), fortyEarlyBranch(), { width: 312 });
  assert.equal(root.getAttribute('role'), 'group');
  assert.equal(root.getAttribute('aria-label'), 'Run order');
  assert.equal(root.hasAttribute('aria-hidden'), false);
  assert.equal(root.getAttribute('tabindex'), '-1');
  assert.equal(root.querySelector('svg.rom-links').getAttribute('aria-hidden'), 'true');
  assert.equal(root.querySelectorAll('a, button, input, select, textarea, [tabindex]').length, 0);
});

test('render: the painter draws the layout of the width it is given', async () => {
  const { runOrderLayout, renderRunOrderMap } = await load();
  const slices = fortyEarlyBranch();
  const layout = runOrderLayout(slices, { width: 312 });
  const root = renderRunOrderMap(newDoc(), slices, { width: 312 });
  const plot = root.querySelector(':scope > .rom-plot');
  assert.ok(Number.parseFloat(plot.style.width) <= 312, plot.style.width);
  near(Number.parseFloat(plot.style.width), layout.width, 'plot width');
  assert.ok(Number(root.querySelector('svg.rom-links').getAttribute('width')) <= 312, 'the links svg');
  for (const r of layout.runs) near(Number.parseFloat(runEl(root, r.index).style.left), r.x, `run ${r.index}`);
  for (const link of layout.links) {
    assert.equal(root.querySelector(`path.rom-link[data-from="${link.from}"][data-to="${link.to}"]`)?.getAttribute('d'), link.d,
      `${link.from}→${link.to}`);
  }
});
