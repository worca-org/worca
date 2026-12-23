// test/ui-action-errors.test.mjs — runs redesign §5a.2: one failed-action text (title, detail, next step).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionError, bareReason, failedTitle, failureText, httpError, lostAnswer, UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';

const readLost = Object.assign(new Error(UNREACHABLE_READ), { status: 0 });

test('a change without an answer: neither the title nor the detail says that nothing happened', () => {
  const lost = 'The selected runs may not have been archived';
  const e = new TypeError('Failed to fetch');
  assert.deepEqual(actionError('archive the selected runs', e, { lost }), { tone: 'err', title: lost, detail: UNREACHABLE_DETAIL });
  assert.deepEqual(actionError('archive the selected runs', e, { lost, lostNext: 'Look under Archived.' }),
    { tone: 'err', title: lost, detail: "Worca's server could not be reached. Look under Archived." });
  assert.equal(actionError('archive the selected runs', e).title, 'No answer from Worca', 'no words of its own: still no "Could not"');
  assert.equal(actionError('archive the selected runs', httpError({ status: 409 }, { error: 'Busy' }), { lost }).title, 'Could not archive the selected runs');
  assert.equal(actionError('load the tags', readLost, { lost }).title, 'Could not load the tags', 'a read changes nothing');
  // Only the answer may be lost, or an earlier part of the same save is stored: "Nothing was changed" could be false.
  assert.equal(UNREACHABLE_DETAIL, "Worca's server could not be reached. Once the connection is back, check what was changed before you try again.");
  assert.equal(actionError('load the tags', readLost).detail, "Worca's server could not be reached. Try again once the connection is back.");
});
test('lostAnswer, failedTitle and failureText read a status or an error', () => {
  const refused = httpError({ status: 500 }, { error: 'disk full' });
  for (const none of [0, UNREACHABLE_DETAIL, new Error(UNREACHABLE_DETAIL), new TypeError('Failed to fetch'), Object.assign(new Error(UNREACHABLE_DETAIL), { status: 0 }), new Error('NetworkError when attempting to fetch resource.')]) {
    assert.equal(lostAnswer(none), true);
    assert.equal(failedTitle(none, 'Not deleted', 'It may not have been deleted'), 'It may not have been deleted');
  }
  for (const answered of [undefined, null, 200, 409, 500, refused, readLost, UNREACHABLE_READ, 'usage limit']) {
    assert.equal(lostAnswer(answered), false);
    assert.equal(failedTitle(answered, 'Not deleted', 'It may not have been deleted'), 'Not deleted');
  }
  assert.deepEqual([failedTitle(0), failedTitle(500)], ['It may not have been saved', 'Not saved']);
  const said = httpError({ status: 502 }, { error: 'The download failed: NetworkError' });
  assert.equal(lostAnswer(said), false, 'an answer came, whatever its words are');
  assert.equal(failureText(said), 'The download failed: NetworkError');
  assert.equal(actionError('install the plugin', said).title, 'Could not install the plugin');
  assert.equal(failureText(new TypeError('Failed to fetch')), UNREACHABLE_DETAIL);
  assert.equal(failureText(readLost), UNREACHABLE_READ);
  assert.equal(failureText(refused), 'disk full');
  assert.equal(failureText({}), 'Unknown error');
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
  assert.equal(actionError('undo the archive', new TypeError('Failed to fetch'), { next }).detail, UNREACHABLE_DETAIL, 'its next step holds after a refusal only');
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
