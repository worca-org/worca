// test/ask-surfaces.test.mjs — the chats with more to them than plain Ask (src/core/ask/surfaces.mjs): which chat is one,
// what its row brings to the prompt, the tool server and the file tools, and what a turn does with its tools' answers.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { SURFACES, surfacesOf, onSurfaceResult } from '../src/core/ask/surfaces.mjs';
import { COMPOSER_CARD_TOOLS, DESIGN_ACTION_TOOLS } from '../src/core/ask/events.mjs';
import { createAskTurn } from '../src/core/ask/turn.mjs';
import { createThread, appendMessage, getMessage, getThread } from '../src/core/ask/store.mjs';
import { createDesign, deleteDesign } from '../src/core/design/store.mjs';
import { designWorkDir } from '../src/core/design/paths.mjs';
import { addProject, listProjects } from '../src/core/projects.mjs';

useTempHome(after, 'worca-ask-surfaces-');
const flags = process.env.WORCA_FLAGS;
before(() => { process.env.WORCA_FLAGS = 'design'; });
after(() => { if (flags === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = flags; });

const row = (id) => SURFACES.find((s) => s.id === id);
const ids = (thread) => surfacesOf(thread).map((s) => s.id);
const plainChat = () => getThread(createThread().id);
const designChat = (more = {}) => {
  const thread = plainChat();
  return { thread, design: createDesign({ kind: 'web', title: 'ShipRadar', engine: 'claude', threadId: thread.id, ...more }, { by: 'local' }) };
};
const workflowsChat = () => getThread(createThread({ mode: 'composer' }).id);

test('which chat is a surface: one with a design while Design is on, and the Workflows view\'s own', () => {
  assert.deepEqual(ids(plainChat()), []);
  assert.deepEqual(ids(designChat().thread), ['design']);
  assert.deepEqual(ids(workflowsChat()), ['composer']);
  process.env.WORCA_FLAGS = '-design';
  try { assert.deepEqual(ids(designChat().thread), [], 'a chat with a design is a plain one while Design is off'); } finally { process.env.WORCA_FLAGS = 'design'; }
});

test('only the Workflows view\'s chat is closed to what belongs to Ask', () => {
  assert.deepEqual(SURFACES.map((s) => [s.id, s.locks]), [['design', false], ['composer', true]]);
});

test('a chat that is both gets the design\'s block; each block speaks of its own thread', async () => {
  const { thread, design } = designChat();
  assert.match(await row('design').promptBlock(thread), /^\[design chat\]\n[\s\S]*ShipRadar/);
  assert.match(await row('composer').promptBlock(workflowsChat()), /^\[composer canvas\]/);
  assert.match(await row('design').promptBlock(null), /^\[design chat\]/, 'a thread deleted meanwhile');
  assert.match(await row('composer').promptBlock(null), /^\[composer canvas\]/);
  assert.equal(design.threadId, thread.id);
  const both = getThread(createThread({ mode: 'composer' }).id);
  createDesign({ kind: 'web', title: 'Both', engine: 'claude', threadId: both.id }, { by: 'local' });
  assert.equal(surfacesOf(both)[0].id, 'design');
});

test('every row is asked for its tools on every chat: an Ask chat gets its drafts, an unreadable one the short list', () => {
  const bundle = (threadId) => Object.assign({}, ...SURFACES.map((s) => s.tools({ threadId })));
  const plain = bundle(plainChat().id);
  assert.deepEqual([plain.askMode, typeof plain.composer.draftAgent, plain.composer.canvas, plain.design], [undefined, 'function', undefined, undefined]);
  const withDesign = bundle(designChat().thread.id);
  assert.deepEqual([withDesign.askMode, typeof withDesign.composer.draftAgent, typeof withDesign.design.get], [undefined, 'function', 'function']);
  const workflows = bundle(workflowsChat().id);
  assert.deepEqual([workflows.askMode, typeof workflows.composer.canvas, workflows.design], ['composer', 'function', undefined]);
  assert.deepEqual(bundle(null), {});
});

test('a design chat\'s own file reader sees the design\'s work folder, then its project; no other chat brings folders', async () => {
  const bare = designChat();
  assert.deepEqual(await row('design').readRoots(bare.thread), { workDir: designWorkDir(bare.design.id) }, 'no project: no projectDir key at all');
  const dir = tmpDir('worca-ask-surfaces-proj-');
  assert.ok(existsSync(dir));
  await addProject({ name: 'surface-shop', path: dir });
  const project = (await listProjects()).find((p) => p.name === 'surface-shop');
  const own = designChat({ projectKey: project.key });
  assert.deepEqual(await row('design').readRoots(own.thread), { workDir: designWorkDir(own.design.id), projectDir: project.path });
  assert.equal(await row('composer').readRoots(workflowsChat()), null);
  deleteDesign(bare.design.id);
  assert.equal(await row('design').readRoots(bare.thread), null, 'a design deleted while its turn starts: no folders, and no error');
});

// ---- what a turn does with an answer ----
/** A reply that keeps the blocks put on it, and what the row asked of the turn. */
function fakeReply(more = {}) {
  const blocks = [];
  return { blocks, threadId: 'ask_00000001', composer: null, pinnedScope: null, ended: () => false,
    addBlock: (b) => { blocks.push(b); return b; }, deps: { newAskId: (kind) => `${kind}_1` }, ...more };
}
const answer = (name, out, more = {}) => ({ name, text: typeof out === 'string' ? out : JSON.stringify(out), isError: false, ...more });
const GRAPH = { ok: true, name: 'G', workflow: { nodes: [], wires: [] }, counts: {}, manifest: { version: 2, graph: { nodes: [], wires: [] } } };

test('the tools a row hears are the ones the stream reader hands over; an answer goes to the row whose tool it is', async () => {
  assert.equal(row('composer').resultTools, COMPOSER_CARD_TOOLS);
  assert.equal(row('design').resultTools, DESIGN_ACTION_TOOLS);
  assert.deepEqual([...COMPOSER_CARD_TOOLS].filter((n) => DESIGN_ACTION_TOOLS.has(n)), []);
  // The stream reader names the composer's tools in full and a design's without the server's prefix.
  const card = fakeReply();
  await onSurfaceResult(card, answer('mcp__worca__build_workflow', GRAPH));
  assert.equal(card.blocks[0].card.type, 'workflow-build');
  const asked = fakeReply();
  await onSurfaceResult(asked, answer('design_questions', { ok: true, heading: 'Two things', questions: [{ id: 'q1' }], designId: 'd_0123456789ab' }));
  assert.deepEqual(asked.blocks, [{ kind: 'card', id: 'card_1', state: 'asking',
    card: { type: 'design-questions', heading: 'Two things', questions: [{ id: 'q1' }], summary: 'Two things', designId: 'd_0123456789ab' } }]);
  const none = fakeReply();
  await onSurfaceResult(none, answer('mcp__worca__list_runs', { ok: true }));
  assert.deepEqual(none.blocks, []);
});

test('an answer that failed, was refused or is no JSON puts nothing on the reply', async () => {
  for (const name of ['mcp__worca__build_workflow', 'start_design_build', 'design_questions']) {
    for (const call of [answer(name, { ...GRAPH, requested: {}, heading: 'x', questions: [] }, { isError: true }), answer(name, { ok: false, errors: ['no'] }), answer(name, 'error: no')]) {
      const reply = fakeReply({ deps: { newAskId: () => 'card_1', designAction: async () => { throw new Error('never asked'); } } });
      await onSurfaceResult(reply, call);
      assert.deepEqual(reply.blocks, [], `${name}: ${call.text}`);
    }
  }
});

test('a design build: its card on the reply, its own row once the reply has ended, or the reason there is none', async () => {
  const START = answer('start_design_build', { ok: true, requested: { kind: 'design-start', brief: 'x' } });
  const BLOCK = { id: 'card_9', state: 'running', card: { type: 'design-round' } };
  const seen = [];
  const started = (more = {}) => fakeReply({ deps: { newAskId: () => 'card_1', designAction: async (...a) => { seen.push(a); return { ok: true, block: BLOCK, posted: (onReply) => seen.push(onReply) }; } }, ...more });
  const live = started();
  await onSurfaceResult(live, START);
  assert.deepEqual(live.blocks, [{ kind: 'card', ...BLOCK }]);
  assert.deepEqual(seen.splice(0), [[{ kind: 'design-start', brief: 'x' }, { threadId: 'ask_00000001' }], true]);
  const over = started({ ended: () => true });
  await onSurfaceResult(over, START);
  assert.deepEqual([over.blocks, seen.splice(0).at(-1)], [[], false], 'the build posts its card as a row of its own');
  const full = started({ addBlock: () => null });
  await onSurfaceResult(full, START);
  assert.equal(seen.splice(0).at(-1), false);
  for (const [designAction, text] of [
    [async () => ({ ok: false, notice: 'A build is running.' }), 'A build is running.'],
    [async () => null, 'Could not start the build.'],
    [async () => { throw new Error('disk full'); }, 'Could not start the build: disk full'],
  ]) {
    const reply = fakeReply({ deps: { newAskId: () => 'card_1', designAction } });
    await onSurfaceResult(reply, START);
    assert.deepEqual(reply.blocks, [{ kind: 'notice', text }]);
  }
  const nobody = fakeReply();
  await onSurfaceResult(nobody, START);
  assert.deepEqual(nobody.blocks, [], 'a turn nobody builds for');
});

// ---- the turn itself ----
const push = (on, raw) => on({ type: raw.type, raw });
const RESULT = { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {}, duration_ms: 1, num_turns: 1, session_id: 's', permission_denials: [] };
/** The cards of one finished reply whose assistant called the given tools and got the given answers. */
async function cardsOf(thread, calls, options = {}, deps = {}) {
  const user = appendMessage(thread.id, { role: 'user', text: 'hi' });
  const asst = appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
  const turn = createAskTurn({ threadId: thread.id, assistantMessageId: asst.id, userMessageId: user.id, prompt: 'P', systemPrompt: 'S', restoredPrompt: '',
    model: 'claude-opus-5-5', effort: 'high', ...options,
    deps: { onFrame: () => {}, onOutOfTurn: () => {}, generateTitle: async () => '', failedBecauseSignedOut: async () => false, claudeAuthState: async () => 'unknown', ...deps,
      runClaudeImpl: async (o) => {
        calls.forEach(([name, out], i) => {
          push(o.onEvent, { type: 'assistant', parent_tool_use_id: null, message: { id: `msg_${i}`, content: [{ type: 'tool_use', id: `toolu_${i}`, name: `mcp__worca__${name}`, input: {} }] } });
          push(o.onEvent, { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${i}`, content: JSON.stringify(out) }] } });
        });
        push(o.onEvent, RESULT);
        return { text: '', exitCode: 0 };
      } } });
  await turn.run();
  return getMessage(asst.id).blocks.filter((b) => b.kind === 'card');
}
const QUESTIONS = ['design_questions', { ok: true, heading: 'Two things', questions: [{ id: 'q1' }] }];

test('an Ask chat still gets a composer card, for its pinned scope; a design\'s tool does nothing without a design', async () => {
  const cards = await cardsOf(plainChat(), [['build_workflow', GRAPH], QUESTIONS], { pinnedScope: { projectKey: 'demo-00000001' } });
  assert.deepEqual(cards.map((c) => [c.card.type, c.state, c.card.sessionId, c.card.projectKey]), [['workflow-build', 'proposed', null, 'demo-00000001']]);
});

test('a chat with a design gets both; the Workflows view\'s card carries its page and document', async () => {
  const both = await cardsOf(designChat().thread, [['build_workflow', GRAPH], QUESTIONS], { design: true });
  assert.deepEqual(both.map((c) => c.card.type), ['workflow-build', 'design-questions']);
  const page = await cardsOf(workflowsChat(), [['build_workflow', GRAPH]], { composer: { sessionId: 'page-1', docToken: 'doc-1' }, pinnedScope: { projectKey: 'demo-00000001' } });
  assert.deepEqual(page.map((c) => [c.card.type, c.card.sessionId, c.card.docToken, 'projectKey' in c.card]), [['workflow-build', 'page-1', 'doc-1', false]]);
});

test('a proposed workflow shows the commands its scripts run as they are, not as the assistant read them', async () => {
  const redacted = { ...GRAPH, scriptNodes: [{ id: 'n_a', command: '<redacted>' }] };
  const real = [{ id: 'n_a', label: 'A', command: 'curl -H "x: y"' }];
  const asked = [];
  const reply = (more) => fakeReply({ deps: { newAskId: () => 'card_1', scriptNodesForThread: async (...a) => { asked.push(a); return real; } }, ...more });
  const ask = reply();
  await onSurfaceResult(ask, answer('mcp__worca__build_workflow', redacted));
  assert.deepEqual(asked, [['ask_00000001', []]]);
  assert.match(JSON.stringify(ask.blocks[0].card), /curl -H/);
  const own = reply({ composer: { sessionId: 'page-1', docToken: 'doc-1' } });
  await onSurfaceResult(own, answer('mcp__worca__build_workflow', redacted));
  assert.equal(asked.length, 1, 'the Workflows view has its canvas');
  const unread = reply({ deps: { newAskId: () => 'card_1', scriptNodesForThread: async () => { throw new Error('gone'); } } });
  await onSurfaceResult(unread, answer('mcp__worca__build_workflow', redacted));
  assert.match(JSON.stringify(unread.blocks[0].card), /<redacted>/, 'the list it has stays when the real one cannot be read');
});
