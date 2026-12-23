// test/ui-runs-modules.test.mjs — the parts of the Runs page on a host of their own: what each does with what it is handed, and
// that two of them on one page of code keep apart. The page they make together is pinned by the tests that boot the app.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, CUT_OFF, LOST } from './helpers/fake-host.mjs';
import { ACK_RUNS_KEY, createRunStore } from '../ui/public/runs/run-store.mjs';
import { createParkedCopies, finishedResumeRefusal } from '../ui/public/runs/parked-copies.mjs';
import { createLastRun } from '../ui/public/runs/last-run.mjs';
import { createLogPane } from '../ui/public/runs/log-pane.mjs';
import { createQuestionPanel } from '../ui/public/runs/question-panel.mjs';
import { createResumeEngine } from '../ui/public/runs/resume-engine.mjs';
import { createRunItems } from '../ui/public/runs/run-items.mjs';
import { createRunsBulk } from '../ui/public/runs/runs-bulk.mjs';
import { createGroupPane } from '../ui/public/runs/group-pane.mjs';
import { createRunsView } from '../ui/public/runs/runs-page.mjs';

const page = usePage({ beforeEach, afterEach });
const memory = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

const storeOf = (over = {}) => {
  const d = page.deps({ state: { selectedRunId: '' }, localStorage: memory(), runDetailState: {}, inRunsView: () => true,
    alertRun: (r) => r.runId, applyServerStatus: (r, s) => { r.status = s; }, ...over });
  return { ...createRunStore(d), asked: d.names, deps: d.deps };
};

test('the run store: one record per run, the older parked copy leaves, an acknowledged run stays acknowledged', () => {
  const s = storeOf();
  const old = s.upsertRun({ runId: 'a', pipelineId: 'p1', status: 'paused', title: 'Fix it' });
  assert.equal(s.upsertRun({ runId: 'a', title: undefined, tags: ['web'] }), old, 'the same record');
  assert.deepEqual([old.title, old.tags], ['Fix it', ['web']], 'an unsaid field keeps what is known');
  assert.equal(s.supersedesParkedCopy('b', 'p1'), true);
  s.upsertRun({ runId: 'b', pipelineId: 'p1', status: 'running' });
  assert.deepEqual([...s.runs.keys()], ['b'], 'the resumed run takes the place of its parked copy');
  assert.ok(s.asked().includes('alerts.onResolved'));
  s.upsertRun({ runId: 'c', pipelineId: 'p2', status: 'interrupted' });
  assert.equal(s.dropParkedRuns((r) => r.pipelineId === 'p2'), 1);
  s.markLingering('b'); s.acknowledgeRun('b'); s.markLingering('b');
  assert.deepEqual([[...s.lingering], JSON.parse(s.deps.localStorage.getItem(ACK_RUNS_KEY))], [[], ['b']]);
  const other = storeOf();
  assert.deepEqual([other.runs.size, other.acknowledged.size, other.helloSeeded], [0, 0, false], 'another store knows none of it');
});

test('dropped with its archived run: parked and ended copies, never one that still works unless any status is asked for', () => {
  const s = storeOf();
  for (const status of ['paused', 'interrupted', 'done', 'stopped', 'error', 'running', 'pausing', 'starting']) s.upsertRun({ runId: status, pipelineId: `p-${status}`, status });
  assert.equal(s.dropParkedRuns(() => true), 5);
  assert.deepEqual([...s.runs.keys()], ['running', 'pausing', 'starting']);
  assert.equal(s.dropParkedRuns((r) => r.runId === 'starting', { anyStatus: true }), 1);
});

test('parked copies: a fresh History list ends the copies whose row has ended, with the row\'s own time, and no other', () => {
  const runs = new Map(); const historyCache = { historyLoading: false, historyAll: [] };
  const copy = (runId, status, more = {}) => runs.set(runId, { runId, pipelineId: `p-${runId}`, status, pauseReason: 'error', _finished: true, ...more });
  const { deps, asked } = page.deps({ runs, historyCache, inRunsView: () => true, alertRun: (r) => r.runId, finishRun: (r, status) => { r.status = status; r.finishedAtMs = 1; } });
  const c = createParkedCopies({ deps });
  copy('a', 'paused'); copy('b', 'interrupted'); copy('c', 'paused', { resumePending: true }); copy('d', 'running'); copy('e', 'paused'); copy('f', 'paused');
  const rows = [null, ...['a', 'b', 'c', 'd'].map((id) => ({ id: `p-${id}`, status: 'stopped', mtime: id === 'a' ? 77 : 0 })), { id: 'p-e', status: 'paused' }];
  assert.equal(c.settleParkedFromHistory(rows), 2, 'f is not listed: absence proves nothing');
  assert.deepEqual([...runs.values()].map((r) => r.status), ['stopped', 'stopped', 'paused', 'running', 'paused', 'paused']);
  assert.deepEqual([runs.get('a').finishedAtMs, runs.get('b').finishedAtMs, runs.get('a').pauseReason], [77, 1, null]);
  assert.equal(asked.filter((x) => x[0] === 'loadHistoryView').length, 1, 'one reload for the batch');
  assert.equal(c.settleParkedFromHistory(rows), 0);
});

test('parked copies: the History rows in hand can be outdated by a parked row, a removed pipeline, a stale copy or a load on its way', () => {
  const runs = new Map(); const historyCache = { historyLoading: false, historyAll: [null, { id: 'p1', status: 'done' }] };
  const c = createParkedCopies({ deps: page.deps({ runs, historyCache }).deps });
  assert.equal(c.historyMayBeOutdated(), false);
  assert.equal(c.historyMayBeOutdated(new Set(['p1'])), true, 'a row of a removed pipeline');
  runs.set('r', { runId: 'r', pipelineId: 'p1', status: 'paused' });
  assert.equal(c.historyMayBeOutdated(), false, 'this server knows the run: its own frames come');
  runs.get('r').staleBoot = true;
  assert.equal(c.historyMayBeOutdated(), true);
  runs.clear(); historyCache.historyLoading = true;
  assert.equal(c.historyMayBeOutdated(), true);
  historyCache.historyLoading = false; historyCache.historyAll = [{ id: 'p2', status: 'interrupted' }];
  assert.deepEqual([c.historyMayBeOutdated(), c.parkedInHistory('p2'), c.parkedInHistory('p1')], [true, true, false]);
});

test('a Resume refused because the run has finished names its end; any other refusal names none', () => {
  const said = (status) => ({ error: `pipeline is "${status}", not resumable` });
  assert.deepEqual([finishedResumeRefusal(said('stopped'), 400), finishedResumeRefusal(said('done'), 409)], ['stopped', 'done']);
  for (const [data, status] of [[said('running'), 409], [said('done'), 500], [null, 400], [{ error: 'taken' }, 409]]) assert.equal(finishedResumeRefusal(data, status), '');
});

test('the last run: reopened live while this tab knows it, saved after that, and forgotten with its run', () => {
  const runs = new Map(); const runStore = { helloSeeded: false };
  let standing = 'here';
  const { deps } = page.deps({ localStorage: memory(), runs, runStore, savedRunStanding: () => standing, historyKeyForRun: () => 'k1' });
  const last = createLastRun({ deps });
  assert.equal(last.rememberedRunHash(), '');
  runs.set('r1', { runId: 'r1', pipelineId: 'p1' });
  last.rememberOpenRun('r1');
  assert.equal(last.rememberedRunHash(), 'running/r1');
  runs.delete('r1'); runStore.helloSeeded = true;
  assert.equal(last.rememberedRunHash(), 'history/k1/p1');
  standing = 'gone';
  assert.equal(last.rememberedRunHash(), '');
  assert.equal(last.readLastRun(), null);
  last.rememberRun({ pipelineId: 'p2' }); last.forgetRemovedRuns(['p9']);
  assert.ok(last.readLastRun());
  last.forgetRemovedRuns(['p2']);
  assert.equal(last.readLastRun(), null);
});

test('the log pane: keeps the newest lines only, and tells the page of the open run', () => {
  const open = { logLines: [] };
  const paneOf = (maxLogLines) => { const d = page.deps({ localStorage: memory(), maxLogLines, rdOpenRun: () => open }); return { ...createLogPane(d), asked: d.names }; };
  const a = paneOf(2); const b = paneOf(5);
  for (const text of ['one', null, 'two', 'three']) a.onLog(open, { text, level: 'info' });
  assert.deepEqual(open.logLines.map((l) => l.text), ['two', 'three']);
  assert.equal(a.asked().filter((n) => n === 'rdAppendLogFrame').length, 3);
  const quiet = { logLines: [] };
  for (let i = 0; i < 4; i++) b.onLog(quiet, { text: `${i}` });
  assert.equal(quiet.logLines.length, 4, 'each pane has its own limit');
  assert.deepEqual(b.asked(), [], 'a run that is not on screen paints nothing');
  const el = page.body('<div id="log"></div>').firstElementChild;
  for (const text of ['<b>x</b>', 'y', 'z']) a.appendLogRec(el, { text, level: 'info', source: 'plan' }, null);
  assert.equal(el.querySelector('b'), null, 'a line is text');
  a.trimLogDom(el);
  assert.deepEqual([...el.querySelectorAll('.log-msg')].map((n) => n.textContent), ['y', 'z']);
});

test('the question panel: an answer is sent once; a refusal and a lost answer say so on every panel of the run', async () => {
  page.body('<section id="s"><div class="qpanel"><button data-qpanel-submit>Answer</button></div></section>');
  const run = { runId: 'r1', status: 'running', pendingQuestion: { id: 'q1', kind: 'clarify' }, logLines: [] };
  const d = page.deps({ runDetailState: { screen: page.$('#s'), runId: 'r1' } });
  const panel = createQuestionPanel(d);
  const line = () => page.$('[data-answer-err]')?.textContent;
  page.answers['POST /api/answer'] = LOST;
  assert.equal(await panel.postAnswer(run, { a: 1 }), false);
  assert.equal(line(), 'It may not have been sent: the server could not be reached');
  assert.deepEqual([page.$('button').disabled, run._answering], [false, false], 'it can be sent again');
  page.answers['POST /api/answer'] = { status: 409, body: { error: 'too late' } };
  await panel.postAnswer(run, { a: 1 });
  assert.equal(line(), 'Not sent: too late');
  page.answers['POST /api/answer'] = {};
  assert.equal(await panel.postAnswer(run, { a: 1 }), true);
  assert.equal(await panel.postAnswer(run, { a: 1 }), false, 'the second press sends nothing');
  assert.equal(line(), undefined);
  assert.deepEqual([page.$('button').disabled, page.calls.length], [true, 3]);
  let why = '';
  await panel.postAnswer({ ...run, _answering: false, _finished: true }, {}, { onFail: (r) => { why = r; } });
  assert.equal(why, 'this run is over');
  // A card of its own words both: a reason it was refused, or one it got no reply for.
  const step = (answer) => { run._answering = false; page.answers['POST /api/answer'] = answer; return panel.stepPost(run, { a: 1 }); };
  assert.deepEqual(await step(LOST), { lost: 'the server could not be reached' });
  assert.equal(await step({ status: 409, body: { error: 'too late' } }), 'too late');
  assert.equal(await step({}), true);
  assert.notEqual(createQuestionPanel(page.deps({ runDetailState: {} })).CHAT_QPANELS, panel.CHAT_QPANELS, 'each page holds its own chat panels');
});

test('resume on another harness asks first; the run\'s own harness just resumes', async () => {
  const runs = new Map([['r1', { runEngine: 'claude' }]]);
  const pageOf = (yes) => { const d = page.deps({ runs, confirmModal: async () => yes }); return { ...createResumeEngine(d), asked: d.asked }; };
  const a = pageOf(true); const b = pageOf(false);
  await a.resumeRunOnEngine('r1', 'btn', 'claude'); await a.resumeRunOnEngine('r1', 'btn', 'codex'); await a.resumeRunOnEngine('none', 'btn', 'codex');
  assert.deepEqual(a.asked, [['resumeRunFromCard', 'r1', 'btn'], ['resumeRunFromCard', 'r1', 'btn', { engine: 'codex' }]]);
  await b.resumeRunOnEngine('r1', 'btn', 'codex');
  assert.deepEqual(b.asked, []);
});

const uiOf = (rows = []) => ({ memos: new Map(), rowsByKey: new Map(rows.map((r) => [r.key, r])), sel: new Map(), selecting: false });

test('run rows: a run belongs to its saved project first, then its workspace, then its folder', () => {
  const itemsOf = (historyAll) => createRunItems(page.deps({ runsUi: uiOf(), historyCache: { historyAll },
    state: { projects: [{ key: 'k2', path: '/w/site', name: 'Site' }], workspaces: [{ id: 'w1', name: 'All' }] } }));
  const a = itemsOf([{ id: 'p1', projectKey: 'k9', projectName: 'Old name' }]);
  assert.equal(a.runsGroupFor({ pipelineId: 'p1', projectDir: '/w/site' }).key, 'k9');
  assert.deepEqual(a.runsGroupFor({ projectDir: '/w/site' }), { key: 'k2', name: 'Site' });
  assert.deepEqual(a.runsGroupFor({ workspaceId: 'w1' }), { key: 'workspaces/w1', name: 'All' });
  assert.deepEqual(a.runsGroupFor({ projectDir: '/tmp/x/' }), { key: 'dir:/tmp/x/', name: 'x' });
  assert.equal(a.runsGroupFor({ workMode: 'none' }).name, 'No project');
  assert.equal(itemsOf(null).runsGroupFor({ pipelineId: 'p1' }).name, '(unknown project)', 'before History answered');
  const memo = a.memoFor('p1'); memo.x = 1;
  assert.equal(a.memoFor('p1'), memo);
  assert.deepEqual(itemsOf([]).memoFor('p1'), {});
});

test('several runs at once: what is gone leaves, and a lost answer keeps the ticks', async () => {
  const targets = [{ kind: 'pipeline', pipelineId: 'p1', title: 'One', status: 'done' }];
  const bulkOf = () => { const runsUi = { ...uiOf(), sel: new Map([['k', 1]]), selecting: true }; const d = page.deps({ state: {}, runsUi, histDetailState: null, historyCache: {}, confirmModal: async () => true }); return { ...createRunsBulk({ host: {}, deps: d.deps }), runsUi, asked: d.names }; };
  const lost = bulkOf(); const ok = bulkOf();
  page.answers['POST /api/runs/bulk'] = LOST;
  await lost.runBulkAction('delete', targets);
  assert.equal(page.calls.length, 1);
  assert.equal(lost.runsUi.sel.size, 1);
  assert.ok(!lost.asked().includes('dropParkedRuns'));
  page.answers['POST /api/runs/bulk'] = { done: [{ id: 'p1' }], cancelled: [], skipped: [] };
  await ok.runBulkAction('delete', targets);
  assert.deepEqual([ok.runsUi.sel.size, ok.runsUi.selecting], [0, false]);
  assert.deepEqual(['dropParkedRuns', 'forgetRemovedRuns', 'reloadRunsHistory', 'paintRunsList'].filter((n) => !ok.asked().includes(n)), []);
});

test('Archive from the list asks when a run holds Folder changes nobody applied: a row, a member of a group, and a run no list has yet', async () => {
  const done = (pipelineId, title) => ({ id: pipelineId, pipelineId, title, state: 'ready', status: 'done' });
  const copy = (state) => ({ branch: { workMode: 'folder', copyDir: '/r/copy', changes: { state } } });
  const live = { fresh: copy('pending'), settled: copy('applied') };
  const asked = [];
  const d = page.deps({ state: {}, runsUi: uiOf(), histDetailState: null, confirmModal: async (x) => { asked.push(x.message); return false; }, latestPipelineRun: (id) => live[id] || null,
    historyCache: { historyAll: [{ id: 'kept', unappliedCopy: true }, { id: 'plain' }, { id: 'loose', projectKey: 'no-project-00000000', unappliedCopy: true }], historyArchived: [{ id: 'cut', unappliedCopy: true }] } });
  const { runBulkAction } = createRunsBulk({ host: {}, deps: d.deps });
  page.answers['POST /api/runs/bulk'] = { done: [], cancelled: [], skipped: [] };
  const lost = (...names) => `${names.length === 1 ? '1 run holds' : `${names.length} runs hold`} changes that were not applied to your folder; they are deleted for good: ${names.join(', ')}.`;
  await runBulkAction('archive', [done('plain', 'Plain'), done('kept', 'Kept')]);
  await runBulkAction('archive', [{ id: 'g', title: 'Group', groupId: 'g', groupKind: 'user', members: [done('plain', 'Plain'), done('kept', 'Kept'), done('fresh', 'Fresh')] }]);
  await runBulkAction('archive', [done('cut', 'Cut short')]);
  await runBulkAction('archive', [done('loose', 'No project')]);
  assert.deepEqual(asked, [lost('Kept'), lost('Kept', 'Fresh'), lost('Cut short'), '1 run holds files that are nowhere else; they are deleted for good: No project.']);
  assert.equal(page.calls.length, 0, 'Cancel sends nothing');
  await runBulkAction('archive', [done('plain', 'Plain'), done('settled', 'Settled')]);
  assert.deepEqual([asked.length, page.calls.length], [4, 1], 'nothing is lost: no question');
});

test('Archive and Delete send what the person saw: a run that was skipped stays out of it, and the toast says what stayed', async () => {
  page.body('<div id="toasts"></div>');
  const run = (pipelineId, title, more = {}) => ({ id: pipelineId, pipelineId, title, state: 'ready', status: 'done', ...more });
  const historyAll = [{ id: 'kept', status: 'done', unappliedCopy: true }];
  const d = page.deps({ state: {}, runsUi: { ...uiOf(), sel: new Map() }, histDetailState: null, historyCache: { historyAll }, latestPipelineRun: () => null,
    confirmModal: async () => { historyAll.push({ id: 'going', status: 'done', unappliedCopy: true }); return true; } });   // it ends while the question is up
  const { runBulkAction } = createRunsBulk({ host: {}, deps: d.deps });
  page.answers['POST /api/runs/bulk'] = { done: [{ id: 'kept', title: 'Kept', warnings: ['kept worca-cc/x: it has moved since the run was archived'] }], cancelled: [], skipped: [{ id: 'late', title: 'Late', reason: 'it holds changes that were not applied' }] };
  await runBulkAction('delete', [run('kept', 'Kept'), run('late', 'Late'), run('going', 'Still going', { state: 'working', status: 'running' })]);
  const ref = (pipelineId) => ({ pipelineId, runId: null, ticketId: null });
  assert.deepEqual(page.calls.at(-1).body, { action: 'delete', targets: [ref('kept'), ref('late')], groups: [], unapplied: ['kept'] });
  assert.equal(page.$('#toasts .td').textContent, 'Skipped 2: Still going (still running; stop it first), Late (it holds changes that were not applied). Kept: kept worca-cc/x: it has moved since the run was archived.');
});

test('the group page: a failed load keeps the groups it has, and says so', async () => {
  const paneOf = () => { const state = { runGroups: [{ id: 'g1' }] }; const d = page.deps({ state, currentView: () => 'runs', schedulesView: { isLoaded: () => true } }); return { ...createGroupPane({ host: {}, deps: d.deps }), state }; };
  const a = paneOf(); const b = paneOf();
  for (const said of [LOST, { status: 500, body: {} }, CUT_OFF]) {
    page.answers['GET /api/run-groups'] = said;
    Object.assign(a.state, { runGroupsFailed: false, runGroupsLoaded: false });
    await a.loadRunGroups();
    assert.deepEqual([a.state.runGroups.length, a.state.runGroupsFailed, a.state.runGroupsLoaded], [1, true, true], String(said.status ?? said.description));
  }
  page.answers['GET /api/run-groups'] = { groups: [] };
  await b.loadRunGroups();
  assert.deepEqual([b.state.runGroups.length, b.state.runGroupsFailed, a.state.runGroups.length], [0, false, 1]);
  a.GROUP_PAGE.id = 'g1';
  assert.equal(b.GROUP_PAGE.id, '');
});

test('the Runs page: the runs to tick wait for the list; its keys end with the page', () => {
  page.body('<section class="view" data-view="runs"><div id="shell"><ul id="list"></ul></div></section>');
  const viewOf = () => {
    const localStorage = memory(); let yields = 0;
    const d = page.deps({ state: {}, localStorage, runs: new Map(), loadIdSet: () => new Set(), historyCache: { historyAll: [], historyArchived: null },
      pageEscapeYields: () => { yields += 1; return true; }, inRunsView: () => true, router: { listen() {} }, viewer: {}, schedulesView: { chainModel: () => [] } });
    return { ...createRunsView({ host: { runsList: page.$('#list'), runsShell: page.$('#shell') }, deps: d.deps }), localStorage, escapes: () => yields };
  };
  const a = viewOf(); const b = viewOf();
  a.runsUi.sel.toggle?.('k1');
  assert.equal(b.runsUi.sel.size, 0);
  a.openRunsSelected(['p1', '', 'p2']);
  assert.deepEqual([[...a.runsUi.pendingSelect], b.runsUi.pendingSelect], [['p1', 'p2'], null]);
  a.wire(); b.wire();
  const esc = () => page.document.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  esc();
  const before = [a.escapes(), b.escapes()];
  assert.ok(before[0] > 0 && before[1] > 0, 'both pages hear the key');
  a.destroy(); esc();
  assert.deepEqual([a.escapes(), b.escapes()], [before[0], before[1] * 2], 'the ended page hears it no more, the other still does');
});
