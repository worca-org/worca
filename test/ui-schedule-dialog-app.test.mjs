import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { waitFor } from './helpers/wait.mjs';

const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const PROJECTS = [{ name: 'svc-iam', path: '/a/svc-iam', exists: true }, { name: 'web', path: '/a/web', exists: true }];
const summary = (o = {}) => ({ target: 'project', workflowId: 'wf_default', prompt: 'Do it.', source: null, sourceBranch: null, mock: false, ...o });
const ticket = (id, o = {}) => ({ id, kind: 'once', scheduleId: null, title: `Run ${id}`, projectDir: '/a/svc-iam', workspaceId: null, runAt: iso(Date.now() + 100 * MIN),
  status: 'scheduled', ifMissed: 'run', graceMin: 360, after: null, resumePipelineId: null, summary: summary(), ...o });
const series = (id, o = {}) => ({ id, kind: 'recurring', title: `Series ${id}`, projectDir: '/a/svc-iam', workspaceId: null,
  rule: { freq: 'daily', interval: 1, time: '02:00', tz, anchor: '2026-01-01', end: { type: 'never' } }, overlap: 'skip', maxFailures: 3, failureStreak: 0,
  ifMissed: 'run', graceMin: 360, status: 'active', pauseReason: null, runsCount: 4, nextRunAt: iso(Date.now() + 5 * 3600_000), lastRun: null, summary: summary(), ...o });
const WORKFLOWS = [{ id: 'wf_default', name: 'Default' }, { id: 'wf_memory_defrag', name: 'Memory defragment' }, { id: 'wf_saved', name: 'Saved by Chat', origin: 'auto' },
  { id: 'wf_plain', name: 'Plain saved' }];

const box = {};
const resetBox = () => Object.assign(box, {
  schedules: [series('sch_a')], tickets: [ticket('tk_a')], options: [], runAnswers: [], runBodies: [], patches: [], refused: false, asked: [], runs: [],
  workflowsHeld: null, settingsHeld: null, workspaces: [], projects: null,
});
resetBox();

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
function handler(url, opts = {}) {
  const path = url.split('?')[0];
  const method = opts.method || 'GET';
  if (path === '/api/projects' && method === 'GET') return json({ projects: box.projects || PROJECTS });
  if (path === '/api/workflows' && method === 'GET') return box.workflowsHeld ? box.workflowsHeld.then(() => json({ workflows: WORKFLOWS })) : json({ workflows: WORKFLOWS });
  if (path === '/api/settings' && method === 'GET' && box.settingsHeld) return box.settingsHeld.then(() => json({}));
  if (path === '/api/workspaces' && method === 'GET') return json({ workspaces: box.workspaces });
  if (path === '/api/schedules' && method === 'GET') {
    return json({ schedules: box.schedules, tickets: box.tickets, chains: [], stoppedChains: [],
      counts: { scheduled: box.tickets.length, missed: 0, recurring: box.schedules.length }, defaults: { graceMin: 360, ifMissed: 'run', maxFailures: 3 } });
  }
  if (path === '/api/schedules/history') return json({ starts: [] });
  if (path === '/api/schedules/after-candidates') { box.asked.push(url); return json({ runs: box.runs, tickets: [], options: box.options }); }
  if (method === 'PATCH' && path.startsWith('/api/schedules/')) { box.patches.push([path, JSON.parse(opts.body)]); return box.refused ? json({ error: 'the disk is full' }, 500) : json({ ok: true }); }
  if (path === '/api/run' && method === 'POST') {
    box.runBodies.push(JSON.parse(opts.body));
    const [body, status] = box.runAnswers.shift() || [{ runId: 'tk_new', status: 'scheduled' }, 202];
    return body === 'unreachable' ? Promise.reject(new TypeError('Failed to fetch')) : json(body, status);
  }
  return null;
}

const realDOMParser = globalThis.DOMParser;
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: handler, setup: (window) => { globalThis.DOMParser = window.DOMParser; } });
after(() => { globalThis.DOMParser = realDOMParser; });
beforeEach(() => { resetBox(); });

const doc = () => app.document;
const dialog = () => doc().getElementById('schedule-dialog');
const q = (sel) => dialog()?.querySelector(sel) || null;

function type(node, value, ev = 'input') {
  node.value = value;
  node.dispatchEvent(new app.window.Event(ev, { bubbles: true }));
}
function onceTomorrow() {
  const t = new Date(Date.now() + 86_400_000);
  q('[data-preset="once"]').click();
  type(q('#sx-ns-date'), `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`);
  type(q('#sx-ns-date-time'), '02:00');
}
const CHANGED = { rule: { freq: 'weekly', interval: 1, weekdays: ['tu', 'fr'], times: ['06:15', '18:45'], tz: 'Asia/Tokyo', anchor: 'today', end: { type: 'count', count: 9 } }, overlap: 'queue', maxFailures: 0, ifMissed: 'run', graceMin: 60 };
function changeEveryRule() {
  q('[data-preset="weekly"]').click();
  for (const day of ['tu', 'fr', 'mo']) q(`[data-day="${day}"]`).click();
  q('.sx-ns-more').click();
  type(q('#sx-ns-times'), '06:15, 18:45');
  q('.sx-ns-change').click();
  q('.sx-ns-tz-change').click();
  type(q('#sx-ns-tz'), 'Asia/Tokyo'); type(q('#sx-ns-tz'), 'Asia/Tokyo', 'change');
  for (const [id, value] of [['missed', 'run'], ['grace', '60'], ['overlap', 'queue'], ['end', 'count']]) type(q(`#sx-ns-${id}`), value, 'change');
  type(q('#sx-ns-maxfail'), '0'); type(q('#sx-ns-count'), '9');
}
const today = (rule) => { assert.match(rule.anchor, /^\d{4}-\d{2}-\d{2}$/); return { ...rule, anchor: 'today' }; };
async function savedTwice(sent, want) {
  q('.sx-ns-ok').click();
  await app.settle(20);
  assert.match(q('.sx-ns-err').textContent, /the disk is full/);
  box.refused = false;
  q('.sx-ns-ok').click();
  await app.settle(20);
  assert.deepEqual(sent(), [want, want]);
  assert.equal(dialog(), null, 'the dialog closed');
}
const sheet = (sel) => doc().querySelector(`#schedule-modal ${sel}`);
async function press(key, act) {
  app.go(`schedules/${key}`);
  const button = () => doc().querySelector(`.sx-row[data-key="${key}"] [data-act="${act}"]`);
  await waitFor(button);
  await app.settle(20);
  button().click();
  await waitFor(() => dialog() || sheet('.sched-ok'));
}
async function openNew() {
  app.go('new/schedule');
  await app.settle(12);
  assert.ok(dialog(), 'the dialog opened');
}

test('Schedule, Edit and Change send the task, the target and every rule that the person set, and say when they were refused', async () => {
  box.tickets = [ticket('tk_a'), ticket('tk_new', { title: 'Nightly deps' })];
  await openNew();
  type(q('#sx-ns-task'), 'Upgrade deps');
  type(q('#sx-ns-project'), 'p:/a/web', 'change');
  type(q('#sx-ns-workflow'), 'wf_default', 'change');
  onceTomorrow();
  q('.sx-ns-ok').click();
  await app.settle(20);
  assert.equal(box.runBodies.length, 1);
  const body = box.runBodies[0];
  assert.deepEqual(Object.keys(body).sort(), ['graceMin', 'ifMissed', 'projectDir', 'prompt', 'scheduledFor', 'workflowId']);
  assert.equal(body.prompt, 'Upgrade deps');
  assert.equal(body.workflowId, 'wf_default');
  assert.equal(body.projectDir, '/a/web');
  assert.equal(new Date(body.scheduledFor).getHours(), 2);
  assert.equal(body.ifMissed, 'run');
  assert.equal(body.graceMin, 360);
  assert.equal(dialog(), null, 'the dialog closed');
  assert.equal(app.window.location.hash, '#schedules/t:tk_new');

  box.runAnswers.push([{ runId: 'tk_occ', status: 'scheduled', scheduleId: 'sch_new' }, 202]);
  box.schedules = [series('sch_a'), series('sch_new', { title: 'Nightly deps' })];
  await openNew();
  type(q('#sx-ns-task'), 'Nightly deps');
  q('[data-preset="daily"]').click();
  q('.sx-ns-ok').click();
  await app.settle(20);
  assert.equal(box.runBodies.length, 2);
  assert.equal(box.runBodies[1].repeat.rule.freq, 'daily');
  assert.equal(box.runBodies[1].projectDir, '/a/svc-iam', 'the first project when New run has none picked');
  assert.equal('sourceFromPrevious' in box.runBodies[1], false);
  assert.equal(app.window.location.hash, '#schedules/s:sch_new');

  box.workspaces = [{ id: 'wks-all-1', name: 'All', projectPaths: ['/a/svc-iam', '/a/web'], projectKeys: ['a', 'b'], exists: [true, true] }];
  box.runAnswers.push([{ error: 'the disk is full' }, 500], [{ runId: 'tk_occ', status: 'scheduled', scheduleId: 'sch_new' }, 202]);
  await openNew();
  type(q('#sx-ns-task'), 'Weekly deps');
  type(q('#sx-ns-project'), 'w:wks-all-1', 'change');
  type(q('#sx-ns-workflow'), 'wf_plain', 'change');
  changeEveryRule();
  const want = { prompt: 'Weekly deps', workspaceId: 'wks-all-1', workflowId: 'wf_plain', repeat: { rule: CHANGED.rule, overlap: CHANGED.overlap, maxFailures: 0 }, ifMissed: 'run', graceMin: 60 };
  await savedTwice(() => box.runBodies.slice(2).map((b) => ({ ...b, repeat: { ...b.repeat, rule: today(b.repeat.rule) } })), want);

  box.refused = true;
  await press('s:sch_a', 'edit');
  changeEveryRule();
  await savedTwice(() => box.patches.map(([path, b]) => ({ path, ...b, rule: today(b.rule) })), { path: '/api/schedules/sch_a', ...CHANGED });

  box.refused = true;
  box.runs = [{ pipelineId: 'p-1', title: 'Before', status: 'running' }, { pipelineId: 'p-2', title: 'Other', status: 'running' }];
  await checkRows([
    { name: 'another time', change: () => {
      const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      sheet('.sched-tz-change').click();
      type(sheet('#sched-tz'), 'Asia/Tokyo', 'change');
      type(sheet('#sched-date'), day); type(sheet('#sched-time'), '05:20');
      type(sheet('#sched-missed'), 'run', 'change'); type(sheet('#sched-grace'), '60', 'change');
      return { scheduledFor: new Date(`${day}T05:20:00+09:00`).toISOString(), ifMissed: 'run', graceMin: 60 };
    } },
    { name: 'after another run, however it ends', change: async () => {
      sheet('[data-kind="after"]').click();
      await waitFor(() => sheet('#sched-after option'));
      type(sheet('#sched-after'), 'pipeline:p-2', 'change'); sheet('#sched-after-any').click();
      return { after: { kind: 'pipeline', id: 'p-2', title: 'Other' }, afterPolicy: 'any' };
    } },
  ].map(({ name, change }) => ({ name, run: async () => {
    box.patches = [];
    await press('t:tk_a', 'change');
    const want = await change();
    sheet('.sched-ok').click();
    await app.settle(20);
    assert.deepEqual(box.patches, [['/api/schedules/tk_a', want]]);
    assert.match(doc().querySelector('#toasts').textContent, /the disk is full/);
  } })));
});
