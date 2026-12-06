// test/ui-shape-overview-card.test.mjs — the feature page's Overview card (R-po-2, ui/public/shape/overview-card.mjs):
// the pure model (Goal, Effort, role names, the "Where the work is" rows, the one runs-done bar, the four tiles), the
// wording switch and the painted card as group-page.mjs hosts it. Every value comes from real state; a missing one leaves
// its row or tile out.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { buildGroupPage, paintGroupPage } from '../ui/public/group-page.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { rowOf, featureOf, prOf, routeRows, routeRow, labelRow, labelValue, tilesOf, NINE_FOUR_BUILT } from './helpers/shape-overview-card.mjs';
import { featureCostModel } from '../ui/public/shape/feature-cost.mjs';
import { featureStateLine } from '../ui/public/shape/feature-card.mjs';
import { snapshotFromState } from '../ui/public/ask-run-card.mjs';
import { REPLAY_FRAMES } from './helpers/run-states.mjs';

// Loaded per test, so a missing module fails each test by name instead of the whole file at once.
const load = () => import('../ui/public/shape/overview-card.mjs');

const trackDom = useDomRelease(afterEach);
const THREE_OF_FIVE = ['done', 'done', 'done', 'working', 'scheduled'];
const ALL_DONE = ['done', 'done', 'done', 'done', 'done'];
const NONE_DONE = ['working', 'scheduled', 'scheduled', 'scheduled', 'scheduled'];
const doneOf = (names) => names.filter((n) => n === 'done').length;

/** The model of the feature and its row built from the same run names. */
async function modelOf({ runs = THREE_OF_FIVE, plain, ...over } = {}) {
  const { overviewCardModel } = await load();
  return overviewCardModel(featureOf({ runs, ...over }), rowOf(runs), plain === undefined ? undefined : { plain });
}
const textOf = (parts, joint = '') => parts.map((p) => p.text).join(joint);
/** [kind, place, second, state] of the model's route rows. */
const rowsOf = (m) => m.route.rows.map((r) => [r.kind, textOf(r.place, ' '), textOf(r.second), r.state]);
const branchRow = (m) => rowsOf(m).find((r) => r[0] === 'branch');
const prRow = (m) => rowsOf(m).find((r) => r[0] === 'pr');

/** The page as app.js paints it in the feature layout, in a document, with a repaint. */
function page({ runs = THREE_OF_FIVE, plain, prs, costUsd, ...over } = {}) {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const deps = { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountOverview: () => {}, mountDecisions: () => {}, logsHref: (mb) => mb.href || '#' };
  const paint = (next = {}) => {
    const o = { runs, plain, prs, costUsd, ...over, ...next };
    const row = rowOf(o.runs, { prs: o.prs || {}, checks: o.checks });
    if (o.costUsd !== undefined) row.costUsd = o.costUsd;
    // Slice 9: a flag-started feature's row, as groupRow gives it, carries `smallRuns` and its Verifier rounds.
    if (o.smallRuns) Object.assign(row, { smallRuns: true, checks: o.checks || null });
    paintGroupPage(root, { row, project: 'acme', tab: 'runs', overview: true, logs: true, requirements: o.layout !== false,
      feature: featureOf({ ...o, prs: o.prs || {} }), ...(o.plain === undefined ? {} : { plain: o.plain }),
      ...(o.view || {}) }, deps);
  };
  paint();
  return { doc, root, paint, card: () => root.querySelector('.gpage-card'), bar: () => root.querySelector('.gpage-card .run-status-bar'),
    runsBar: () => root.querySelector('.gpage-card .gpage-runs-bar') };
}

// ── the model ────────────────────────────────────────────────────────────────────────────────────────────────────────
test('model: no feature or no row gives null', async () => {
  const { overviewCardModel } = await load();
  assert.equal(overviewCardModel(null, rowOf(THREE_OF_FIVE)), null);
  assert.equal(overviewCardModel(featureOf(), null), null);
  assert.equal(overviewCardModel(undefined, undefined), null);
});

test('model: it is pure: the same input gives the same output and the input is left as it was', async () => {
  const { overviewCardModel } = await load();
  const feature = featureOf({ prs: { 1: prOf(12) } });
  const row = rowOf(THREE_OF_FIVE);
  const before = JSON.stringify([feature, row]);
  assert.deepEqual(overviewCardModel(feature, row), overviewCardModel(feature, row));
  assert.equal(JSON.stringify([feature, row]), before);
  assert.equal(overviewCardModel(feature, row).runsBar?.text, '3 of 5 runs done', 'the purity covers the runs bar');
});

test('branch row: 0, 3 and 5 of 5 done', async () => {
  const none = await modelOf({ runs: NONE_DONE, overview: { goal: 'G', branch: null, started: 'dev', reason: '' } });
  assert.deepEqual(branchRow(none), ['branch', 'dev', 'Nothing is in it yet', 'future']);
  assert.deepEqual(none.route.rows[0].place.map((p) => p.kind), ['mono'], 'at 0 done the technical place is the start branch');
  const three = await modelOf();
  assert.deepEqual(branchRow(three), ['branch', 'feat/p3', '3 of 5 runs are in it', 'working']);
  assert.deepEqual(three.route.rows[0].place.map((p) => p.kind), ['mono']);
  const five = await modelOf({ runs: ALL_DONE, overview: { goal: 'G', branch: 'feat/p5', started: 'dev', reason: '' } });
  assert.deepEqual(branchRow(five), ['branch', 'feat/p5', 'All 5 runs are in it', 'done']);
});

test('branch row: plain wording never names a branch; at 0 done with no start branch both wordings read "The feature\'s branch"', async () => {
  for (const runs of [NONE_DONE, THREE_OF_FIVE, ALL_DONE]) {
    const m = await modelOf({ runs, plain: true });
    assert.equal(branchRow(m)[1], 'The feature\'s branch', `${doneOf(runs)} done`);
    assert.ok(!m.route.rows[0].place.some((p) => p.kind === 'mono'), `${doneOf(runs)} done: no mono branch`);
  }
  for (const plain of [false, true]) {
    const m = await modelOf({ runs: NONE_DONE, plain, overview: { goal: 'G', branch: null, started: null, reason: '' } });
    assert.deepEqual(branchRow(m).slice(1, 3), ['The feature\'s branch', 'Nothing is in it yet'], `plain ${plain}`);
  }
});

test('base row: the base branch (technical) or "The base branch" (plain), "When the feature ships"; no base, no row', async () => {
  const technical = await modelOf();
  assert.deepEqual(rowsOf(technical).at(-1), ['target', 'main', 'When the feature ships', 'future']);
  assert.deepEqual(technical.route.rows.at(-1).place.map((p) => p.kind), ['mono']);
  const plain = await modelOf({ plain: true });
  assert.deepEqual(rowsOf(plain).at(-1), ['target', 'The base branch', 'When the feature ships', 'future']);
  for (const base of [null, '']) assert.deepEqual(rowsOf(await modelOf({ base })).map((r) => r[0]), ['branch', 'pr'], `base ${JSON.stringify(base)}`);
});

test('route: three rows in order, no fold, and the current row is the first one working or in review, else the last not ahead', async () => {
  const m = await modelOf();
  assert.deepEqual(rowsOf(m).map((r) => r[0]), ['branch', 'pr', 'target']);
  assert.equal(m.route.fold, null);
  assert.ok(m.route.rows.every((r) => Array.isArray(r.place) && Array.isArray(r.second)), 'renderRoute iterates both');
  assert.equal(m.route.current, 0, 'the branch row is working');
  assert.equal((await modelOf({ runs: NONE_DONE })).route.current, 0, 'all ahead');
  assert.equal((await modelOf({ runs: ALL_DONE, mode: 'stacked', prs: { 1: prOf(12) } })).route.current, 1, 'the PR row is in review');
  assert.equal((await modelOf({ runs: ALL_DONE })).route.current, 0, 'the done branch row is the last one not ahead');
});

test('pull request row: every reading, numbers linked', async () => {
  const marks = (...states) => states.map((state, i) => ({ id: `R-comp-${i + 1}`, role: 'compliance', state }));
  const cases = [
    ['runs go on', {}, 'Opens at Ship', 'future'],
    ['runs go on, a confirmation waits (no mark open yet)', { ledger: marks('waiting') }, 'Opens at Ship', 'future'],
    ['ready, nothing to mark', { runs: ALL_DONE, ledger: marks('confirmed') }, 'Opens at Ship', 'future'],
    ['ready, 2 marks', { runs: ALL_DONE, ledger: marks('waiting', 'needs-reason', 'confirmed') }, 'Opens after your 2 marks', 'future'],
    ['ready, 1 mark', { runs: ALL_DONE, ledger: marks('waiting', 'confirmed') }, 'Opens after your 1 mark', 'future'],
    ['one open PR', { prs: { 1: prOf(12) } }, '#12 is open', 'review'],
    ['three open PRs, out of order', { prs: { 1: prOf(14), 2: prOf(12), 3: prOf(13) } }, '#12 to #14 are open', 'review'],
    ['two open PRs', { prs: { 1: prOf(12), 2: prOf(14) } }, '#12 to #14 are open', 'review'],
    ['one PR shared by every run (shipped as one)', { runs: ALL_DONE, mode: 'one', prs: { 1: prOf(12), 2: prOf(12), 3: prOf(12) } }, '#12 is open', 'review'],
    ['an open PR wins over an open mark', { runs: ALL_DONE, ledger: marks('waiting'), prs: { 1: prOf(12) } }, '#12 is open', 'review'],
    ['a merged PR is not open', { runs: ALL_DONE, mode: 'stacked', prs: { 1: prOf(12, { state: 'MERGED' }), 2: prOf(13) } }, '#13 is open', 'review'],
  ];
  for (const [name, over, text, state] of cases) {
    const m = await modelOf(over);
    assert.deepEqual(prRow(m), ['pr', 'Pull request', text, state], name);
    const plain = await modelOf({ ...over, plain: true });
    assert.deepEqual(prRow(plain), ['pr', 'Pull request', text, state], `${name} (plain)`);
  }
  // Painted: each number is a link to its PR, opened in a new tab with rel=noopener.
  const p = page({ prs: { 1: prOf(14), 2: prOf(12), 3: prOf(13) } });
  const links = [...routeRow(p.root, 'Pull request').querySelectorAll('.rd-route-second a')];
  assert.deepEqual(links.map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel'), a.className]),
    [12, 14].map((n) => [`#${n}`, `https://github.com/me/repo/pull/${n}`, '_blank', 'noopener', 'rd-fact-link']));
  const one = page({ prs: { 2: prOf(12) } });
  assert.deepEqual([...routeRow(one.root, 'Pull request').querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]),
    [['#12', 'https://github.com/me/repo/pull/12']]);
  assert.equal(routeRow(page().root, 'Pull request').querySelector('a'), null, 'no PR: no link');
});

test('pull request row: draft not counted', async () => {
  assert.equal(prRow(await modelOf({ prs: { 1: prOf(11, { draft: true }) } }))[2], 'Opens at Ship');
  assert.equal(prRow(await modelOf({ prs: { 1: prOf(11, { draft: true }), 2: prOf(12) } }))[2], '#12 is open');
});

test('pull request row: shipped with no open PR keeps the row, with no state words', async () => {
  for (const state of ['MERGED', 'CLOSED']) {
    const over = { runs: ALL_DONE, mode: 'stacked', prs: { 1: prOf(12, { state }), 2: prOf(13, { state: 'MERGED' }) } };
    const row = (await modelOf(over)).route.rows.find((r) => r.kind === 'pr');
    assert.equal(textOf(row.place), 'Pull request');
    assert.deepEqual(row.second, [], state);
    assert.equal(row.state, 'done');
    assert.equal(routeRow(page(over).root, 'Pull request').querySelector('.rd-route-second').textContent, '');
  }
});

// ── the one bar: the runs done (slice 10, R-ux-6, R-qa-1) ────────────────────────────────────────────────────────────
const TWO_DONE = (third) => ['done', 'done', third, 'scheduled', 'scheduled'];
/** 9 runs: `done` finished, the next one `going`, the rest not started. */
const OF_NINE = (done = 5, going = 'working') => [...Array(done).fill('done'), going, ...Array(8 - done).fill('scheduled')];
const SIX = OF_NINE();
const NINE_DONE = Array(9).fill('done');
const everyPr = (state) => Object.fromEntries(NINE_DONE.map((_, i) => [i + 1, prOf(20 + i, { state })]));
const shown = (el) => !el.closest('[hidden]');
/** Every progress bar a reader can see on the card, of any kind. */
const visibleBars = (p) => [...p.card().querySelectorAll('.run-prog, .run-prog-chain, [role="progressbar"]')].filter(shown);
const widthOf = (bar) => Number.parseFloat(bar.querySelector('.run-chain-track > .run-prog-fill').style.width);
/** The runs bar, shown, as [visible label, valuenow, valuemax, valuetext]. */
const saidBy = (p) => {
  const bar = p.runsBar();
  assert.ok(bar, 'the card has the runs bar (.gpage-runs-bar)');
  assert.equal(shown(bar), true, 'the runs bar is shown');
  return [bar.querySelector('.run-chain-label')?.textContent, ...['aria-valuenow', 'aria-valuemax', 'aria-valuetext'].map((a) => bar.getAttribute(a))];
};
const SAID = (d, n) => [`${d} of ${n} runs done`, String(d), String(n), `${d} of ${n} runs done`];
/** A Verifier round's check item as app.js builds it. */
const CHECK = (round, state, over = {}) => ({ kind: 'check', key: `check:feat_1/v${round}`, round, state, gaps: null, pipelineId: `v${round}`, runId: '',
  href: '#history/k/v1', cost: 1, ...over });

test('one bar: the model\'s runsBar holds the runs done of the runs, the group\'s fill and the words, in both wordings; runBar is gone', async () => {
  const fraction = rowOf(SIX).model.progress.fraction;
  for (const plain of [false, true]) {
    const m = await modelOf({ runs: SIX, plain });
    assert.deepEqual(m.runsBar, { show: true, done: 5, total: 9, fraction, text: '5 of 9 runs done' }, `plain ${plain}`);
    assert.equal('runBar' in m, false, 'the current run\'s bar left the model');
  }
  assert.equal((await modelOf({ runs: NINE_DONE })).runsBar?.show, false, 'a ready group');
});

test('one bar: during run 6\'s build the card has one bar "5 of 9 runs done" and the detail "Run 6 of 9 · Build"', () => {
  // The state line as app.js featureLineOf computes it: the feature view and the live run's store snapshot.
  const six = { ...snapshotFromState({ id: 'p6', ...REPLAY_FRAMES[15] }), source: 'live', runId: 'r6' };
  for (const [name, over] of [['no run has the next turn', {}], ['run 7 has the next turn', { nextTurn: true }]]) {
    const slices = [...Array(6).fill({}), over];
    const view = { ...featureOf({ runs: SIX, slices }), asks: [] };
    const stateLine = featureStateLine(view, { snapOf: (pid) => (pid === 'p6' ? six : null) });
    const p = page({ runs: SIX, slices, view: { stateLine } });
    assert.equal(p.card().querySelector('.run-status-detail').textContent, 'Run 6 of 9 · Build', name);
    assert.deepEqual(saidBy(p), SAID(5, 9), name);
    assert.deepEqual(visibleBars(p), [p.runsBar()], `${name}: exactly one bar`);
    assert.equal(p.runsBar().querySelectorAll('.run-prog-fill').length, 1, `${name}: one solid fill`);
    assert.ok(Math.abs(widthOf(p.runsBar()) - rowOf(SIX).model.progress.fraction * 100) < 0.01, `${name}: the group's fill (${widthOf(p.runsBar())}%)`);
    assert.deepEqual(tilesOf(p.root)[0], ['5 of 9', 'runs done'], `${name}: the runs-done tile stays`);
  }
});

test('one bar: a progressbar, valuenow 5, valuemax 9, valuetext "5 of 9 runs done", named "Runs", not in the Tab order', () => {
  const p = page({ runs: SIX });
  saidBy(p);
  const bar = p.runsBar();
  assert.deepEqual(['role', 'aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext', 'tabindex'].map((a) => bar.getAttribute(a)),
    ['progressbar', 'Runs', '0', '9', '5', '5 of 9 runs done', null]);
  assert.equal(bar.matches('a, button, input, select, textarea'), false, 'not a control');
  assert.equal(bar.querySelector('a, button, input, [tabindex]'), null);
  assert.equal(p.card().querySelectorAll('[role="progressbar"]').length, 1);
  assert.deepEqual(['role', 'aria-label', 'tabindex'].map((a) => p.bar().getAttribute(a)), [null, null, null], 'the old run bar is no named group any more');
});

test('one bar: no Plan / Build / Review / Ready bar and no chain bar in the status head while going, asking, paused and between runs', () => {
  const cases = [
    ['going', { runs: SIX }],
    ['asking', { runs: OF_NINE(5, 'asking') }],
    ['paused', { runs: OF_NINE(5, 'paused') }],
    ['between runs', { runs: OF_NINE(5, 'scheduled') }],
    // The next step repaints the status head a second time (group-page.mjs paintNextHead).
    ['a paused next step', { runs: OF_NINE(5, 'paused'), view: { next: { kind: 'paused', word: 'Paused', detail: 'Run 6 is paused' } } }],
    ['a stop as the next step', { runs: OF_NINE(5, 'asking'), view: { next: { kind: 'stop', state: 'needs-you', word: 'Needs you', detail: 'Your turn: run 6' } } }],
  ];
  for (const [name, over] of cases) {
    const p = page(over);
    p.paint();                                                   // a second frame draws no bar back
    assert.equal(p.card().querySelector('.run-status-group').hidden, true, `${name}: no chain bar in the status head`);
    assert.equal(p.bar().hidden, true, `${name}: no stage bar`);
    assert.deepEqual([...p.card().querySelectorAll('.run-prog-mark')].filter(shown).map((n) => n.textContent), [], `${name}: no stage names`);
    assert.deepEqual(visibleBars(p), [p.runsBar()], `${name}: only the runs bar`);
    assert.deepEqual(saidBy(p), SAID(5, 9), name);
  }
});

test('one bar: a page root reused from outside the layout keeps no old stage bar between runs', () => {
  const p = page({ runs: TWO_DONE('working'), layout: false });
  assert.equal(p.bar().hidden, false, 'the fixture: outside the layout the stage bar shows');
  // Between two runs the status block would hold the last stage bar (slice 3's hold).
  p.paint({ layout: true, runs: TWO_DONE('scheduled') });
  assert.equal(p.bar().hidden, true);
  assert.deepEqual(saidBy(p), SAID(2, 5));
});

test('one bar: "0 of 9 runs done" before a run is done, and with no flag-started row "9 of 9 runs done" while a check row holds', () => {
  assert.deepEqual(saidBy(page({ runs: OF_NINE(0) })), SAID(0, 9));
  const checks = [CHECK(1, 'verifying')];
  assert.notEqual(rowOf(NINE_DONE, { checks }).model.state, 'ready', 'the fixture: the Verifier holds the group');
  assert.deepEqual(saidBy(page({ runs: NINE_DONE, checks })), SAID(9, 9));
});

// ── slice 9 (R-po-6, R-arch-2): the bar of a flag-started feature counts the Verifier's check ───────────────────────
test('s9: a flag-started feature with 9 runs done and the Verifier checking is one stretch short and says so', () => {
  const p = page({ smallRuns: true, runs: NINE_DONE, checks: [CHECK(1, 'verifying')] });
  const label = 'All 9 runs done · the Verifier is checking';
  assert.deepEqual(saidBy(p), [label, '9', '10', label]);
  assert.ok(Math.abs(widthOf(p.runsBar()) - 90) < 0.01, `${widthOf(p.runsBar())}%`);
  assert.equal(p.runsBar().getAttribute('role'), 'progressbar');
});

test('s9 R-po-6: 15 runs done and round 1 checking, then "15 of 19 runs done" after 4 fix runs, then "checked" once passed', async () => {
  const fifteen = Array(15).fill('done');
  const p = page({ smallRuns: true, runs: fifteen, checks: [CHECK(1, 'verifying')] });
  const checking = 'All 15 runs done · the Verifier is checking';
  assert.deepEqual(saidBy(p), [checking, '15', '16', checking]);
  assert.ok(Math.abs(widthOf(p.runsBar()) - (15 / 16) * 100) < 0.01, `${widthOf(p.runsBar())}%`);
  const added = [...fifteen, 'scheduled', 'scheduled', 'scheduled', 'scheduled'];   // added, none started: exactly 15 of 19
  p.paint({ runs: added, checks: [CHECK(1, 'gaps', { gaps: 4 })] });
  assert.deepEqual(saidBy(p), ['15 of 19 runs done', '15', '20', '15 of 19 runs done']);
  assert.ok(widthOf(p.runsBar()) < (15 / 19) * 100, `${widthOf(p.runsBar())}% is below 15 of 19`);
  // Passed: the group is ready, so the bar is hidden; its model still says checked, full.
  const passed = [CHECK(1, 'passed', { gaps: 0 })];
  const row = { ...rowOf(fifteen, { checks: passed }), smallRuns: true, checks: passed };
  assert.equal(row.model.state, 'ready', 'the fixture');
  const { overviewCardModel } = await load();
  const m = overviewCardModel(featureOf({ runs: fifteen }), row);
  assert.deepEqual([m.runsBar.show, m.runsBar.label ?? m.runsBar.text], [false, 'All 15 runs done · checked']);
  assert.equal(m.runsBar.fill ?? m.runsBar.fraction, 1, 'full');
  assert.deepEqual([m.runsBar.valueNow ?? m.runsBar.done, m.runsBar.valueMax ?? m.runsBar.total], [16, 16], 'announced full only now');
  p.paint({ runs: fifteen, checks: passed });
  assert.equal(p.runsBar().hidden, true, 'no bar where none is drawn today');
});

test('s9: the bar of a checking feature repaints its values only when they change', () => {
  const p = page({ smallRuns: true, runs: NINE_DONE, checks: [CHECK(1, 'verifying')] });
  saidBy(p);
  const bar = p.runsBar();
  const observer = new p.doc.defaultView.MutationObserver(() => {});
  observer.observe(bar, { childList: true, subtree: true, attributes: true, characterData: true });
  p.paint();
  assert.deepEqual(observer.takeRecords().map((r) => `${r.type} ${r.attributeName || ''}`), []);
  observer.disconnect();
  assert.equal(bar.getAttribute('aria-valuemax'), '10');
});

test('one bar: hidden with 1 run and when ready, in review or merged, and shown again when a run goes again', () => {
  const one = page({ runs: ['working'] });
  assert.ok(one.runsBar(), 'the layout has the bar\'s element');
  assert.deepEqual(visibleBars(one), [], '1 run: no bar');
  const ended = [['ready', { runs: NINE_DONE }], ['in-review', { runs: NINE_DONE, mode: 'stacked', prs: everyPr('OPEN') }],
    ['merged', { runs: NINE_DONE, mode: 'stacked', prs: everyPr('MERGED') }]];
  for (const [state, over] of ended) {
    assert.equal(rowOf(over.runs, { prs: over.prs }).model.state, state, 'the fixture');
    const p = page({ runs: SIX });
    assert.deepEqual(saidBy(p), SAID(5, 9), state);
    p.paint(over);
    assert.equal(p.runsBar().hidden, true, state);
    assert.deepEqual(visibleBars(p), [], state);
    p.paint({ runs: SIX, mode: null, prs: {} });               // the same counts as before it was hidden
    assert.deepEqual(saidBy(p), SAID(5, 9), `${state}, then going again`);
  }
});

test('one bar: a changed count repaints the label and the values, and a changed fill alone repaints the fill', () => {
  const p = page({ runs: SIX });
  assert.deepEqual(saidBy(p), SAID(5, 9));
  const fraction = (runs) => rowOf(runs).model.progress.fraction * 100;
  const asking = OF_NINE(5, 'asking');
  assert.ok(Math.abs(fraction(SIX) - fraction(asking)) > 0.5, 'the fixture: the same counts, another fill');
  p.paint({ runs: asking });
  assert.ok(Math.abs(widthOf(p.runsBar()) - fraction(asking)) < 0.01, `the fill follows run 6 (${widthOf(p.runsBar())}%)`);
  p.paint({ runs: OF_NINE(6) });
  assert.deepEqual(saidBy(p), SAID(6, 9));
  assert.ok(Math.abs(widthOf(p.runsBar()) - fraction(OF_NINE(6))) < 0.01);
});

test('one bar: an unchanged repaint records no mutation', async () => {
  const { overviewCardModel, paintOverviewCard } = await load();
  const p = page({ runs: SIX });
  const bar = p.runsBar();
  assert.ok(bar, 'the runs bar');
  const nodes = [...bar.children];
  const observer = new p.doc.defaultView.MutationObserver(() => {});
  observer.observe(bar, { childList: true, subtree: true, attributes: true, characterData: true });
  p.paint();
  p.paint();
  paintOverviewCard(p.card(), overviewCardModel(featureOf({ runs: SIX }), rowOf(SIX)));
  assert.deepEqual(observer.takeRecords().map((r) => `${r.type} ${r.target.className} ${r.attributeName || ''}`), []);
  observer.disconnect();
  assert.equal(p.runsBar(), bar, 'the same node');
  nodes.forEach((n, i) => assert.equal(bar.children[i], n, `child ${i}`));
});

test('one bar: on, off, on again, it exists only with the layout', () => {
  const p = page({ runs: SIX, layout: false });
  const count = () => p.root.querySelectorAll('.gpage-runs-bar').length;
  assert.equal(count(), 0, 'never in the flag-off DOM');
  for (const [layout, want] of [[true, 1], [true, 1], [false, 0], [false, 0], [true, 1]]) {
    p.paint({ layout });
    assert.equal(count(), want, `layout ${layout}`);
  }
  assert.deepEqual(saidBy(p), SAID(5, 9), 'painted again');
});

test('one bar: it is the last child of .run-status, after the status head, and the Goal row follows the sheet head', () => {
  const p = page({ runs: SIX });
  const bar = p.runsBar();
  assert.ok(bar, 'the runs bar');
  assert.ok(bar.matches('div.run-prog-chain.gpage-runs-bar'), bar.className);
  const status = p.card().querySelector(':scope > .rd-sheet-head > .run-status');
  assert.equal(bar.parentElement, status, 'inside the status block, so the head\'s buttons column is untouched');
  assert.equal(status.lastElementChild, bar);
  assert.ok(status.querySelector(':scope > .run-status-head').compareDocumentPosition(bar) & p.doc.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);
  const [head, labels] = p.card().children;
  assert.ok(head.matches('.rd-sheet-head') && labels.matches('.gpage-labels'), `${head.className} | ${labels.className}`);
  assert.equal(labels.querySelector('.rd-kv-row:not([hidden])').dataset.fact, 'goal');
});

// ── wording ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test('wording: plain only for a plain lead', async () => {
  const { overviewPlainOf, overviewCardModel } = await load();
  const asked = [];
  const answers = (lead) => async (url) => { asked.push(url); return { ok: true, json: async () => ({ lead }) }; };
  try {
    for (const [lead, plain] of [['product', true], ['ux', true], ['compliance', true], ['qa', false], ['architect', false],
      ['security', false], ['devops', false], [null, false], ['nobody', false]]) {
      _resetAnswerer();
      assert.equal(await overviewPlainOf(answers(lead)), plain, `lead ${lead}`);
    }
    assert.deepEqual([...new Set(asked)], ['/api/answerer']);
    _resetAnswerer();
    assert.equal(await overviewPlainOf(async () => { throw new Error('the server is down'); }), false, 'a failed read');
    _resetAnswerer();
    assert.equal(await overviewPlainOf(async () => ({ ok: false, status: 500, json: async () => ({ lead: 'product' }) })), false, 'a refused read');
  } finally { _resetAnswerer(); }
  // The model's default is the technical form.
  const feature = featureOf();
  const row = rowOf(THREE_OF_FIVE);
  assert.deepEqual(overviewCardModel(feature, row), overviewCardModel(feature, row, { plain: false }));
});

// ── Goal, Effort, Requirements ───────────────────────────────────────────────────────────────────────────────────────
const ROLE_LEDGER = [{ id: 'R-comp-1', role: 'compliance' }, { id: 'R-qa-1' }, { id: 'R-ux-1' }, { id: 'R-po-1' }, { id: 'R-arch-1' }, { id: 'R-po-2' }];

test('model: the Goal, the Effort values and the role names come from the feature', async () => {
  const m = await modelOf({ ledger: ROLE_LEDGER });
  assert.equal(m.goal, 'People tag runs and filter by tag.');
  assert.deepEqual(m.effort, { chosen: 'balanced', pick: 'thorough', reason: 'Worca picks Thorough: it touches payments', runs: 5 });
  const labels = (model) => model.roles.map((r) => r.label);
  assert.deepEqual(labels(m), ['Product', 'Engineering', 'Design', 'Compliance', 'QA'], 'CONFIRM_ROLES order, each once');
  assert.equal((await modelOf({ runs: [] })).effort.runs, null, 'no run: no count');
  assert.deepEqual((await modelOf({ ledger: [] })).roles, []);
  assert.deepEqual(labels(await modelOf({ ledger: [{ id: 'R-po-1' }, { id: 'R-ux-1', shown: false }] })), ['Product'], 'only entries the server gave a status');
});

test('model: the lead\'s role comes first and asks; no lead, or a lead with no role, asks nothing', async () => {
  const { overviewCardModel } = await load();
  const roles = (lead) => overviewCardModel(featureOf({ ledger: ROLE_LEDGER }), rowOf(THREE_OF_FIVE), lead === undefined ? undefined : { lead }).roles;
  for (const [lead, first] of [['architect', 'Engineering'], ['ux', 'Design'], ['compliance', 'Compliance']]) {
    const got = roles(lead);
    assert.deepEqual([got[0]?.label, got[0]?.badge], [first, 'asks'], `lead ${lead}`);
    assert.equal(got.filter((r) => r.badge === 'asks').length, 1, `lead ${lead}: one asking role`);
  }
  for (const lead of [undefined, null, 'nobody', 'release']) {
    const got = roles(lead);
    assert.equal(got[0]?.label, 'Product', `lead ${lead}`);
    assert.equal(got.some((r) => r.badge === 'asks'), false, `lead ${lead}`);
  }
});

test('label rows: Goal, Effort and Requirements, in the fact style', () => {
  const p = page({ ledger: ROLE_LEDGER });
  const labels = p.root.querySelector('.gpage-card > .gpage-labels');
  assert.ok(labels.matches('dl.rd-kv.gpage-labels'));
  assert.deepEqual([...labels.querySelectorAll(':scope > .rd-kv-row')].map((r) => [r.dataset.fact, r.querySelector('.rd-kv-k').textContent, r.hidden]),
    [['goal', 'Goal', false], ['effort', 'Effort', false], ['requirements', 'Requirements', false]]);
  assert.equal(labelValue(p.root, 'goal'), 'People tag runs and filter by tag.');
  assert.deepEqual([...labelRow(p.root, 'requirements').querySelectorAll('.rd-kv-v .ov-role-name')].map((n) => n.textContent),
    ['Product', 'Engineering', 'Design', 'Compliance', 'QA']);
});

const roleButtons = (root) => [...labelRow(root, 'requirements').querySelectorAll('.rd-kv-v > .ov-roles > button.ov-role')];

test('Requirements row: one button per role, with its icon and its full name, the lead\'s role first', () => {
  // Run 4, the one going, builds a Product requirement.
  const p = page({ ledger: ROLE_LEDGER, slices: [{}, {}, {}, { requirements: { ids: ['R-po-1'] } }], view: { lead: 'ux' } });
  const buttons = roleButtons(p.root);
  assert.deepEqual(buttons.map((b) => [b.dataset.role, b.getAttribute('aria-pressed'), b.getAttribute('aria-label')]), [
    ['design', 'false', 'Design, asks, 0 of 1 requirements built'],
    ['product', 'false', 'Product, building, 0 of 2 requirements built'],
    ['engineering', 'false', 'Engineering, supports, 0 of 1 requirements built'],
    ['compliance', 'false', 'Compliance, supports, 0 of 1 requirements built'],
    ['qa', 'false', 'QA, supports, 0 of 1 requirements built'],
  ]);
  for (const b of buttons) {
    assert.equal(b.querySelectorAll(':scope > .status-dot[aria-hidden="true"]').length, 1, `${b.dataset.role}: one dot`);
    assert.equal(b.querySelectorAll(':scope > .ic[aria-hidden="true"] svg').length, 1, `${b.dataset.role}: its icon`);
    assert.equal(b.querySelectorAll(':scope > .badge').length, 1, `${b.dataset.role}: one badge`);
  }
});

test('Requirements row: an unchanged repaint keeps the button nodes and the focus, and records nothing', () => {
  const p = page({ ledger: ROLE_LEDGER });
  const before = roleButtons(p.root);
  assert.equal(before.length, 5, 'the fixture: five roles');
  before[2].focus();
  const observer = new p.doc.defaultView.MutationObserver(() => {});
  observer.observe(labelRow(p.root, 'requirements'), { childList: true, subtree: true, attributes: true, characterData: true });
  p.paint();
  p.paint();
  assert.deepEqual(observer.takeRecords().map((r) => `${r.type} ${r.target.className} ${r.attributeName || ''}`), []);
  observer.disconnect();
  roleButtons(p.root).forEach((b, i) => assert.equal(b, before[i], `button ${i}`));
  assert.equal(p.doc.activeElement, before[2]);
});

test('Requirements row: no role, no button, and the row reads No criteria to verify', () => {
  const p = page({ ledger: ROLE_LEDGER });
  assert.equal(roleButtons(p.root).length, 5, 'the fixture: five roles');
  p.paint({ ledger: [] });
  assert.equal(p.root.querySelector('.ov-role'), null);
  assert.equal(labelRow(p.root, 'requirements').hidden, false);
  assert.match(labelRow(p.root, 'requirements').textContent, /No (criteria|requirements) to verify/);
  p.paint({ ledger: ROLE_LEDGER });
  assert.equal(labelRow(p.root, 'requirements').hidden, false);
  assert.equal(roleButtons(p.root).length, 5);
});

test('lead read: the plain wording and the lead together; a failed or refused read is technical with no lead', async () => {
  const { overviewLeadOf } = await load();
  assert.equal(typeof overviewLeadOf, 'function', 'overview-card.mjs exports overviewLeadOf');
  const asked = [];
  const answers = (lead) => async (url) => { asked.push(url); return { ok: true, json: async () => ({ lead }) }; };
  try {
    for (const [lead, plain] of [['product', true], ['ux', true], ['architect', false], ['qa', false], [null, false]]) {
      _resetAnswerer();
      assert.deepEqual(await overviewLeadOf(answers(lead)), { plain, lead }, `lead ${lead}`);
    }
    assert.deepEqual([...new Set(asked)], ['/api/answerer']);
    _resetAnswerer();
    assert.deepEqual(await overviewLeadOf(async () => { throw new Error('the server is down'); }), { plain: false, lead: null });
    _resetAnswerer();
    assert.deepEqual(await overviewLeadOf(async () => ({ ok: false, status: 500, json: async () => ({ lead: 'product' }) })), { plain: false, lead: null });
  } finally { _resetAnswerer(); }
});

test('label rows: a goal is text, never HTML', () => {
  const p = page({ overview: { goal: '<img src=x onerror=alert(1)>', branch: 'feat/p3', started: 'dev', reason: '' } });
  assert.equal(labelValue(p.root, 'goal'), '<img src=x onerror=alert(1)>');
  assert.equal(p.root.querySelector('.gpage-card img'), null);
});

test('effort row: run count and Worca\'s reason', () => {
  const p = page();
  const line = labelRow(p.root, 'effort').querySelector('.rd-kv-v .effort-line');
  assert.equal(line.getAttribute('role'), 'img', 'read-only');
  assert.equal(line.querySelector('[role="radio"], button'), null);
  assert.equal(line.querySelector('.effort-label').textContent, 'Balanced · 5 runs');
  assert.ok(!line.querySelector('.effort-label').textContent.includes('$'), 'no estimate: no cost');
  assert.equal(line.querySelector('.effort-word').textContent, 'Complex task');
  assert.equal(line.title, 'Complex task: it touches payments. Worca suggested Thorough. You chose Balanced. No estimate: not enough history yet.');
  assert.equal(line.getAttribute('aria-label'), line.title, 'its name is its tooltip');
});

test('R-qa-9 effort: a marked feature shows a stored old security reason as "security or compliance rules" and keeps the stored text; unmarked, as stored', async () => {
  const { overviewCardModel } = await load();
  const stored = 'Worca picks Thorough: it touches security or compliance requirements';
  const shown = 'Worca picks Thorough: it touches security or compliance rules';
  const feature = featureOf({ runs: THREE_OF_FIVE, overview: { goal: 'G', branch: 'feat/p3', started: 'dev', reason: stored } });
  assert.equal(overviewCardModel(feature, rowOf(THREE_OF_FIVE), { criteria: false }).effort.reason, stored, 'unmarked: byte-identical');
  assert.equal(overviewCardModel(feature, rowOf(THREE_OF_FIVE), { criteria: true }).effort.reason, shown);
  assert.equal(feature.overview.reason, stored, 'the view keeps the stored words');
  // On the painted card: the live flag AND the mark.
  const tipOf = (flags, f = feature) => labelRow(criteriaPage(flags, f), 'effort').querySelector('.effort-line').title;
  const tip = (reason) => `Complex task: ${reason.replace('Worca picks Thorough: ', '')}. Worca suggested Thorough. You chose Balanced. No estimate: not enough history yet.`;
  assert.equal(tipOf('shaperSmallRuns'), tip(shown), 'flag on, marked');
  assert.equal(tipOf(''), tip(stored), 'flag off, marked');
  assert.equal(tipOf('shaperSmallRuns', { ...feature, ship: { ready: false, mode: null } }), tip(stored), 'flag on, unmarked');
});

test('effort row: an origin run with no stored reason has no reason clause', () => {
  const p = page({ overview: { goal: 'G', branch: 'feat/p3', started: 'dev', reason: '' } });
  const line = labelRow(p.root, 'effort').querySelector('.effort-line');
  assert.ok(line.title.startsWith('Complex task. Worca suggested Thorough.'), line.title);
});

test('missing values: rows left out', () => {
  const noGoal = page({ overview: { goal: '', branch: 'feat/p3', started: 'dev', reason: '' }, ledger: [], base: null });
  assert.equal(labelRow(noGoal.root, 'goal').hidden, true, 'neither a goal nor a request sentence');
  assert.equal(labelRow(noGoal.root, 'requirements').hidden, false, 'an empty ledger: the row says there is nothing to verify');
  assert.match(labelRow(noGoal.root, 'requirements').textContent, /No (criteria|requirements) to verify/);
  assert.equal(labelRow(noGoal.root, 'effort').hidden, false);
  assert.deepEqual(routeRows(noGoal.root).map((r) => r[0]), ['feat/p3', 'Pull request'], 'no base: no base row');
  // A view with no `overview` key (the server's read failed): the rows hide or fall back, nothing is made up.
  const bare = page({ overview: null, runs: NONE_DONE });
  assert.equal(labelRow(bare.root, 'goal').hidden, true);
  assert.deepEqual(routeRows(bare.root)[0], ['The feature\'s branch', 'Nothing is in it yet', 'future']);
  assert.doesNotMatch(bare.root.querySelector('.gpage-card').textContent, /undefined|null|NaN/);
});

// ── the painted card ─────────────────────────────────────────────────────────────────────────────────────────────────
test('card order: status head, label rows, Where the work is, the Project row, the tiles and the question', () => {
  const p = page();
  const kids = [...p.card().children];
  assert.equal(kids.length, 6, kids.map((c) => c.className).join(' | '));
  const is = ['.rd-sheet-head', 'dl.rd-kv.gpage-labels', 'div.gpage-route', 'dl.rd-kv:not(.gpage-labels)', 'div.gpage-tiles', '.gpage-question'];
  is.forEach((sel, i) => assert.ok(kids[i].matches(sel), `child ${i + 1} is ${sel}, not ${kids[i].className}`));
  assert.deepEqual([...kids[3].querySelectorAll(':scope > .rd-kv-row:not([hidden]) .rd-kv-k')].map((x) => x.textContent), ['Project']);
  assert.equal(kids[3].querySelector('[data-fact="project"] .rd-kv-v').textContent, 'acme');
});

test('Where the work is: the Route with its label, three rows, each dot named by its state', () => {
  const p = page();
  const route = p.root.querySelector('.gpage-card > .gpage-route');
  const label = route.querySelector('.rd-route-label');
  assert.equal(label.textContent, 'Where the work is');
  assert.equal(route.querySelector('ol.rd-route-list').getAttribute('aria-labelledby'), label.id);
  assert.deepEqual(routeRows(p.root), [['feat/p3', '3 of 5 runs are in it', 'working'], ['Pull request', 'Opens at Ship', 'future'],
    ['main', 'When the feature ships', 'future']]);
  assert.deepEqual([...route.querySelectorAll('.rd-route-dot')].map((d) => d.getAttribute('aria-label')), ['In progress', 'Not yet', 'Not yet']);
  assert.equal(route.querySelector('.rd-route-toggle'), null, 'never folded');
  assert.equal(route.querySelector('.rd-route-row[aria-current="step"] .rd-route-place').textContent, 'feat/p3');
});

/** The declaration that decides an element's top border, over the sheets in load order (parts.json: shape-it.css, then
 *  group-page.css): the highest specificity wins, then the later rule. '' when no rule sets one. */
function topBorder(el) {
  const specificity = (sel) => {
    let s = sel; let extra = 0;
    s = s.replace(/:(?:not|is|has)\(([^()]*)\)/g, (_, inner) => { extra += Math.max(...inner.split(',').map((x) => specificity(x.trim()))); return ''; })
      .replace(/:where\([^()]*\)/g, '');
    const ids = (s.match(/#[\w-]+/g) || []).length;
    const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/g) || []).length;
    const types = (s.replace(/\[[^\]]*\]/g, '').match(/(?:^|[\s>+~(])[a-z][\w-]*/gi) || []).length;
    return ids * 10000 + classes * 100 + types + extra;
  };
  let best = { weight: -1, value: '' };
  for (const file of ['shape/shape-it.css', 'runs/group-page.css']) {
    for (const rule of cssRules(readFileSync(new URL(`../ui/public/${file}`, import.meta.url), 'utf8'))) {
      if (rule.media) continue;
      const decls = [...rule.body.matchAll(/(?:^|;)\s*(border(?:-top)?(?:-style|-width)?)\s*:\s*([^;]+)/g)];
      if (!decls.length) continue;
      for (const sel of rule.sel.split(/,(?![^()]*\))/)) {
        let hit = false;
        try { hit = el.matches(sel.trim()); } catch { hit = false; }
        if (hit && specificity(sel.trim()) >= best.weight) best = { weight: specificity(sel.trim()), value: decls.at(-1)[2].trim() };
      }
    }
  }
  return best.value;
}
const bordered = (value) => value !== '' && !/^(0|0px|none)\b/.test(value);

test('label rows: dividers and the missing goal', () => {
  const p = page();
  assert.equal(bordered(topBorder(labelRow(p.root, 'goal'))), false, 'nothing above Goal');
  assert.equal(bordered(topBorder(labelRow(p.root, 'effort'))), false, 'no divider between Goal and Effort');
  assert.equal(topBorder(labelRow(p.root, 'requirements')), '1px solid var(--line)', 'a divider before Requirements');
  const noGoal = page({ overview: { goal: '', branch: 'feat/p3', started: 'dev', reason: '' } });
  assert.equal(labelRow(noGoal.root, 'goal').hidden, true);
  assert.equal(bordered(topBorder(labelRow(noGoal.root, 'effort'))), false);
  assert.equal(topBorder(labelRow(noGoal.root, 'requirements')), '1px solid var(--line)');
  // The facts block under the route keeps its dividers.
  const facts = p.root.querySelector('.gpage-card > .rd-kv:not(.gpage-labels) > [data-fact="runs"]');
  assert.equal(topBorder(facts), '1px solid var(--line)');
});

test('paint is idempotent: a repaint with the same data keeps every node and the focus', async () => {
  const { overviewCardModel, paintOverviewCard } = await load();
  const p = page({ prs: { 1: prOf(12) } });
  const parts = () => [labelRow(p.root, 'goal').querySelector('.rd-kv-v'), p.root.querySelector('.gpage-card .effort-line'),
    routeRow(p.root, 'Pull request').querySelector('a')];
  const before = parts();
  assert.ok(before.every(Boolean), 'the fixture: goal, Effort line and PR link');
  const seen = [];
  const observer = new p.doc.defaultView.MutationObserver((records) => seen.push(...records));
  for (const sel of ['.gpage-labels', '.gpage-route']) observer.observe(p.root.querySelector(`.gpage-card > ${sel}`), { childList: true, subtree: true });
  for (const focus of [before[2]]) {
    focus.focus();
    p.paint();
    assert.equal(p.doc.activeElement, focus);
  }
  paintOverviewCard(p.card(), overviewCardModel(featureOf({ prs: { 1: prOf(12) } }), rowOf(THREE_OF_FIVE)));
  seen.push(...observer.takeRecords());
  observer.disconnect();
  assert.deepEqual(seen.map((r) => r.target.className), []);
  parts().forEach((n, i) => assert.equal(n, before[i], `part ${i}`));
});

test('paint: a changed feature repaints the Goal, the Effort line and the route', () => {
  const p = page();
  const effort = () => p.root.querySelector('.gpage-card .effort-line');
  p.paint({ care: { position: 'lean', chosenBy: 'person', worcaPick: 'thorough' },
    overview: { goal: 'Another goal.', branch: 'feat/p4', started: 'dev', reason: 'Worca picks Thorough: it moves money' },
    runs: ['done', 'done', 'done', 'done', 'working'] });
  assert.equal(labelValue(p.root, 'goal'), 'Another goal.');
  assert.equal(p.root.querySelectorAll('.gpage-card .effort-line').length, 1);
  assert.equal(effort().querySelector('.effort-label').textContent, 'Lean · 5 runs');
  assert.ok(effort().title.startsWith('Complex task: it moves money.'), effort().title);
  assert.deepEqual(routeRows(p.root)[0], ['feat/p4', '4 of 5 runs are in it', 'working']);
});

// ── the four tiles (slice 5): runs done, requirements built, cost, time ──────────────────────────────────────────────
const SINCE = '2026-11-28T10:00:00.000Z';
const MINUTES = (n) => n * 60_000;
const NOW_MS = Date.parse(SINCE) + MINUTES(58);
const spanned = (more = {}) => ({ goal: 'G', branch: 'feat/p3', started: 'dev', reason: '', since: SINCE, until: null, ...more });
const FOUR = [['3 of 5', 'runs done'], ['4 of 9', 'requirements built'], ['$11.50', 'cost'], ['58m 0s', 'time']];

/** [value, label] of the model's tiles, painted at `now` with a feature cost of `costUsd`. */
async function modelTiles(opts = {}) {
  // Spread, not parameter defaults: a case that passes `costUsd: undefined` must reach the model as undefined.
  const { runs, ledger, overview, costUsd, now, plain, feature } = { runs: THREE_OF_FIVE, ledger: NINE_FOUR_BUILT, overview: spanned(),
    costUsd: 11.5, now: NOW_MS, plain: false, feature: null, ...opts };
  const { overviewCardModel } = await load();
  const m = overviewCardModel(feature || featureOf({ runs, ledger, overview }), rowOf(runs), { plain, costUsd, now });
  assert.ok(Array.isArray(m.tiles), 'the model lists the tiles');
  const keys = m.tiles.map((t) => t.key);
  assert.ok(keys.every((k) => typeof k === 'string' && k) && new Set(keys).size === keys.length, `a key per tile: ${keys}`);
  return m.tiles.map((t) => [t.value, t.label]);
}
const labelsOfTiles = (tiles) => tiles.map((t) => t[1]);

test('tiles: 3 of 5 runs done, 4 of 9 requirements built, $11.50 and a 58 minute span, in both wordings', async () => {
  const ledger = NINE_FOUR_BUILT;
  const f = featureOf({ ledger });
  const all = [...f.ship.smallRuns.owned, ...f.ship.smallRuns.confirmed];
  assert.deepEqual([all.filter((e) => e.shown.mark === 'check').length, all.length], [4, 9], 'the fixture: 4 of 9 built');
  assert.equal(f.ship.smallRuns.met.met, 0, 'the fixture: ship.smallRuns.met is not the count the tile shows');
  assert.deepEqual(await modelTiles(), FOUR);
  assert.deepEqual(await modelTiles({ plain: true }), FOUR, 'no tile holds an id, so plain wording changes nothing');
});

test('tiles: runs done counts finished runs only', async () => {
  assert.deepEqual((await modelTiles({ runs: NONE_DONE }))[0], ['0 of 5', 'runs done']);
  assert.deepEqual((await modelTiles({ runs: ALL_DONE }))[0], ['5 of 5', 'runs done']);
});

test('tiles: requirements built counts the checked entries of the shown ledger, a person\'s confirmation included', async () => {
  const ledger = [{ id: 'R-po-1', built: true }, { id: 'R-ux-1' }, { id: 'R-comp-1', role: 'compliance', state: 'confirmed' },
    { id: 'R-comp-2', role: 'compliance' }, { id: 'R-po-2', built: true, shown: false }];
  assert.deepEqual((await modelTiles({ ledger }))[1], ['2 of 4', 'requirements built']);
  assert.deepEqual((await modelTiles({ ledger: [{ id: 'R-po-1' }] }))[1], ['0 of 1', 'requirements built'], 'none built is still said');
});

test('tiles: no requirement in the ledger, or no ledger at all, leaves the requirements tile out', async () => {
  const without = ['runs done', 'cost', 'time'];
  assert.deepEqual(labelsOfTiles(await modelTiles({ ledger: [] })), without);
  const feature = { ...featureOf({ overview: spanned() }), ship: { ready: false, mode: null } };
  assert.deepEqual(labelsOfTiles(await modelTiles({ feature })), without);
});

test('tiles: cost is the feature\'s cost as the Cost tab spells it, and there is none before there is a cost', async () => {
  for (const costUsd of [11.5, 1234.56, 0.004]) {
    const total = featureCostModel({ members: [] }, costUsd);
    const tile = (await modelTiles({ costUsd })).find((t) => t[1] === 'cost');
    const spelled = { 11.5: '$11.50', 1234.56: '$1234.56', 0.004: '<$0.01' }[costUsd];
    assert.equal(total.totalUsd, costUsd, 'the fixture: the Cost tab\'s Total');
    assert.deepEqual(tile, [spelled, 'cost'], `cost ${costUsd}`);
  }
  for (const costUsd of [0, undefined, null]) {
    assert.deepEqual(labelsOfTiles(await modelTiles({ costUsd })), ['runs done', 'requirements built', 'time'], `cost ${costUsd}`);
  }
  assert.deepEqual(labelsOfTiles(await modelTiles({ costUsd: 0, ledger: [] })), ['runs done', 'time'], 'both left out: two tiles');
});

test('tiles: time runs from the feature\'s start to now', async () => {
  const at = async (now, overview = spanned()) => (await modelTiles({ overview, now })).find((t) => t[1] === 'time');
  assert.deepEqual(await at(Date.parse(SINCE) + 45_000), ['45s', 'time']);
  assert.deepEqual(await at(Date.parse(SINCE) + MINUTES(125)), ['2h 5m', 'time']);
  assert.deepEqual(await at(Date.parse(SINCE) - MINUTES(1)), ['0s', 'time'], 'never negative');
  assert.deepEqual(await at(NOW_MS, spanned({ until: 'not a date' })), ['58m 0s', 'time'], 'an unreadable end: still running');
});

test('tiles: a shipped feature\'s time ends at its ship time, whatever the clock says', async () => {
  const overview = spanned({ until: new Date(Date.parse(SINCE) + MINUTES(90)).toISOString() });
  for (const now of [NOW_MS, NOW_MS + MINUTES(10_000)]) {
    assert.deepEqual((await modelTiles({ runs: ALL_DONE, overview, now })).find((t) => t[1] === 'time'), ['1h 30m', 'time'], `now ${now}`);
  }
});

test('tiles: no readable start, no time tile', async () => {
  const cases = { 'no overview': null, 'no since': spanned({ since: null }), 'an unreadable since': spanned({ since: 'not a date' }),
    'a view without the key': { goal: 'G', branch: 'feat/p3', started: 'dev', reason: '' } };
  for (const [name, overview] of Object.entries(cases)) {
    assert.deepEqual(labelsOfTiles(await modelTiles({ overview })), ['runs done', 'requirements built', 'cost'], name);
  }
});

test('tiles: without a clock given, the time runs to the current time', async (t) => {
  const { overviewCardModel } = await load();
  t.mock.method(Date, 'now', () => NOW_MS);
  const m = overviewCardModel(featureOf({ overview: spanned() }), rowOf(THREE_OF_FIVE), { costUsd: 1 });
  assert.equal((m.tiles || []).find((x) => x.label === 'time')?.value, '58m 0s');
});

test('painted tiles: the shared tile row at the foot of the card, from the Cost tab\'s Total', (t) => {
  t.mock.method(Date, 'now', () => NOW_MS);
  const cost = { rows: [{ key: 'p1', num: 1, label: 'Slice 1', usd: 11.5 }], totalLabel: 'Total', totalUsd: 11.5 };
  // The group row's cost differs, so the tile can only have read the Cost tab's model.
  const p = page({ ledger: NINE_FOUR_BUILT, overview: spanned(), view: { cost } });
  const host = p.root.querySelector('.gpage-card > .gpage-tiles');
  assert.ok(host, 'the tile host');
  assert.equal(host.classList.contains('rd-facts'), false, 'never the run page\'s facts host');
  assert.equal(p.root.querySelector('.gpage-card .rd-facts'), null);
  assert.equal(host.previousElementSibling, p.card().querySelector(':scope > .rd-kv:not(.gpage-labels)'));
  assert.deepEqual([...host.children].map((c) => `${c.className} ${c.dataset.n}`), ['rd-stats 4']);
  assert.deepEqual(tilesOf(p.root), FOUR);
});

test('painted tiles: without a cost model the row\'s cost is shown; at 0 there is no cost tile', () => {
  const p = page({ overview: spanned({ until: new Date(NOW_MS).toISOString() }), ledger: NINE_FOUR_BUILT });
  assert.deepEqual(tilesOf(p.root).find((x) => x[1] === 'cost'), ['$4.20', 'cost']);
  p.paint({ costUsd: 0 });
  assert.deepEqual(tilesOf(p.root).map((x) => x[1]), ['runs done', 'requirements built', 'time']);
  assert.equal(p.root.querySelector('.gpage-tiles > .rd-stats').dataset.n, '3');
  assert.doesNotMatch(p.root.querySelector('.gpage-tiles').textContent, /\$/, 'no cost is stated before there is one');
  p.paint({ costUsd: 0, ledger: [] });
  assert.deepEqual(tilesOf(p.root).map((x) => x[1]), ['runs done', 'time']);
  assert.equal(p.root.querySelector('.gpage-tiles > .rd-stats').dataset.n, '2');
});

test('the Runs and Total cost rows are hidden in the layout and painted as today outside it', () => {
  const p = page();
  const facts = () => p.card().querySelector(':scope > .rd-kv:not(.gpage-labels)');
  const row = (key) => facts().querySelector(`:scope > [data-fact="${key}"]`);
  for (const key of ['runs', 'cost']) assert.equal(row(key).hidden, true, `${key} in the layout`);
  assert.equal(row('project').hidden, false);
  p.paint({ layout: false });
  assert.deepEqual(['project', 'runs', 'cost'].map((key) => [row(key).hidden, row(key).querySelector('.rd-kv-v').textContent]),
    [[false, 'acme'], [false, '5 runs'], [false, '$4.20']]);
  p.paint({ layout: true });
  for (const key of ['runs', 'cost']) assert.equal(row(key).hidden, true, `${key} back in the layout`);
});

test('R-arch-9 the tile host exists only while the layout is on: on, off, on again', () => {
  const p = page({ layout: false });
  const hosts = () => p.root.querySelectorAll('.gpage-tiles').length;
  assert.equal(hosts(), 0, 'never in the flag-off DOM');
  for (const [layout, count] of [[true, 1], [true, 1], [false, 0], [true, 1]]) {
    p.paint({ layout });
    assert.equal(hosts(), count, `layout ${layout}`);
  }
  assert.equal(p.root.querySelectorAll('.gpage-tiles > .rd-stats').length, 1, 'painted again');
});

test('painted tiles: a card with no progress bar still gets its tiles', async () => {
  const { overviewCardModel, paintOverviewCard } = await load();
  const doc = trackDom(new JSDOM('<!doctype html><body><div class="gpage-card"><div class="gpage-tiles"></div></div></body>')).window.document;
  const card = doc.querySelector('.gpage-card');
  paintOverviewCard(card, overviewCardModel(featureOf({ runs: THREE_OF_FIVE, ledger: NINE_FOUR_BUILT, overview: spanned() }), rowOf(THREE_OF_FIVE),
    { costUsd: 11.5, now: NOW_MS }));
  assert.deepEqual(tilesOf(doc), FOUR);
});

test('painted tiles: an unchanged repaint keeps the nodes and records nothing; a changed one repaints them', async () => {
  const { overviewCardModel, paintOverviewCard } = await load();
  const p = page({ ledger: NINE_FOUR_BUILT });
  const host = p.root.querySelector('.gpage-card > .gpage-tiles');
  assert.ok(host, 'the tile host');
  const first = host.firstElementChild;
  const observer = new p.doc.defaultView.MutationObserver(() => {});
  observer.observe(host, { childList: true, characterData: true, subtree: true });
  const paint = (costUsd) => paintOverviewCard(p.card(), overviewCardModel(featureOf({ ledger: NINE_FOUR_BUILT }), rowOf(THREE_OF_FIVE), { costUsd }));
  p.paint();
  paint(4.2);
  assert.deepEqual(observer.takeRecords().map((r) => r.target.className), []);
  assert.equal(host.firstElementChild, first);
  paint(9);
  observer.disconnect();
  assert.deepEqual(tilesOf(p.root).find((x) => x[1] === 'cost'), ['$9.00', 'cost']);
  assert.equal(host.children.length, 1, 'one row, replaced');
});

test('painted tiles: no ticking class or anchor, and nothing the Tab key reaches', () => {
  const p = page({ ledger: NINE_FOUR_BUILT, overview: spanned() });
  const host = p.root.querySelector('.gpage-card > .gpage-tiles');
  assert.equal(tilesOf(p.root).length, 4, 'the fixture: four tiles');
  assert.equal(host.querySelector('.run-time, .run-agent-time, [data-since]'), null, 'the run page\'s ticker never writes here');
  assert.equal(host.querySelector('a, button, input, select, textarea, [tabindex], [role="button"]'), null);
  assert.equal(host.querySelector('[aria-hidden="true"]'), null, 'a screen reader reads every value and label');
});


// ── Slice 12 (H2, H6, D2, D4): with the flag on, a marked feature's label row and tile say "Story criteria" ──────────────
const STORY_CRITERIA_TIP = 'Story criteria: what must be true for this story to be done.';
/** The feature layout's page painted in a document whose <html> carries `flags` (the global document while it paints). */
function criteriaPage(flags, feature = featureOf({ runs: THREE_OF_FIVE, ledger: NINE_FOUR_BUILT })) {
  const had = Object.hasOwn(globalThis, 'document');
  const prev = globalThis.document;
  const doc = trackDom(new JSDOM(`<!doctype html><html data-flags="${flags}"><body></body></html>`)).window.document;
  globalThis.document = doc;
  try {
    const root = buildGroupPage(doc);
    doc.body.append(root);
    paintGroupPage(root, { row: rowOf(THREE_OF_FIVE), project: 'acme', tab: 'runs', overview: true, logs: true, requirements: true, feature },
      { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountOverview: () => {}, mountDecisions: () => {}, logsHref: (mb) => mb.href || '#' });
    return root;
  } finally { if (had) globalThis.document = prev; else delete globalThis.document; }
}
const criteriaLabel = (root) => labelRow(root, 'requirements').querySelector('.rd-kv-k');

test('H2, H6: flag on and marked, the label reads "Story criteria" with the tip as title and aria-description and no tab stop; the tile reads "story criteria built"', () => {
  const root = criteriaPage('shaperSmallRuns');
  const label = criteriaLabel(root);
  assert.equal(label.textContent, 'Story criteria');
  assert.equal(label.getAttribute('title'), STORY_CRITERIA_TIP);
  assert.equal(label.getAttribute('aria-description'), STORY_CRITERIA_TIP);
  assert.equal(label.hasAttribute('tabindex'), false, 'no tab stop');
  assert.equal(root.querySelectorAll(`[title="${STORY_CRITERIA_TIP}"]`).length, 1, 'no other element has the tip');
  assert.equal(root.querySelectorAll(`[aria-description="${STORY_CRITERIA_TIP}"]`).length, 1);
  assert.deepEqual(tilesOf(root), [['3 of 5', 'runs done'], ['4 of 9', 'story criteria built'], ['$4.20', 'cost']]);
  // H1: a marked feature with the flag off, and an unmarked one with the flag on, read as today.
  const off = criteriaPage('');
  assert.equal(criteriaLabel(off).textContent, 'Requirements');
  assert.deepEqual([criteriaLabel(off).hasAttribute('title'), criteriaLabel(off).hasAttribute('aria-description')], [false, false]);
  assert.deepEqual(tilesOf(off)[1], ['4 of 9', 'requirements built']);
  const unmarked = criteriaPage('shaperSmallRuns', { ...featureOf({ runs: THREE_OF_FIVE }), ship: { ready: false, mode: null } });
  assert.equal(criteriaLabel(unmarked).textContent, 'Requirements');
  assert.equal(criteriaLabel(unmarked).hasAttribute('aria-description'), false);
  assert.equal(tilesOf(unmarked).some(([, l]) => /criteri/.test(l)), false);
});
