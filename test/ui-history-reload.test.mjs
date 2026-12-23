// test/ui-history-reload.test.mjs — the Runs page reloads History on pipelines-changed at once, then at most once per
// short window: a burst of changes (a run's end writes several rows) costs two reads, not one per frame.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const KEY = 'proj-0000abcd';
const WINDOW_MS = 100;
const row = (id) => ({ id, projectKey: KEY, projectName: 'proj', projectDir: '/tmp/proj', title: `Run ${id}`, status: 'done',
  startedAt: '2026-09-29T09:18:00Z', mtime: 1 });
const answer = (body) => ({ ok: true, status: 200, json: async () => body });

// `rows` answers GET /api/history as it stood when asked; `hold` (an array) parks those answers until released.
const box = { rows: [row('aaaa0001')], archived: [], hold: null };
const app = useSharedApp({ before, beforeEach, after }, {
  hooks: { historyReloadDelayMs: WINDOW_MS },
  fetchHandler: (u) => {
    const url = String(u);
    if (url === '/api/history') {
      const body = { pipelines: box.rows, ghAvailable: false };
      return box.hold ? new Promise((resolve) => box.hold.push(() => resolve(answer(body)))) : Promise.resolve(answer(body));
    }
    if (url === '/api/history?archived=1') return Promise.resolve(answer({ pipelines: box.archived, ghAvailable: false }));
    if (url === '/api/history/pr') return Promise.resolve(answer({ ok: true }));
    return null;
  },
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reads = (url = '/api/history') => app.calls.filter((c) => c.url === url).length;
// Straight on the socket: app.recv drops the window first, as a later change would.
const changed = () => app.wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'pipelines-changed' }) });
async function openRuns() {
  box.rows = [row('aaaa0001')];
  box.hold = null;
  app.go('runs');
  await app.settle(6);
  app.calls.length = 0;
}
// After the window's timer: it was set before this sleep's, so it has fired, and its read has answered.
const windowEnds = async () => { await sleep(WINDOW_MS + 30); await app.settle(6); };
const release = async () => { const held = box.hold || []; box.hold = null; for (const go of held) go(); await app.settle(6); };

test('three changes in one burst reload History twice: once at once, once when the window ends', async () => {
  await openRuns();
  changed(); await app.settle(1);
  changed(); await app.settle(1);
  changed(); await app.settle(1);
  assert.equal(reads(), 1, 'the first change reloads at once; the next two only mark a reload owed');
  await windowEnds();
  assert.equal(reads(), 2, 'the window ends with one reload');
  await windowEnds();
  assert.equal(reads(), 2, 'that reload opened a window, and nothing came in it');
});

test('a change while the window an owed reload opened is open waits for that window\'s end', async () => {
  await openRuns();
  changed(); await app.settle(1);
  changed(); await app.settle(1);
  await windowEnds();
  assert.equal(reads(), 2, 'precondition: the owed reload ran');
  changed(); await app.settle(3);
  assert.equal(reads(), 2, 'its window is open: a steady stream costs one read per window, not two');
  await windowEnds();
  assert.equal(reads(), 3);
  await windowEnds();
  assert.equal(reads(), 3, 'and nothing more is owed');
});

test('a lone change reloads once, and its window ends with no reload', async () => {
  await openRuns();
  changed();
  await app.settle(3);
  assert.equal(reads(), 1);
  await windowEnds();
  assert.equal(reads(), 1);
});

test('a change after the window reloads at once again', async () => {
  await openRuns();
  changed(); await app.settle(3);
  await windowEnds();
  changed(); await app.settle(3);
  assert.equal(reads(), 2);
});

test('off the Runs page the window\'s end reloads nothing', async () => {
  await openRuns();
  changed(); await app.settle(1);
  changed(); await app.settle(1);
  app.go('new');
  await app.settle(3);
  await windowEnds();
  assert.equal(reads(), 1, 'the page left before the window ended');
});

// #1659: the badge, Activity and the Chats column count a parked row on every page.
test('off the Runs page a change reloads at once only while a parked row is in hand, and once more for what came meanwhile', async () => {
  await openRuns();
  app.go('new');
  await app.settle(3);
  changed(); await app.settle(3);
  assert.equal(reads(), 0, 'no parked row: nothing shown there can be outdated');
  box.rows = [{ ...row('aaaa0001'), status: 'paused' }];
  await openRuns2();
  changed(); changed(); changed(); await app.settle(3);
  assert.equal(reads(), 1, 'the first change at once');
  await windowEnds();
  assert.equal(reads(), 2, 'the window ends with one reload');
  await windowEnds();
  assert.equal(reads(), 2);
  /** The Runs page again with the rows in `box`, then off it. */
  async function openRuns2() {
    app.go('runs'); await app.settle(6);
    app.go('new'); await app.settle(3);
    app.window.__np.resetHistoryReload();
    app.calls.length = 0;
  }
});

// The page may be left inside the window: what an outdating change owed on the Runs page is still read.
test('a change that can have outdated a parked row is read when the Runs page is left before its window ends', async () => {
  await openRuns();
  box.rows = [{ ...row('aaaa0001'), status: 'paused' }];
  changed(); await app.settle(6);
  assert.equal(reads(), 1, 'the first change reads at once: the row is parked now');
  box.rows = [{ ...row('aaaa0001'), status: 'stopped' }];   // stopped by the CLI, inside the window
  changed(); await app.settle(1);
  app.go('new');
  await app.settle(3);
  assert.equal(reads(), 1, 'the window is still open');
  await windowEnds();
  assert.equal(reads(), 2, 'its end reads the parked row again');
  await windowEnds();
  assert.equal(reads(), 2, 'and nothing after it: no row is parked any more');
});

// Before any row loads the Archived feed: the stale answer's check then asks for the feed, whose fresh answer would
// let that stale History list call the run gone.
test('an answer that lands while a reload is owed decides nothing: a remembered run stays until the owed reload lists it', async () => {
  await openRuns();
  const memory = JSON.stringify({ runId: '', pipelineId: 'bbbb0002', projectKey: KEY });
  app.window.localStorage.setItem('worca-cc.runs.last', memory);
  box.hold = [];
  changed(); await app.settle(1);            // asked before the run's row existed
  box.rows = [row('aaaa0001'), row('bbbb0002')];
  changed(); await app.settle(1);            // the run's row: a reload is owed
  await release();                           // the older answer, without the run
  assert.equal(app.window.localStorage.getItem('worca-cc.runs.last'), memory, 'not called gone on a list already behind');
  await windowEnds();
  assert.equal(reads(), 2);
  assert.equal(app.window.localStorage.getItem('worca-cc.runs.last'), memory);
});

test('the reset drops an owed reload and the open window', async () => {
  await openRuns();
  changed(); await app.settle(1);
  changed(); await app.settle(1);
  app.window.__np.resetHistoryReload();
  await windowEnds();
  assert.equal(reads(), 1, 'nothing owed any more');
  changed(); await app.settle(3);
  assert.equal(reads(), 2, 'and the next change reloads at once: no window is open');
  await windowEnds();
  assert.equal(reads(), 2, 'its window ends with nothing owed: the reset dropped the earlier mark');
});

async function showArchived() {
  app.document.getElementById('runs-view-btn').dispatchEvent(new app.window.Event('click', { bubbles: true }));
  const item = [...app.document.querySelectorAll('.wfv-menu [role^="menuitem"]')]
    .find((n) => (n.querySelector('.wfv-menu-l') || n).textContent === 'Archived');
  item.dispatchEvent(new app.window.Event('click', { bubbles: true, cancelable: true }));
  await app.settle(6);
}

test('the loaded Archived feed follows the same window', async () => {
  await openRuns();
  await showArchived();
  assert.equal(reads('/api/history?archived=1'), 1);
  changed(); changed(); changed();
  await app.settle(6);
  assert.equal(reads('/api/history?archived=1'), 2);
  await windowEnds();
  assert.equal(reads('/api/history?archived=1'), 3);
});

test('off the Runs page a change drops the loaded Archived feed, so coming back asks for it again', async () => {
  await openRuns();
  await showArchived();
  app.go('new'); await app.settle(3);
  app.calls.length = 0;
  app.go('runs'); await app.settle(6);
  assert.equal(reads('/api/history?archived=1'), 0, 'a hop alone keeps the feed');
  app.go('new'); await app.settle(3);
  app.calls.length = 0;
  changed(); await app.settle(3);
  assert.equal(reads(), 0, 'off the Runs page nothing reloads');
  app.go('runs'); await app.settle(6);
  assert.ok(reads('/api/history?archived=1') > 0, 'the dropped feed is asked again');
});

test('a window that ends off the Runs page drops the loaded Archived feed too', async () => {
  await openRuns();
  await showArchived();
  changed(); await app.settle(1);            // History and the feed reload at once
  changed(); await app.settle(1);            // a reload is owed
  app.go('new'); await app.settle(3);
  await windowEnds();
  app.calls.length = 0;
  app.go('runs'); await app.settle(6);
  assert.ok(reads('/api/history?archived=1') > 0, 'the feed the owed reload never refreshed is asked afresh');
});
