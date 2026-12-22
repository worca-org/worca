// test/ui-run-tabs-more-shared.test.mjs — the run pages' tab line: every tab on it, "More" only for those it cannot hold
// (initDetailTabs opts.overflow), across both pages, the interface levels, git and the kinds of run. The engine itself is
// covered by test/ui-detail-tabs.test.mjs. These run in the real app.js, loaded once for this file
// (test/helpers/shared-app-boot.mjs): the matrix is which tabs each page's own table, level, git and repaint paths leave
// on the line. ui-run-tabs-more.test.mjs keeps the header's CSS and the link that opens before the first hello.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp, restoreAfter } from './helpers/shared-app-boot.mjs';
import { runPageOn, helloRun } from './helpers/run-page-boot.mjs';
import { detailOn, openDetail, ROW, KEY, RESULTS, TABS_DETAIL, ok, click } from './helpers/history-detail-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { applyLevel } from '../ui/public/ui-level.mjs';
import { applyGit } from '../ui/public/git-gate.mjs';

// openLive() and openSaved() reset the app themselves, once per page they open, so the reset before each test is off.
const app = useSharedApp({ before, beforeEach: () => {}, after });
const runPage = runPageOn(app);
const { detail: savedPage } = detailOn(app);

const RANK = { simple: 0, advanced: 1, expert: 2 };

/** One run screen's tab row, read the way the CSS draws it (jsdom applies no stylesheet). */
function page(window, prefix) {
  const doc = window.document;
  const host = prefix === 'rd' ? '#run-detail' : '#hist-detail';
  const bar = () => doc.querySelector(`${host} .${prefix}-tabs`);
  const btn = (k) => bar().querySelector(`.${prefix}-tab[data-sec="${k}"]`);
  const gated = (b) => RANK[b.dataset.minLevel || 'simple'] > RANK[doc.documentElement.dataset.level || 'expert']
    || (doc.documentElement.dataset.git === 'off' && 'needsGit' in b.dataset);
  const row = () => [...bar().querySelectorAll('[role="tab"]')]
    .filter((b) => !b.hidden && !gated(b) && (!b.hasAttribute('data-overflow') || b.classList.contains('active')))
    .map((b) => b.dataset.sec);
  const more = () => bar().querySelector('.tab-more');
  const menuEl = () => doc.querySelector('body > .wfv-menu');
  const read = () => [...menuEl().querySelectorAll('.menu-item')].map((i) => {
    const hint = i.querySelector('.wfv-menu-hint');
    return `${i.getAttribute('aria-checked') === 'true' ? '✓ ' : ''}${i.querySelector('.wfv-menu-l').textContent}${hint ? ` ${hint.textContent}` : ''}`;
  });
  /** The menu's rows (open, read, close); null without More. */
  const menu = () => {
    if (!more()) return null;
    click(window, more());
    const rows = read();
    click(window, more());
    assert.equal(menuEl(), null);
    return rows;
  };
  const item = (label) => [...menuEl().querySelectorAll('.menu-item')].find((i) => i.querySelector('.wfv-menu-l').textContent === label);
  const pick = (label) => { click(window, more()); click(window, item(label)); };
  const active = () => {
    const on = [...bar().querySelectorAll('[role="tab"][aria-selected="true"]')];
    assert.equal(on.length, 1, 'exactly one selected tab');
    assert.ok(row().includes(on[0].dataset.sec), `the selected tab ${on[0].dataset.sec} is rendered`);
    return on[0].dataset.sec;
  };
  return { window, doc, bar, btn, row, more, menu, menuEl, item, pick, active };
}

const ARTIFACT_FRAMES = [
  { type: 'artifact', kind: 'plan', path: 'plans/plan.md', nodeId: null, executionId: null, cycle: null },
  { type: 'artifact', kind: 'result', path: 'result.diff', nodeId: null, executionId: null, cycle: null },
];
const stateFrame = (over = {}) => ({ type: 'state', runId: 'r1', id: 'p1', status: 'running', steps: [], subAgents: [],
  sessionHosts: { s1: {} }, branch: { source: 'main', feature: 'worca-cc/dark-p1', worktreeDir: '/tmp/wt' }, ...over });

/** jsdom does no layout: a width for every run-page tab and its More button, a bar as wide as the test says, and a
 *  ResizeObserver and frames the test drives, until test `t` ends. All ten tabs draw 700px; with Memory (a run that changed
 *  memory), eleven draw 775px. Every page one test opens shares them. */
const layouts = new WeakMap();
function fakeLayout(window, t) {
  const kept = layouts.get(t);
  if (kept) { kept.unmeasured(); return kept; }
  const widths = { overview: 80, task: 50, diff: 70, artifacts: 100, memory: 75, qa: 55, clarify: 55, logs: 55, actions: 70, workflow: 80, sessions: 80, agents: 60 };
  let room = 0;
  const bars = (node) => node.classList.contains('rd-tabs') || node.classList.contains('hd-tabs');
  for (const [obj, key] of [[window.HTMLElement.prototype, 'clientWidth'], [window.HTMLButtonElement.prototype, 'getBoundingClientRect'],
    [window, 'ResizeObserver'], [window, 'requestAnimationFrame'], [window, 'cancelAnimationFrame']]) restoreAfter(t, obj, key);
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return bars(this) ? room : 0; } });
  window.HTMLButtonElement.prototype.getBoundingClientRect = function () {
    return { width: this.classList.contains('tab-more') ? 60 : widths[this.dataset.sec] || 0 };
  };
  const observers = [];
  window.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.targets = []; this.live = true; observers.push(this); }
    observe(el) { this.targets.push(el); }
    unobserve() {}
    disconnect() { this.live = false; }
  };
  const frames = [];
  window.requestAnimationFrame = (fn) => frames.push(fn);
  window.cancelAnimationFrame = () => {};
  /** The bar is now `px` wide: its observer reports it, and the frame runs. */
  const resize = (bar, px) => {
    room = px;
    const watching = observers.filter((o) => o.live && o.targets.includes(bar));
    assert.equal(watching.length, 1, 'one live observer on the bar');
    watching[0].cb([]);
    for (const fn of frames.splice(0)) fn(0);
  };
  const fake = { resize, unmeasured: () => { room = 0; } };
  layouts.set(t, fake);
  return fake;
}

/** The interface level and git, as the page finds them. */
function screen(doc, { level = 'expert', git = 'on' } = {}) {
  applyLevel(level, doc);
  applyGit({ available: git === 'on' }, doc);
}

/** A live git run with two artifacts and one session, open on its page. `layout`: the test's `t`, for fakeLayout. */
async function openLive({ level = 'expert', route = 'running/r1', hello = {}, state = {}, git = 'on', frames = ARTIFACT_FRAMES, layout = null } = {}) {
  const ctx = await runPage();
  const fake = layout ? fakeLayout(ctx.window, layout) : null;
  screen(ctx.window.document, { level, git });
  helloRun(ctx, { runId: 'r1', pipelineId: 'p1', ...hello });
  ctx.dispatch(stateFrame(state));
  for (const a of frames) ctx.dispatch({ ...a, runId: 'r1' });
  ctx.dispatch(stateFrame(state));                        // a full repaint: the badges read the artifacts
  ctx.go(route);
  await ctx.settle(8);
  const p = page(ctx.window, 'rd');
  return { ctx, ...p, resize: (px) => fake.resize(p.bar(), px) };
}

const SAVED = {
  ...TABS_DETAIL,
  state: { ...TABS_DETAIL.state, sessionHosts: { s1: {} } },
  artifacts: [{ kind: 'live-log', relPath: 'live-log.ndjson' }, { kind: 'plan', relPath: 'plans/plan.md' }, { kind: 'result', relPath: 'result.diff' }],
};

/** The saved twin of openLive. */
async function openSaved({ level = 'expert', route = 'details/overview', detail = SAVED, row = ROW, git = 'on', arms = null, layout = null } = {}) {
  const ctx = await savedPage({ detail, rows: [row], arms });
  const fake = layout ? fakeLayout(ctx.window, layout) : null;
  screen(ctx.window.document, { level, git });
  await openDetail(ctx, route);
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  const p = page(ctx.window, 'hd');
  return { ctx, ...p, resize: (px) => fake.resize(p.bar(), px) };
}

// Table order, as both pages draw it when nothing folds.
const LIVE_ROW = ['overview', 'task', 'diff', 'artifacts', 'actions', 'workflow', 'qa', 'logs', 'sessions', 'agents'];
const SAVED_ROW = ['overview', 'task', 'diff', 'artifacts', 'actions', 'workflow', 'clarify', 'logs', 'sessions', 'agents'];
const without = (row, ...keys) => row.filter((k) => !keys.includes(k));
/** Every shown tab is on the line, and there is no More. */
function allOnLine(p, row) {
  assert.deepEqual(p.row(), row);
  assert.equal(p.more(), null);
  assert.equal(p.bar().querySelector('[data-overflow]'), null);
}

test('the line per interface level, live and saved: every shown tab in table order, no More', async () => {
  await checkRows([
    { name: 'live, Expert', run: async () => {
      const p = await openLive();
      allOnLine(p, LIVE_ROW);
      assert.equal(p.active(), 'overview');
    } },
    { name: 'live, Advanced: Agents is gone', run: async () => {
      allOnLine(await openLive({ level: 'advanced' }), without(LIVE_ROW, 'agents'));
    } },
    { name: 'live, Simple', run: async () => {
      allOnLine(await openLive({ level: 'simple' }), ['overview', 'task', 'diff', 'workflow', 'qa']);
    } },
    { name: 'saved, Expert', run: async () => {
      allOnLine(await openSaved(), SAVED_ROW);
    } },
    { name: 'saved, Advanced: the saved Logs tab is Expert, so it is gone', run: async () => {
      allOnLine(await openSaved({ level: 'advanced' }), without(SAVED_ROW, 'logs', 'agents'));
    } },
    { name: 'saved, Simple', run: async () => {
      allOnLine(await openSaved({ level: 'simple' }), ['overview', 'task', 'diff', 'workflow', 'clarify']);
    } },
  ]);
});

test('git off: Diff and Actions are not on the line', async () => {
  await checkRows([
    { name: 'live, Expert', run: async () => {
      allOnLine(await openLive({ git: 'off' }), without(LIVE_ROW, 'diff', 'actions'));
    } },
    { name: 'live, Simple', run: async () => {
      allOnLine(await openLive({ git: 'off', level: 'simple' }), ['overview', 'task', 'workflow', 'qa']);
    } },
    { name: 'saved, Expert', run: async () => {
      allOnLine(await openSaved({ git: 'off' }), without(SAVED_ROW, 'diff', 'actions'));
    } },
    { name: 'git goes missing while the page is open, with a git tab open', run: async () => {
      const p = await openLive({ route: 'running/r1/details/actions' });
      assert.equal(p.active(), 'actions');
      applyGit({ available: false }, p.doc);
      await p.ctx.settle(6);
      assert.equal(p.active(), 'overview');
      allOnLine(p, without(LIVE_ROW, 'diff', 'actions'));
      applyGit({ available: true }, p.doc);
      await p.ctx.settle(6);
      allOnLine(p, LIVE_ROW);
    } },
  ]);
});

const FOLDER_LIVE = ['overview', 'task', 'changes', 'artifacts', 'workflow', 'qa', 'logs', 'sessions', 'agents'];
const FOLDER_SAVED = ['overview', 'task', 'changes', 'artifacts', 'workflow', 'clarify', 'logs', 'sessions', 'agents'];

test('a folder run: Changes on the line in place of Diff, no Actions', async () => {
  await checkRows([
    { name: 'live', run: async () => {
      allOnLine(await openLive({ hello: { workMode: 'folder', projectDir: '/tmp/tax' }, state: { workMode: 'folder', branch: { workMode: 'folder', copyDir: '/tmp/copy' } } }), FOLDER_LIVE);
    } },
    { name: 'saved', run: async () => {
      const detail = { ...SAVED, results: null, state: { ...SAVED.state, workMode: 'folder', branch: { workMode: 'folder' } } };
      allOnLine(await openSaved({ detail, row: { ...ROW, workMode: 'folder', branch: null } }), FOLDER_SAVED);
    } },
  ]);
});

test('a run without a project: Artifacts opens first, in its table place', async () => {
  await checkRows([
    { name: 'live, Expert', run: async () => {
      const p = await openLive({ hello: { workMode: 'none' }, state: { workMode: 'none', branch: { workMode: 'none' } } });
      allOnLine(p, without(FOLDER_LIVE, 'changes'));
      assert.equal(p.active(), 'overview', 'the run route opens Overview');
    } },
    { name: 'live, Details with no tab named opens Artifacts first, at Simple too', run: async () => {
      const p = await openLive({ level: 'simple', route: 'running/r1/details/artifacts', hello: { workMode: 'none' }, state: { workMode: 'none', branch: { workMode: 'none' } } });
      assert.equal(p.active(), 'artifacts');
      allOnLine(p, ['overview', 'task', 'artifacts', 'workflow', 'qa']);
    } },
    { name: 'saved', run: async () => {
      const detail = { ...SAVED, results: null, state: { ...SAVED.state, workMode: 'none', branch: { workMode: 'none' } } };
      allOnLine(await openSaved({ detail, row: { ...ROW, workMode: 'none', branch: null }, route: 'details' }), without(FOLDER_SAVED, 'changes'));
    } },
  ]);
});

/** A menu row's name, without its count and check. */
const names = (rows) => rows.map((r) => r.replace(/^✓ /, '').replace(/ \d+$/, ''));

test('a deep link into the last tab: lit in its place when wide, drawn just before More when narrow', async (t) => {
  await checkRows([
    { name: 'live', open: openLive, route: 'running/r1/details/agents', row: LIVE_ROW, hash: '#running/r1/details/logs' },
    { name: 'saved', open: openSaved, route: 'details/agents', row: SAVED_ROW, hash: null },
  ].map(({ name, open, route, row, hash }) => ({ name, run: async () => {
    const p = await open({ route, layout: t });
    p.resize(1200);
    assert.equal(p.active(), 'agents');
    allOnLine(p, row);
    p.resize(NARROW);
    assert.equal(p.active(), 'agents');
    assert.deepEqual(p.row(), ['overview', 'task', 'agents']);
    assert.ok(!names(p.menu()).includes('Agents'), 'it is on the line, so it is not under More');
    p.pick('Logs');
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(p.row(), ['overview', 'task', 'logs']);
    assert.ok(names(p.menu()).includes('Agents'));
    if (hash) assert.equal(p.window.location.hash, hash);
  } })));
});

/** A v2 manifest: without a graph the Live workflow card is hidden (run page restyle 12). */
const CARD_MANIFEST = { version: 2, template: { id: 'wf', name: 'WF' }, graph: { nodes: [{ id: 'n_impl', kind: 'agent', key: 'implementer',
  label: 'Implement', color: 'blue', x: 0, y: 0, ports: { inputs: [], outputs: [], await: true } }], wires: [] } };
test('the card\'s link opens Workflow in its table place', async () => {
  const p = await openLive({ state: { stepper: CARD_MANIFEST } });
  click(p.window, p.doc.querySelector('#run-detail .rwf-link-head'));
  await p.ctx.settle(6);
  assert.equal(p.active(), 'workflow');
  allOnLine(p, LIVE_ROW);
});

test('a menu pick opens the tab, puts it in the address and focuses it; Esc returns to More', async (t) => {
  const p = await openLive({ layout: t });
  p.resize(NARROW);
  const more = p.more();
  assert.equal(more.getAttribute('aria-haspopup'), 'menu');
  assert.equal(more.getAttribute('role'), null);
  click(p.window, more);
  assert.equal(p.menuEl().parentElement, p.doc.body, 'never clipped by the tab line');
  for (const label of ['Artifacts', 'Actions', 'Workflow', 'Sessions', 'Agents']) assert.ok(p.item(label).querySelector('svg'), `${label} has its icon`);
  click(p.window, p.item('Sessions'));
  await p.ctx.settle(6);
  assert.equal(p.active(), 'sessions');
  assert.equal(p.window.location.hash, '#running/r1/details/sessions');
  assert.equal(p.doc.activeElement, p.btn('sessions'));
  click(p.window, p.more());
  p.doc.activeElement.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(p.menuEl(), null);
  assert.equal(p.doc.activeElement, p.more());
});

test('counts update: the menu reads the badge when it opens, and every tab keeps its button on the line', async (t) => {
  const p = await openLive({ layout: t });
  p.resize(NARROW);
  assert.equal(p.btn('artifacts').querySelector('.rd-tab-badge').textContent, '2');
  p.ctx.dispatch({ type: 'artifact', runId: 'r1', kind: 'review', path: 'reviews/review.md', nodeId: null, executionId: null, cycle: null });
  p.ctx.dispatch(stateFrame({ subAgents: [{ id: 'a1', label: 'Explore', status: 'running' }] }));
  await p.ctx.settle(6);
  assert.ok(p.menu().includes('Agents 1'));
  for (const k of ['artifacts', 'actions', 'workflow', 'sessions', 'agents']) assert.ok(p.btn(k), k);
  assert.equal(p.btn('artifacts').querySelector('.rd-tab-badge').textContent, '3');
  assert.equal(p.btn('actions').dataset.needsGit, '');
  assert.equal(p.btn('agents').dataset.minLevel, 'expert');
});

test('the Actions dot still lands on the Actions button under More', async (t) => {
  const running = [{ instanceId: `act:${ROW.id}:${KEY}:run`, runId: ROW.id, member: KEY, actionId: 'run', label: 'Run', kind: 'service',
    status: 'ready', ports: { PORT: 4417 }, url: 'http://localhost:4417', startedAt: Date.now(), histKey: KEY, workspaceId: null, runTitle: 'Log UX' }];
  const p = await openSaved({ detail: { ...SAVED, results: RESULTS }, arms: (url) => (url.endsWith('/api/actions/running') ? ok(running) : null), layout: t });
  p.resize(NARROW);
  p.ctx.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'actions-changed', action: 'start' }) });
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  assert.ok(p.btn('actions').hasAttribute('data-overflow'));
  assert.ok(p.btn('actions').querySelector('.tab-dot'));
});

test('a level change while the page is open: the open tab gives way and More follows the fold', async (t) => {
  const p = await openLive({ route: 'running/r1/details/agents', layout: t });
  p.resize(400, 0);
  assert.equal(p.active(), 'agents');
  assert.ok(p.more());
  applyLevel('simple', p.doc);                            // the five Simple tabs draw 335px
  await p.ctx.settle(6);
  assert.equal(p.active(), 'overview');
  allOnLine(p, ['overview', 'task', 'diff', 'workflow', 'qa']);
  applyLevel('expert', p.doc);
  await p.ctx.settle(6);
  assert.ok(p.more());
  assert.deepEqual(p.row(), ['overview', 'task', 'diff', 'artifacts']);
  assert.equal(p.active(), 'overview');
});

// --- the width fit (tab-fold.mjs) --------------------------------------------

// A 375px screen leaves the bar 311px inside the page's 32px gutters.
const NARROW = 311;
const PAGES = [
  { name: 'live', open: openLive, route: 'running/r1/details/logs', row: LIVE_ROW, qa: 'qa' },
  { name: 'saved', open: openSaved, route: 'details/logs', row: SAVED_ROW, qa: 'clarify' },
];

test('wide: every tab on the line in table order, no More', async (t) => {
  await checkRows(PAGES.map(({ name, open, row }) => ({ name, run: async () => {
    const p = await open({ layout: t });
    p.resize(1200);
    allOnLine(p, row);
    assert.equal(p.menu(), null);
    p.resize(700);                                          // exactly the tabs' width
    allOnLine(p, row);
    p.resize(699);                                          // Agents gives way, and More's 60 takes Sessions too
    assert.deepEqual(p.row(), without(row, 'sessions', 'agents'));
  } })));
});

test('narrow (375px): the tabs fold from the right end, Overview and the open tab stay, widening removes More', async (t) => {
  await checkRows(PAGES.map(({ name, open, route, row, qa }) => ({ name, run: async () => {
    const p = await open({ route, layout: t });
    assert.equal(p.active(), 'logs');
    p.resize(NARROW);
    assert.deepEqual(p.row(), ['overview', 'task', 'logs']);
    assert.equal(p.active(), 'logs');
    assert.deepEqual(names(p.menu()), ['Diff', 'Artifacts', 'Actions', 'Workflow', 'Q&A', 'Sessions', 'Agents']);
    assert.ok(p.menu().includes('Artifacts 2'), 'a folded tab keeps its count');
    p.resize(1);
    assert.deepEqual(p.row(), ['overview', 'logs']);
    assert.ok(p.more());
    p.resize(360);
    assert.deepEqual(p.row(), ['overview', 'task', 'diff', 'logs'], 'back in reverse order');
    assert.ok(p.btn('artifacts').hasAttribute('data-overflow') && p.btn(qa).hasAttribute('data-overflow'));
    p.resize(1200);
    allOnLine(p, row);
  } })));
});

test('open a folded tab from More: it joins the line, lit, and another gives way', async (t) => {
  await checkRows(PAGES.map(({ name, open }) => ({ name, run: async () => {
    const p = await open({ layout: t });
    p.resize(NARROW);
    assert.deepEqual(p.row(), ['overview', 'task', 'diff']);
    p.pick('Artifacts');
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
    assert.equal(p.active(), 'artifacts');
    assert.deepEqual(p.row(), ['overview', 'task', 'artifacts']);
    assert.equal(p.doc.activeElement, p.btn('artifacts'));
  } })));
});

// --- the Memory tab on the line -------------------------------------------------------------

const MEMORY = { changes: [{ executionId: 'x:n_impl:1', nodeId: 'n_impl', agentKey: 'implementer',
  added: [{ scope: 'global', name: 'a' }, { scope: 'global', name: 'b' }], modified: [], deleted: [], rejected: [], failed: [] }], totals: {} };
const withMemory = (row) => [...row.slice(0, row.indexOf('artifacts') + 1), 'memory', ...row.slice(row.indexOf('artifacts') + 1)];

test('Memory: right after Artifacts on both pages when the run changed memory; it folds under More like any tab, its row with the brain and the count', async (t) => {
  await checkRows([
    { name: 'live', open: () => openLive({ state: { memory: MEMORY }, layout: t }), row: LIVE_ROW },
    { name: 'saved', open: () => openSaved({ detail: { ...SAVED, memory: MEMORY }, layout: t }), row: SAVED_ROW },
  ].map(({ name, open, row }) => ({ name, run: async () => {
    const p = await open();
    p.resize(1200);
    allOnLine(p, withMemory(row));
    p.resize(775);
    allOnLine(p, withMemory(row));
    p.resize(NARROW);
    assert.ok(p.btn('memory').hasAttribute('data-overflow'), 'it folds');
    assert.ok(p.menu().includes('Memory 2'), 'its row carries the count');
    click(p.window, p.more());
    assert.match(p.item('Memory').querySelector('svg').innerHTML, /M12 5a3 3 0 1 0-5\.997\.125/, 'the brain glyph');
    click(p.window, p.item('Memory'));
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
    assert.equal(p.active(), 'memory');
    assert.equal(p.doc.querySelectorAll(`${name === 'live' ? '#run-detail .rd-sec' : '#hist-detail .hd-sec'}[data-sec="memory"] .rmem-row`).length, 2);
  } })));
});

test('Memory: a narrow bar with More focused, or an item of its open menu, or a tab the rebuild drops: the focus lands on More', async (t) => {
  await checkRows([
    { name: 'More focused', run: async () => {
      const p = await openLive({ layout: t });
      p.resize(NARROW);
      p.more().focus();
      p.ctx.dispatch(stateFrame({ memory: MEMORY }));
      await p.ctx.settle(6);
      assert.ok(p.btn('memory'), 'the bar was rebuilt');
      assert.equal(p.doc.activeElement, p.more());
    } },
    { name: 'an item of More\'s menu focused', run: async () => {
      const p = await openLive({ layout: t });
      p.resize(NARROW);
      click(p.window, p.more());
      p.item('Agents').focus();
      p.ctx.dispatch(stateFrame({ memory: MEMORY }));
      await p.ctx.settle(6);
      assert.ok(p.btn('memory'), 'the bar was rebuilt');
      assert.equal(p.doc.activeElement, p.more());
    } },
    { name: 'a focused tab the rebuilt bar no longer has (Diff, on a run found to have no project): More', run: async () => {
      const p = await openLive({ layout: t });
      p.resize(NARROW);
      p.btn('diff').focus();
      p.ctx.dispatch(stateFrame({ workMode: 'none', memory: MEMORY }));
      await p.ctx.settle(6);
      assert.equal(p.btn('diff'), null, 'precondition: no Diff on the rebuilt bar');
      assert.ok(p.more(), 'precondition: More is on the line');
      assert.equal(p.doc.activeElement, p.more());
    } },
  ]);
});

test('Memory: a rebuild whose open tab the new bar lacks opens the first tab — Memory open on a finished run, then a frame says memory: null', async () => {
  const ctx = await runPage({ fetchHandler: (u) => {
    if (u.startsWith('/api/runs/p-ended?')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ state: { id: 'p-ended', status: 'done', steps: [] }, memory: MEMORY }) });
    if (u.endsWith('/api/history')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ pipelines: [], ghAvailable: false }) });
    return undefined;
  } });
  screen(ctx.window.document);
  helloRun(ctx, { runId: 'r-ended', pipelineId: 'p-ended', status: 'done', projectDir: '/tmp/proj' });
  await ctx.settle(4);
  ctx.go('running/r-ended/details/memory');
  await ctx.settle(10);
  const p = page(ctx.window, 'rd');
  assert.equal(p.active(), 'memory', 'precondition: the saved detail showed Memory, and it is open');
  ctx.dispatch({ type: 'state', runId: 'r-ended', id: 'p-ended', status: 'done', memory: null });
  await ctx.settle(6);
  assert.equal(p.btn('memory'), null, 'the frame is the truth: no Memory tab');
  assert.equal(p.active(), 'overview');
  assert.deepEqual([...p.doc.querySelectorAll('#run-detail .rd-sec')].filter((s) => !s.hidden).map((s) => s.dataset.sec), ['overview']);
});

test('Memory: a forged note name memoryRoute cannot encode (a lone surrogate) never stops the page — its rows have no link, and a later frame still repaints the state line', async () => {
  const lone = JSON.parse('"\\ud800"');
  const forged = { changes: [{ executionId: 'x:n_impl:1', nodeId: 'n_impl', agentKey: 'implementer',
    added: [{ scope: 'global', name: lone }], rejected: [{ scope: 'global', name: lone, reason: 'too big' }] }] };
  const p = await openLive();
  p.ctx.dispatch(stateFrame({ memory: forged }));
  await p.ctx.settle(6);
  assert.equal(p.btn('memory')?.querySelector('.rd-tab-badge')?.textContent, '1', 'the add counts; the refused write does not');
  p.ctx.dispatch(stateFrame({ memory: forged, status: 'paused' }));
  await p.ctx.settle(6);
  assert.match(p.doc.querySelector('#run-detail .rd-header > .run-state-line').dataset.text, /^Paused/);
  click(p.window, p.btn('memory'));
  await p.ctx.settle(6);
  assert.deepEqual([...p.doc.querySelectorAll('#run-detail .rd-sec[data-sec="memory"] .rmem-row')].map((r) => [r.tagName, r.getAttribute('href')]),
    [['DIV', null], ['DIV', null]]);
});
