import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFor } from '../plugins/pr-review/ci/outcome.mjs';

const OUTCOME = { version: 1, outcome: 'verdict', reason: null, runExit: 0 };
const check = (json, verdictField) => checkFor({ fork: false, outcome: OUTCOME, post: { exit: 0, json: { alreadyPosted: true, ...json } }, verdictField });

test('alreadyPosted: REQUEST_CHANGES gives a failure that says the earlier review stays', () => {
  const c = check({ event: 'REQUEST_CHANGES' });
  assert.equal(c.conclusion, 'failure');
  assert.match(c.summary, /earlier review stays/);
});

test('alreadyPosted: COMMENT gives success even when the new verdict asks for changes', () => {
  const c = check({ event: 'COMMENT' }, 'request_changes');
  assert.equal(c.conclusion, 'success');
  assert.match(c.summary, /earlier review stays/);
});

test('alreadyPosted: an unknown state gives neutral Reviewed earlier', () => {
  const c = check({ event: null }, 'request_changes');
  assert.deepEqual([c.conclusion, c.title], ['neutral', 'Reviewed earlier']);
  assert.match(c.summary, /earlier review stays/);
});
