// test/shape-note-answers.test.mjs — the words and checks of a Verifier note's answer (Accept, Fix now, Later),
// src/shared/shape/note-answers.mjs: one wording for the route, the writer, the Ship card and the PR finisher. Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Imported per test, so each behaviour fails on its own while the module is missing.
const load = () => import('../src/shared/shape/note-answers.mjs');

const ACK = { by: 'ann', at: '2026-11-27T14:02:00.000Z' };

test('NOTE_ANSWERS: Accept, Fix now and Later with their tooltips and answered forms, frozen', async () => {
  const { NOTE_ANSWERS } = await load();
  assert.ok(Object.isFrozen(NOTE_ANSWERS));
  assert.deepEqual(Object.entries(NOTE_ANSWERS).map(([value, a]) => [value, a.label, a.tip, a.done]), [
    ['accept', 'Accept', 'Read and accepted as it is', 'Accepted by you'],
    ['fix', 'Fix now', 'A fix run before shipping', 'Fix run to add'],
    ['later', 'Later', 'A follow-up the pull request lists', 'Follow-up'],
  ]);
});

test('R-sec-1: isNoteAnswer is true for exactly accept, fix and later: never "delete", an object key or a non-string', async () => {
  const { isNoteAnswer } = await load();
  for (const v of ['accept', 'fix', 'later']) assert.equal(isNoteAnswer(v), true, v);
  for (const v of ['delete', '', 'ack', 'Accept', ' later', '__proto__', 'constructor', 'toString', 1, null, undefined, ['later'], { answer: 'later' }]) {
    assert.equal(isNoteAnswer(v), false, JSON.stringify(v) ?? 'undefined');
  }
});

test('noteAnswerOf: an ack reads accept, a stored fix or later reads itself, anything else reads null', async () => {
  const { noteAnswerOf } = await load();
  const stored = (answer) => ({ noteAnswers: { 'note-1': { answer, ...ACK } } });
  assert.equal(noteAnswerOf({ acks: { 'note-1': ACK } }, 'note-1'), 'accept');
  assert.equal(noteAnswerOf(stored('fix'), 'note-1'), 'fix');
  assert.equal(noteAnswerOf(stored('later'), 'note-1'), 'later');
  assert.equal(noteAnswerOf({ acks: { 'note-1': ACK }, ...stored('later') }, 'note-1'), 'accept', 'the ack comes first');
  assert.equal(noteAnswerOf({}, 'note-1'), null);
  assert.equal(noteAnswerOf(stored('later'), 'note-2'), null, 'another note');
  // A stray value in the store is no answer: `accept` lives in acks only.
  for (const stray of ['delete', 'accept', 'ack', 1, null]) assert.equal(noteAnswerOf(stored(stray), 'note-1'), null, String(stray));
});

test('noteAnswerOf: only an own entry counts: an inherited one, or an object key as the note id, reads null', async () => {
  const { noteAnswerOf } = await load();
  assert.equal(noteAnswerOf({ noteAnswers: Object.create({ 'note-1': { answer: 'later' } }) }, 'note-1'), null);
  const empty = { acks: {}, noteAnswers: {} };
  assert.equal(noteAnswerOf(empty, 'constructor'), null);
  assert.equal(noteAnswerOf({ noteAnswers: {} }, '__proto__'), null);
});

test('R-arch-10: noteSettled is true for an ack and for Later, false for a Fix now note with no run and for no answer', async () => {
  const { noteSettled } = await load();
  assert.equal(noteSettled({ ack: ACK }), true, 'acknowledged');
  assert.equal(noteSettled({ ack: ACK, answer: 'accept' }), true);
  assert.equal(noteSettled({ ack: null, answer: 'later' }), true);
  assert.equal(noteSettled({ ack: null, answer: 'fix' }), false, 'a fix note waits for its run');
  assert.equal(noteSettled({ ack: null, answer: null }), false);
  assert.equal(noteSettled({ ack: null }), false);
});

test('the group name, Change name and tooltip, and the saving tooltip name the note by its position', async () => {
  const A = await load();
  assert.deepEqual([A.answerGroupName(1), A.answerGroupName(2)], ['Answer note 1', 'Answer note 2']);
  assert.equal(A.changeLabel(1), 'Change the answer to note 1');
  assert.equal(A.CHANGE_TIP, 'Opens the choices of this note again');
  assert.equal(A.savingTip(1), 'Saving your answer to note 1');
});

test('ANSWER_TEXT: the route\'s and the writer\'s refusals, in answer words', async () => {
  const { ANSWER_TEXT } = await load();
  assert.deepEqual({ invalid: ANSWER_TEXT.invalid, unknown: ANSWER_TEXT.unknown, noFindings: ANSWER_TEXT.noFindings, stale: ANSWER_TEXT.stale }, {
    invalid: 'name the note and the check you read',
    unknown: 'answer Accept, Fix now or Later',
    noFindings: 'the Verifier left no note to answer',
    stale: 'the Verifier checked again: read its notes, then answer',
  });
});

const held = (which) => `The feature's pull request waits for your answer to the Verifier's ${which} (Accept, Fix now or Later). It opens once you answer, or ship it from the Ship card.`;

test('noteHoldText names the waiting notes by position: one, two, three', async () => {
  const { noteHoldText } = await load();
  assert.equal(noteHoldText([1]), held('note 1'));
  assert.equal(noteHoldText([1, 3]), held('notes 1 and 3'));
  assert.equal(noteHoldText([1, 2, 3]), held('notes 1, 2 and 3'));
});

test('noteHoldText keeps positive integers only, and is null when none is left (the caller keeps today\'s text)', async () => {
  const { noteHoldText } = await load();
  assert.equal(noteHoldText([]), null);
  assert.equal(noteHoldText([0]), null);
  assert.equal(noteHoldText([-1, 1.5]), null);
  assert.equal(noteHoldText([0, 2]), held('note 2'));
});

// ── Slice 16 (R-arch-5): a Fix now note is settled once its run is added ─────────────────────────────────────────
const need = async (name) => {
  const mod = await load();
  assert.ok(name in mod, `note-answers.mjs exports ${name}`);
  return mod[name];
};
const fixItem = (n, over = {}) => ({ id: `note-${n}`, ack: null, answer: 'fix', ...over });

test('R-arch-5: noteSettled is true for a Fix now note with an integer run, false without one', async () => {
  const { noteSettled } = await load();
  assert.equal(noteSettled(fixItem(1, { run: 13 })), true, 'its run is added');
  for (const run of [undefined, null, '13', 1.5]) assert.equal(noteSettled(fixItem(1, { run })), false, String(run));
  assert.equal(noteSettled({ ack: null, answer: null, run: 13 }), false, 'a run alone is no answer');
});

test('R-arch-5: fixRunPending is true only for a Fix now note with no ack and no run', async () => {
  const fixRunPending = await need('fixRunPending');
  assert.equal(fixRunPending(fixItem(1)), true);
  assert.equal(fixRunPending(fixItem(1, { run: null })), true);
  assert.equal(fixRunPending(fixItem(1, { run: 3 })), false, 'already added');
  assert.equal(fixRunPending(fixItem(1, { ack: ACK })), false, 'acknowledged');
  for (const other of [{ ack: null, answer: 'later' }, { ack: ACK, answer: 'accept' }, { ack: null, answer: null }, { ack: null }]) {
    assert.equal(fixRunPending(other), false, JSON.stringify(other));
  }
});

test('R-arch-5: pendingFixNotes returns the ids of the notes still to add, in list order', async () => {
  const pendingFixNotes = await need('pendingFixNotes');
  const items = [fixItem(3), { id: 'note-1', ack: null, answer: 'later' }, fixItem(2, { run: 5 }), fixItem(4), { id: 'note-5', ack: ACK, answer: 'accept' }];
  assert.deepEqual(pendingFixNotes(items), ['note-3', 'note-4']);
  assert.deepEqual(pendingFixNotes([]), []);
});

// ── Slice 17 (R-po-6, D14): one outcome word per answered note, for the shipped card and the Decisions lines ──────────
test('R-arch-12: noteOutcome reads "Accepted", "Fix run 13 added", "Fix run to add", "Follow-up" or nothing', async () => {
  const noteOutcome = await need('noteOutcome');
  const ACCEPTED_WORD = await need('ACCEPTED_WORD');
  assert.equal(ACCEPTED_WORD, 'Accepted');
  assert.equal(noteOutcome({ ack: ACK, answer: 'accept' }), 'Accepted');
  assert.equal(noteOutcome({ ack: ACK }), 'Accepted', 'an acknowledgement is an Accept');
  assert.equal(noteOutcome({ ack: null, answer: 'accept' }), 'Accepted');
  assert.equal(noteOutcome(fixItem(1, { run: 13 })), 'Fix run 13 added');
  assert.equal(noteOutcome(fixItem(1)), 'Fix run to add');
  assert.equal(noteOutcome({ ack: null, answer: 'later' }), 'Follow-up');
  for (const open of [{ ack: null, answer: null }, { ack: null }, {}, null, undefined]) {
    assert.equal(noteOutcome(open), null, JSON.stringify(open) ?? 'undefined');
  }
});

test('fixRunAdded(13) reads "Fix run 13 added"', async () => {
  const fixRunAdded = await need('fixRunAdded');
  assert.equal(fixRunAdded(13), 'Fix run 13 added');
});

test('FIX_TEXT: the fix-run action\'s refusals and button tips, frozen', async () => {
  const T = await need('FIX_TEXT');
  assert.ok(Object.isFrozen(T));
  assert.deepEqual({ invalid: T.invalid, notFix: T.notFix(2), runAdded: T.runAdded, adding: T.adding, working: T.working }, {
    invalid: 'name the notes and the check you read',
    notFix: 'note 2 is not set to Fix now',
    runAdded: 'the fix run of this note is already added',
    adding: 'Adding the fix runs',
    working: 'The fix runs are being built',
  });
});

const fixHeld = (what) => `The feature's pull request waits for you to add ${what}. Add it from the Ship card; the Verifier checks again once it is built.`;

test('R-arch-5: fixRunHoldText names the fix run still to add by its note\'s position', async () => {
  const fixRunHoldText = await need('fixRunHoldText');
  assert.equal(fixRunHoldText([1]), fixHeld("the fix run of the Verifier's note 1"));
  // The plural's tail ("Add it" / "Add them") is not fixed by the plan: the naming part is.
  assert.ok(fixRunHoldText([1, 2]).startsWith("The feature's pull request waits for you to add the fix runs of the Verifier's notes 1 and 2. "), fixRunHoldText([1, 2]));
  assert.match(fixRunHoldText([1, 2]), /from the Ship card; the Verifier checks again once /);
});

test('fixRunHoldText keeps positive integers only, and is null when none is left', async () => {
  const fixRunHoldText = await need('fixRunHoldText');
  assert.equal(fixRunHoldText([]), null);
  assert.equal(fixRunHoldText([0, -1, 1.5]), null);
  assert.equal(fixRunHoldText([0, 2]), fixHeld("the fix run of the Verifier's note 2"));
});
