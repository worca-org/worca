// test/ui-detail-shell.test.mjs — the slide between a list and the page of one of its rows (ui/public/detail-shell.mjs),
// and the four panes of the real app that use it: Projects, Workspaces, a saved run and a live run. The two run panes slide
// only in the narrow layout; side by side they swap at once.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { useAppTimers } from './helpers/app-timers.mjs';
import { checkRows } from './helpers/rows.mjs';
import { createSlideDetail } from '../ui/public/detail-shell.mjs';
import { renderProjectTmChip } from '../ui/public/team-metrics-surfaces.mjs';
import { renderProjectTpChip } from '../ui/public/team-policy-view.mjs';

const PROJECT = { name: 'alpha', path: '/tmp/alpha', exists: true, key: 'alpha-00000001' };
const WORKSPACE = { id: 'wks-alpha-00000001', name: 'Alpha WS', description: '', projectPaths: ['/tmp/alpha'], projectKeys: [PROJECT.key], exists: [true], createdAt: 'x', updatedAt: 'x' };
const SAVED = { id: 'saved-run-1', projectKey: PROJECT.key, projectName: 'alpha', projectDir: PROJECT.path, title: 'Saved run', status: 'done', startedAt: '2026-08-17T20:54:42Z', mtime: 1 };
const DETAIL = {
  state: { id: SAVED.id, title: SAVED.title, status: 'done', startedAt: SAVED.startedAt, stepper: null, steps: [], subAgents: [], branch: {}, prompt: 'Fix it.' },
  results: null, overview: null, clarify: { questions: [], answers: [] }, reviews: [], stepQuestions: [], artifacts: [], auditMarkdown: '# saved',
};
const LIVE = 'live-run-1';

const answer = (body) => Promise.resolve({ ok: true, status: 200, json: async () => structuredClone(body) });
const app = useSharedApp({ before, beforeEach, after }, {
  fetchHandler: (u) => {
    if (u.endsWith('/api/projects')) return answer({ projects: [PROJECT] });
    if (u.endsWith('/api/workspaces')) return answer({ workspaces: [WORKSPACE] });
    if (/\/api\/(team-metrics|policy)\/scopes$/.test(u)) return answer({ projects: [], workspaces: [], scopes: { projects: [], workspaces: [] }, anyEnabled: false });
    if (u.endsWith('/api/history')) return answer({ pipelines: [SAVED], ghAvailable: false });
    if (u.endsWith(`/api/history/${PROJECT.key}/${SAVED.id}`)) return answer(DETAIL);
    return null;
  },
  setup: (window) => {
    window.Element.prototype.scrollIntoView = () => {};
    window.requestAnimationFrame = globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  },
});

const PANES = [
  { name: 'Projects', list: 'projects', page: `projects/${PROJECT.key}`, away: 'runs', shell: '#proj-shell', host: '#proj-detail', slider: '#proj-detail', animated: '#proj-shell',
    listPane: '#proj-shell .proj-screen-list', back: '.pd-back', row: `#projects-list .pl-item[data-key="${PROJECT.key}"] .pl-row` },
  { name: 'Workspaces', list: 'workspaces', page: `workspaces/${WORKSPACE.id}`, away: 'runs', shell: '#ws-shell', host: '#ws-detail', slider: '#ws-detail', animated: '#ws-shell',
    listPane: '#ws-shell .ws-screen-list', back: '.pd-back', row: `#ws-list .ws-item[data-workspace-id="${WORKSPACE.id}"] .ws-row` },
  { name: 'a saved run', list: 'runs', page: `history/${PROJECT.key}/${SAVED.id}`, away: 'projects', shell: '#hist-shell', host: '#hist-detail', slider: '#runs-pane', animated: '#runs-shell',
    listPane: '#runs-list-pane', back: '.hd-back', row: `#runs-list .runs-row[data-pipeline-id="${SAVED.id}"]`, run: true },
  { name: 'a live run', list: 'runs', page: `running/${LIVE}`, away: 'projects', shell: '#run-shell', host: '#run-detail', slider: '#runs-pane', animated: '#runs-shell',
    listPane: '#runs-list-pane', back: '.rd-back', row: `#runs-list .runs-row[data-run-id="${LIVE}"]`, run: true },
];
const RUN_PANES = PANES.filter((p) => p.run);

const $ = (sel) => app.document.querySelector(sel);
const layout = (name) => { $('#runs-shell').dataset.layout = name; };   // jsdom lays nothing out, so the app never measures it
const isAway = (node) => [node.hasAttribute('inert'), node.getAttribute('aria-hidden')];

/** The pane's list, its page closed; the runs' own list with the live run in it. */
async function showList(pane, { slide = true } = {}) {
  if (pane.run) {
    layout(slide ? 'slide' : 'split');
    app.recv({ type: 'hello', runs: [{ runId: LIVE, title: 'Live run', projectDir: PROJECT.path, status: 'running', kind: 'run', startedAt: '10:00:00', pendingQuestion: null }] });
    app.window.localStorage.removeItem('worca-cc.runs.last');   // a bare Runs address opens the last run again
  }
  app.recv({ type: 'projects-changed' });
  app.recv({ type: 'workspaces-changed' });
  app.go(pane.list);
  await app.settle(6);
}
/** The page of the pane's row, opened by a click on that row. */
async function openRow(pane) {
  const row = $(pane.row);
  assert.ok(row, 'the list has the row');
  row.dispatchEvent(new app.window.Event('click', { bubbles: true, cancelable: true }));
  if (app.window.location.hash !== `#${pane.page}`) app.go(pane.page);
  await app.settle(6);
  assert.ok($(pane.shell).classList.contains('detail-open'), 'the page is open');
}
const transitionEnd = (node, propertyName) => node.dispatchEvent(Object.assign(new app.window.Event('transitionend', { bubbles: true }), { propertyName }));

/** Back to the list with the app's timers in the test's hand, then `run({ host, timers, go })`. */
async function whileSliding(t, pane, run) {
  await showList(pane);
  await openRow(pane);
  const timers = useAppTimers(t);
  const go = async (hash) => { app.go(hash); await timers.settle(); };
  try {
    if (pane.run) app.window.localStorage.removeItem('worca-cc.runs.last');
    await go(pane.list);
    await run({ host: $(pane.host), timers, go });
  } finally { t.mock.timers.reset(); }
}

test('opening a page puts the list away and the focus on Back; going back gives both back, and the page stays mounted but out of reach while it slides', async (t) => {
  await checkRows(PANES.map((pane) => ({ name: pane.name, run: async () => {
    await whileSliding(t, pane, async ({ host }) => {
      assert.equal($(pane.shell).classList.contains('detail-open'), false);
      assert.deepEqual(isAway(host), [true, 'true'], 'the page takes no focus while it slides away');
      assert.ok(host.children.length > 0, 'and is still drawn');
      assert.deepEqual(isAway($(pane.listPane)), [false, null], 'the list is back in reach');
      assert.equal(app.document.activeElement, $(pane.row), 'the focus is on the row the page was opened from');
    });
    await openRow(pane);
    assert.deepEqual(isAway($(pane.host)), [false, 'false'], 'the page is in reach');
    assert.deepEqual(isAway($(pane.listPane)), [true, 'true'], 'the list is away');
    assert.equal(app.document.activeElement, $(pane.host).querySelector(pane.back));
  } })));
});

test('the page is emptied when its own slide ends, or after 600 ms where no transition ever ends; one opened again meanwhile stays', async (t) => {
  await checkRows(PANES.flatMap((pane) => [
    { name: `${pane.name}: the slide's own end`, run: () => whileSliding(t, pane, async ({ host }) => {
      transitionEnd(host.firstElementChild, 'transform');
      transitionEnd($(pane.slider), 'opacity');
      assert.ok(host.children.length > 0, 'a transition inside the page, or of something else, does not count');
      transitionEnd($(pane.slider), 'transform');
      assert.equal(host.children.length, 0);
    }) },
    { name: `${pane.name}: no transition ends`, run: () => whileSliding(t, pane, async ({ host, timers }) => {
      await timers.advance(599);
      assert.ok(host.children.length > 0);
      await timers.advance(1);
      assert.equal(host.children.length, 0);
    }) },
    { name: `${pane.name}: opened again during the slide`, run: () => whileSliding(t, pane, async ({ host, timers, go }) => {
      await go(pane.page);
      const page = host.firstElementChild;
      assert.ok(page);
      await timers.advance(600);
      transitionEnd($(pane.slider), 'transform');
      assert.equal(host.firstElementChild, page, 'the page opened meanwhile is not emptied');
    }) },
  ]));
});

test('leaving for another view empties the page at once, without the slide, and moves no focus to the list', async () => {
  await checkRows(PANES.map((pane) => ({ name: pane.name, run: async () => {
    await showList(pane);
    await openRow(pane);
    app.go(pane.away);
    assert.equal($(pane.host).children.length, 0, 'nothing waits for a slide');
    assert.ok($(pane.animated).classList.contains('no-anim'), 'the track jumps');
    assert.deepEqual(isAway($(pane.host)), [true, 'true']);
    assert.deepEqual(isAway($(pane.listPane)), [false, null], 'the list is in reach for the next visit');
    assert.notEqual(app.document.activeElement, $(pane.row));
    await app.settle(6);
    assert.equal($(pane.animated).classList.contains('no-anim'), false, 'the next slide moves again');
  } })));
});

test('side by side a run page swaps at once: the list never goes away, and Back leaves nothing behind', async () => {
  await checkRows(RUN_PANES.map((pane) => ({ name: pane.name, run: async () => {
    await showList(pane, { slide: false });
    await openRow(pane);
    assert.deepEqual(isAway($(pane.listPane)), [false, null], 'the list stays in reach beside the page');
    assert.notEqual(app.document.activeElement, $(pane.host).querySelector(pane.back), 'Back is not where the focus goes');
    $(pane.host).querySelector(pane.back).dispatchEvent(new app.window.Event('click', { bubbles: true }));
    app.window.dispatchEvent(new app.window.Event('hashchange'));
    assert.equal($(pane.shell).classList.contains('detail-open'), false);
    assert.equal($(pane.host).children.length, 0);
    assert.deepEqual(isAway($(pane.host)), [true, 'true']);
    await app.settle(6);
  } })));
});

/** A slide over plain nodes. `log` holds, in order, what it asked of its page. */
function slideOver({ slider = true, slides = true, pane = false } = {}) {
  const doc = app.document;
  const make = (html) => Object.assign(doc.createElement('div'), { innerHTML: html });
  const shell = make('<div class="list"></div><div class="host"></div>');
  const [list, host] = shell.children;
  const log = [];
  const state = { open: false };
  const slide = createSlideDetail({
    shell: () => shell, host: () => host, slider: () => (slider ? host : null), list: () => list, backSel: '.back',
    isOpen: () => state.open, slides: () => slides, hold: () => log.push('hold'),
    keepFocus: () => log.push('keep focus'), beforeEmpty: () => log.push(`empty ${host.children.length}`),
    ...(pane ? { syncPane: () => log.push(`page ${shell.classList.contains('detail-open') ? 'open' : 'closed'}`) } : {}),
  });
  const open = (opts) => { state.open = true; host.innerHTML = '<div class="page"><button class="back"></button></div>'; slide.open(host.firstElementChild, opts); };
  const close = (opts) => { state.open = false; slide.close({ focusBack: () => log.push(`focus, list ${list.hasAttribute('inert') ? 'away' : 'back'}`), onClosed: () => log.push('closed'), ...opts }); };
  return { shell, list, host, log, open, close };
}

test('a project row keeps one chip for team metrics and one for team policy, and asks again for each change, also while an older question is out', async () => {
  const project = { key: PROJECT.key, name: PROJECT.name, slug: 'me/alpha', hasOrigin: true };
  const status = { 'team-metrics': { ...project, enabled: false }, policy: { ...project, enabled: false } };
  let asked = [];
  await app.fresh({ fetchHandler: (u) => {
    if (u.endsWith('/api/projects')) return answer({ projects: [PROJECT] });
    const kind = /\/api\/(team-metrics|policy)\/scopes$/.exec(u)?.[1];
    if (!kind) return null;
    asked.push(kind);
    return answer({ projects: [status[kind]], workspaces: [], scopes: { projects: [], workspaces: [] }, anyEnabled: false });
  } });
  await showList(PANES[0]);
  for (const [kind, frame, on] of [
    ['team-metrics', 'team-metrics-changed', { ...project, enabled: true, record: true, recordsLocally: true, runs: 3, pending: 0 }],
    ['policy', 'team-policy-changed', { ...project, enabled: true }],
  ]) {
    status[kind] = on;
    app.recv({ type: frame });
    asked = [];
    app.recv({ type: frame });
    assert.ok(asked.includes(kind), `${frame}: the second change does not wait for the first answer`);
    await app.settle(6);
  }
  const chips = [...$(`#projects-list .pl-item[data-key="${PROJECT.key}"] .pl-team`).children].map((n) => n.outerHTML);
  const drawn = [renderProjectTmChip(status['team-metrics'], { doc: app.document }), renderProjectTpChip(status.policy, { doc: app.document })].map((n) => n.outerHTML);
  assert.deepEqual(chips, drawn);
});

test('createSlideDetail: a page whose slide never reports its end is closed and emptied after 600 ms, once; what the caller tears down goes even when another page opened meanwhile', async (t) => {
  await checkRows([
    { name: 'no transition ever ends', run: () => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      try {
        const s = slideOver();
        s.open();
        s.close();
        assert.deepEqual(s.log, ['focus, list back'], 'the focus moves once the list can take it, and nothing is torn down yet');
        assert.equal(s.host.children.length, 1);
        t.mock.timers.tick(599);
        assert.equal(s.host.children.length, 1);
        t.mock.timers.tick(1);
        assert.deepEqual(s.log.slice(1), ['closed', 'empty 1']);
        assert.equal(s.host.children.length, 0);
      } finally { t.mock.timers.reset(); }
    } },
    { name: 'the slide ends: the timer behind it does nothing more', run: () => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      try {
        const s = slideOver();
        s.open();
        s.close();
        transitionEnd(s.host, 'transform');
        t.mock.timers.tick(600);
        transitionEnd(s.host, 'transform');
        assert.deepEqual(s.log.slice(1), ['closed', 'empty 1']);
      } finally { t.mock.timers.reset(); }
    } },
    { name: 'a pane that decides itself who is away is asked once the page is open, and once it is closed', run: () => {
      const s = slideOver({ pane: true });
      s.open();
      assert.deepEqual(s.log, ['page open']);
      assert.equal(s.list.hasAttribute('inert'), false, 'the list is the pane\'s to put away');
      s.close({ instant: true });
      assert.deepEqual(s.log.slice(1), ['hold', 'page closed', 'closed', 'empty 1']);
    } },
    { name: 'a page a route opens at once is drawn without a transition', run: () => {
      const s = slideOver();
      s.open({ instant: true });
      assert.deepEqual(s.log, ['hold']);
    } },
    { name: 'another page opened meanwhile: the closed one is torn down, the new one stays', run: () => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      try {
        const s = slideOver();
        s.open();
        s.close();
        s.open();
        t.mock.timers.tick(600);
        assert.deepEqual(s.log.slice(1), ['closed']);
        assert.equal(s.host.children.length, 1);
      } finally { t.mock.timers.reset(); }
    } },
    { name: 'closed at once: no slide, no focus', run: () => {
      const s = slideOver();
      s.open();
      s.close({ instant: true });
      assert.deepEqual(s.log, ['hold', 'closed', 'empty 1']);
      assert.equal(s.host.children.length, 0);
    } },
    { name: 'a layout that does not slide closes at once, and the focus stays where the person is', run: () => {
      const s = slideOver({ slides: false });
      s.open();
      s.close();
      assert.deepEqual(s.log, ['keep focus', 'hold', 'closed', 'empty 1']);
    } },
    { name: 'nothing that slides: closed without waiting', run: () => {
      const s = slideOver({ slider: false });
      s.open();
      s.close();
      assert.deepEqual(s.log, ['focus, list back', 'closed', 'empty 1']);
    } },
  ]);
});
