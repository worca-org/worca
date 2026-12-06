// test/shape-feature-bar.test.mjs — Shaper small runs, slice 9 (R-arch-2, R-qa-3): the one fill function of a
// flag-started feature's bars (src/shared/shape/feature-bar.mjs): fill, label and the progressbar's value, max and
// value text together; and the guard that walks every state on both surfaces that draw a bar (the Overview card and the
// thin line under the Runs list row), so no bar of the feature reads full while a run or a Verifier round works or waits.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { buildRunsModel, groupRow, renderRunsList } from '../ui/public/runs-list.mjs';
import { buildGroupPage, paintGroupPage } from '../ui/public/group-page.mjs';
import { RUN, featureOf } from './helpers/shape-overview-card.mjs';
import { NOW } from './helpers/run-states.mjs';

const trackDom = useDomRelease(afterEach);
/** The module under test, loaded per test: each test fails on its own while it is missing. */
const load = () => import('../src/shared/shape/feature-bar.mjs');

const CHECKING = 'All 15 runs done · the Verifier is checking';
const CHECKED = 'All 15 runs done · checked';

// ── the pure function ────────────────────────────────────────────────────────────────────────────────────────────────
const bar = async (input) => (await load()).featureBar(input);
const check = (state, over = {}) => ({ round: 1, state, ...over });
const close = (got, want, name) => assert.ok(Math.abs(got - want) < 1e-9, `${name}: ${got}, not ${want}`);
/** One state: the whole answer, the fill compared as a number. */
async function says(name, input, { fill, label, valueNow, valueMax }) {
  const b = await bar(input);
  assert.deepEqual(Object.keys(b).sort(), ['fill', 'full', 'label', 'valueMax', 'valueNow', 'valueText'], name);
  close(b.fill, fill, name);
  assert.deepEqual([b.label, b.valueText, b.valueNow, b.valueMax, b.full], [label, label, valueNow, valueMax, fill === 1], name);
}

test('featureBar: runs going count run by run, one unit short of the check', async () => {
  await says('7 of 15', { done: 7, total: 15, fraction: 0.5, verifier: true }, { fill: (0.5 * 15) / 16, label: '7 of 15 runs done', valueNow: 7, valueMax: 16 });
  await says('fix runs added', { done: 15, total: 19, fraction: 15 / 19, verifier: true, check: check('gaps') },
    { fill: 15 / 20, label: '15 of 19 runs done', valueNow: 15, valueMax: 20 });
  await says('runs going while an old check passed', { done: 15, total: 16, fraction: 15 / 16, verifier: true, check: check('passed') },
    { fill: 15 / 17, label: '15 of 16 runs done', valueNow: 15, valueMax: 17 });
});

test('featureBar R-po-6: 15 runs done and round 1 checking is one stretch short, labelled with the check', async () => {
  await says('round 1', { done: 15, total: 15, fraction: 1, verifier: true, check: check('verifying') },
    { fill: 15 / 16, label: CHECKING, valueNow: 15, valueMax: 16 });
  await says('round 2 of 19 runs', { done: 19, total: 19, fraction: 1, verifier: true, check: check('verifying', { round: 2 }) },
    { fill: 19 / 20, label: 'All 19 runs done · the Verifier is checking', valueNow: 19, valueMax: 20 });
});

test('featureBar: gaps waiting, paused, stopped, failed or no check yet keep the runs count, one stretch short', async () => {
  for (const state of ['asking', 'gaps', 'paused', 'failed', 'stopped', null]) {
    await says(String(state), { done: 15, total: 15, fraction: 1, verifier: true, check: state ? check(state) : null },
      { fill: 15 / 16, label: '15 of 15 runs done', valueNow: 15, valueMax: 16 });
  }
});

test('featureBar: only a passed check with every run done is full', async () => {
  await says('passed', { done: 15, total: 15, fraction: 1, verifier: true, check: check('passed') },
    { fill: 1, label: CHECKED, valueNow: 16, valueMax: 16 });
  // A memo or a rounding that says 1 never fills the bar before the check passes.
  const early = await bar({ done: 14, total: 15, fraction: 1, verifier: true, check: check('passed') });
  assert.ok(early.fill < 1 && early.valueNow < early.valueMax, JSON.stringify(early));
});

test('featureBar: one run reads "The run is done"', async () => {
  await says('one checking', { done: 1, total: 1, fraction: 1, verifier: true, check: check('verifying') },
    { fill: 0.5, label: 'The run is done · the Verifier is checking', valueNow: 1, valueMax: 2 });
  await says('one passed', { done: 1, total: 1, fraction: 1, verifier: true, check: check('passed') },
    { fill: 1, label: 'The run is done · checked', valueNow: 2, valueMax: 2 });
  await says('one waiting', { done: 1, total: 1, fraction: 1, verifier: true, check: check('asking') },
    { fill: 0.5, label: '1 of 1 run done', valueNow: 1, valueMax: 2 });
});

test('featureBar R-po-6: with no Verifier check the bar is today\'s, full when the last run finishes', async () => {
  await says('going', { done: 5, total: 9, fraction: 0.6, verifier: false }, { fill: 0.6, label: '5 of 9 runs done', valueNow: 5, valueMax: 9 });
  await says('done', { done: 15, total: 15, fraction: 1, verifier: false }, { fill: 1, label: '15 of 15 runs done', valueNow: 15, valueMax: 15 });
  await says('a check row is ignored', { done: 15, total: 15, fraction: 1, check: check('verifying') },
    { fill: 1, label: '15 of 15 runs done', valueNow: 15, valueMax: 15 });
});

test('featureBar never throws and never answers null: bad numbers read 0 and done stays within the total', async () => {
  const { featureBar } = await load();
  for (const input of [{}, { done: NaN, total: 'x', fraction: undefined, verifier: true }, { done: -3, total: 4, fraction: -1, verifier: true },
    { done: 9, total: 4, fraction: 7, verifier: true, check: check('verifying') }, { done: 1, total: 0, fraction: 1, verifier: true, check: check('passed') }]) {
    const b = featureBar(input);
    assert.ok(b && Number.isFinite(b.fill) && b.fill >= 0 && b.fill <= 1, JSON.stringify([input, b]));
    assert.ok(b.valueNow >= 0 && b.valueNow <= b.valueMax, JSON.stringify([input, b]));
  }
  assert.equal(featureBar({ done: 9, total: 4, fraction: 1, verifier: false }).valueNow, 4, 'done clamped to the total');
  assert.ok(featureBar({ done: 0, total: 0, fraction: 1, verifier: true, check: check('passed') }).fill < 1, 'no run: never "checked"');
});

test('featureBarOf reads a group row: its count, its group fill, smallRuns as the Verifier rule and the newest check', async () => {
  const { featureBar, featureBarOf } = await load();
  const row = { smallRuns: true, model: { count: { done: 15, total: 15 }, progress: { fraction: 1 } },
    checks: [check('gaps'), check('verifying', { round: 2 })] };
  assert.deepEqual(featureBarOf(row), featureBar({ done: 15, total: 15, fraction: 1, verifier: true, check: check('verifying', { round: 2 }) }));
  assert.deepEqual(featureBarOf({ ...row, smallRuns: false }), featureBar({ done: 15, total: 15, fraction: 1, verifier: false }));
  assert.equal(featureBarOf({ ...row, checks: null }).label, '15 of 15 runs done', 'no check yet');
  assert.deepEqual(featureBarOf({ model: { count: { done: 1, total: 2 } } }), featureBar({ done: 1, total: 2, fraction: 0 }), 'no progress: 0');
  for (const none of [null, undefined, {}]) assert.deepEqual(featureBarOf(none), featureBar({}), String(none));
});

test('R-arch-2: the module builds no markup and reads no DOM', () => {
  const src = readFileSync(new URL('../src/shared/shape/feature-bar.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bdocument\.|createElement|innerHTML|\bwindow\./);
  const froms = [...src.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(froms.filter((f) => /(^|\/)ui\/|icons|render/.test(f)), [], 'no markup module');
});

// ── R-qa-3: the guard walk, both surfaces ────────────────────────────────────────────────────────────────────────────
const D = (n) => Array(n).fill('done');
/** A priced round's check row, and (pid null) the pending row the server appends for a round not stored yet. */
const row = (round, state, over = {}) => ({ kind: 'check', round, state, gaps: null, fixRuns: 0, pipelineId: `v${round}`, runId: '', href: `#history/k/v${round}`, ...over });
const pending = (round, over = {}) => row(round, 'verifying', { pipelineId: null, pending: true, href: '#runs', ...over });
/** The Verifier fact the server's view gives for an awaited check after a passed round; a pending row copies it. */
const AWAITED = Object.freeze({ round: 1, fixRuns: 0 });
const BOTH = { overview: true, runsList: true };
const NEITHER = { overview: false, runsList: false };
/** A failed or stopped feature: the card keeps its bar, the ended row draws no line (as today). */
const CARD_ONLY = { overview: true, runsList: false };
/** A one-run feature: the card draws no bar for one run, the Runs list row keeps its line (as today). */
const LIST_ONLY = { overview: false, runsList: true };
/** [name, member runs, check rows, where a bar is drawn, whether it may be full, the label]. */
const WALK = [
  ['runs going', [...D(7), 'working', ...Array(7).fill('scheduled')], null, BOTH, false, '7 of 15 runs done'],
  ['round 1 checking', D(15), [row(1, 'verifying')], BOTH, false, CHECKING],
  ['round 1 queued', D(15), [pending(1)], BOTH, false, CHECKING],
  ['round 2 checking', D(19), [row(1, 'gaps', { gaps: 4 }), row(2, 'verifying', { fixRuns: 4 })], BOTH, false, 'All 19 runs done · the Verifier is checking'],
  ['passed, then a note fix: the next round pending', D(16), [row(1, 'passed', { gaps: 0 }), pending(AWAITED.round, { fixRuns: AWAITED.fixRuns })], BOTH,
    false, 'All 16 runs done · the Verifier is checking'],
  ['passed, then a note fix, the settle missed: the next round pending, stopped', D(16),
    [row(1, 'passed', { gaps: 0 }), pending(AWAITED.round, { fixRuns: AWAITED.fixRuns, state: 'stopped' })], CARD_ONLY, false, '16 of 16 runs done'],
  ['gaps: the fix runs all done, the next check not stored', D(19), [row(1, 'gaps', { gaps: 4 })], NEITHER, false, '19 of 19 runs done'],
  ['one run checking', D(1), [row(1, 'verifying')], LIST_ONLY, false, 'The run is done · the Verifier is checking'],
  ['fix runs added', [...D(15), 'working', ...Array(3).fill('scheduled')], [row(1, 'gaps', { gaps: 4 })], BOTH, false, '15 of 19 runs done'],
  ['gaps asking', D(15), [row(1, 'asking', { gaps: 2 })], BOTH, false, '15 of 15 runs done'],
  ['gaps', D(15), [row(1, 'gaps', { gaps: 2 })], NEITHER, false, '15 of 15 runs done'],
  ['paused', D(15), [row(1, 'paused')], BOTH, false, '15 of 15 runs done'],
  ['failed', D(15), [row(1, 'failed')], CARD_ONLY, false, '15 of 15 runs done'],
  ['stopped', D(15), [row(1, 'stopped')], CARD_ONLY, false, '15 of 15 runs done'],
  ['passed', D(15), [row(1, 'passed', { gaps: 0 })], NEITHER, true, CHECKED],
  // A feature the Verifier rule does not hold for (no `smallRuns`) has no check: today's numbers.
  ['no Verifier check', D(15), null, NEITHER, true, '15 of 15 runs done', { smallRuns: false }],
];

const groupOf = (names, checks, { smallRuns = true } = {}) => ({ id: 'feat_1', groupKind: 'feature', title: 'Run tags', ...(smallRuns ? { smallRuns: true } : {}),
  members: names.map((n, i) => ({ position: i + 1, title: `Slice ${i + 1}`, pipelineId: `p${i + 1}`, kind: 'hist', href: `#history/k/p${i + 1}`, run: RUN[n] })),
  ...(checks ? { checks } : {}) });

/** Paint one state on both surfaces: the Overview card as the feature page hosts it, and the Runs list's group row. */
function draw(names, checks, opts = {}) {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const group = groupOf(names, checks, opts);
  const page = buildGroupPage(doc);
  doc.body.append(page);
  const groupModelRow = groupRow(group, { now: NOW });
  const deps = { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountOverview: () => {}, mountDecisions: () => {}, logsHref: () => '#' };
  paintGroupPage(page, { row: groupModelRow, project: 'acme', tab: 'runs', overview: true, logs: true, requirements: true,
    feature: featureOf({ runs: names }) }, deps);
  const history = group.members.map((m) => ({ id: m.pipelineId, projectKey: 'k', title: m.pipelineId, status: m.run.status, run: m.run }));
  const list = doc.createElement('div');
  doc.body.append(list);
  list.append(...renderRunsList(doc, buildRunsModel({ history, groups: [group], now: NOW })));
  const link = list.querySelector('.runs-item[data-row-key="chain:feat_1"] > a.runs-row');
  assert.ok(link, 'the feature has a Runs list row');
  const card = page.querySelector('.gpage-card .gpage-runs-bar');
  return { row: groupModelRow, link, overview: card && !card.closest('[hidden]') ? card : null, line: link.querySelector(':scope > .runs-row-prog') };
}
const ARIA = ['role', 'aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext', 'aria-hidden'];
const ariaOf = (el) => ARIA.map((a) => el.getAttribute(a));
const widthOf = (el) => Number.parseFloat(el.style.width);

for (const [name, names, checks, where, mayBeFull, label, opts] of WALK) {
  test(`R-qa-3 guard · ${name}: no bar of the feature reads full early, and both bars say the same`, async () => {
    const d = draw(names, checks, opts);
    // A bar is drawn exactly where the app draws one today (asserted first, so a vanished bar cannot pass the walk).
    assert.deepEqual({ overview: !!d.overview, runsList: !!d.line }, where, 'where a bar is drawn');
    const { featureBarOf } = await load();
    const want = featureBarOf({ ...d.row });
    assert.equal(want.fill === 1, mayBeFull, `fill ${want.fill}`);
    assert.equal(want.valueNow === want.valueMax, mayBeFull, `${want.valueNow} of ${want.valueMax}`);
    if (label) assert.equal(want.label, label);
    const widths = [];
    if (d.overview) widths.push(['Overview', widthOf(d.overview.querySelector('.run-prog-fill')), d.overview]);
    if (d.line) widths.push(['Runs list', widthOf(d.line.querySelector(':scope > i')), d.line]);
    for (const [surface, width, host] of widths) {
      assert.deepEqual(ariaOf(host), ['progressbar', 'Runs', '0', String(want.valueMax), String(want.valueNow), want.label, null], surface);
      assert.ok(Math.abs(width - want.fill * 100) < 0.01, `${surface}: ${width}%, not ${want.fill * 100}%`);
      if (!mayBeFull) {
        assert.ok(width < 100, `${surface}: ${width}% is full while the feature works or waits`);
        assert.ok(Number(host.getAttribute('aria-valuenow')) < Number(host.getAttribute('aria-valuemax')), `${surface}: announced full`);
      }
    }
    if (d.overview) assert.equal(d.overview.querySelector('.run-chain-label').textContent, want.label, 'the Overview card\'s visible label');
    if (widths.length === 2) {
      assert.equal(widths[0][1], widths[1][1], 'equal fill width');
      assert.deepEqual(ariaOf(d.overview), ariaOf(d.line), 'equal ARIA');
    }
  });
}

test('R-qa-3 guard: round 2 checking with every run done draws both bars, neither full', () => {
  const d = draw(D(15), [row(1, 'gaps', { gaps: 1 }), row(2, 'verifying', { fixRuns: 1 })]);
  assert.ok(d.overview && d.line, 'both bars');
  assert.ok(widthOf(d.overview.querySelector('.run-prog-fill')) < 100, 'the Overview card');
  assert.ok(widthOf(d.line.querySelector('i')) < 100, 'the Runs list line');
});

test('R-qa-3 guard: fix runs added through one memo step the fill back, and checking again is still not full', async () => {
  const { featureBarOf } = await load();
  // One memoFor, keyed by the member list as app.js keys it: added runs give a fresh memo.
  const memos = new Map();
  const memoFor = (key) => memos.get(key) || memos.set(key, {}).get(key);
  const at = (names, checks) => featureBarOf(groupRow({ ...groupOf(names, checks), memo: memoFor(names.length) }, { now: NOW }));
  const checking = at(D(15), [row(1, 'verifying')]);
  assert.equal(checking.label, CHECKING);
  const added = at([...D(15), 'working', ...Array(3).fill('scheduled')], [row(1, 'gaps', { gaps: 4 })]);
  assert.ok(added.fill < checking.fill, `${added.fill} steps back from ${checking.fill}`);
  const again = at(D(19), [row(1, 'gaps', { gaps: 4 }), row(2, 'verifying', { fixRuns: 4 })]);
  assert.ok(again.fill < 1 && again.valueNow < again.valueMax, JSON.stringify(again));
});

test('skipped check: a full bar when all runs are done, no "checked" word; short of full otherwise', async () => {
  const { featureBar, featureBarOf } = await import('../src/shared/shape/feature-bar.mjs');
  const done = featureBar({ done: 3, total: 3, fraction: 1, verifier: true, check: { state: 'skipped' } });
  assert.equal(done.full, true);
  assert.equal(done.valueNow, done.valueMax);
  assert.equal(done.label, 'All 3 runs done');
  assert.equal(featureBar({ done: 1, total: 1, fraction: 1, verifier: true, check: { state: 'skipped' } }).label, 'The run is done');
  assert.equal(featureBar({ done: 1, total: 3, fraction: 0.3, verifier: true, check: { state: 'skipped' } }).full, false);
  const row = { smallRuns: true, noCriteria: true, model: { count: { done: 2, total: 2 }, progress: { fraction: 1 } } };
  assert.equal(featureBarOf(row).full, true);
  assert.equal(featureBarOf({ ...row, noCriteria: false }).full, false);
});
