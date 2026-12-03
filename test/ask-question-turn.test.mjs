import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createAskTurn } from '../src/core/ask/turn.mjs';
import { createThread, appendMessage, getMessage } from '../src/core/ask/store.mjs';
import { shapeChoiceCard, shapeChoiceAsk, shapeChoiceLine, SHAPE_CHOICE_PENDING_LINE, SHAPE_CHOICE_OPEN_TURN_RULE } from '../src/core/ask/shape-choice.mjs';

useTempHome(after);
const push = (onEvent, raw) => onEvent({ type: raw.type, raw });
const toolUse = (onEvent, msgId, toolId, name, input) => push(onEvent, { type: 'assistant', message: { id: msgId, content: [{ type: 'tool_use', id: toolId, name, input }] }, parent_tool_use_id: null });
const toolResult = (onEvent, toolId, text) => push(onEvent, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: [{ type: 'text', text }] }] }, parent_tool_use_id: null });
const RESULT = { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, modelUsage: {}, duration_ms: 1, num_turns: 1, session_id: 'sess-q', permission_denials: [] };
const Q = (question) => ({ answer: 'choice', question, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });

test('_onQuestion: the parent re-validates the input (child ok is not enough) and keeps one open question per turn', async () => {
  const thread = createThread();
  const user = appendMessage(thread.id, { role: 'user', text: 'hi' });
  const asst = appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
  const turn = createAskTurn({ threadId: thread.id, assistantMessageId: asst.id, userMessageId: user.id, prompt: 'P', systemPrompt: 'S', restoredPrompt: 'R',
    model: 'claude-opus-5-5', effort: 'high', resumeSessionId: null, firstTurn: false, firstText: 'hi', deterministicTitle: null, mock: null, attachmentNames: {},
    deps: { onFrame: () => {}, onOutOfTurn: () => {}, generateTitle: async () => '', failedBecauseSignedOut: async () => false, claudeAuthState: async () => 'unknown',
      shapeChoiceContext: () => ({ on: false, followsFeature: false, messages: [] }),
      runClaudeImpl: async (opts) => {
        const ok = '{"ok":true,"card":{}}';
        toolUse(opts.onEvent, 'msg_1', 'toolu_q3', 'mcp__worca__ask_question', Q('Refused?'));
        toolResult(opts.onEvent, 'toolu_q3', '{"ok":false,"errors":["x"]}');
        toolUse(opts.onEvent, 'msg_1', 'toolu_q0', 'mcp__worca__ask_question', { answer: 'choice', question: 'bad', options: [{ id: 'a', label: 'A' }] });
        toolResult(opts.onEvent, 'toolu_q0', ok);
        toolUse(opts.onEvent, 'msg_1', 'toolu_q1', 'mcp__worca__ask_question', Q('First?'));
        toolResult(opts.onEvent, 'toolu_q1', ok);
        toolUse(opts.onEvent, 'msg_1', 'toolu_q2', 'mcp__worca__ask_question', Q('Second?'));
        toolResult(opts.onEvent, 'toolu_q2', ok);
        push(opts.onEvent, RESULT);
        return { text: '', exitCode: 0 };
      } },
  });
  await turn.run();
  const cards = getMessage(asst.id).blocks.filter((b) => b.kind === 'card');
  assert.deepEqual(cards.map((c) => [c.state, c.card.type, c.card.question]), [['proposed', 'question', 'First?']]);
});

// ── "Plan it first?" (shape-choice.mjs): the parent's half of the gate ──
const bigCard = (extra = {}) => ({ brief: 'build it', projectKey: 'demo-00000001', nudge: { reason: 'large', size: 'large', openDecisions: ['a', 'b'], perspectives: ['product'] }, ...extra });
// The cheap open check, derived from the injected context's messages unless a test passes its own.
const openFromContext = (context) => (threadId, opts) => {
  const ctx = context(threadId, opts);
  const cards = (ctx.messages || []).flatMap((m) => m.blocks || []).filter((b) => b.kind === 'card' && b.card && b.card.flow === 'shape-choice');
  const last = cards[cards.length - 1];
  return last && last.state === 'proposed' ? last.id : null;
};
async function runShapeTurn({ context, calls, replyText = null, preText = null, openCard = openFromContext(context), frames = null, seen = null, validate = async () => ({ ok: true, card: bigCard() }) }) {
  const thread = createThread();
  const user = appendMessage(thread.id, { role: 'user', text: 'hi' });
  const asst = appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
  const turn = createAskTurn({ threadId: thread.id, assistantMessageId: asst.id, userMessageId: user.id, prompt: 'P', systemPrompt: 'S', restoredPrompt: 'R',
    model: 'claude-opus-5-5', effort: 'high', resumeSessionId: null, firstTurn: false, firstText: 'hi', deterministicTitle: null, mock: null, attachmentNames: {},
    deps: { onFrame: (f) => { if (frames) frames.push(f); }, onOutOfTurn: () => {}, generateTitle: async () => '', failedBecauseSignedOut: async () => false, claudeAuthState: async () => 'unknown',
      validateProposal: validate, shapeChoiceContext: context, shapeChoiceOpenCard: openCard,
      runClaudeImpl: async (opts) => {
        if (seen) seen.push(opts.prompt);
        if (preText) push(opts.onEvent, { type: 'assistant', message: { id: 'msg_0', content: [{ type: 'text', text: preText }] }, parent_tool_use_id: null });
        calls.forEach(([name, input, out], i) => { toolUse(opts.onEvent, 'msg_1', `toolu_${i}`, `mcp__worca__${name}`, input); toolResult(opts.onEvent, `toolu_${i}`, JSON.stringify(out)); });
        if (replyText) push(opts.onEvent, { type: 'assistant', message: { id: 'msg_2', content: [{ type: 'text', text: replyText }] }, parent_tool_use_id: null });
        push(opts.onEvent, RESULT);
        return { text: '', exitCode: 0 };
      } },
  });
  await turn.run();
  lastText = getMessage(asst.id).text;
  return getMessage(asst.id).blocks;
}
let lastText = '';
const browser = (state = []) => () => ({ on: true, followsFeature: false, messages: state });
const answeredBlock = (choice) => ({ kind: 'card', id: 'card_q', state: 'answered', card: { ...shapeChoiceCard(), choice } });
const askFirstOut = { ok: false, askFirst: true };

test('shape-choice parent: a big propose_run in a browser thread mints no card and no notice; ask_question then mints the canonical card', async () => {
  const blocks = await runShapeTurn({ context: browser(), calls: [
    ['propose_run', { brief: 'build it', assess: { size: 'large', openDecisions: ['a', 'b'] } }, askFirstOut],
    ['ask_question', { ...shapeChoiceAsk(), question: 'my own words', why: 'mine' }, { ok: true, card: {} }],
  ] });
  const cards = blocks.filter((b) => b.kind === 'card');
  assert.equal(blocks.some((b) => b.kind === 'notice'), false);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].card, shapeChoiceCard());
  assert.equal(cards[0].state, 'proposed');
});

test('shape-choice parent: ask_question mints nothing without the gate having asked, or with other options', async () => {
  const early = await runShapeTurn({ context: browser(), calls: [['ask_question', shapeChoiceAsk(), { ok: true, card: {} }]] });
  assert.equal(early.filter((b) => b.kind === 'card').length, 0);
  const other = await runShapeTurn({ context: browser(), calls: [
    ['propose_run', { brief: 'x' }, askFirstOut], ['ask_question', Q('Other?'), { ok: true, card: {} }]] });
  assert.equal(other.filter((b) => b.kind === 'card').length, 0);
});

test('shape-choice parent: a channel thread (gate off) mints today\'s cards', async () => {
  const off = () => ({ on: false, followsFeature: false, messages: [] });
  const blocks = await runShapeTurn({ context: off, calls: [['propose_run', { brief: 'x' }, { ok: true }], ['ask_question', Q('Which?'), { ok: true, card: {} }]] });
  const cards = blocks.filter((b) => b.kind === 'card');
  assert.deepEqual(cards.map((c) => c.card.type ?? 'run'), ['run', 'question']);
  assert.ok(cards[0].card.nudge, 'the run card keeps its nudge');
});

test('shape-choice parent: after "Run as is" the card mints without nudge; after "Use Shaper" a shaped card mints; no second ask', async () => {
  const asIs = await runShapeTurn({ context: browser([{ blocks: [answeredBlock('run_as_is')] }]), calls: [['propose_run', { brief: 'x' }, { ok: true }]] });
  const run = asIs.filter((b) => b.kind === 'card');
  assert.equal(run.length, 1);
  assert.equal('nudge' in run[0].card, false);
  const shaped = await runShapeTurn({ context: browser([{ blocks: [answeredBlock('use_shaper')] }]),
    validate: async () => ({ ok: true, card: bigCard({ shape: { perspectives: ['product', 'qa'] }, nudge: undefined }) }),
    calls: [['propose_run', { brief: 'x', shape: { perspectives: ['product', 'qa'] } }, { ok: true }]] });
  assert.deepEqual(shaped.filter((b) => b.kind === 'card')[0].card.shape, { perspectives: ['product', 'qa'] });
});

test('shape-choice parent: Chat proposing Shaper itself mints the Shaper card with no question card and no reminder', async () => {
  const blocks = await runShapeTurn({ context: browser(), replyText: 'Planning it.',
    validate: async () => ({ ok: true, card: bigCard({ shape: { perspectives: ['product'] }, nudge: undefined }) }),
    calls: [['propose_run', { brief: 'x', shape: { perspectives: ['product'] } }, { ok: true }]] });
  const cards = blocks.filter((b) => b.kind === 'card');
  assert.equal(cards.length, 1);
  assert.ok(cards[0].card.shape);
  assert.equal(cards.some((b) => b.card.type === 'question'), false);
  assert.equal(lastText.includes(SHAPE_CHOICE_PENDING_LINE), false);
});

test('shape-choice parent: with a question open, a second big propose_run mints nothing and ask_question adds no second card', async () => {
  const open = { kind: 'card', id: 'card_q', state: 'proposed', card: shapeChoiceCard() };
  const blocks = await runShapeTurn({ context: browser([{ blocks: [open] }]), calls: [
    ['propose_run', { brief: 'x' }, { ok: false, waiting: true }], ['ask_question', shapeChoiceAsk(), { ok: true, card: {} }]] });
  assert.equal(blocks.filter((b) => b.kind === 'card').length, 0);
  assert.equal(blocks.some((b) => b.kind === 'notice'), false);
});

test('shape-choice parent: with a question open, a small card (no nudge) and a runAsIs card mint no run card', async () => {
  const open = { kind: 'card', id: 'card_q', state: 'proposed', card: shapeChoiceCard() };
  const small = async () => ({ ok: true, card: { brief: 'small', projectKey: 'demo-00000001' } });
  const blocks = await runShapeTurn({ context: browser([{ blocks: [open] }]), validate: small, calls: [
    ['propose_run', { brief: 'small' }, { ok: false, waiting: true }],
    ['propose_run', { brief: 'small', assess: { runAsIs: true } }, { ok: false, waiting: true }]] });
  assert.equal(blocks.filter((b) => b.kind === 'card').length, 0);
});

test('shape-choice parent: a rejected proposal still gives its notice; a context reader that throws mints as today', async () => {
  const rejected = await runShapeTurn({ context: browser(), validate: async () => ({ ok: false, errors: ['nope'] }), calls: [['propose_run', { brief: 'x' }, { ok: false }]] });
  assert.deepEqual(rejected.filter((b) => b.kind === 'notice').map((b) => b.text), ['Proposal rejected: nope']);
  const thrown = await runShapeTurn({ context: () => { throw new Error('db'); }, calls: [['propose_run', { brief: 'x' }, { ok: true }]] });
  const cards = thrown.filter((b) => b.kind === 'card');
  assert.equal(cards.length, 1);
  assert.ok(cards[0].card.nudge);
});

test("cases: 'Run as is', then 'change the branch' → updated run card, no new question", async () => {
  const run = { kind: 'card', id: 'card_r', state: 'proposed', card: { brief: 'x', projectKey: 'demo-00000001' } };
  const blocks = await runShapeTurn({ context: browser([{ blocks: [answeredBlock('run_as_is'), run] }]), calls: [['propose_run', { brief: 'x' }, { ok: true }]] });
  const cards = blocks.filter((b) => b.kind === 'card');
  assert.equal(cards.length, 1);
  assert.equal('nudge' in cards[0].card, false);
  assert.equal(cards.some((b) => b.card.type === 'question'), false);
});

test('shape-choice parent: after the run card started, a new big task asks again', async () => {
  const run = { kind: 'card', id: 'card_r', state: 'started', card: { brief: 'x', projectKey: 'demo-00000001' } };
  const blocks = await runShapeTurn({ context: browser([{ blocks: [answeredBlock('run_as_is'), run] }]), calls: [['propose_run', { brief: 'x' }, { ok: true }]] });
  assert.equal(blocks.filter((b) => b.kind === 'card').length, 0);
});

test('cases: Chat follows a Shaper feature and a new idea arrives → routed as today', async () => {
  const blocks = await runShapeTurn({ context: () => ({ on: true, followsFeature: true, messages: [] }), calls: [['propose_run', { brief: 'x' }, { ok: true }]] });
  const cards = blocks.filter((b) => b.kind === 'card');
  assert.equal(cards.length, 1);
  assert.ok(cards[0].card.nudge, 'minted with its nudge');
  assert.equal(cards.some((b) => b.card.type === 'question'), false);
});

test('shape-choice parent: an open question ends the finished reply with the reminder, in the stored text and the ask-done frame', async () => {
  const open = { kind: 'card', id: 'card_q', state: 'proposed', card: shapeChoiceCard() };
  const frames = [];
  const blocks = await runShapeTurn({ context: browser([{ blocks: [open] }]), frames, replyText: 'Sure.',
    calls: [['propose_run', { brief: 'x' }, { ok: false, waiting: true }]] });
  assert.equal(blocks.some((b) => b.kind === 'card'), false);
  assert.equal(lastText, SHAPE_CHOICE_PENDING_LINE);
  assert.equal(frames.find((f) => f.type === 'ask-done').text, lastText);
  await runShapeTurn({ context: browser([{ blocks: [open] }]), replyText: 'It is 4 files.', calls: [] });
  assert.equal(lastText, `It is 4 files.\n\n${SHAPE_CHOICE_PENDING_LINE}`);
});

test('shape-choice parent: no reminder when answered, none, gate off, following a feature, asked this turn, or the reader throws', async () => {
  const open = { kind: 'card', id: 'card_q', state: 'proposed', card: shapeChoiceCard() };
  const noLine = async (context, calls = []) => { await runShapeTurn({ context, replyText: 'Hello.', calls }); assert.equal(lastText, 'Hello.'); };
  await noLine(browser([{ blocks: [answeredBlock('run_as_is')] }]));
  await noLine(browser());
  await noLine(() => ({ on: false, followsFeature: false, messages: [{ blocks: [open] }] }));
  await noLine(() => ({ on: true, followsFeature: true, messages: [{ blocks: [open] }] }));
  await noLine(() => { throw new Error('db'); });
  // Asked this turn: no pending reminder; Worca's own line replaces the text after the card.
  await runShapeTurn({ context: browser(), replyText: 'Hello.', calls: [['propose_run', { brief: 'x' }, askFirstOut], ['ask_question', shapeChoiceAsk(), { ok: true, card: {} }]] });
  assert.equal(lastText.includes(SHAPE_CHOICE_PENDING_LINE), false);
  assert.equal(lastText.includes('Hello.'), false);
});

test('a plain turn reads no thread history for the gate', async () => {
  let reads = 0;
  const context = () => { reads += 1; return { on: true, followsFeature: false, messages: [] }; };
  await runShapeTurn({ context, openCard: () => null, replyText: 'Hello.', calls: [] });
  assert.equal(reads, 0);
  assert.equal(lastText.includes(SHAPE_CHOICE_PENDING_LINE), false);
});

test("an open card: the turn's prompt ends with the open-question rule, once", async () => {
  const seen = [];
  await runShapeTurn({ context: browser(), openCard: () => 'card_q', seen, replyText: 'Hi.', calls: [] });
  assert.equal(seen[0], `P\n\n${SHAPE_CHOICE_OPEN_TURN_RULE}`);
});

test('no open card: the prompt is unchanged and no history is read', async () => {
  const seen = [];
  let reads = 0;
  const context = () => { reads += 1; return { on: true, followsFeature: false, messages: [] }; };
  await runShapeTurn({ context, openCard: () => null, seen, replyText: 'Hi.', calls: [] });
  assert.equal(seen[0], 'P');
  assert.equal(reads, 0);
});

test('a reader that throws: the prompt is unchanged', async () => {
  const seen = [];
  await runShapeTurn({ context: browser(), openCard: () => { throw new Error('db'); }, seen, replyText: 'Hi.', calls: [] });
  assert.equal(seen[0], 'P');
});

test('a wait turn shows no model text before or after the line', async () => {
  const open = { kind: 'card', id: 'card_q', state: 'proposed', card: shapeChoiceCard() };
  const blocks = await runShapeTurn({ context: browser([{ blocks: [open] }]), preText: 'Reading this as Run as is, preparing the run card.',
    replyText: 'Nothing has started yet.', calls: [['propose_run', { brief: 'x' }, { ok: false, waiting: true }]] });
  assert.equal(lastText, SHAPE_CHOICE_PENDING_LINE);
  assert.equal(blocks.some((b) => b.kind === 'card'), false);
});

test('an open card found cheaply still gets the pending line once', async () => {
  const open = { kind: 'card', id: 'card_q', state: 'proposed', card: shapeChoiceCard() };
  await runShapeTurn({ context: browser([{ blocks: [open] }]), openCard: () => 'card_q', replyText: `Sure.\n\n${SHAPE_CHOICE_PENDING_LINE}`, calls: [] });
  assert.equal(lastText.split(SHAPE_CHOICE_PENDING_LINE).length - 1, 1);
});

test('the line is written once by Worca and nothing follows the card', async () => {
  const line = shapeChoiceLine(2);
  const frames = [];
  const blocks = await runShapeTurn({ context: browser(), frames, preText: `Checking the repo.\n\n${line}`,
    replyText: 'Nothing has started yet. Pick Use Shaper or Run as is on the card above.',
    calls: [['propose_run', { brief: 'build it', assess: { size: 'large', openDecisions: ['a', 'b'] } }, askFirstOut],
      ['ask_question', shapeChoiceAsk(), { ok: true, card: {} }]] });
  const want = `Checking the repo.\n\n${line}`;
  assert.equal(lastText, want);
  assert.equal(frames.filter((f) => f.type === 'ask-done').every((f) => (f.text ?? f.message?.text ?? want) === want), true);
  assert.equal(blocks.filter((b) => b.kind === 'card' && b.state === 'proposed').length, 1);
});

test('no model text: the reply is the line alone', async () => {
  await runShapeTurn({ context: browser(), calls: [['propose_run', { brief: 'build it', assess: { size: 'large', openDecisions: ['a', 'b'] } }, askFirstOut],
    ['ask_question', shapeChoiceAsk(), { ok: true, card: {} }]] });
  assert.equal(lastText, shapeChoiceLine(2));
});
