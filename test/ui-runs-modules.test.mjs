import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { ACK_RUNS_KEY, createRunStore } from '../ui/public/runs/run-store.mjs';
import { createQuestionPanel } from '../ui/public/runs/question-panel.mjs';
import { createRunsBulk } from '../ui/public/runs/runs-bulk.mjs';
import { BULK_MAX } from '../src/shared/run-bulk.mjs';
import { createRunEvents, onSubagent } from '../ui/public/runs/run-events.mjs';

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
  s.upsertRun({ runId: 'c', pipelineId: 'p2', status: 'interrupted' });
  assert.equal(s.dropParkedRuns((r) => r.pipelineId === 'p2'), 1);
  s.markLingering('b'); s.acknowledgeRun('b'); s.markLingering('b');
  assert.deepEqual([[...s.lingering], JSON.parse(s.deps.localStorage.getItem(ACK_RUNS_KEY))], [[], ['b']]);
});

test('the question panel: an answer is sent once; a refusal and a lost answer say so on every panel of the run', async () => {
  page.body('<section id="s"><div class="qpanel"><button data-qpanel-submit>Answer</button></div></section>');
  const run = { runId: 'r1', status: 'running', pendingQuestion: { id: 'q1', kind: 'clarify' }, logLines: [] };
  const d = page.deps({ runDetailState: { screen: page.$('#s'), runId: 'r1' } });
  const panel = createQuestionPanel(d);
  const line = () => page.$('[data-answer-err]')?.textContent;
  page.answers['POST /api/answer'] = LOST;
  assert.equal(await panel.postAnswer(run, { a: 1 }), false);
  assert.ok(line(), 'the panel says the answer may be lost');
  assert.deepEqual([page.$('button').disabled, run._answering], [false, false], 'it can be sent again');
  page.answers['POST /api/answer'] = { status: 409, body: { error: 'too late' } };
  await panel.postAnswer(run, { a: 1 });
  assert.match(line(), /too late/);
  page.answers['POST /api/answer'] = {};
  assert.equal(await panel.postAnswer(run, { a: 1 }), true);
  assert.equal(await panel.postAnswer(run, { a: 1 }), false, 'the second press sends nothing');
  assert.equal(line(), undefined);
  assert.deepEqual([page.$('button').disabled, page.calls.length], [true, 3]);
  let why = '';
  await panel.postAnswer({ ...run, _answering: false, _finished: true }, {}, { onFail: (r) => { why = r; } });
  assert.deepEqual([Boolean(why), page.calls.length], [true, 3], 'a run that is over gets no answer, and says so');
  const step = (answer) => { run._answering = false; page.answers['POST /api/answer'] = answer; return panel.stepPost(run, { a: 1 }); };
  assert.ok((await step(LOST)).lost);
  assert.equal(await step({ status: 409, body: { error: 'too late' } }), 'too late');
  assert.equal(await step({}), true);
});

const uiOf = (rows = []) => ({ memos: new Map(), rowsByKey: new Map(rows.map((r) => [r.key, r])), sel: new Map(), selecting: false });

test('Archive from the list asks when a run holds Folder changes nobody applied: a row, a member of a group, and a run no list has yet', async () => {
  const done = (pipelineId, title) => ({ id: pipelineId, pipelineId, title, state: 'ready', status: 'done' });
  const copy = (state) => ({ branch: { workMode: 'folder', copyDir: '/r/copy', changes: { state } } });
  const live = { fresh: copy('pending'), settled: copy('applied') };
  const asked = [];
  const d = page.deps({ state: {}, runsUi: uiOf(), histDetailState: null, confirmModal: async (x) => { asked.push(x.message); return false; }, latestPipelineRun: (id) => live[id] || null,
    historyCache: { historyAll: [{ id: 'kept', unappliedCopy: true }, { id: 'plain' }, { id: 'loose', projectKey: 'no-project-00000000', unappliedCopy: true }], historyArchived: [{ id: 'cut', unappliedCopy: true }] } });
  const { runBulkAction } = createRunsBulk({ host: {}, deps: d.deps });
  page.answers['POST /api/runs/bulk'] = { done: [], cancelled: [], skipped: [] };
  await runBulkAction('archive', [done('plain', 'Plain'), done('kept', 'Kept')]);
  await runBulkAction('archive', [{ id: 'g', title: 'Group', groupId: 'g', groupKind: 'user', members: [done('plain', 'Plain'), done('kept', 'Kept'), done('fresh', 'Fresh')] }]);
  await runBulkAction('archive', [done('cut', 'Cut short')]);
  await runBulkAction('archive', [done('loose', 'No project')]);
  const named = asked.map((message) => ['Plain', 'Kept', 'Fresh', 'Cut short', 'No project'].filter((title) => message.includes(title)));
  assert.deepEqual(named, [['Kept'], ['Kept', 'Fresh'], ['Cut short'], ['No project']]);
  assert.equal(page.calls.length, 0, 'Cancel sends nothing');
  await runBulkAction('archive', [done('plain', 'Plain'), done('settled', 'Settled')]);
  assert.deepEqual([asked.length, page.calls.length], [4, 1], 'nothing is lost: no question');
});

const bulkPage = (says) => {
  page.body('<div id="toasts"></div>');
  const asked = [];
  const runsUi = { ...uiOf(), sel: new Map([['k', 1]]), selecting: true };
  const d = page.deps({ state: {}, runsUi, histDetailState: null, historyCache: {}, latestPipelineRun: () => null, confirmModal: async (x) => { asked.push(x); return says; } });
  const bodies = () => page.sent('POST').filter(([url]) => url === '/api/runs/bulk').map(([, body]) => body);
  return { ...createRunsBulk({ host: {}, deps: d.deps }), asked, bodies, ui: runsUi };
};
const ended = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, pipelineId: `p${i}`, title: `Run ${i}`, state: 'ready', status: 'done', ...more }));
const HELD = { reason: 'it has uncommitted changes in /r/x', lost: ['uncommitted'] };
const archives = (held = []) => ({ body }) => {
  const ids = body.targets.map((t) => t.pipelineId);
  const stays = (id) => held.includes(id) && !body.uncommitted?.includes(id);
  return { done: ids.filter((id) => !stays(id)).map((id) => ({ id, title: id })), cancelled: [], skipped: ids.filter(stays).map((id) => ({ id, title: id, ...HELD })) };
};

test('Archive and Delete ask once about the runs with uncommitted work, and send just those again', async () => {
  for (const action of ['archive', 'delete']) {
    const yes = bulkPage(true);
    page.calls.length = 0;
    page.answers['POST /api/runs/bulk'] = archives(['p1', 'p2']);
    await yes.runBulkAction(action, ended(3));
    const second = yes.asked.at(-1);
    assert.equal(yes.asked.length, action === 'delete' ? 2 : 1);
    assert.deepEqual(['p0', 'p1', 'p2'].filter((id) => second.message.includes(id)), ['p1', 'p2'], 'the question names the runs that lose work');
    assert.deepEqual(yes.bodies().map((b) => [b.targets.map((t) => t.pipelineId), b.unapplied, b.uncommitted]), [[['p0', 'p1', 'p2'], [], undefined], [['p1', 'p2'], [], ['p1', 'p2']]]);
    const no = bulkPage(false);
    page.calls.length = 0;
    await no.runBulkAction(action, ended(3));
    assert.equal(no.bodies().some((b) => b.uncommitted), false, 'without a yes the work stays');
  }
  const many = ended(BULK_MAX + 7);
  const half = bulkPage(true);
  page.calls.length = 0;
  page.answers['POST /api/runs/bulk'] = (call) => (page.calls.length > 1 ? LOST : archives()(call));
  await half.runBulkAction('archive', many);
  assert.match(page.$('#toasts').textContent, new RegExp(`${BULK_MAX} runs`));
  assert.match(page.$('#toasts').textContent, /\b7 runs/, 'the runs without an answer are told');
  assert.equal(half.ui.sel.size, 1, 'and they stay chosen');
});

test('live news of a run: each helper, file and question is there once, and only the news about it ends it', () => {
  const s = storeOf();
  const { deps } = page.deps({ runStartedAts: new Map(), historyCache: { historyAll: [] }, runDetailState: {}, inRunsView: () => false, parkedInHistory: () => false, rdOpenRun: () => null, alertRun: (r) => r.runId, onLog: () => {},
    alerts: { onResolved: () => {}, onPaused: () => {} } });
  const on = createRunEvents({ deps });
  const r = s.upsertRun({ runId: 'a', pipelineId: 'p1', status: 'running' });
  const helpers = () => r.subAgents.map((x) => [x.id, x.status, x.label]);
  for (const [id, label] of [['h1', 'Plan'], ['h2', 'Look']]) onSubagent(r, { id, label, status: 'running' });
  onSubagent(r, { id: 'h1', transition: 'finish', ts: 1 });
  onSubagent(r, { id: 'h1', tokens: 5 });
  assert.deepEqual(helpers(), [['h1', 'finished', 'Plan'], ['h2', 'running', 'Look']]);
  for (const path of ['/w/plan.md', '/w/notes.md', '/w/plan.md']) on.onArtifact(r, { kind: 'plan', path });
  assert.deepEqual(r.artifacts.map((x) => x.path), ['/w/plan.md', '/w/notes.md']);
  on.onArtifactGone(r, { paths: ['/w/plan.md'] });
  assert.deepEqual(r.artifacts.map((x) => x.path), ['/w/notes.md']);
  r.pendingQuestion = { id: 'q2' };
  on.onQuestionResolved(r, { id: 'q1' });
  on.onState(r, { status: 'running', totalCostUsd: 1 });
  assert.deepEqual(r.pendingQuestion, { id: 'q2' }, 'the question that waits stays');
  on.onQuestionResolved(r, { id: 'q2' });
  assert.equal(r.pendingQuestion, null);
  on.onState(r, { status: 'starting' });
  assert.equal(r.status, 'running');
  on.onDone(r, { status: 'paused', reason: 'cost_total' });
  assert.deepEqual([r.status, r.pauseReason], ['paused', 'cost_total']);
  on.onDone(r, { status: 'done' });
  on.onError(r, { message: 'late' });
  assert.deepEqual([r.status, r.pauseReason, r.totalCostUsd], ['done', null, 1], 'an ended run stays as it ended');
});
