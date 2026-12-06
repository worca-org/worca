// test/run-activity.test.mjs — what a step does now (chat flow plan C7): the newest tool line per execution, kept on
// the server's live entry and read back as plain data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_MAX, noteActivity, activityOf } from '../src/core/run-activity.mjs';

const T = (s) => `2026-12-05T10:00:${String(s).padStart(2, '0')}.000Z`;

test('keeps the newest line per execution, without its arrow', () => {
  const e = {};
  noteActivity(e, { executionId: 'x:n_plan:1', text: '→ Grep seats', ts: T(1) });
  noteActivity(e, { executionId: 'x:n_plan:1', text: '→ Read src/a.mjs', ts: T(2) });
  noteActivity(e, { executionId: 'x:n_impl:1', text: '→ Bash npm test', desc: 'Run the tests', ts: T(3) });
  assert.deepEqual(activityOf(e), {
    'x:n_plan:1': { text: 'Read src/a.mjs', desc: '', at: T(2) },
    'x:n_impl:1': { text: 'Bash npm test', desc: 'Run the tests', at: T(3) },
  });
  assert.ok(e.activity instanceof Map, 'the entry keeps a Map');
});

test('a 65th execution drops the oldest', () => {
  assert.equal(ACTIVITY_MAX, 64);
  const e = {};
  for (let i = 0; i < ACTIVITY_MAX; i += 1) noteActivity(e, { executionId: `x:n:${i}`, text: `→ Read f${i}`, ts: T(0) });
  // A new line of the first execution makes it the newest: the second one is now the oldest.
  noteActivity(e, { executionId: 'x:n:0', text: '→ Read again', ts: T(1) });
  noteActivity(e, { executionId: 'x:n:64', text: '→ Read f64', ts: T(2) });
  const ids = Object.keys(activityOf(e));
  assert.equal(ids.length, ACTIVITY_MAX);
  assert.ok(!ids.includes('x:n:1'), 'the oldest went');
  assert.ok(ids.includes('x:n:0'), 'a line written again is new');
  assert.ok(ids.includes('x:n:64'));
  assert.equal(activityOf(e)['x:n:0'].text, 'Read again');
});

test('a line with no execution is ignored', () => {
  const e = {};
  noteActivity(e, { text: '→ Read src/a.mjs', ts: T(1) });
  noteActivity(e, { executionId: '', text: '→ Read src/a.mjs', ts: T(1) });
  noteActivity(e, { executionId: null, text: '→ Read src/a.mjs', ts: T(1) });
  assert.deepEqual(activityOf(e), {});
  assert.doesNotThrow(() => noteActivity(null, { executionId: 'x:n:1', text: '→ Read a' }));
  assert.deepEqual(activityOf(null), {});
  assert.deepEqual(activityOf({}), {}, 'an entry with no activity');
});

test("a helper's line does not replace the agent's own", () => {
  const e = {};
  noteActivity(e, { executionId: 'x:n_plan:1', text: '→ Read src/a.mjs', ts: T(1) });
  noteActivity(e, { executionId: 'x:n_plan:1', text: '→ Grep helper', ts: T(2), sub: true });
  assert.deepEqual(activityOf(e), { 'x:n_plan:1': { text: 'Read src/a.mjs', desc: '', at: T(1) } });
  // A helper's line alone records nothing either: the row keeps the agent's own call.
  noteActivity(e, { executionId: 'x:n_impl:1', text: '→ Read helper.mjs', ts: T(3), sub: true });
  assert.deepEqual(Object.keys(activityOf(e)), ['x:n_plan:1']);
});

test('a text with no arrow is kept as it is; the copy is plain data', () => {
  const e = {};
  noteActivity(e, { executionId: 'x:n:1', text: 'Read plain', ts: T(1) });
  const a = activityOf(e);
  assert.deepEqual(a, { 'x:n:1': { text: 'Read plain', desc: '', at: T(1) } });
  a['x:n:1'].text = 'changed';
  assert.equal(activityOf(e)['x:n:1'].text, 'Read plain', 'the reader gets a copy');
});
