import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createProposalValidator } from '../src/core/ask/proposal.mjs';
import { validateQuestion } from '../src/core/ask/question-card.mjs';
import { SHAPE_CHOICE_IDS, shapeChoiceCard, shapeChoiceAsk, shapeChoiceLine, isShapeChoiceInput, shapeChoiceState, shapeChoiceGate,
  shapeChoiceToolResult, readShapeChoiceContext, shapeChoiceOn, readShapeChoiceOpenCard, shapeChoiceToolDep, shapeChoiceReplyText,
  SHAPE_CHOICE_PENDING_LINE, withShapeChoicePendingLine, SHAPE_CHOICE_OPEN_TURN_RULE } from '../src/core/ask/shape-choice.mjs';

useTempHome(after);
const { validateProposal } = createProposalValidator({
  listProjects: async () => [{ key: 'demo-00000001', name: 'Demo', path: '/p/demo', exists: true }],
  readWorkflow: async (id) => (id === 'wf_default' || id === 'wf_shape' ? { id, name: id } : null),
  assertRunnableWorkflow: async (id) => ({ id }),
  readGuardrailSet: async (id) => ({ id }),
  isGitRepo: () => true, pathExists: () => true, memberWorkMode: () => 'git',
});
const propose = async (extra) => { const r = await validateProposal({ projectKey: 'demo-00000001', brief: 'do it', ...extra }); assert.equal(r.ok, true, JSON.stringify(r)); return r.card; };
const BIG2 = { assess: { size: 'large', openDecisions: ['a', 'b'] } };
const on = { on: true, followsFeature: false, state: { state: 'none' } };

test('the canonical card passes validateQuestion with R4\'s words; the ask input is the card without type/flow', () => {
  const c = shapeChoiceCard();
  assert.equal(c.flow, 'shape-choice');
  assert.equal(c.heading, 'Your turn: plan it first?');
  assert.equal(c.question, 'This looks like a big task. Use Shaper?');
  assert.equal(c.why, 'Shaper settles the open decisions, then splits the work into small stories you approve before anything is built.');
  assert.deepEqual(c.options.map((o) => [o.id, o.label, o.description]), [['use_shaper', 'Use Shaper', 'questions, then stories to approve'], ['run_as_is', 'Run as is', 'straight to building']]);
  const v = validateQuestion(shapeChoiceAsk());
  assert.equal(v.ok, true);
  assert.equal(isShapeChoiceInput(shapeChoiceAsk()), true);
  assert.equal('flow' in shapeChoiceAsk() || 'type' in shapeChoiceAsk(), false);
  assert.deepEqual([...SHAPE_CHOICE_IDS], ['use_shaper', 'run_as_is']);
});

test('isShapeChoiceInput: only the exact two ids', () => {
  const base = shapeChoiceAsk();
  assert.equal(isShapeChoiceInput({ ...base, options: [base.options[0], { id: 'other', label: 'O' }] }), false);
  assert.equal(isShapeChoiceInput({ ...base, options: [base.options[0], base.options[1], { id: 'x', label: 'X' }] }), false);
  assert.equal(isShapeChoiceInput({ ...base, answer: 'text', options: undefined }), false);
  assert.equal(isShapeChoiceInput(null), false);
  assert.equal(isShapeChoiceInput({ ...base, question: 'Different wording' }), true);
});

test('shapeChoiceLine: count line from 2 decisions, plain line otherwise', () => {
  assert.equal(shapeChoiceLine(2), 'This looks like a big task, with 2 decisions still open.');
  assert.equal(shapeChoiceLine(0), 'This looks like a big task.');
  assert.equal(shapeChoiceLine(1), 'This looks like a big task.');
});

test('gate: big task asks; small / no project / schedule / shaped mint unchanged (I1)', async () => {
  const big = await propose(BIG2);
  const g = shapeChoiceGate({ card: big, input: {}, ...on });
  assert.equal(g.kind, 'ask');
  assert.equal(g.line, 'This looks like a big task, with 2 decisions still open.');
  assert.deepEqual(g.ask, shapeChoiceAsk());
  const largeNoDecisions = await propose({ assess: { size: 'large', openDecisions: [] } });
  assert.equal(shapeChoiceGate({ card: largeNoDecisions, input: {}, ...on }).line, 'This looks like a big task.');
  const medium2 = await propose({ assess: { size: 'medium', openDecisions: ['a', 'b'] } });
  assert.equal(shapeChoiceGate({ card: medium2, input: {}, ...on }).kind, 'ask');
  const cases = [await propose({ assess: { size: 'small', openDecisions: ['a'] } }),
    await propose({ shape: { perspectives: ['product'] }, assess: { size: 'large', openDecisions: ['a', 'b'] } }),
    await propose({ ...BIG2, when: '+90m' })];
  for (const card of cases) {
    const r = shapeChoiceGate({ card, input: {}, ...on });
    assert.equal(r.kind, 'mint');
    assert.equal(r.card, card);
  }
  const none = await validateProposal({ noProject: true, brief: 'x', ...BIG2 });
  assert.equal(shapeChoiceGate({ card: none.card, input: {}, ...on }).kind, 'mint');
});

test('gate: off, follows a feature, runAsIs, answered, open', async () => {
  const big = await propose(BIG2);
  assert.equal(shapeChoiceGate({ card: big, input: {}, ...on, on: false }).card, big);
  assert.equal(shapeChoiceGate({ card: big, input: {}, ...on, followsFeature: true }).card, big);
  const asIs = shapeChoiceGate({ card: big, input: { assess: { runAsIs: true } }, ...on });
  assert.equal(asIs.kind, 'mint');
  assert.equal('nudge' in asIs.card, false);
  assert.equal(asIs.card.brief, big.brief);
  const ran = shapeChoiceGate({ card: big, input: {}, ...on, state: { state: 'answered', choice: 'run_as_is' } });
  assert.equal('nudge' in ran.card, false);
  assert.equal(shapeChoiceGate({ card: big, input: {}, ...on, state: { state: 'answered', choice: 'use_shaper' } }).card, big);
  assert.equal(shapeChoiceGate({ card: big, input: {}, ...on, state: { state: 'open' } }).kind, 'wait');
  assert.equal(shapeChoiceGate({}).kind, 'mint');
});

test('shapeChoiceToolResult: ask and wait results', () => {
  const a = shapeChoiceToolResult({ kind: 'ask', line: 'L', ask: { x: 1 } });
  assert.equal(a.ok, false); assert.equal(a.askFirst, true); assert.equal(a.line, undefined); assert.deepEqual(a.ask, { x: 1 });
  assert.match(a.note, /No card was made/);
  const w = shapeChoiceToolResult({ kind: 'wait' });
  assert.deepEqual([w.ok, w.waiting], [false, true]);
});

test('shapeChoiceState: last card decides; a run card after it uses the choice up; junk is none', () => {
  const q = (state, extra = {}) => ({ kind: 'card', id: 'card_q', state, card: { type: 'question', flow: 'shape-choice', choice: undefined, ...extra } });
  const run = { kind: 'card', id: 'card_r', state: 'proposed', card: { brief: 'x', projectKey: 'k' } };
  const msgs = (...blocks) => [{ blocks }];
  assert.deepEqual(shapeChoiceState(msgs(q('proposed'))), { state: 'open', cardId: 'card_q' });
  assert.deepEqual(shapeChoiceState(msgs(q('answered', { choice: 'run_as_is' }))), { state: 'answered', choice: 'run_as_is', cardId: 'card_q' });
  assert.deepEqual(shapeChoiceState(msgs(q('answered', { choice: 'run_as_is' }), run)), { state: 'answered', choice: 'run_as_is', cardId: 'card_q' });
  assert.equal(shapeChoiceState([{ blocks: [q('answered', { choice: 'use_shaper' })] }, { blocks: [run] }]).state, 'none');
  assert.equal(shapeChoiceState(msgs(run, q('proposed'))).state, 'open');
  assert.deepEqual(shapeChoiceState(msgs(q('proposed'), run)), { state: 'open', cardId: 'card_q' });
  assert.equal(shapeChoiceState(msgs(q('dismissed'))).state, 'none');
  for (const junk of [null, undefined, 7, [null], [{}], [{ blocks: [null, 3] }]]) assert.equal(shapeChoiceState(junk).state, 'none');
  const other = { kind: 'card', id: 'c', state: 'proposed', card: { type: 'question', answer: 'choice' } };
  assert.equal(shapeChoiceState(msgs(other)).state, 'none');
});

test('readShapeChoiceContext: browser thread on; bound, composer, no id or a read failure off; a Shaper link follows', () => {
  const readers = { conversationForThread: () => null, listMessages: () => [{ blocks: [] }], listRunLinks: () => [], findPipelineRowById: () => null, featureOfPipeline: () => null, designIdForThread: () => null };
  assert.deepEqual(readShapeChoiceContext('t1', { readers }), { on: true, followsFeature: false, messages: [{ blocks: [] }] });
  assert.equal(readShapeChoiceContext('t1', { readers: { ...readers, conversationForThread: () => ({ id: 'c' }) } }).on, false);
  assert.equal(readShapeChoiceContext('t1', { composer: true, readers }).on, false);
  assert.equal(readShapeChoiceContext('t1', { readers: { ...readers, designIdForThread: () => 'd_000000000001' } }).on, false, 'a design chat');
  assert.equal(readShapeChoiceContext('t1', { readers: { ...readers, designIdForThread: () => { throw new Error('x'); } } }).on, false);
  assert.equal(readShapeChoiceContext('', { readers }).on, false);
  assert.equal(readShapeChoiceContext('t1', { readers: { ...readers, listMessages: () => { throw new Error('x'); } } }).on, false);
  const link = [{ pipelineId: 'p1' }];
  assert.equal(readShapeChoiceContext('t1', { readers: { ...readers, listRunLinks: () => link, featureOfPipeline: () => ({ featureId: 'f' }) } }).followsFeature, true);
  assert.equal(readShapeChoiceContext('t1', { readers: { ...readers, listRunLinks: () => link, findPipelineRowById: () => ({ workflow_id: 'wf_shape' }) } }).followsFeature, true);
  assert.equal(readShapeChoiceContext('t1', { readers: { ...readers, listRunLinks: () => link, findPipelineRowById: () => ({ id: 'p1' }) } }).followsFeature, false);
});

test('shapeChoiceState: Run as is sticks while its last run card is proposed; started, scheduled or Use Shaper give none', () => {
  const q = (choice) => ({ kind: 'card', id: 'card_q', state: 'answered', card: { type: 'question', flow: 'shape-choice', choice } });
  const run = (state) => ({ kind: 'card', id: 'card_r' + state, state, card: { brief: 'x', projectKey: 'k' } });
  const st = (...blocks) => shapeChoiceState([{ blocks }]);
  assert.equal(st(q('run_as_is'), run('started')).state, 'none');
  assert.equal(st(q('run_as_is'), run('scheduled')).state, 'none');
  assert.equal(st(q('run_as_is'), run('dismissed'), run('proposed')).state, 'answered');
  assert.equal(st(q('run_as_is'), run('proposed'), run('started')).state, 'none');
  assert.equal(st(q('use_shaper'), run('proposed')).state, 'none');
});

test('gate: an open question holds every run card kind; off and follows-feature chats still mint', async () => {
  const open = { ...on, state: { state: 'open' } };
  const cards = [
    await propose({ assess: { size: 'small', openDecisions: [] } }),
    await propose({ when: { at: '2030-01-01T10:00:00Z' } }),
    await propose({ shape: { perspectives: ['product'] } }),
    await propose(BIG2),
  ];
  for (const card of cards) assert.equal(shapeChoiceGate({ card, input: {}, ...open }).kind, 'wait');
  assert.equal(shapeChoiceGate({ card: cards[3], input: { assess: { runAsIs: true } }, ...open }).kind, 'wait');
  for (const card of cards) {
    assert.equal(shapeChoiceGate({ card, input: {}, ...open, on: false }).card, card);
    assert.equal(shapeChoiceGate({ card, input: {}, ...open, followsFeature: true }).card, card);
  }
});

test('the pending line: exact words, added once at the end', () => {
  assert.equal(SHAPE_CHOICE_PENDING_LINE, 'Answer the question above first. Your pick decides which card you get: Shaper or the ordinary run.');
  assert.equal(withShapeChoicePendingLine('Hello.'), `Hello.\n\n${SHAPE_CHOICE_PENDING_LINE}`);
  assert.equal(withShapeChoicePendingLine(''), SHAPE_CHOICE_PENDING_LINE);
  assert.equal(withShapeChoicePendingLine(null), SHAPE_CHOICE_PENDING_LINE);
  assert.equal(withShapeChoicePendingLine(`Hi\n\n${SHAPE_CHOICE_PENDING_LINE}  \n`), `Hi\n\n${SHAPE_CHOICE_PENDING_LINE}`);
  const waitNote = shapeChoiceToolResult({ kind: 'wait' }).note;
  assert.match(waitNote, /nothing more/);
  assert.match(waitNote, /end your turn/);
  assert.doesNotMatch(waitNote, /as usual/);
});

test('SHAPE_CHOICE_OPEN_TURN_RULE: only a pick answers, no propose_run, nothing for a start message, brief answer otherwise, never the line', () => {
  const rule = SHAPE_CHOICE_OPEN_TURN_RULE;
  assert.ok(rule.startsWith('[plan it first? question open]'));
  assert.match(rule, /only a pick/i);
  assert.match(rule, /do not call propose_run/i);
  assert.match(rule, /preparing/i);
  assert.match(rule, /write nothing at all/i);
  assert.match(rule, /briefly/i);
  assert.equal(rule.includes(SHAPE_CHOICE_PENDING_LINE), false);
});

test('shapeChoiceReplyText: Worca\'s line once, text after the card dropped, progress lines kept', () => {
  const line = 'This looks like a big task.';
  const t = (text, cutAt) => shapeChoiceReplyText({ text, line, cutAt });
  assert.equal(t(`${line}`, 99), line);
  assert.equal(t(`${line}\n\n${line}`, 99), line);
  assert.equal(t('Checking.\n\nAfter the card.', 10), 'Checking.\n\n' + line);
  assert.equal(t(`Checking.\n\n${line}`, 1e9), `Checking.\n\n${line}`);
  assert.equal(t('', 0), line);
  assert.equal(shapeChoiceReplyText(), '');
  assert.equal(shapeChoiceReplyText({ text: 5, line, cutAt: 'x' }), line);
});

const counting = (extra = {}) => {
  const n = { listMessages: 0, listRunLinks: 0 };
  return { n, readers: { conversationForThread: () => null, designIdForThread: () => null, getThread: () => ({ mode: 'chat' }),
    listMessages: () => { n.listMessages += 1; return []; }, listRunLinks: () => { n.listRunLinks += 1; return []; }, ...extra } };
};

test('shapeChoiceOn / readShapeChoiceOpenCard read no message history', () => {
  const { n, readers } = counting({ lastCardOfFlow: () => ({ id: 'c1', state: 'proposed', card: { type: 'question' } }) });
  assert.equal(shapeChoiceOn('t', { readers }), true);
  assert.equal(shapeChoiceOn('t', { composer: true, readers }), false);
  assert.equal(shapeChoiceOn('t', { readers: { ...readers, conversationForThread: () => ({}) } }), false);
  assert.equal(shapeChoiceOn('t', { readers: { ...readers, designIdForThread: () => { throw new Error('x'); } } }), false);
  assert.equal(readShapeChoiceOpenCard('t', { readers }), 'c1');
  assert.equal(readShapeChoiceOpenCard('t', { composer: true, readers }), null);
  assert.equal(readShapeChoiceOpenCard('t', { readers: { lastCardOfFlow: () => ({ id: 'c1', state: 'answered', card: { type: 'question' } }) } }), null);
  assert.equal(readShapeChoiceOpenCard('t', { readers: { lastCardOfFlow: () => null } }), null);
  assert.equal(readShapeChoiceOpenCard('t', { readers: { lastCardOfFlow: () => { throw new Error('db'); } } }), null);
  assert.deepEqual(n, { listMessages: 0, listRunLinks: 0 });
});

test('shapeChoiceToolDep: setup reads no history; gate() reads it and asks', () => {
  const { n, readers } = counting();
  const dep = shapeChoiceToolDep('t', { readers });
  assert.deepEqual(n, { listMessages: 0, listRunLinks: 0 });
  const card = { brief: 'x', projectKey: 'k', nudge: { openDecisions: ['a', 'b'] } };
  const g = dep.gate(card, {});
  assert.equal(g.result.askFirst, true);
  assert.equal(n.listMessages, 1);
  assert.equal(shapeChoiceToolDep('t', { readers: { ...readers, conversationForThread: () => ({}) } }), null);
  assert.equal(shapeChoiceToolDep('t', { readers: { ...readers, designIdForThread: () => 'd' } }), null);
  assert.equal(shapeChoiceToolDep('t', { readers: { ...readers, getThread: () => ({ mode: 'composer' }) } }), null);
  assert.equal(shapeChoiceToolDep(null), null);
});
