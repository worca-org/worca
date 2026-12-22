// test/ui-action-errors.test.mjs — runs redesign §5a.2: one failed-action text (title, detail, next step).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionError, bareReason, httpError, UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';

test('a network failure says the server was not reached and what to do', () => {
  assert.deepEqual(actionError('archive the selected runs', new TypeError('Failed to fetch')),
    { tone: 'err', title: 'Could not archive the selected runs', detail: UNREACHABLE_DETAIL });
  // Only the answer may be lost, or an earlier part of the same save is stored: "Nothing was changed" could be false.
  assert.equal(UNREACHABLE_DETAIL, "Worca's server could not be reached. Once the connection is back, check what was changed before you try again.");
  assert.equal(actionError('load the tags', Object.assign(new Error(UNREACHABLE_READ), { status: 0 })).detail,
    "Worca's server could not be reached. Try again once the connection is back.", 'a read changes nothing');
});
test('HTTP failures keep the server message and add the next step', () => {
  const e = (status, error) => httpError({ status }, { error });
  assert.equal(actionError('stop the run', e(409, 'The run already finished')).detail, 'The run already finished. Reload the list, then try again.');
  assert.equal(actionError('add the run to the group', e(404, 'No such group')).detail, 'No such group. Reload the list to see what is there now.');
  assert.equal(actionError('delete the selected runs', e(403, 'Delete needs the Advanced level')).detail, 'Delete needs the Advanced level. Ask an admin for access.');
  assert.equal(actionError('cancel the waiting run', e(500, '')).detail, 'The server answered 500. Nothing was changed; try again.');
  assert.equal(actionError('pause the run', 'usage limit').detail, 'usage limit. Nothing was changed; try again.');
});
test('the archive Undo names its own next step', () => {
  const next = 'The runs stay archived; restore them from Show = Archived.';
  assert.equal(actionError('undo the archive', httpError({ status: 500 }, { error: 'disk full' }), { next }).detail, `disk full. ${next}`);
  assert.equal(actionError('undo the archive', new TypeError('Failed to fetch'), { next }).detail, `Worca's server could not be reached. ${next}`);
});
test('bareReason: a reason inside another sentence brings no full stop, and never says what to do after a lost connection', () => {
  assert.equal(bareReason('disk full.'), 'disk full');
  assert.equal(bareReason('Port 3000. Pick another'), 'Port 3000. Pick another');
  for (const said of [UNREACHABLE_DETAIL, UNREACHABLE_READ]) assert.equal(bareReason(said), "Worca's server could not be reached");
  assert.equal(bareReason(500), '500');
  assert.equal(bareReason(undefined), '');
});
test('a message that already ends in a full stop is not doubled', () => {
  assert.equal(actionError('x', httpError({ status: 409 }, { error: 'Busy.' })).detail, 'Busy. Reload the list, then try again.');
});
