// test/run-side-panel-flag-off-golden.test.mjs — slice 10 of the small runs (I), written before any source change: the
// run side panel (#chat/<thread>/run/<id>) of a run that is not flag-started renders byte-identical to the checkpoint,
// for a live run and for a saved one, at Simple and at Expert. Two kinds of "not flag-started": a marked Care run with
// the flag `shaperSmallRuns` off, and its unmarked twin (no `careRun`, a `/slice` answer without `owns`) with the flag
// on. The two may draw different panels by design (a live Care run keeps its Care rows with the flag off), so each has
// its own entry. A case records the panel's tab bar, its Overview section and, where the level shows the Agents tab,
// its Agents section after a click.
//
// The fixture was captured ONCE, on the checkpoint, never from a changed tree:
//   D=$(mktemp -d "$TMPDIR/golden.XXXXXX"); git archive <checkpoint> | tar -x -C "$D"
//   ln -s "$PWD/node_modules" "$D/node_modules"; mkdir -p "$D/test/fixtures/shaper"
//   cp test/run-side-panel-flag-off-golden.test.mjs "$D/test/"
//   (cd "$D" && UPDATE_SHAPER_SIDE_PANEL_GOLDEN=1 node --test test/run-side-panel-flag-off-golden.test.mjs)
//   cp "$D/test/fixtures/shaper/run-side-panel-flag-off-golden.json" test/fixtures/shaper/
// (the sensitivity test fails on the checkpoint, by construction; the fixture is written all the same).
// Do NOT regenerate it on a later tree: it is the proof that this output never moved.
//
// Captured again once, by the same steps, when the run page restyle (#1787) met slice 10 in a merge: the restyle redraws
// the panel's Overview and tab bar on purpose, so the first fixture (a7ca6adc0) could not hold. The checkpoint is now
// the restyle branch's tip before that merge (80e2b0361), a tree with the restyled panel and none of slice 10's source,
// and the merged tree renders the eight cases byte-identical to it.
//
// And once more when that branch met #1805 in a merge (no "Not sandboxed" on a started Local run): the restyle had
// moved those words into the Details strip's Sandbox cell, which a Local run no longer shows, so neither side's
// fixture could hold. The checkpoint is that merge (97a9f6e59). The only change in the cases is the Local run's
// Sandbox cell, now empty and hidden (node positions are written in the normalised form).
//
// And once more (2026-12-05) when the run page's tags became one tag line under the state line: the Details strip lost
// its Labels and Cost tags rows, which the Overview section records (8 cases, two hidden rows each, nothing else). The
// tag line is in the header, which this golden does not record. Recaptured with UPDATE_SHAPER_SIDE_PANEL_GOLDEN=1 on
// the changed tree, and the fixture's diff read: only those two rows left each case's overview.
//
// Re-taken once more for the agent icon picker: an icon-less agent's tile now draws the placeholder icon; nothing else
// in the cases changed.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { KEY, ROW, DETAIL, ok, fail } from './helpers/history-detail-boot.mjs';
import { careRunPlan } from '../src/shared/shape/feature-record.mjs';
import { applyFlags } from '../ui/public/flags.mjs';
import { levelAtLeast } from '../ui/public/ui-level.mjs';

const FIXTURE = new URL('./fixtures/shaper/run-side-panel-flag-off-golden.json', import.meta.url);
const CAPTURED_AT = '97a9f6e59';
const UPDATE = process.env.UPDATE_SHAPER_SIDE_PANEL_GOLDEN === '1';
if (UPDATE && process.env.CI) throw new Error('the flag-off run side panel golden is never regenerated on CI');
const golden = UPDATE ? { capturedAt: CAPTURED_AT, cases: {} } : JSON.parse(readFileSync(FIXTURE, 'utf8'));
after(() => { if (UPDATE) writeFileSync(FIXTURE, `${JSON.stringify(golden, null, 2)}\n`); });

// ── canon: the only text normaliser, applied to both sides of every comparison ─────────────────────────────────────
// Each rule is named, copied from test/run-page-flag-off-golden.test.mjs. No other text is rewritten.
const CANON_RULES = {
  // `data-sig` values are paint signatures, not DOM shape.
  sig: [/ data-sig="[^"]*"/g, ' data-sig=""'],
  // The Progress card's numerals (run page restyle run 06) split a value into number and unit spans, which the
  // duration rule cannot see: a live run's Time differs when a minute turns between boots. Their data-text stays.
  numeral: [/(<dd class="rov-num-v[^"]*"[^>]*>)[\s\S]*?<\/dd>/g, '$1</dd>'],
  // Durations and clocks are wall-clock (an elapsed live run).
  duration: [/\d+(\.\d+)?\s?(ms|s|m|h|d)\b/g, 'T'],
  clock: [/\d{1,2}:\d{2}(:\d{2})?/g, 'T'],
  // A graph card's elapsed time is painted by the app's 1 s tick: empty before the first tick, a time after it.
  graphTick: [/<span class="dur">[^<]*<\/span>/g, '<span class="dur"></span>'],
  // The fixture's agents all sit at x 0, y 0; a run view lays such a stacked template out (view.mjs `untangled`), so a
  // card's place on the canvas is not what this golden pins. Its markup, labels and states are.
  cardPlace: [/(class="node [^"]*" [^>]*style="[^"]*?)transform: translate\([^)]*\);/g, '$1transform: translate(Xpx, Ypx);'],
  // `gv-moving` is a transient animation class the graph drops on a timer.
  moving: [/ gv-moving(?=[" ])/g, ''],
  // `is-still` is the run status line's first-paint class (ui/public/run-line.mjs), dropped two 16 ms timers later,
  // while settle() waits zero-delay ticks: whether it is still there depends on load.
  still: [/ is-still(?=[" ])/g, ''],
  // The route label counter is module-level in ui/public/run-head.mjs: it counts every route the page has drawn.
  routeLabel: [/rd-route-label-\d+/g, 'rd-route-label-N'],
  // Each case has its own pipeline id (app.js caches a pipeline's /slice answer for the life of the shared app).
  pipelineId: [/\bp-g\d+\b/g, 'p-g'],
};
const canon = (html) => (html == null ? html : Object.values(CANON_RULES).reduce((s, [re, to]) => s.replace(re, to), html));

// ── The run and its /slice answers (the shapes of the D2 case in test/ui-chat-panel.test.mjs) ──────────────────────
const agent = (id, key) => ({ id, kind: 'agent', key, x: 0, y: 0, label: key, ports: { inputs: [], outputs: [] } });
const manifest = (marked) => ({ version: 2, template: { id: 'wf_shape_slice_req' },
  ...(marked ? { careRun: careRunPlan('balanced', { runRoles: ['product'] }) } : {}),
  graph: { nodes: [['n_clarify', 'clarify'], ['n_plan', 'planner'], ['n_refine', 'refiner'], ['n_impl', 'implementer'], ['n_review', 'reviewer'],
    ['n_roles', 'planReviewer'], ['n_tests', 'testWriter']].map(([id, key]) => agent(id, key)), wires: [] } });
const sliceOf = (marked) => ({ featureId: 'feat_d2', title: 'Charts', index: 2, total: 3, sliceTitle: 'Export', state: 'running', next: null, threadId: null,
  ...(marked ? { owns: [{ id: 'R-po-1', text: 'Export the report', pass: null }],
    startsFrom: { kind: 'run', run: 1, branch: 'f/1', text: 'the latest finished run (run 1)' }, stored: { planVersion: 1, planReviewed: false, tests: null } } : {}) });
// A past year at midday UTC: the page's date label reads "Jun 15, 2025" in every later year and in any time zone.
const STARTED = '2025-06-15T12:00:00Z';
const row = (nodeId, status = 'done') => ({ key: `x:${nodeId}:1`, executionId: `x:${nodeId}:1`, nodeId, ordinal: 1, cycle: 1, status, startedAt: STARTED });
const SUBS = [{ id: 'a1', label: 'Explore repo', nodeId: 'n_plan', cycle: 1, status: 'finished', durationMs: 124000, costUsd: 0.04 }];

const TWINS = [['flag-off marked', { marked: true, flag: false }], ['unmarked, flag on', { marked: false, flag: true }]];
const LEVELS = ['simple', 'expert'];
const CASES = ['live', 'saved'].flatMap((kind) => TWINS.flatMap(([twin, opts]) => LEVELS.map((level) => ({ name: `${kind} · ${twin} · ${level}`, kind, level, ...opts }))));
// One run per case, and two more for the sensitivity test: History reads its rows once, so every saved row is listed
// from the start.
const RUNS = [...CASES, { name: 'sensitivity · twin', kind: 'live', level: 'expert', marked: false, flag: true },
  { name: 'sensitivity · marked, flag on', kind: 'live', level: 'expert', marked: true, flag: true }]
  .map((c, i) => ({ ...c, pid: `p-g${i + 1}`, runId: `r-side-${i + 1}` }));
const byPid = new Map(RUNS.map((r) => [r.pid, r]));
const detailOf = (r) => ({ ...DETAIL, state: { ...DETAIL.state, id: r.pid, startedAt: STARTED, stepper: manifest(r.marked),
  steps: ['n_clarify', 'n_plan', 'n_roles', 'n_refine', 'n_tests', 'n_impl', 'n_review'].map((id) => row(id)), subAgents: SUBS } });

const app = useSharedApp({ before, beforeEach, after }, {
  flags: { toolPanel: true },
  fetchHandler: (url) => {
    const path = url.split('?')[0];
    const slice = path.match(/\/api\/shape\/pipelines\/([^/]+)\/slice$/);
    if (slice) return byPid.has(slice[1]) ? ok(sliceOf(byPid.get(slice[1]).marked)) : fail(404, { error: 'not a slice' });
    if (path.endsWith('/api/history/pr')) return ok({ ok: true });
    if (path.endsWith('/diff') || path.endsWith('/log') || path.endsWith('/live-diff')) return fail(404, { error: 'none' });
    if (path.endsWith('/api/history')) return ok({ pipelines: RUNS.filter((r) => r.kind === 'saved').map((r) => ({ ...ROW, id: r.pid, startedAt: STARTED })), ghAvailable: false });
    const detail = path.startsWith(`/api/history/${KEY}/`) ? byPid.get(path.slice(`/api/history/${KEY}/`.length)) : null;
    if (detail) return ok(detailOf(detail));
    if (path.includes('/api/ask/')) return ok({ threads: [] });
    return ok({ projects: [], config: { steps: {}, customModels: [] }, models: [], efforts: [] });
  },
});

/** Open one run in the side panel at its level and flag state; returns the panel's screen and what the case records. */
async function openPanel(r) {
  await app.fresh({ level: r.level });
  applyFlags({ shaperSmallRuns: r.flag }, app.document);
  const live = r.kind === 'live';
  if (live) {
    app.dispatch({ type: 'hello', runs: [{ runId: r.runId, pipelineId: r.pid, title: 'Export', projectDir: '/tmp/p', status: 'running', kind: 'run',
      startedAt: STARTED }] });
    app.dispatch({ type: 'state', runId: r.runId, id: r.pid, status: 'running', stepper: manifest(r.marked), startedAt: STARTED,
      steps: [row('n_clarify'), row('n_plan', 'start')], active: [{ nodeId: 'n_plan', executionId: 'x:n_plan:1' }], subAgents: SUBS });
    await app.settle(4);
  }
  app.go(`chat/new/run/${live ? r.runId : r.pid}/overview`);
  await app.settle(12);
  const pre = live ? 'rd' : 'hd';
  const screen = app.document.querySelector(`[data-chat-panel] .crp-host > .${pre}`);
  assert.ok(screen, `${r.name}: the panel's run screen`);
  const need = (sel) => {
    const e = screen.querySelector(sel);
    assert.ok(e, `${r.name}: missing ${sel}`);
    return e;
  };
  const tabs = need(`.${pre}-tabs`).outerHTML;
  const overview = need(`.${pre}-sec[data-sec="overview"]`).outerHTML;
  const tab = screen.querySelector(`.${pre}-tab[data-sec="agents"]`);
  const shown = !!tab && !tab.hidden && levelAtLeast(tab.dataset.minLevel || 'simple', app.document);
  let agents = null;
  if (shown) {
    tab.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    await app.settle(6);
    agents = need(`.${pre}-sec[data-sec="agents"]`).outerHTML;
  }
  return { screen, tab, shown, record: { tabs: canon(tabs), overview: canon(overview), agents: canon(agents) } };
}

test('side panel golden: the fixture is the checkpoint\'s and holds the 8 cases', () => {
  assert.equal(golden.capturedAt, CAPTURED_AT);
  if (!UPDATE) assert.deepEqual(Object.keys(golden.cases), CASES.map((c) => c.name), 'the 8 cases');
  assert.equal(CASES.length, 8);
});

for (const c of RUNS.slice(0, CASES.length)) {
  test(`side panel golden: ${c.name}`, async () => {
    const { record, shown } = await openPanel(c);
    // The case is not vacuous: the Agents tab shows at Expert (with its section) and not at Simple.
    assert.equal(shown, c.level === 'expert', `${c.name}: the Agents tab`);
    if (UPDATE) golden.cases[c.name] = record;
    else assert.deepEqual(record, Object.fromEntries(Object.entries(golden.cases[c.name]).map(([k, v]) => [k, canon(v)])), c.name);
  });
}

test('sensitivity (R-ux-2): the marked run with the flag on differs from its twin: a Simple-level Agents tab and the one linking line', async () => {
  const [twinRun, markedRun] = RUNS.slice(CASES.length);
  const twin = await openPanel(twinRun);
  const marked = await openPanel(markedRun);
  assert.notDeepEqual(marked.record, twin.record, 'the flag-on marked panel is not the twin\'s');
  assert.ok(marked.tab && !marked.tab.hidden, 'flag on, marked: the Agents tab is shown');
  assert.equal(marked.tab.dataset.minLevel, 'simple', 'at every level');
  const now = [...marked.screen.querySelectorAll('.rd-run-agents a.run-agents-now')];
  assert.equal(now.length, 1, 'the one line in the panel\'s Overview');
  assert.equal(now[0].textContent, 'Plan · writing the plan · Planner');
  assert.ok(now[0].getAttribute('href').endsWith(`#running/${markedRun.runId}/details/agents`), now[0].getAttribute('href'));
  assert.equal(twin.screen.querySelector('.run-agents-now'), null, 'the twin has no line');
});
