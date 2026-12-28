import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { createThread, appendMessage, linkRun, listMessages, updateRunLink, updateThread, setArchived, getThread } from '../src/core/ask/store.mjs';
import { RUN_EVENT_LIMITS } from '../src/core/ask/run-events.mjs';
import { buildAskSpawnOptions } from '../src/core/ask/spawn.mjs';
import { addDiffComment, getDiffComment } from '../src/core/diff-comments.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

const ENV_KEYS = ['WORCA_MOCK', 'WORCA_FLAGS', 'WORCA_BROKER_URL'];
const prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
let srv, wsBase, mod, wake, settings;

after(async () => {
  await idle();
  for (const [, job] of mod._testing.askJobs) { try { job.turn?.stop?.(); } catch {} }
  mod._testing.ctx.runs.clear();
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  for (const k of ENV_KEYS) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
});
const homeDir = useTempHome(after, 'worca-cc-runwake-');

before(async () => {
  process.env.WORCA_MOCK = '1';
  delete process.env.WORCA_FLAGS;
  delete process.env.WORCA_BROKER_URL;
  mod = await import('../ui/server.mjs');
  wake = { ...mod._testing.ctx.runEvents, _testing: (await import('../ui/server/run-events.mjs'))._testing };
  settings = await import('../src/core/settings.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;
  const { addManualServer, putMember } = await import('../src/core/mcp/store.mjs');
  const def = await addManualServer('docs', { type: 'http', url: 'https://docs.example.com/mcp', fields: [], description: 'Team docs' });
  await putMember('general', 'manual:docs', { enabled: true, values: {} }, { def });
});

const idle = async () => {
  for (let i = 0; i < 1000 && [...mod._testing.askJobs.values()].some((j) => j.status === 'running'); i++) await new Promise((r) => setTimeout(r, 10));
};
const tick = () => new Promise((r) => setImmediate(r));
async function waitFor(pred, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 15));
  }
}

const STEPPER = { version: 2, graph: { nodes: [{ id: 'n_split', label: 'Split' }] }, steps: [] };
const PQ = (id = 'q1', over = {}) => ({ type: 'question', id, kind: 'clarify', nodeId: 'n_split', agent: 'splitter',
  questions: [{ id: 'q', question: 'Write these four plans?' }], ...over });
const CARD = { title: 'Plan team accounts', brief: 'Plan it', workflowId: 'wf_default' };
let n = 0;

function setup({ origin = 'card', card = CARD, context = null, follow = true, thread: shared = null, pid: givenPid = null } = {}) {
  n += 1;
  const pid = givenPid || `7e5a1c${String(n).padStart(2, '0')}`;
  const runId = `uuid-wake-${n}`;
  const thread = shared || createThread({});
  if (context) updateThread(thread.id, { context });
  const cardId = `card_1000${String(n).padStart(4, '0')}`;
  appendMessage(thread.id, { role: 'assistant', text: '', status: 'done',
    blocks: [{ kind: 'card', id: cardId, state: 'started', runId, card }] });
  linkRun(thread.id, { runId, cardId, pipelineId: pid, status: 'running', origin });
  const orch = new EventEmitter();
  orch.state = { id: pid, title: 'Plan team accounts', status: 'running', stepper: STEPPER };
  orch.getState = () => ({ ...orch.state });
  orch.answer = () => true;
  const entry = { id: runId, runId, kind: 'run', orch, pipelineId: pid, title: 'Plan team accounts', status: 'running',
    startedAt: new Date().toISOString(), events: [], pendingQuestion: null, projectDir: homeDir };
  mod._testing.ctx.runs.set(runId, entry);
  if (follow) mod._testing.attachAskFollower(orch, { threadId: thread.id, runId, cardId });
  const ask = (q) => { entry.pendingQuestion = q; orch.emit('question', q); };
  return { thread, pid, runId, cardId, orch, entry, ask };
}
const rowsOf = (threadId) => listMessages(threadId);
const wakes = (threadId) => rowsOf(threadId).filter((m) => m.role === 'user' && (m.blocks || []).some((b) => b.kind === 'notice' && b.event === 'run'));
const couldNot = (threadId) => rowsOf(threadId).filter((m) => m.role === 'system' && /^Chat could not reply to an event: /.test(m.text));
const fakeOk = () => async () => ({ ok: true, assistantMessageId: null, job: null });

test('a run asks: one turn, its row quiet with event run, turnOrigin run-event, context scope and time zone only', async () => {
  await idle();
  const s = setup({ context: { view: 'run', runId: 'other', pinned: false, timeZone: 'Europe/Sofia' } });
  s.ask(PQ());
  const [row] = await waitFor(() => { const w = wakes(s.thread.id); return w.length ? w : null; });
  const turn = await waitFor(() => mod._testing.askJobs.get(s.thread.id)?.turn);
  assert.ok(row.text.includes(s.pid));
  assert.deepEqual(row.blocks.map((b) => [b.kind, b.synthetic, b.quiet, b.event]), [['notice', true, true, 'run']]);
  assert.equal(turn.turnOrigin, 'run-event');
  assert.deepEqual(turn.limitsCap, RUN_EVENT_LIMITS);
  assert.equal(turn.timeZone, 'Europe/Sofia');
  assert.equal(turn.mcp, null);
  assert.deepEqual(buildAskSpawnOptions({ thread: { id: s.thread.id }, turn: { prompt: '', systemPrompt: '' }, mcpConfigPath: '/x/mcp.json',
    scratchDir: '/x', registry: turn.mcp }).mcpServerGrants, ['mcp__worca']);
  await idle();
  assert.deepEqual(getThread(s.thread.id).context, { timeZone: 'Europe/Sofia', pinned: false },
    'the turn\'s context is the chat\'s scope and time zone only (the page fields are gone)');
  assert.equal(wakes(s.thread.id).length, 1);
  assert.deepEqual(couldNot(s.thread.id), []);
});

test('nothing starts with the switch off, for a tracked run, in an archived chat, in a chat bound to a channel, past the cost limit, for a recovery question, when Away mode will answer, for a question that is no longer open', async () => {
  await idle();
  const none = async (s, why) => { await tick(); await tick(); await idle(); assert.deepEqual(wakes(s.thread.id), [], why); assert.deepEqual(couldNot(s.thread.id), [], why); };
  await settings.setChatPrefs({ replyToRuns: false });
  try { const s = setup(); s.ask(PQ()); await none(s, 'switch off'); } finally { await settings.setChatPrefs({ replyToRuns: true }); }
  for (const origin of ['track', 'feature']) { const s = setup({ origin }); s.ask(PQ()); s.orch.emit('done', { status: 'done' }); await none(s, origin); }
  { const s = setup(); setArchived(s.thread.id, true); s.ask(PQ()); await none(s, 'archived'); }
  {
    const s = setup();
    const { createConversation } = await import('../src/core/chat/conversations.mjs');
    createConversation({ plugin: 'slack-chat', channelId: 'main', platform: 'slack', parentChatId: 'C1', chatId: `C1-${n}`, ownerUserId: 'U1',
      worcaIdentity: 'local', askThreadId: s.thread.id });
    s.ask(PQ());
    await none(s, 'channel');
  }
  {
    const { recordAskCostDelta } = await import('../src/core/cost-budget.mjs');
    const s = setup();
    await settings.setTotalCostLimitUsd(1);
    try {
      recordAskCostDelta({ threadId: s.thread.id, messageId: 'msg_wake0001', amountUsd: 1.5 });
      s.ask(PQ());
      await none(s, 'budget');
    } finally { await settings.setTotalCostLimitUsd(null); }
  }
  { const s = setup(); s.ask(PQ('r1', { kind: 'recovery' })); await none(s, 'recovery'); }
  {
    const s = setup();
    s.orch.state.night = { optIn: false, override: 'auto', openedAt: new Date().toISOString() };
    await settings.setNightModeToggle('on');
    try { s.ask(PQ()); await none(s, 'away'); } finally { await settings.setNightModeToggle('auto'); }
  }
  const s = setup({ follow: false });
  const ev = { kind: 'ended', pipelineId: s.pid, runId: s.runId, title: 'Plan team accounts', status: 'done', by: 'worca' };
  assert.deepEqual(await wake.startRunEventTurn(s.thread.id, ev, { origin: 'track' }), { skipped: 'origin' });
  assert.deepEqual(await wake.startRunEventTurn(s.thread.id, ev, { origin: 'sequence' }), { skipped: 'member' });
  assert.deepEqual(await wake.startRunEventTurn('ask_ffffffff', ev, { origin: 'card' }), { skipped: 'archived' });
  const late = setup({ follow: false });
  const asked = (id) => wake.startRunEventTurn(late.thread.id, { kind: 'asked', pipelineId: late.pid, runId: late.runId, title: 'Plan team accounts',
    question: { id, kind: 'clarify', heading: 'A question', lines: ['Write these four plans?'] } }, { origin: 'card' });
  wake._testing.start = fakeOk();
  try {
    assert.deepEqual(await asked('q1'), { skipped: true }, 'the question was answered meanwhile');
    late.entry.pendingQuestion = PQ('q2');
    assert.deepEqual(await asked('q1'), { skipped: true }, 'another question is open now');
    assert.equal((await asked('q2')).ok, true);
  } finally { wake._testing.start = null; }
});

test('the seventh wake of one run within an hour is dropped; the twenty-first of one chat too', async () => {
  await idle();
  let t = 1_000_000_000_000;
  wake._testing.now = () => t;
  wake._testing.start = fakeOk();
  try {
    const s = setup({ follow: false });
    const ended = (pipelineId) => ({ kind: 'ended', pipelineId, runId: s.runId, title: 'T', status: 'done', by: 'worca' });
    for (let i = 0; i < 6; i++) assert.equal((await wake.startRunEventTurn(s.thread.id, ended(s.pid), { origin: 'card' })).ok, true, `run wake ${i + 1}`);
    assert.deepEqual(await wake.startRunEventTurn(s.thread.id, ended(s.pid), { origin: 'card' }), { skipped: 'rate' });
    t += 3_600_001;
    assert.equal((await wake.startRunEventTurn(s.thread.id, ended(s.pid), { origin: 'card' })).ok, true, 'an hour later it wakes again');
    const c = setup({ follow: false });
    for (let i = 0; i < 20; i++) assert.equal((await wake.startRunEventTurn(c.thread.id, ended(`aa00${String(i).padStart(4, '0')}`), { origin: 'card' })).ok, true, `chat wake ${i + 1}`);
    assert.deepEqual(await wake.startRunEventTurn(c.thread.id, ended('bb000000'), { origin: 'card' }), { skipped: 'rate' });
    assert.deepEqual(couldNot(c.thread.id), [], 'a dropped wake posts nothing');
  } finally { wake._testing.now = () => Date.now(); wake._testing.start = null; }
});

test('the comments a card sent into a run carry that run from the moment it has a number', async () => {
  const { id, key } = await seedPipeline(homeDir, { title: 'Fix the comments', status: 'running' });
  const patchText = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n';
  const [sent, other] = ['Rename this', 'Leave this'].map((body) => addDiffComment({ storeKey: key, pipelineId: id, patchText, path: 'a.txt', side: 'new', line: 1, body, author: 'user' }));
  const s = setup({ pid: id });
  updateRunLink(s.thread.id, s.runId, { commentIds: [sent.id] });
  s.orch.emit('state', { id, status: 'running' });
  assert.deepEqual([getDiffComment(sent.id).sentRunId, getDiffComment(other.id).sentRunId], [id, null]);
});
