import test from 'node:test';
import assert from 'node:assert/strict';
import { validateQuestion, checkQuestionAnswer, questionEventPrompt } from '../src/core/ask/question-card.mjs';
import { createAskTools } from '../src/core/ask/tools.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';

test('validateQuestion: choice and text shapes; junk never throws', () => {
  const c = validateQuestion({ answer: 'choice', question: 'Which?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  assert.equal(c.ok, true);
  assert.deepEqual(c.card, { type: 'question', answer: 'choice', question: 'Which?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  assert.equal(validateQuestion({ answer: 'text', question: 'Why?' }).card.answer, 'text');
  for (const junk of [null, 7, '', [], {}, { answer: 'choice', question: 'x', options: [{ id: 'a', label: 'A' }] },
    { answer: 'choice', question: 'x', options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] },
    { answer: 'text', question: 'x', options: [] }, { answer: 'choice', question: 'a\nb', options: [] },
    { answer: 'choice', question: 'x', options: [{ id: 'constructor', label: { toString: 1 } }, { id: 'b', label: 'B' }] }]) {
    assert.equal(validateQuestion(junk).ok, false, JSON.stringify(junk));
  }
  assert.equal(validateQuestion({ answer: 'choice', question: 'x', options: Array.from({ length: 26 }, (_, i) => ({ id: `o${i}`, label: `L${i}` })) }).ok, false);
});

test('checkQuestionAnswer + event prompt', () => {
  const { card } = validateQuestion({ answer: 'choice', question: 'Which?', options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }] });
  assert.deepEqual(checkQuestionAnswer(card, { choice: 'b' }), { ok: true, patch: { choice: 'b' }, answerText: 'Beta' });
  assert.equal(checkQuestionAnswer(card, { choice: 'constructor' }).ok, false);
  const t = validateQuestion({ answer: 'text', question: 'Why?' }).card;
  assert.equal(checkQuestionAnswer(t, { text: '   ' }).ok, false);
  assert.equal(checkQuestionAnswer(t, { text: 'x'.repeat(2001) }).ok, false);
  assert.match(questionEventPrompt({ cardId: 'card_0000abcd', card, answerText: 'Beta', choice: 'b' }), /^\[worca event\] question card card_0000abcd answered: option "b"/);
});

test('ask_question is listed only with deps.chatQuestions (other chats keep their exact list)', () => {
  const base = { limits: ASK_LIMITS };
  assert.equal(createAskTools(base).list().some((d) => d.name === 'ask_question'), false);
  const on = createAskTools({ ...base, chatQuestions: { validate: (i) => validateQuestion(i) } });
  const names = on.list().map((d) => d.name);
  assert.equal(names[names.length - 1], 'ask_question', 'appended at the end');
});

test('validateQuestion: optional heading and why — trimmed, kept only when given, one line, bounded', () => {
  const base = { answer: 'choice', question: 'Which?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] };
  const plain = validateQuestion(base).card;
  assert.equal('heading' in plain, false);
  assert.equal('why' in plain, false);
  const withBoth = validateQuestion({ ...base, heading: '  Your turn: plan it first?  ', why: ' Because. ' });
  assert.equal(withBoth.ok, true);
  assert.equal(withBoth.card.heading, 'Your turn: plan it first?');
  assert.equal(withBoth.card.why, 'Because.');
  assert.equal(validateQuestion({ ...base, heading: 'x'.repeat(80) }).ok, true);
  assert.deepEqual(validateQuestion({ ...base, heading: 'x'.repeat(81) }).errors, ['heading must be one line (≤ 80)']);
  assert.deepEqual(validateQuestion({ ...base, heading: 'a\nb' }).errors, ['heading must be one line (≤ 80)']);
  assert.deepEqual(validateQuestion({ ...base, heading: 7 }).errors, ['heading must be one line (≤ 80)']);
  assert.equal(validateQuestion({ ...base, why: 'x'.repeat(200) }).ok, true);
  assert.deepEqual(validateQuestion({ ...base, why: 'x'.repeat(201) }).errors, ['why must be one line (≤ 200)']);
  assert.deepEqual(validateQuestion({ ...base, why: 'a\nb' }).errors, ['why must be one line (≤ 200)']);
  assert.equal(validateQuestion({ ...base, flow: 'shape-choice' }).card.flow, undefined, 'flow is the server\'s alone');
});

test('questionEventPrompt: a shape-choice card adds one follow sentence; other cards stay byte-identical', () => {
  const { card } = validateQuestion({ answer: 'choice', question: 'Which?', options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }] });
  const plain = questionEventPrompt({ cardId: 'card_1', card, answerText: 'Beta', choice: 'b' });
  assert.equal(plain, '[worca event] question card card_1 answered: option "b" ("Beta"). The question was "Which?". Continue from the answer.');
  const sc = { ...card, flow: 'shape-choice' };
  const shaper = questionEventPrompt({ cardId: 'card_1', card: sc, answerText: 'Use Shaper', choice: 'use_shaper' });
  assert.ok(shaper.startsWith('[worca event] question card card_1 answered: option "use_shaper"'));
  assert.ok(shaper.endsWith('Now propose_run the same task with `shape` and the perspectives you judged.'));
  const asIs = questionEventPrompt({ cardId: 'card_1', card: sc, answerText: 'Run as is', choice: 'run_as_is' });
  assert.ok(asIs.endsWith('Now propose_run the same task without `shape`.'));
});
