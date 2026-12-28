import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach, after }, {
  setup: (window) => {
    window.requestAnimationFrame = (fn) => setTimeout(fn, 0);
    globalThis.requestAnimationFrame = window.requestAnimationFrame;
  },
});
const boot = runPageOn(app);

const RUN_ID = 'run-aaa';

function helloRunning(ctx, extra = {}, more = []) {
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({
    type: 'hello',
    runs: [
      { runId: RUN_ID, title: 'Demo run', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '09:30:15', ...extra },
      ...more,
    ],
  });
}

const rowOf = (ctx, runId = RUN_ID) =>
  ctx.window.document.querySelector(`#runs-list a.runs-row[data-run-id="${runId}"]`);
const markOf = (row) => row.closest('.runs-item').querySelector(':scope > .runs-pick > :is(.status-ring, .status-dot)');
const RING_FORM = { ready: 'finished' };

test('the status mark per run state, and Needs you holds the question, the pause and the unread failure', async () => {
  const ctx = await boot();
  const run = (runId, extra) => ({ runId, title: runId, projectDir: '/tmp/p', kind: 'run', startedAt: '09:30:15', ...extra });
  helloRunning(ctx, {}, [
    run('s-starting', { status: 'starting' }),
    run('s-ask', { status: 'running', pendingQuestion: { id: 'q', questions: [{ question: 'x?' }] } }),
    run('s-paused', { status: 'paused' }),
    run('s-pausing', { status: 'pausing' }),
    run('s-interrupted', { status: 'running' }),
    run('s-done', { status: 'running' }),
    run('s-stopped', { status: 'running' }),
    run('s-error', { status: 'running' }),
  ]);
  ctx.dispatch({ type: 'done', runId: 's-interrupted', status: 'interrupted' });
  ctx.dispatch({ type: 'done', runId: 's-done', status: 'done' });
  ctx.dispatch({ type: 'done', runId: 's-stopped', status: 'stopped' });
  ctx.dispatch({ type: 'done', runId: 's-error', status: 'error' });
  ctx.showRunning();
  await ctx.settle();

  const cases = [
    [RUN_ID,          'starting'],
    ['s-starting',    'starting'],
    ['s-ask',         'needs-you'],
    ['s-paused',      'paused'],
    ['s-pausing',     'paused'],
    ['s-interrupted', 'paused'],
    ['s-done',        'ready'],
    ['s-stopped',     'stopped'],
    ['s-error',       'failed'],
  ];
  for (const [id, state] of cases) {
    const row = rowOf(ctx, id);
    assert.ok(row, `${id}: listed`);
    assert.equal(row.closest('.runs-item').querySelectorAll(':scope > .runs-pick :is(.status-ring, .status-dot)').length, 1, `${id}: exactly one mark`);
    const mark = markOf(row);
    if (state === 'needs-you' || state === 'failed') assert.equal(mark.dataset.state, state, `${id}: the dot's symbol for ${state}`);
    else assert.equal(mark.dataset.form, RING_FORM[state] || state, `${id}: the ${state} ring`);
    assert.equal(row.dataset.state, state);
  }
  const needs = [...ctx.window.document.querySelectorAll('#runs-list .runs-sec[data-section="needs"] a.runs-row')].map((a) => a.dataset.runId);
  assert.deepEqual(needs, ['s-ask', 's-paused', 's-error']);
});

test('clicking a row opens #running/<runId> in the pane beside the list', async () => {
  const ctx = await boot();
  helloRunning(ctx);
  ctx.showRunning();
  await ctx.settle();
  const doc = ctx.window.document;
  assert.equal(doc.getElementById('run-shell').classList.contains('detail-open'), false, 'nothing open yet');
  assert.equal(doc.getElementById('runs-empty').hidden, false, 'the pane shows its empty state');

  rowOf(ctx).dispatchEvent(new ctx.window.Event('click', { bubbles: true, cancelable: true }));
  assert.equal(ctx.window.location.hash, `#running/${RUN_ID}`);
  await ctx.settle();
  assert.ok(doc.getElementById('run-shell').classList.contains('detail-open'), 'the pane opened the run');
  assert.equal(doc.querySelector('#run-detail .rd-title').textContent, 'Demo run');
  assert.ok(rowOf(ctx), 'the list stays beside it');
  assert.ok(rowOf(ctx).classList.contains('selected'), 'the open run’s row is marked');
  assert.equal(rowOf(ctx).getAttribute('aria-current'), 'true');
});
