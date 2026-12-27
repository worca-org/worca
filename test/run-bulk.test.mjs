import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bulkVerdict, planBulk } from '../src/shared/run-bulk.mjs';

const T = (id, state, extra = {}) => ({ id, title: id, state, ...extra });

test('verdicts: stop live, cancel a group\'s waiting members, archive/delete only finished, skip and name the rest', () => {
  assert.equal(bulkVerdict('stop', T('a', 'working')), 'apply');
  assert.equal(bulkVerdict('stop', T('a', 'paused', { status: 'interrupted' })), 'skip');
  assert.equal(bulkVerdict('stop', T('a', 'waiting'), { inGroup: true }), 'cancel');
  assert.equal(bulkVerdict('stop', T('a', 'waiting')), 'skip');
  assert.equal(bulkVerdict('archive', T('a', 'merged')), 'apply');
  assert.equal(bulkVerdict('archive', T('a', 'needs-you')), 'skip');
  assert.equal(bulkVerdict('delete', T('a', 'waiting')), 'cancel');
  assert.equal(bulkVerdict('delete', T('a', 'working')), 'skip');
  assert.equal(bulkVerdict('restore', T('a', 'paused')), 'apply', 'an archived paused row restores');
  assert.equal(bulkVerdict('archive', T('t9', 'stopped', { ticketId: 't9' })), 'skip', 'a canceled ticket has no record');
  const plan = planBulk('stop', [T('g', 'working', { members: [T('m1', 'working'), T('m2', 'waiting'), T('m3', 'waiting')] }), T('x', 'merged')]);
  assert.deepEqual([plan.apply.map((t) => t.id), plan.cancel.map((t) => t.id), plan.skip.map((t) => t.id)],
    [['m1'], ['m2', 'm3'], ['x']]);
});
