import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createAskTools } from '../src/core/ask/tools.mjs';
import { defaultToolDeps } from '../src/core/ask/tool-deps.mjs';
import { createThread as makeThread, appendMessage, updateThread } from '../src/core/ask/store.mjs';
import { createConversation } from '../src/core/chat/conversations.mjs';
import { shapeChoiceAsk, shapeChoiceCard } from '../src/core/ask/shape-choice.mjs';
import { createDesign } from '../src/core/design/store.mjs';
import { createProposalValidator } from '../src/core/ask/proposal.mjs';

useTempHome(after);
const createThread = (opts) => { const t = makeThread(opts); updateThread(t.id, { context: { pinned: true, projectKey: 'demo-00000001' } }); return t; };
const { validateProposal } = createProposalValidator({
  listProjects: async () => [{ key: 'demo-00000001', name: 'Demo', path: '/p/demo', exists: true }],
  readWorkflow: async (id) => ({ id, name: id }), assertRunnableWorkflow: async (id) => ({ id }), readGuardrailSet: async (id) => ({ id }),
  isGitRepo: () => true, pathExists: () => true, memberWorkMode: () => 'git',
});
const BIG = { projectKey: 'demo-00000001', brief: 'build it', assess: { size: 'large', openDecisions: ['a', 'b'] } };
const toolsFor = (threadId) => createAskTools({ ...defaultToolDeps({ threadId }), validateProposal });

test('defaultToolDeps: shapeChoice on a browser thread only', () => {
  const browser = createThread();
  assert.ok(defaultToolDeps({ threadId: browser.id }).shapeChoice);
  assert.equal(defaultToolDeps({ threadId: null }).shapeChoice, null, 'the external MCP surface has no thread');
  const bound = createThread();
  createConversation({ plugin: 'discord', channelId: 'c', platform: 'discord', parentChatId: 'p', chatId: 'x', ownerUserId: 'u', worcaIdentity: 'w', askThreadId: bound.id });
  assert.equal(defaultToolDeps({ threadId: bound.id }).shapeChoice, null);
  assert.ok(defaultToolDeps({ threadId: bound.id }).chatQuestions);
  const composer = createThread({ mode: 'composer' });
  assert.equal(defaultToolDeps({ threadId: composer.id }).shapeChoice, null);
  const designChat = createThread();
  createDesign({ kind: 'web', title: 'D', threadId: designChat.id });
  assert.equal(defaultToolDeps({ threadId: designChat.id }).shapeChoice, null, 'a chat that holds a design is never asked');
});

test('propose_run on a big task returns askFirst; ask_question refuses before the gate, accepts the ask input, refuses others', async () => {
  const t = createThread();
  const tools = toolsFor(t.id);
  const early = await tools.call('ask_question', shapeChoiceAsk());
  assert.equal(early.ok, false);
  assert.match(early.errors[0], /only asks the "plan it first\?" question/);
  const r = await tools.call('propose_run', BIG);
  assert.equal(r.ok, false);
  assert.equal(r.askFirst, true);
  assert.equal(r.line, undefined);
  assert.deepEqual(r.ask, shapeChoiceAsk());
  assert.equal(r.card, undefined);
  const other = await tools.call('ask_question', { answer: 'choice', question: 'Q?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  assert.match(other.errors[0], /pass the ask input propose_run gave you/);
  const ok = await tools.call('ask_question', { ...shapeChoiceAsk(), question: 'my own words' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.card, shapeChoiceCard());
  assert.equal(typeof ok.note, 'string');
});

test('Chat proposes Shaper itself: a big propose_run with `shape` mints the Shaper card at once and no question is asked', async () => {
  const t = createThread();
  const tools = toolsFor(t.id);
  const r = await tools.call('propose_run', { ...BIG, shape: { perspectives: ['product'] } });
  assert.equal(r.ok, true);
  assert.equal(r.card.workflowId, 'wf_shape');
  assert.ok(r.card.shape);
  assert.equal(r.nudge, undefined);
  assert.equal(r.askFirst, undefined);
  const ask = await tools.call('ask_question', shapeChoiceAsk());
  assert.equal(ask.ok, false);
});

test('propose_run: small task mints the card; runAsIs drops the nudge; an open question waits', async () => {
  const t = createThread();
  const tools = toolsFor(t.id);
  const small = await tools.call('propose_run', { ...BIG, assess: { size: 'small', openDecisions: [] } });
  assert.equal(small.ok, true);
  const asIs = await tools.call('propose_run', { ...BIG, assess: { ...BIG.assess, runAsIs: true } });
  assert.equal(asIs.ok, true);
  assert.equal('nudge' in asIs.card, false);
  appendMessage(t.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: 'card_q', state: 'proposed', card: shapeChoiceCard() }] });
  const waiting = await tools.call('propose_run', BIG);
  assert.equal(waiting.waiting, true);
});

test('a thread without the gate: propose_run unchanged and no browser ask_question listed', async () => {
  const deps = { ...defaultToolDeps({ threadId: null }), validateProposal, pinnedScope: () => ({ projectKey: 'demo-00000001' }) };
  const tools = createAskTools(deps);
  const r = await tools.call('propose_run', BIG);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.card.nudge, 'the card keeps its nudge');
  assert.equal(tools.list().some((d) => d.name === 'ask_question'), false);
});

test('propose_run: an open question holds a small and a runAsIs card; a design chat still mints', async () => {
  const t = createThread();
  appendMessage(t.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: 'card_q', state: 'proposed', card: shapeChoiceCard() }] });
  const tools = toolsFor(t.id);
  for (const assess of [{ size: 'small', openDecisions: [] }, { ...BIG.assess, runAsIs: true }]) {
    const r = await tools.call('propose_run', { ...BIG, assess });
    assert.equal(r.ok, false);
    assert.equal(r.waiting, true);
    assert.equal(r.card, undefined);
  }
  const designChat = createThread();
  createDesign({ kind: 'web', title: 'D', threadId: designChat.id });
  const small = await toolsFor(designChat.id).call('propose_run', { ...BIG, assess: { size: 'small', openDecisions: [] } });
  assert.equal(small.ok, true);
});
