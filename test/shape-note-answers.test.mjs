// test/shape-note-answers.test.mjs — the words and checks of a Verifier note's answer (the stored accept, fix, later),
// src/shared/shape/note-answers.mjs: one wording for the route, the writer, the Ship card and the PR finisher. Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Imported per test, so each behaviour fails on its own while the module is missing.
const load = () => import('../src/shared/shape/note-answers.mjs');

const ACK = { by: 'ann', at: '2026-11-27T14:02:00.000Z' };

test('J3, J8: NOTE_ANSWERS holds the new labels, consequence tips and result words, in order, frozen', async () => {
  const { NOTE_ANSWERS } = await load();
  assert.ok(Object.isFrozen(NOTE_ANSWERS));
  assert.deepEqual(Object.entries(NOTE_ANSWERS).map(([value, a]) => [value, a.label, a.tip, a.done]), [
    ['accept', 'Accept as it is', 'Nothing is built. The note stays on record.', 'accepted'],
    ['fix', 'Fix before shipping', 'One fix run is added before shipping; the Verifier checks again.', 'fix run to add'],
    ['later', 'Follow up later', 'Listed as a follow-up in the pull request.', 'follow-up'],
  ]);
  for (const a of Object.values(NOTE_ANSWERS)) assert.ok(Object.isFrozen(a), a.label);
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
  assert.deepEqual([A.answerGroupName(1), A.answerGroupName(2)], ['Note 1, what happens to it', 'Note 2, what happens to it']);
  assert.equal(A.changeLabel(1), 'Change the answer to note 1');
  assert.equal(A.CHANGE_TIP, 'Opens the choices of this note again');
  assert.equal(A.savingTip(1), 'Saving your answer to note 1');
});

test('ANSWER_TEXT: the route\'s and the writer\'s refusals, in answer words', async () => {
  const { ANSWER_TEXT } = await load();
  assert.deepEqual({ invalid: ANSWER_TEXT.invalid, unknown: ANSWER_TEXT.unknown, noFindings: ANSWER_TEXT.noFindings, stale: ANSWER_TEXT.stale }, {
    invalid: 'name the note and the check you read',
    unknown: 'answer Accept as it is, Fix before shipping or Follow up later',
    noFindings: 'the Verifier left no note to answer',
    stale: 'the Verifier checked again: read its notes, then answer',
  });
});

const held = (which) => `The feature's pull request waits for your answer to the Verifier's ${which} (Accept as it is, Fix before shipping or Follow up later). It opens once you answer, or ship it from the Ship card.`;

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

// ── Slice 17 (R-po-6, D14) and J8: one result word per answered note, for the card, the shipped card and Decisions. The
// stored log line keeps its own words (D2). ──────────────────────────────────────────────────────────────────────────
/** [item, the result word on screen, the word the stored log line keeps] of each answer. */
const OUTCOMES = [
  [{ ack: ACK, answer: 'accept' }, 'accepted', 'Accepted'],
  [{ ack: ACK }, 'accepted', 'Accepted'],                       // an acknowledgement is an Accept
  [{ ack: null, answer: 'accept' }, 'accepted', 'Accepted'],
  [fixItem(1), 'fix run to add', 'Fix run to add'],
  [fixItem(1, { run: 13 }), 'fix run added', 'Fix run 13 added'],
  [{ ack: null, answer: 'later' }, 'follow-up', 'Follow-up'],
];
const UNANSWERED = [{ ack: null, answer: null }, { ack: null }, {}, null, undefined];

test('J8: noteResultWord reads "accepted", "fix run to add", "fix run added", "follow-up" or nothing', async () => {
  const noteResultWord = await need('noteResultWord');
  for (const [item, word] of OUTCOMES) assert.equal(noteResultWord(item), word, JSON.stringify(item));
  for (const open of UNANSWERED) assert.equal(noteResultWord(open), null, JSON.stringify(open) ?? 'undefined');
});

test('R-arch-7, R-arch-12: noteOutcome keeps the stored log words: "Accepted", "Fix run 13 added", "Fix run to add", "Follow-up" or nothing', async () => {
  const noteOutcome = await need('noteOutcome');
  assert.equal(await need('ACCEPTED_WORD'), 'Accepted');
  for (const [item, , stored] of OUTCOMES) assert.equal(noteOutcome(item), stored, JSON.stringify(item));
  for (const open of UNANSWERED) assert.equal(noteOutcome(open), null, JSON.stringify(open) ?? 'undefined');
});

test('D2: NOTE_LOG_WORDS holds the stored log words, frozen; fixRunAdded(13) is its fixAdded', async () => {
  const W = await need('NOTE_LOG_WORDS');
  assert.ok(Object.isFrozen(W));
  assert.deepEqual([W.accept, W.fix, W.fixAdded(13), W.later], ['Accepted', 'Fix run to add', 'Fix run 13 added', 'Follow-up']);
  assert.equal((await need('fixRunAdded'))(13), 'Fix run 13 added');
});

test('D14: FIX_RUN_ADDED is the word with no number; fixRunTip(13) is the tooltip "Fix run 13"', async () => {
  assert.equal(await need('FIX_RUN_ADDED'), 'fix run added');
  assert.equal((await need('fixRunTip'))(13), 'Fix run 13');
});

test('D3: noteDecisionSentence reads an old or a new stored word as "Verifier note {i}: {word}", with or without who decided', async () => {
  const sentence = await need('noteDecisionSentence');
  for (const [word, want] of [
    ['Accepted', 'accepted'], ['Accepted by you', 'accepted'], ['accepted', 'accepted'],
    ['Fix run to add', 'fix run to add'], ['fix run to add', 'fix run to add'],
    ['Fix run 13 added', 'fix run added'], ['fix run added', 'fix run added'],
    ['Follow-up', 'follow-up'], ['follow-up', 'follow-up'],
  ]) {
    for (const tail of [' · decided by you', '']) {
      assert.equal(sentence(`Note 2 → ${word}${tail}`), `Verifier note 2: ${want}`, `Note 2 → ${word}${tail}`);
    }
  }
  assert.equal(sentence('Note 12 → Follow-up · decided by you'), 'Verifier note 12: follow-up', 'the position is kept');
});

test('D3: noteDecisionSentence is null for a line it cannot read: an unknown word, another sentence, no text', async () => {
  const sentence = await need('noteDecisionSentence');
  for (const text of ['Note 4 → something', 'Note 4 → something · decided by you', 'Note 1 → constructor', 'Note 1 → __proto__',
    'Note x → Follow-up', 'Gap R-po-1 → fix, run 6 added · decided by you', 'Verifier: 1 ships with a gap · decided by you', '', null, undefined, 4]) {
    assert.equal(sentence(text), null, JSON.stringify(text) ?? 'undefined');
  }
});

test('J8, R-ux-4, R-qa-11: one words table: the card\'s and shipped card\'s word and the Decisions sentence\'s word are equal for each answer', async () => {
  const noteResultWord = await need('noteResultWord');
  const sentence = await need('noteDecisionSentence');
  const NOTE_ANSWERS = await need('NOTE_ANSWERS');
  const { noteAnswerHistory } = await import('../src/shared/shape/verifier.mjs');
  const { FOLLOW_UPS_HEAD } = await import('../src/shared/shape/follow-ups.mjs');
  const stored = { accept: { acks: { 'note-1': ACK } }, fix: { noteAnswers: { 'note-1': { answer: 'fix', ...ACK } } },
    added: { noteAnswers: { 'note-1': { answer: 'fix', run: 13, ...ACK } } }, later: { noteAnswers: { 'note-1': { answer: 'later', ...ACK } } } };
  const items = { accept: { ack: ACK, answer: 'accept' }, fix: fixItem(1), added: fixItem(1, { run: 13 }), later: { ack: null, answer: 'later' } };
  const table = { accept: 'accepted', fix: 'fix run to add', added: 'fix run added', later: 'follow-up' };
  for (const [name, word] of Object.entries(table)) {
    const verify = { checks: [{ round: 1, state: 'clean', result: { held: ['R-po-1'], gaps: [], findings: [{ id: 'note-1', text: 'a note' }] }, ...stored[name] }] };
    // The card's and the shipped card's word.
    assert.equal(noteResultWord(items[name]), word, name);
    // The Decisions row, read from the stored line the server writes.
    assert.deepEqual(noteAnswerHistory(verify, { accept: true }).map((e) => sentence(e.text)), [`Verifier note 1: ${word}`], name);
  }
  assert.equal(NOTE_ANSWERS.accept.done, table.accept);
  assert.equal(NOTE_ANSWERS.fix.done, table.fix);
  assert.equal(NOTE_ANSWERS.later.done, table.later);
  // The pull request's heading is the plural of the card's word.
  assert.equal(FOLLOW_UPS_HEAD.toLowerCase(), `${table.later}s:`);
});

test('FIX_TEXT: the fix-run action\'s refusals and button tips, frozen', async () => {
  const T = await need('FIX_TEXT');
  assert.ok(Object.isFrozen(T));
  assert.deepEqual({ invalid: T.invalid, notFix: T.notFix(2), runAdded: T.runAdded, adding: T.adding, working: T.working }, {
    invalid: 'name the notes and the check you read',
    notFix: 'note 2 is not set to Fix before shipping',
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
