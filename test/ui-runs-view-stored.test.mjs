// test/ui-runs-view-stored.test.mjs — the Runs page on what a browser kept from before: storage the app reads only while
// it loads (the old filter and group-by keys, the folded sections, the list width, the runs that finished unread, the tool
// panel's tabs). The page itself is tested in ui-runs-view.test.mjs.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const PROJECT = '/tmp/proj';
const KEY = 'proj-0000abcd';
const HIST = [
  { id: 'aaaa0001', projectKey: KEY, projectName: 'proj', projectDir: PROJECT, title: 'Merged thing', status: 'done',
    startedAt: '2026-09-29T09:18:00Z', mtime: 3, pr: { number: 7, state: 'MERGED', url: 'https://example.test/7' } },
  { id: 'aaaa0002', projectKey: KEY, projectName: 'proj', projectDir: PROJECT, title: 'Stopped thing', status: 'stopped',
    startedAt: '2026-09-29T08:00:00Z', mtime: 2 },
];
// The archived run is another project's, so the folded section does not hide it.
const ARCH = { id: 'cccc0009', projectKey: 'old-0000ffff', projectName: 'old', projectDir: '/tmp/old', title: 'Archived thing', status: 'done',
  startedAt: '2026-09-01T09:00:00Z', mtime: Date.parse('2026-09-01T10:00:00Z'), archived: true, archivedAt: '2026-09-01T10:00:00Z' };
const TOOLS = { v: 1, tabs: [{ id: 'tab_arch1', kind: 'files', scope: { type: 'run', id: 'aaaa0001' }, state: {}, at: 1 },
  { id: 'tab_live1', kind: 'files', scope: { type: 'run', id: 'r1' }, state: {}, at: 2 }], active: {}, prefs: { open: false, width: 460 } };

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const lists = (url) => {
  if (url.includes('/api/history?archived=1')) return ok({ pipelines: [ARCH], ghAvailable: true });
  if (url.endsWith('/api/history')) return ok({ pipelines: HIST, ghAvailable: true });
  return null;
};
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: lists, local: {
  'worca-cc.runs.filter': 'archived', 'worca-cc.runs.groupBy': 'project',
  'worca-cc.runs.collapsed': JSON.stringify([`project:${KEY}`]),
  'worca-cc.runs.listWidth': '400',
  'worca-cc.lingerRuns': JSON.stringify(['r-park']),
  'worca-cc.tools': JSON.stringify(TOOLS),
} });

// The storage as the load left it: the reset before each test seeds it again.
let loaded;
before(() => {
  const read = (k) => app.window.localStorage.getItem(k);
  loaded = { view: JSON.parse(read('worca-cc.runs.view')), filter: read('worca-cc.runs.filter'), groupBy: read('worca-cc.runs.groupBy') };
});

const VIEW_DEFAULTS = { person: '', labels: [], tags: [] };
const click = (node) => node.dispatchEvent(new app.window.Event('click', { bubbles: true, cancelable: true }));
const titles = () => [...app.document.querySelectorAll('#runs-list .runs-row-title')].map((n) => n.textContent);
const chip = () => app.document.getElementById('runs-view-chip');
const section = () => app.document.querySelector(`#runs-list .runs-sec[data-section="project:${KEY}"]`);
/** Every run in one list: no filter, no groups. */
function oneList() {
  click(chip().querySelector('.runs-view-reset'));
  click(app.document.getElementById('runs-view-btn'));
  click([...app.document.querySelectorAll('.wfv-menu [role^="menuitem"]')].find((n) => (n.querySelector('.wfv-menu-l') || n).textContent === 'None'));
}

// First in the file: it reads the view as the load left it, and the × then clears the filter for good.
test('the old filter / group-by keys migrate once into the one view record; the remembered Archived feed loads on the first paint; a section stays folded', async () => {
  assert.deepEqual(loaded, { view: { show: 'archived', groupBy: 'project', ...VIEW_DEFAULTS }, filter: null, groupBy: null });
  app.go('runs'); await app.settle(4);
  assert.ok(app.calls.some((c) => c.url.includes('/api/history?archived=1')), 'the feed loads without a pick');
  assert.deepEqual(titles(), ['Archived thing']);
  assert.equal(chip().hidden, false, 'the chip and its × are at every level');
  assert.equal(chip().querySelector('.runs-view-chip-t').textContent, 'Archived · 1 run', 'the chip names the filter, not the grouping');
  click(chip().querySelector('.runs-view-reset')); await app.settle(4);
  assert.equal(chip().hidden, true);
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('worca-cc.runs.view')), { show: 'all', groupBy: 'project', ...VIEW_DEFAULTS }, 'the × keeps the grouping');
  assert.equal(section().querySelector('.runs-sec-head').getAttribute('aria-expanded'), 'false', 'the section folded before the reload');
  assert.equal(section().querySelector('.runs-item'), null);
});

test('QA 2: a stored width of the Runs list comes back clamped to the window', async () => {
  app.go('runs'); await app.settle(4);
  const shell = app.document.getElementById('runs-shell');
  assert.equal(shell.style.getPropertyValue('--runs-list-w'), '400px', 'jsdom\'s 1024 px window allows up to 512');
  assert.equal(shell.querySelector('.runs-resize').getAttribute('aria-valuemax'), '512');
});

test('a run that ended before the reload and was never opened is still in the list; one nobody waits for is not', async () => {
  app.go('runs');
  oneList();
  const ended = (runId) => ({ runId, title: runId, projectDir: PROJECT, status: 'interrupted', kind: 'run', startedAt: '10:00:00', pendingQuestion: null });
  app.recv({ type: 'hello', runs: [ended('r-park'), ended('r-old')] });
  await app.settle(4);
  assert.ok(app.document.querySelector('#runs-list a.runs-row[data-run-id="r-park"]'), 'its id was stored as finished and unread');
  assert.equal(app.document.querySelector('#runs-list a.runs-row[data-run-id="r-old"]'), null);
});

test('Archive skips a live run and names it; Undo restores the archived ones', async () => {
  const { window, document: doc } = app;
  const posts = [];
  await app.fresh({ hash: 'runs', fetchHandler: (url, init) => {
    if (!url.endsWith('/api/runs/bulk')) return null;
    const body = JSON.parse(init.body);
    posts.push(body);
    return ok(body.action === 'archive'
      ? { ok: true, action: 'archive', done: [{ id: 'aaaa0001', title: 'Merged thing' }], cancelled: [], skipped: [{ id: 'r1', title: 'r1', reason: 'still running' }] }
      : { ok: true, action: 'restore', done: [{ id: 'aaaa0001' }], cancelled: [], skipped: [] });
  } });
  oneList();
  app.recv({ type: 'hello', runs: [{ runId: 'r1', title: 'r1', projectDir: PROJECT, status: 'running', kind: 'run', startedAt: '10:00:00', pendingQuestion: null }] });
  await app.settle(4);
  for (const sel of ['[data-run-id="r1"]', '[data-pipeline-id="aaaa0001"]']) {
    const box = doc.querySelector(`#runs-list a.runs-row${sel}`).closest('.runs-item').querySelector('.runs-check');
    box.checked = true;
    box.dispatchEvent(new window.Event('change', { bubbles: true }));
    await app.settle(4);
  }
  assert.equal(doc.querySelector('#runs-bulk [data-bulk="archive"] .runs-bulk-c').textContent, '1');
  assert.equal(doc.querySelector('#runs-bulk [data-bulk="archive"]').title, 'Skipped 1 still running: r1.');
  click(doc.querySelector('#runs-bulk [data-bulk="archive"]'));
  await app.settle(8);
  assert.equal(doc.getElementById('confirm-modal').classList.contains('hidden'), true, 'Archive asks no confirm');
  const toast = doc.querySelector('#toasts .toast');
  assert.equal(toast.querySelector('.tt').textContent, 'Archived 1 run');
  assert.match(toast.querySelector('.td').textContent, /r1 \(still running\)/);
  // The tool panel's tabs: the archived run's go, the skipped live run's stay.
  assert.deepEqual(JSON.parse(window.localStorage.getItem('worca-cc.tools')).tabs.map((t) => t.id), ['tab_live1'], 'the archived run\'s tool tabs closed');
  click(toast.querySelector('.toast-act'));
  await app.settle(8);
  assert.deepEqual(posts.at(-1), { action: 'restore', targets: [{ pipelineId: 'aaaa0001' }], groups: [] });
});
