// test/ui-shape-overview-card.test.mjs — the feature page's Overview card (R-po-2, ui/public/shape/overview-card.mjs):
// the pure model (Goal, Effort, role names, the "Where the work is" rows, the current run's bar), the wording switch and
// the painted card as group-page.mjs hosts it. Every value comes from real state; a missing one leaves its row out.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { buildGroupPage, paintGroupPage } from '../ui/public/group-page.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { rowOf, featureOf, prOf, routeRows, routeRow, labelRow, labelValue } from './helpers/shape-overview-card.mjs';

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
function page({ runs = THREE_OF_FIVE, plain, prs, ...over } = {}) {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const deps = { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountOverview: () => {}, mountDecisions: () => {}, logsHref: (mb) => mb.href || '#' };
  const paint = (next = {}) => {
    const o = { runs, plain, prs, ...over, ...next };
    paintGroupPage(root, { row: rowOf(o.runs, { prs: o.prs || {} }), project: 'acme', tab: 'runs', overview: true, logs: true, requirements: true,
      feature: featureOf({ ...o, prs: o.prs || {} }), ...(o.plain === undefined ? {} : { plain: o.plain }) }, deps);
  };
  paint();
  return { doc, root, paint, card: () => root.querySelector('.gpage-card'), bar: () => root.querySelector('.gpage-card .run-status-bar') };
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

// ── the current run's bar ────────────────────────────────────────────────────────────────────────────────────────────
const TWO_DONE = (third) => ['done', 'done', third, 'scheduled', 'scheduled'];

test('run bar: shown and named while going or asking, hidden when paused, between runs or held for a clash', async () => {
  const bar = async (over) => (await modelOf(over)).runBar;
  assert.deepEqual(await bar({ runs: TWO_DONE('working') }), { show: true, name: 'Run 3: Build' });
  assert.deepEqual(await bar({ runs: TWO_DONE('working'), plain: true }), { show: true, name: 'The run going now: Build' });
  assert.deepEqual(await bar({ runs: TWO_DONE('asking') }), { show: true, name: 'Run 3: Plan' });
  assert.equal((await bar({ runs: TWO_DONE('starting') })).show, true, 'starting is going');
  for (const state of ['paused', 'failed', 'stopped', 'scheduled']) assert.equal((await bar({ runs: TWO_DONE(state) })).show, false, state);
  assert.equal((await bar({ runs: ALL_DONE })).show, false, 'nothing goes');
  const clash = (index) => ({ index, ticketId: `t${index}`, reason: 'Runs 1 and 2 change the same lines' });
  assert.equal((await bar({ runs: TWO_DONE('asking'), held: clash(3) })).show, false, 'the current run is held for a clash');
  assert.equal((await bar({ runs: TWO_DONE('working'), held: clash(4) })).show, true, 'another run\'s clash hides nothing');
});

test('run bar: its name is "Run {n}: {Stage}" or "The run going now: {Stage}", and without a stage the run alone', async () => {
  const { runBarName } = await load();
  assert.equal(runBarName(3, 'Build', { plain: false }), 'Run 3: Build');
  assert.equal(runBarName(3, 'Build', { plain: true }), 'The run going now: Build');
  for (const none of ['', null, undefined]) {
    assert.equal(runBarName(3, none, { plain: false }), 'Run 3');
    assert.equal(runBarName(3, none, { plain: true }), 'The run going now');
  }
});

test('run bar: painted as a named group the Tab key reaches', () => {
  const p = page({ runs: TWO_DONE('working') });
  const bar = p.bar();
  assert.equal(bar.hidden, false);
  assert.deepEqual(['role', 'aria-label', 'tabindex'].map((a) => bar.getAttribute(a)), ['group', 'Run 3: Build', '0']);
  bar.focus();
  assert.equal(p.doc.activeElement, bar);
  const plain = page({ runs: TWO_DONE('working'), plain: true });
  assert.equal(plain.bar().getAttribute('aria-label'), 'The run going now: Build');
  assert.equal(page({ runs: TWO_DONE('paused') }).bar().hidden, true, 'paused');
});

test('run bar: between runs it is hidden, though the status block keeps the last bar elsewhere (hold)', () => {
  const p = page({ runs: TWO_DONE('working') });
  assert.equal(p.bar().hidden, false, 'the fixture: run 3 is going');
  p.paint({ runs: ['done', 'done', 'done', 'scheduled', 'scheduled'] });
  assert.equal(p.bar().hidden, true, 'between runs');
  p.paint({ runs: ['done', 'done', 'done', 'working', 'scheduled'] });
  assert.equal(p.bar().hidden, false);
  assert.equal(p.bar().getAttribute('aria-label'), 'Run 4: Build', 'named for the run that goes now');
  p.paint({ runs: ['done', 'done', 'done', 'working', 'scheduled'], held: { index: 4, ticketId: 't4', reason: 'a clash' } });
  assert.equal(p.bar().hidden, true, 'held for a clash');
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
  assert.equal(overviewCardModel(feature, row).runBar.name, 'Run 4: Build');
});

// ── Goal, Effort, Requirements ───────────────────────────────────────────────────────────────────────────────────────
const ROLE_LEDGER = [{ id: 'R-comp-1', role: 'compliance' }, { id: 'R-qa-1' }, { id: 'R-ux-1' }, { id: 'R-po-1' }, { id: 'R-arch-1' }, { id: 'R-po-2' }];

test('model: the Goal, the Effort values and the role names come from the feature', async () => {
  const m = await modelOf({ ledger: ROLE_LEDGER });
  assert.equal(m.goal, 'People tag runs and filter by tag.');
  assert.deepEqual(m.effort, { chosen: 'balanced', pick: 'thorough', reason: 'Worca picks Thorough: it touches payments', runs: 5 });
  assert.deepEqual(m.roles, ['Product', 'Engineering', 'Design', 'Compliance', 'QA'], 'CONFIRM_ROLES order, each once');
  assert.equal((await modelOf({ runs: [] })).effort.runs, null, 'no run: no count');
  assert.deepEqual((await modelOf({ ledger: [] })).roles, []);
  assert.deepEqual((await modelOf({ ledger: [{ id: 'R-po-1' }, { id: 'R-ux-1', shown: false }] })).roles, ['Product'], 'only entries the server gave a status');
});

test('label rows: Goal, Effort and Requirements, in the fact style', () => {
  const p = page({ ledger: ROLE_LEDGER });
  const labels = p.root.querySelector('.gpage-card > .gpage-labels');
  assert.ok(labels.matches('dl.rd-kv.gpage-labels'));
  assert.deepEqual([...labels.querySelectorAll(':scope > .rd-kv-row')].map((r) => [r.dataset.fact, r.querySelector('.rd-kv-k').textContent, r.hidden]),
    [['goal', 'Goal', false], ['effort', 'Effort', false], ['requirements', 'Requirements', false]]);
  assert.equal(labelValue(p.root, 'goal'), 'People tag runs and filter by tag.');
  assert.equal(labelValue(p.root, 'requirements'), 'Product, Engineering, Design, Compliance, QA');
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

test('effort row: an origin run with no stored reason has no reason clause', () => {
  const p = page({ overview: { goal: 'G', branch: 'feat/p3', started: 'dev', reason: '' } });
  const line = labelRow(p.root, 'effort').querySelector('.effort-line');
  assert.ok(line.title.startsWith('Complex task. Worca suggested Thorough.'), line.title);
});

test('missing values: rows left out', () => {
  const noGoal = page({ overview: { goal: '', branch: 'feat/p3', started: 'dev', reason: '' }, ledger: [], base: null });
  assert.equal(labelRow(noGoal.root, 'goal').hidden, true, 'neither a goal nor a request sentence');
  assert.equal(labelRow(noGoal.root, 'requirements').hidden, true, 'an empty ledger');
  assert.equal(labelRow(noGoal.root, 'effort').hidden, false);
  assert.deepEqual(routeRows(noGoal.root).map((r) => r[0]), ['feat/p3', 'Pull request'], 'no base: no base row');
  // A view with no `overview` key (the server's read failed): the rows hide or fall back, nothing is made up.
  const bare = page({ overview: null, runs: NONE_DONE });
  assert.equal(labelRow(bare.root, 'goal').hidden, true);
  assert.deepEqual(routeRows(bare.root)[0], ['The feature\'s branch', 'Nothing is in it yet', 'future']);
  assert.doesNotMatch(bare.root.querySelector('.gpage-card').textContent, /undefined|null|NaN/);
});

// ── the painted card ─────────────────────────────────────────────────────────────────────────────────────────────────
test('card order: status head, label rows, Where the work is, then the Project facts and the question', () => {
  const p = page();
  const kids = [...p.card().children];
  assert.equal(kids.length, 5, kids.map((c) => c.className).join(' | '));
  const is = ['.rd-sheet-head', 'dl.rd-kv.gpage-labels', 'div.gpage-route', 'dl.rd-kv:not(.gpage-labels)', '.gpage-question'];
  is.forEach((sel, i) => assert.ok(kids[i].matches(sel), `child ${i + 1} is ${sel}, not ${kids[i].className}`));
  assert.deepEqual([...kids[3].querySelectorAll(':scope > .rd-kv-row:not([hidden]) .rd-kv-k')].map((x) => x.textContent), ['Project', 'Runs', 'Total cost']);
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
    routeRow(p.root, 'Pull request').querySelector('a'), p.bar()];
  const before = parts();
  assert.ok(before.every(Boolean), 'the fixture: goal, Effort line, PR link and run bar');
  const seen = [];
  const observer = new p.doc.defaultView.MutationObserver((records) => seen.push(...records));
  for (const sel of ['.gpage-labels', '.gpage-route']) observer.observe(p.root.querySelector(`.gpage-card > ${sel}`), { childList: true, subtree: true });
  for (const focus of [before[2], before[3]]) {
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
