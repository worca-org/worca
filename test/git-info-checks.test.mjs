import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { _testing as gitInfo, rollupChecks } from '../src/core/git-info.mjs';

const run = (status, conclusion = '') => ({ __typename: 'CheckRun', name: 'ci', status, conclusion });
const ctx = (state) => ({ __typename: 'StatusContext', context: 'ci', state });

afterEach(() => gitInfo.reset());

test('rollupChecks: any failure wins, then anything still running, then passing; none without checks', () => {
  assert.deepEqual(rollupChecks([]), { state: 'none', total: 0, failed: 0, pending: 0, skipped: 0, inherited: 0 });
  assert.deepEqual(rollupChecks(null), { state: 'none', total: 0, failed: 0, pending: 0, skipped: 0, inherited: 0 });
  assert.equal(rollupChecks([run('COMPLETED', 'SUCCESS'), run('COMPLETED', 'SKIPPED'), run('COMPLETED', 'NEUTRAL'), ctx('SUCCESS')]).state, 'passing');
  assert.deepEqual(rollupChecks([run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS'), run('QUEUED'), ctx('PENDING')]),
    { state: 'pending', total: 4, failed: 0, pending: 3, skipped: 0, inherited: 0 });
  assert.deepEqual(rollupChecks([run('IN_PROGRESS'), run('COMPLETED', 'FAILURE'), run('COMPLETED', 'TIMED_OUT'), ctx('ERROR')]),
    { state: 'failing', total: 4, failed: 3, pending: 1, skipped: 0, inherited: 0 });
  assert.equal(rollupChecks([run('COMPLETED', 'CANCELLED')]).state, 'failing');
  assert.equal(rollupChecks([ctx('EXPECTED')]).state, 'pending');
  assert.deepEqual(rollupChecks([...Array(9)].map(() => run('COMPLETED', 'SUCCESS')).concat(run('COMPLETED', 'SKIPPED'))),
    { state: 'passing', total: 9, failed: 0, pending: 0, skipped: 1, inherited: 0 });
  assert.equal(rollupChecks([run('COMPLETED', 'SKIPPED')]).state, 'none', 'only skipped: nothing ran');
});

