// The run statuses every screen, route and job reads: which mean "still going", which mean "has ended", and the wider list
// the browser accepts for a run that is over.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE, LIVE_SET, ENDED, ENDED_SET, TERMINAL, TERMINAL_SET, PARKED, PARKED_SET, openQuestion, endedByRow, sqlStatuses } from '../src/shared/run-status.mjs';
import { DRAIN_ACTIVE_STATUSES } from '../src/core/drain.mjs';
import { PROJECT_HOLD_STATUSES } from '../src/core/project-remove.mjs';
import { OPEN_PIPELINE } from '../src/core/scheduler.mjs';
import { DIRECTIONS_CLOSED } from '../src/core/directions.mjs';
import { RUN_ROOT_KEEP, RUN_ROOT_REMOVE } from '../src/core/worktree.mjs';
import { RUN_CARD_FINISHED } from '../src/core/ask/run-card-extras.mjs';
import { RERUN_ENDED } from '../src/shared/run-rerun.mjs';
import { RUN_LIVE } from '../ui/public/feature-pull/labels.mjs';
import { TERMINAL_RUN_STATUS } from '../ui/public/ask-run-card.mjs';
import { dbPipelineCounts } from '../src/core/platform-heartbeat.mjs';
import { getStats } from '../src/core/stats.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

const same = (got, want) => assert.deepEqual([...got].sort(), [...want].sort());

test('the four lists hold these statuses and no other', () => {
  same(LIVE, ['created', 'starting', 'running', 'pausing']);
  same(ENDED, ['done', 'error', 'stopped']);
  same(TERMINAL, ['done', 'error', 'stopped', 'aborted', 'failed', 'complete', 'completed', 'interrupted']);
  same(PARKED, ['paused', 'interrupted']);
});

test('each list is frozen and its set holds the same statuses', () => {
  for (const [list, set] of [[LIVE, LIVE_SET], [ENDED, ENDED_SET], [TERMINAL, TERMINAL_SET], [PARKED, PARKED_SET]]) {
    assert.ok(Object.isFrozen(list));
    same(set, list);
  }
});

test('a parked run is in none of them: it neither works nor has ended', () => {
  for (const set of [LIVE_SET, ENDED_SET, TERMINAL_SET]) assert.equal(set.has('paused'), false);
});

test('an interrupted run can still be resumed, so only the wide list calls it over', () => {
  assert.equal(ENDED_SET.has('interrupted'), false);
  assert.equal(TERMINAL_SET.has('interrupted'), true);
});

test('the lists other modules name read the same statuses, in the type their readers use', () => {
  assert.ok(DRAIN_ACTIVE_STATUSES instanceof Set);
  same(DRAIN_ACTIVE_STATUSES, LIVE);
  assert.ok(Array.isArray(RUN_LIVE));
  same(RUN_LIVE, LIVE);
  for (const set of [DIRECTIONS_CLOSED, RUN_ROOT_REMOVE, RUN_CARD_FINISHED, RERUN_ENDED]) {
    assert.ok(set instanceof Set);
    same(set, ENDED);
  }
  assert.ok(TERMINAL_RUN_STATUS instanceof Set);
  same(TERMINAL_RUN_STATUS, TERMINAL);
});

test('a paused run still holds its project, and a run that waits for it keeps waiting', () => {
  assert.ok(Array.isArray(PROJECT_HOLD_STATUSES));
  same(PROJECT_HOLD_STATUSES, [...LIVE, 'paused']);
  same(OPEN_PIPELINE, [...LIVE, 'paused']);
});

test('a question counts until the run has ended: a leftover one on an ended run is not read', () => {
  const q = { id: 'q1', kind: 'clarify' };
  for (const status of ENDED) assert.equal(openQuestion({ status, pendingQuestion: q }), null, status);
  assert.equal(openQuestion({ status: 'Stopped', pendingQuestion: q }), null, 'case does not matter');
  for (const status of [...LIVE, ...PARKED, '', undefined]) assert.equal(openQuestion({ status, pendingQuestion: q }), q, String(status));
  for (const run of [null, undefined, {}, { status: 'running' }, { status: 'running', pendingQuestion: null }]) assert.equal(openQuestion(run), null);
});

test('a saved ended row ends only a parked copy', () => {
  for (const tab of PARKED) for (const saved of ENDED) assert.equal(endedByRow(tab, saved), saved, `${tab}, ${saved}`);
  for (const tab of [...LIVE, ...ENDED, '', null]) assert.equal(endedByRow(tab, 'stopped'), '', `tab ${tab}: its own frames come`);
  for (const saved of [...LIVE, ...PARKED, '', null]) assert.equal(endedByRow('paused', saved), '', `row ${saved}`);
});

test('no status both keeps and removes a run root', () => {
  for (const s of RUN_ROOT_KEEP) assert.equal(RUN_ROOT_REMOVE.has(s), false, s);
});

test('a query asks for the lists themselves, so its counts are theirs', () => {
  assert.equal(sqlStatuses(PARKED), "'paused', 'interrupted'");
  for (const [i, status] of [...LIVE, ...PARKED, ...ENDED].entries()) {
    seedPipelineRow({ id: `st${String(i).padStart(6, '0')}`, status, projectKey: 'p-00000001', startedAt: '2026-08-06T10:00:00.000Z' });
  }
  const { totals } = getStats({ range: 'all' });
  assert.deepEqual([totals.running, totals.paused, totals.runs], [LIVE.length, PARKED.length, LIVE.length + PARKED.length + ENDED.length]);
  const counts = dbPipelineCounts();
  assert.deepEqual([counts.done, counts.failed, counts.stopped], [1, 1, LIVE.length + PARKED.length + 1], 'a row no live entry holds waits, whatever it says');
});
