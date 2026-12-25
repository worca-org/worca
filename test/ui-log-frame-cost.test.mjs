// test/ui-log-frame-cost.test.mjs — what a server frame costs a tab with a long History: a frame of a run the tab
// already holds maps no History row, a row that did change shows at once, and a save in another tab costs a page that is not Settings one settings read.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { worcaBox } from '../ui/public/worca-box.mjs';

const app = useSharedApp({ before, beforeEach, after });

const KEY = 'proj-0000abcd';
const DIR = '/tmp/proj';
const ROWS = 300;
const ok = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
const $ = (sel) => app.document.querySelector(sel);
const builds = () => app.window.__np.histItemBuilds();
const click = (node) => node.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, cancelable: true }));
/** The Runs badge as a person reads it: the amber Needs-you number, else the grey live count, else ''. */
const badge = () => {
  const needs = $('#nav-needs-count'), live = $('#nav-running-count');
  if (needs && !needs.hidden) return `needs ${needs.textContent}`;
  return live && !live.hidden ? `live ${live.textContent}` : '';
};

/** 300 finished runs, the first one the newest (so the list shows it). */
const historyRows = () => Array.from({ length: ROWS }, (_, i) => ({
  id: `h${i}`, projectKey: KEY, projectName: 'proj', projectDir: DIR, title: `Finished ${i}`, status: 'done',
  startedAt: new Date(Date.UTC(2026, 8, 29) - i * 3_600_000).toISOString(), mtime: Date.UTC(2026, 8, 29) - i * 3_600_000, pr: null,
}));
const historyFetch = (url) => (url.endsWith('/api/history') ? ok({ pipelines: historyRows(), ghAvailable: true }) : null);

const run = (runId, over = {}) => ({ runId, title: 'Live one', projectDir: DIR, status: 'running', kind: 'run', startedAt: '2026-10-01T00:00:00Z', pendingQuestion: null, ...over });
const log = (runId, i = 0) => app.recv({ type: 'log', runId, source: 'planner', level: 'info', text: `line ${i}`, ts: i + 1 });

/** The Runs page with the long History loaded and one live run in the list. */
async function withLongHistory() {
  await app.fresh({ fetchHandler: historyFetch });
  const runId = app.uid();
  app.recv({ type: 'hello', runs: [run(runId)] });
  app.go('runs');
  await app.settle(8);
  return runId;
}

test('200 log lines of a live run map no History row: with Activity open, and on Runs', async () => {
  const runId = await withLongHistory();
  assert.equal(badge(), 'live 1', 'precondition: the one live run is counted');
  assert.ok(builds() >= ROWS, 'precondition: painting the list maps the rows');

  app.go('new');
  await app.settle(8);
  click($('#topnav-activity'));
  assert.equal($('#topnav-activity').getAttribute('aria-expanded'), 'true', 'precondition: Activity is open');
  let start = builds();
  for (let i = 0; i < 200; i++) log(runId, i);
  await app.settle();
  assert.equal(builds() - start, 0, 'Activity open');
  click($('#topnav-activity'));

  app.go('runs');
  await app.settle(8);
  start = builds();
  for (let i = 200; i < 400; i++) log(runId, i);
  await app.settle();
  assert.equal(builds() - start, 0, 'Runs');

  // Read with no wait: the count is written while the frame is handled.
  app.recv({ type: 'state', runId, status: 'paused', steps: [] });
  assert.equal(badge(), 'needs 1', 'a state frame moves the badge at once');
});

test('state frames of a live run map no History row: on Runs, off it, and with Activity open', async () => {
  const runId = await withLongHistory();
  const states = async (name) => {
    const start = builds();
    for (let i = 0; i < 50; i++) { app.recv({ type: 'state', runId, status: 'running', steps: [], totalCostUsd: i }); await app.settle(1); }
    assert.equal(builds() - start, 0, name);
  };
  await states('Runs');
  app.go('new');
  await app.settle(8);
  await states('another page');
  click($('#topnav-activity'));
  await states('Activity open');
  click($('#topnav-activity'));
});

test('a History row that a frame changes shows the change at once, in the list and in Activity', async () => {
  const runId = await withLongHistory();
  const recent = () => [...app.document.querySelectorAll('#activity-pop .activity-recent-t')].map((n) => n.textContent);
  click($('#topnav-activity'));
  assert.ok(recent().includes('Finished 0 finished'), recent().join(' | '));
  app.recv({ type: 'title', runId, pipelineId: 'h0', title: 'Renamed' });
  assert.ok(recent().includes('Renamed finished'), recent().join(' | '));
  click($('#topnav-activity'));

  // A pull request with failing checks needs you, and one a fix run works on does not.
  const { token } = JSON.parse(app.calls.filter((c) => c.url.endsWith('/api/history/pr')).at(-1).opts.body);
  const pr = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'OPEN', checks: { state: 'failing', total: 2, failed: 1, pending: 0 } };
  app.recv({ type: 'history-pr', token, items: [{ projectKey: KEY, id: 'h1', pr }] });
  assert.equal(badge(), 'needs 1');
  app.recv({ type: 'pr-watch-changed', projectKey: KEY, pipelineId: 'h1', memberKey: null, fixing: true });
  assert.equal(badge(), 'live 1');
  app.recv({ type: 'pr-watch-changed', projectKey: KEY, pipelineId: 'h1', memberKey: null, fixing: false });
  assert.equal(badge(), 'needs 1');
});

test('a log line that changes which runs the tab holds still moves the badge at once', async () => {
  const runId = await withLongHistory();

  log(app.uid());
  assert.equal(badge(), 'live 2', 'the first frame of a run this tab did not know');

  // The resumed run is known first, and its older copy turns paused after: the resumed run's next log line drops it.
  const pipelineId = app.uid('p');
  const old = app.uid(), resumed = app.uid();
  app.recv({ type: 'hello', runs: [run(runId), run(old, { pipelineId }), run(resumed, { pipelineId })] });
  app.recv({ type: 'state', runId: old, id: pipelineId, status: 'paused', steps: [] });
  assert.equal(badge(), 'needs 1', 'precondition: the older copy counts as paused');
  log(resumed);
  assert.equal(badge(), 'live 3', 'the paused copy is gone, and so is the amber number');
});

test('an agent generation that ended while the socket was down leaves the badge at the next hello', async () => {
  const runId = await withLongHistory();
  const gen = run(app.uid(), { title: 'agent: Reviewer', projectDir: null, kind: 'agentgen' });
  app.recv({ type: 'hello', runs: [run(runId), gen] });
  assert.equal(badge(), 'live 2', 'precondition: the generation is counted');
  app.recv({ type: 'hello', runs: [run(runId), gen] });
  assert.equal(badge(), 'live 2', 'one the server still lists goes on');
  // The server leaves a finished generation out of its list.
  app.recv({ type: 'hello', runs: [run(runId)] });
  assert.equal(badge(), 'live 1');
  app.recv({ type: 'hello', runs: [] });
  assert.equal(badge(), 'live 1', 'a run a hello leaves out stays: only a generation has no other end');
});

test('a Pause the server refused because the run is paused already moves the badge, with no frame after it', async () => {
  const runId = await withLongHistory();
  await app.fresh({ fetchHandler: (url) => (url.endsWith('/api/pause') ? ok({ error: 'cannot pause in the current state', code: 'CANNOT_PAUSE', status: 'paused' }, 400) : historyFetch(url)) });
  app.recv({ type: 'hello', runs: [run(runId)] });
  assert.equal(badge(), 'live 1');
  await app.window.__np.pauseRun(runId);
  assert.equal(badge(), 'needs 1');
});

test('a pull request found for one History row shows on its row', async () => {
  await withLongHistory();
  const row = () => $('#runs-list a.runs-row[data-pipeline-id="h0"]');
  assert.equal(row().querySelector('.runs-pr'), null, 'precondition: no pull request yet');
  const { token } = JSON.parse(app.calls.filter((c) => c.url.endsWith('/api/history/pr')).at(-1).opts.body);
  app.recv({ type: 'history-pr', token, done: true, items: [{ projectKey: KEY, id: 'h0', pr: { number: 7, url: 'https://github.com/o/r/pull/7', state: 'OPEN' } }] });
  await app.settle();
  assert.ok(row().querySelector('.runs-pr'), 'the row shows it');
});

const paths = () => app.calls.map((c) => c.url.split('?')[0]);
const count = (path) => paths().filter((p) => p === path).length;

test('a save in another tab costs the Runs page one settings read, and no card its own read', async () => {
  await withLongHistory();
  app.calls.length = 0;
  app.recv({ type: 'settings-changed' });
  await app.settle(8);
  assert.equal(count('/api/settings'), 1);
  // What the page itself shows: the update mark, the spend, the Away row. And the guide, a quarter of a second after a run
  // ended: in a test above.
  const shown = new Set(['/api/onboarding', '/api/settings', '/api/app/version', '/api/app/update', '/api/budget', '/api/openrouter/free-daily', '/api/away-mode']);
  assert.deepEqual(paths().filter((p) => !shown.has(p)), [], 'no Settings card reads anything');

  app.calls.length = 0;
  app.go('settings/general');
  await app.settle(8);
  for (const path of ['/api/settings', '/api/security/posture', '/api/extension/pairings', '/api/ask/models']) {
    assert.ok(count(path) >= 1, `opening Settings reads its cards: ${path}`);
  }
});

test('a save in another tab shows at once on a page that is not Settings', async () => {
  let saved = {};
  await app.fresh({ hash: 'new', fetchHandler: (url) => (url.endsWith('/api/settings') ? ok(saved) : null) });
  const change = async (next) => { saved = next; app.recv({ type: 'settings-changed' }); await app.settle(8); };
  const root = app.document.documentElement;
  const link = () => $('.mem-model-link a').getAttribute('href');

  await change({ theme: 'light', uiLevel: 'simple', keepAwake: true, box: 'native', runEngine: 'claude' });
  assert.equal(root.dataset.level, 'simple');
  app.calls.length = 0;
  await change({
    theme: 'dark', uiLevel: 'expert', keepAwake: false, box: 'hosted', runEngine: 'codex', chatLinksInPanel: false,
    screensaver: { enabled: true, idleMinutes: 20 }, chat: { summariseCommands: false },
    actions: { portLow: 3000, portHigh: 3010 }, actionsGate: { previewPorts: 'range' },
  });
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.dataset.level, 'expert');
  assert.equal($('#acct-keepawake').getAttribute('aria-checked'), 'false', 'the account menu');
  assert.equal(worcaBox(), 'hosted');
  assert.equal(link(), '#models/jobs/helpers/codex', 'Settings › Memory reads no settings when it opens');
  assert.equal(count('/api/app/version'), 1, 'the update mark in the sidebar');
  assert.equal(count('/api/budget'), 1, 'the spend in the account corner');
  assert.deepEqual(app.window.__np.sharedPrefs(), {
    screensaver: { enabled: true, idleMinutes: 20 }, chatSummaries: false, chatLinks: false,
    previewPorts: { range: true, low: 3000, high: 3010 }, runEngine: 'codex',
  });
});

test('a failed settings read in the background leaves the page as it is', async () => {
  let status = 200;
  await app.fresh({ hash: 'new', fetchHandler: (url) => (url.endsWith('/api/settings') ? ok(status === 200 ? { theme: 'dark', keepAwake: false } : { error: 'disk full' }, status) : null) });
  app.recv({ type: 'settings-changed' });
  await app.settle(8);
  assert.equal(app.document.documentElement.dataset.theme, 'dark');
  status = 500;
  app.recv({ type: 'settings-changed' });
  await app.settle(8);
  assert.equal(app.document.documentElement.dataset.theme, 'dark');
  assert.equal($('#acct-keepawake').getAttribute('aria-checked'), 'false');
});

test('one settings load reads the model list once for both of its pickers', async () => {
  await app.fresh({ hash: 'settings/runs' });
  await app.settle(8);
  app.calls.length = 0;
  app.recv({ type: 'settings-changed' });
  await app.settle(8);
  assert.equal(count('/api/config'), 2, 'the setup summary reads it, and the Away and workspace scan pickers share one read');
});
