// src/shared/shape/note-answers.mjs — Shaper small runs, slice 15 (flag shaperSmallRuns): a person's answer to one of the
// Verifier's notes, Accept, Fix now or Later. One wording for the route, the writer, the Ship card and the PR finisher.
// Accept is stored as the check's `acks[note]`; Fix now and Later as `noteAnswers[note] = {answer, by, at}`. Pure, no DOM.

/** The three answers, in the order the card shows them. */
export const NOTE_ANSWERS = Object.freeze({
  accept: Object.freeze({ label: 'Accept', tip: 'Read and accepted as it is', done: 'Accepted by you' }),
  fix: Object.freeze({ label: 'Fix now', tip: 'A fix run before shipping', done: 'Fix run to add' }),
  later: Object.freeze({ label: 'Later', tip: 'A follow-up the pull request lists', done: 'Follow-up' }),
});

/** True for exactly 'accept', 'fix' and 'later' (strict equality, never an object-key lookup). */
export function isNoteAnswer(v) {
  return typeof v === 'string' && (v === 'accept' || v === 'fix' || v === 'later');
}

const own = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

/** A stored check's answer to note `id`: 'accept' for an ack, the stored 'fix' or 'later', else null. Own entries only. */
export function noteAnswerOf(c, id) {
  if (!c || typeof c !== 'object') return null;
  if (own(c.acks, id) && c.acks[id] && typeof c.acks[id] === 'object') return 'accept';
  const a = own(c.noteAnswers, id) ? c.noteAnswers[id] : null;
  const answer = a && typeof a === 'object' ? a.answer : null;
  return answer === 'fix' || answer === 'later' ? answer : null;
}

/** A note is settled once it is acknowledged (Accept) or put on Later; a Fix now note once its run is added. */
export function noteSettled(item) {
  return !!(item && (item.ack || item.answer === 'later' || (item.answer === 'fix' && Number.isInteger(item.run))));
}

/** Slice 16: a Fix now note whose fix run is still to add. */
export function fixRunPending(item) {
  return !!(item && !item.ack && item.answer === 'fix' && !Number.isInteger(item.run));
}

/** Slice 16: the ids of the notes whose fix run is still to add, in list order. */
export function pendingFixNotes(items) {
  return (Array.isArray(items) ? items : []).filter(fixRunPending).map((f) => f.id);
}

/** Slice 16: the row of a Fix now note once its run is added. */
export const fixRunAdded = (n) => `Fix run ${n} added`;

/** Slice 17: the word of an accepted note, on the shipped card and in the Decisions lines. */
export const ACCEPTED_WORD = 'Accepted';

/** Slice 17: the outcome of an answered note: "Accepted", "Fix run 13 added", "Fix run to add", "Follow-up", else null. */
export function noteOutcome(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.ack || item.answer === 'accept') return ACCEPTED_WORD;
  if (item.answer === 'fix') return Number.isInteger(item.run) ? fixRunAdded(item.run) : NOTE_ANSWERS.fix.done;
  if (item.answer === 'later') return NOTE_ANSWERS.later.done;
  return null;
}

export const answerGroupName = (i) => `Answer note ${i}`;
export const changeLabel = (i) => `Change the answer to note ${i}`;
export const CHANGE_TIP = 'Opens the choices of this note again';
export const savingTip = (i) => `Saving your answer to note ${i}`;

const LABELS = Object.values(NOTE_ANSWERS).map((a) => a.label);
const orList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`);
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** The route's and the writer's refusal texts. */
export const ANSWER_TEXT = Object.freeze({
  invalid: 'name the note and the check you read',
  unknown: `answer ${orList(LABELS)}`,
  noFindings: 'the Verifier left no note to answer',
  stale: 'the Verifier checked again: read its notes, then answer',
});

/** Slice 16: the fix-run action's refusals and the main button's tips. */
export const FIX_TEXT = Object.freeze({
  invalid: 'name the notes and the check you read',
  notFix: (i) => `note ${i} is not set to Fix now`,
  runAdded: 'the fix run of this note is already added',
  adding: 'Adding the fix runs',
  working: 'The fix runs are being built',
});

const positives = (numbers) => (Array.isArray(numbers) ? numbers : []).filter((n) => Number.isInteger(n) && n > 0);

/** The finisher's hold text naming the waiting notes by their 1-based positions; null when no positive integer is left. */
export function noteHoldText(numbers) {
  const ns = positives(numbers);
  if (!ns.length) return null;
  const which = `${ns.length === 1 ? 'note' : 'notes'} ${andList(ns.map(String))}`;
  return `The feature's pull request waits for your answer to the Verifier's ${which} (${orList(LABELS)}). It opens once you answer, or ship it from the Ship card.`;
}

/** Slice 16: the finisher's hold text naming the fix runs still to add by their notes' positions; null when no positive
 *  integer is left. */
export function fixRunHoldText(numbers) {
  const ns = positives(numbers);
  if (!ns.length) return null;
  const one = ns.length === 1;
  const which = `${one ? 'the fix run' : 'the fix runs'} of the Verifier's ${one ? 'note' : 'notes'} ${andList(ns.map(String))}`;
  return `The feature's pull request waits for you to add ${which}. Add ${one ? 'it' : 'them'} from the Ship card; the Verifier checks again once ${one ? 'it is' : 'they are'} built.`;
}
