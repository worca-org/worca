// src/shared/shape/note-answers.mjs — Shaper small runs, slice 15 (flag shaperSmallRuns): a person's answer to one of the
// Verifier's notes, Accept as it is, Fix before shipping or Follow up later. One wording for the route, the writer, the
// Ship card, the shipped card, the Decisions rows and the PR finisher; the stored log lines keep their own words
// (NOTE_LOG_WORDS). Accept is stored as the check's `acks[note]`; Fix now and Later as `noteAnswers[note] = {answer, by, at}`. Pure, no DOM.

/** The three answers, in the order the card shows them: the option's label, its tooltip (what it does) and the quiet
 *  result word the card, the shipped card and the Decisions rows read. */
export const NOTE_ANSWERS = Object.freeze({
  accept: Object.freeze({ label: 'Accept as it is', tip: 'Nothing is built. The note stays on record.', done: 'accepted' }),
  fix: Object.freeze({ label: 'Fix before shipping', tip: 'One fix run is added before shipping; the Verifier checks again.', done: 'fix run to add' }),
  later: Object.freeze({ label: 'Follow up later', tip: 'Listed as a follow-up in the pull request.', done: 'follow-up' }),
});

/** J8: the result word of a Fix before shipping note once its run is added; the run's number is only in fixRunTip. */
export const FIX_RUN_ADDED = 'fix run added';

/** D14: the tooltip of an added fix run's word. */
export const fixRunTip = (n) => `Fix run ${n}`;

/** D2: the words of the stored log lines (`Note 2 → Follow-up · decided by you`), unchanged for every feature. */
export const NOTE_LOG_WORDS = Object.freeze({
  accept: 'Accepted',
  fix: 'Fix run to add',
  fixAdded: (n) => `Fix run ${n} added`,
  later: 'Follow-up',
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

/** Slice 16: the stored log word of a Fix now note once its run is added. A compatibility alias of NOTE_LOG_WORDS.fixAdded;
 *  its removal belongs to the final cleanup slice. */
export const fixRunAdded = NOTE_LOG_WORDS.fixAdded;

/** Slice 17: the stored log word of an accepted note. A compatibility alias of NOTE_LOG_WORDS.accept; its removal belongs
 *  to the final cleanup slice. */
export const ACCEPTED_WORD = NOTE_LOG_WORDS.accept;

/** The answer an item holds: 'accept', 'fix', 'fix-added', 'later' or null. */
function answerKey(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.ack || item.answer === 'accept') return 'accept';
  if (item.answer === 'fix') return Number.isInteger(item.run) ? 'fix-added' : 'fix';
  if (item.answer === 'later') return 'later';
  return null;
}

/** Slice 17 (D2): the stored log word of an answered note: "Accepted", "Fix run 13 added", "Fix run to add",
 *  "Follow-up", else null. */
export function noteOutcome(item) {
  const key = answerKey(item);
  if (key === 'fix-added') return NOTE_LOG_WORDS.fixAdded(item.run);
  return key ? NOTE_LOG_WORDS[key] : null;
}

/** J8: the result word on screen of an answered note: "accepted", "fix run to add", "fix run added", "follow-up", else
 *  null. */
export function noteResultWord(item) {
  const key = answerKey(item);
  if (key === 'fix-added') return FIX_RUN_ADDED;
  return key ? NOTE_ANSWERS[key].done : null;
}

/** D3: the closed table of the words a stored note line may hold (the log words, an older card word, the new words). */
const DECISION_WORDS = new Map([
  ['Accepted', NOTE_ANSWERS.accept.done], ['Accepted by you', NOTE_ANSWERS.accept.done], [NOTE_ANSWERS.accept.done, NOTE_ANSWERS.accept.done],
  [NOTE_LOG_WORDS.fix, NOTE_ANSWERS.fix.done], [NOTE_ANSWERS.fix.done, NOTE_ANSWERS.fix.done],
  [FIX_RUN_ADDED, FIX_RUN_ADDED],
  [NOTE_LOG_WORDS.later, NOTE_ANSWERS.later.done], [NOTE_ANSWERS.later.done, NOTE_ANSWERS.later.done],
]);
const NOTE_LINE_RE = /^Note (\d+) → (.+?)(?: · decided by [^·]*)?$/;
const FIX_ADDED_RE = /^Fix run \d+ added$/;

/** D3: a stored note line (`Note 2 → Follow-up · decided by you`) as the Decisions row "Verifier note 2: follow-up";
 *  null for a line it cannot read. */
export function noteDecisionSentence(text) {
  if (typeof text !== 'string') return null;
  const m = NOTE_LINE_RE.exec(text);
  if (!m) return null;
  const word = FIX_ADDED_RE.test(m[2]) ? FIX_RUN_ADDED : DECISION_WORDS.get(m[2]);
  return word ? `Verifier note ${m[1]}: ${word}` : null;
}

export const answerGroupName = (i) => `Note ${i}, what happens to it`;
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
  answered: 'this note already has an answer',
});

/** Slice 16: the fix-run action's refusals and the main button's tips. */
export const FIX_TEXT = Object.freeze({
  invalid: 'name the notes and the check you read',
  notFix: (i) => `note ${i} is not set to ${NOTE_ANSWERS.fix.label}`,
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
