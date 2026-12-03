// test/ask-api-run-question.test.mjs — a run's question as its own card in the chat that started it (plan 06, C4 to
// C7; README S21) over WORCA_MOCK: a run linked from a card asks → one `run-question` card and no waiting notice; the
// answer flips the card (by you, with the line "You answered", or elsewhere); a pause, stop or failure closes it; a
// boot sweep closes what is left. A fake EventEmitter orchestrator drives the follower; a runs-Map entry takes the answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import {
  createThread, appendMessage, linkRun, listMessages, findCard, findRunQuestionCards, sweepRunQuestionCards,
} from '../src/core/ask/store.mjs';
import { renderCardPost } from '../src/core/chat/card-render.mjs';
import { CLOSED_WORDS } from '../src/shared/run-question.mjs';

useTempHome(after);

let homeDir, srv, wsBase, mod, prevHome;

before(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'worca-cc-runq-'));
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;
});

after(async () => {
  mod.runs.clear();
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  closeDbForTests();
  await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
});

const WAIT_FOR_MS = process.platform === 'win32' ? 60000 : 10000;
function waitFor(pred, timeoutMs = WAIT_FOR_MS) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    (function tick() {
      const v = pred();
      if (v) return res(v);
      if (Date.now() - t0 > timeoutMs) return rej(new Error('waitFor timed out'));
      setTimeout(tick, 15);
    })();
  });
}

const STEPPER = { version: 2, graph: { nodes: [{ id: 'n_split', label: 'Split' }] }, steps: [] };
const PQ = (id = 'q1', over = {}) => ({ type: 'question', id, kind: 'clarify', nodeId: 'n_split', agent: 'splitter',
  questions: [{ id: 'q', question: 'Write these four plans?' }], ...over });
const ANSWER = { answers: [{ id: 'q', question: 'Write these four plans?', choice: 'Yes, all four' }] };
let n = 0;

/** A chat whose run proposal card started run `runId` (pipeline `pid`), linked with `origin`; a live runs-Map entry for
 *  the run and a follower on its fake orchestrator. */
function setup({ origin = 'card', card = { title: 'Plan team accounts', brief: 'Plan it', workflowId: 'wf_default' }, createdBy = null } = {}) {
  n += 1;
  const pid = `3f9a1c${String(n).padStart(2, '0')}`;
  const runId = `uuid-run-${n}`;
  const thread = createThread({ createdBy });
  const cardId = `card_0000${String(n).padStart(4, '0')}`;
  appendMessage(thread.id, { role: 'assistant', text: '', status: 'done',
    blocks: [{ kind: 'card', id: cardId, state: 'started', runId, card }] });
  linkRun(thread.id, { runId, cardId, pipelineId: pid, status: 'running', origin });
  const orch = new EventEmitter();
  orch.state = { id: pid, title: 'Plan team accounts', status: 'running', stepper: STEPPER };
  orch.getState = () => ({ ...orch.state });
  const answered = [];
  orch.answer = (id, payload, by) => { answered.push({ id, payload, by }); return true; };
  const entry = { id: runId, runId, kind: 'run', orch, pipelineId: pid, title: 'Plan team accounts', status: 'running',
    startedAt: new Date().toISOString(), events: [], pendingQuestion: null };
  mod.runs.set(runId, entry);
  mod._testing.attachAskFollower(orch, { threadId: thread.id, runId, cardId });
  const ask = (q) => { entry.pendingQuestion = q; orch.emit('question', q); };
  return { thread, pid, runId, cardId, orch, entry, ask, answered };
}
const rowsOf = (threadId) => listMessages(threadId);
const qCards = (threadId) => rowsOf(threadId).flatMap((m) => (m.blocks || []).filter((b) => b && b.kind === 'card' && b.card && b.card.type === 'run-question'));
const waitingNotices = (threadId) => rowsOf(threadId).filter((m) => m.role === 'system' && /is waiting for your answer/.test(m.text));
const youAnswered = (threadId) => rowsOf(threadId).filter((m) => m.role === 'system' && (m.blocks || []).some((b) => b.kind === 'notice' && b.lead === 'You answered'));

test('a run started from a card asks: one run-question card, no waiting notice', async () => {
  const s = setup();
  const ws = new WebSocket(`${wsBase}?threadId=${s.thread.id}`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  const frames = [];
  ws.on('message', (d) => { try { frames.push(JSON.parse(String(d))); } catch { /* ignore */ } });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  try {
    s.ask(PQ());
    const [block] = qCards(s.thread.id);
    assert.ok(block, 'a run-question card is posted');
    assert.match(block.id, /^card_[0-9a-f]{8}$/);
    assert.equal(block.state, 'proposed');
    assert.deepEqual(Object.keys(block.card).sort(), ['questionId', 'questionKind', 'run', 'runId', 'step', 'summary', 'type']);
    assert.deepEqual(block.card, { type: 'run-question', run: s.pid, runId: s.runId, questionId: 'q1', step: 'Split',
      questionKind: 'clarify', summary: 'A question from Split' });
    const row = rowsOf(s.thread.id).find((m) => (m.blocks || []).includes(block) || (m.blocks || []).some((b) => b.id === block.id));
    assert.deepEqual([row.role, row.text, row.status], ['assistant', '', 'done']);
    assert.deepEqual(waitingNotices(s.thread.id), [], 'no "is waiting for your answer" row');
    const frame = await waitFor(() => frames.find((f) => f.type === 'ask-message' && f.message && (f.message.blocks || []).some((b) => b.id === block.id)));
    assert.equal(frame.unread, true);
    assert.deepEqual(findRunQuestionCards(s.pid, 'q1').map((c) => [c.threadId, c.block.id]), [[s.thread.id, block.id]]);
  } finally { ws.close(); }
});

test('a tracked run asks: the waiting notice as today, no card', () => {
  const s = setup({ origin: 'track' });
  s.ask(PQ());
  assert.deepEqual(qCards(s.thread.id), []);
  assert.equal(waitingNotices(s.thread.id).length, 1);
  // C7 step 1: only a carded link's chat has its cards flipped; a stray card in a tracked chat is left alone.
  appendMessage(s.thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: 'card_0000ffff', state: 'proposed',
    card: { type: 'run-question', run: s.pid, runId: s.runId, questionId: 'q1', step: 'Split', questionKind: 'clarify', summary: 'A question from Split' } }] });
  mod.answerRun(s.runId, 'q1', ANSWER, 'local');
  assert.equal(findCard(s.thread.id, 'card_0000ffff').block.state, 'proposed');
  assert.deepEqual(youAnswered(s.thread.id), []);
});

test('a card with shape keeps the old path: the notice, no card (D3); a nudge card too (v3 Δ7)', () => {
  for (const card of [{ title: 'Shaped', shape: { lead: 'you' } }, { title: 'Nudged', nudge: { size: 'large' } }]) {
    const s = setup({ card });
    s.ask(PQ());
    assert.deepEqual(qCards(s.thread.id), [], card.title);
    assert.equal(waitingNotices(s.thread.id).length, 1, card.title);
  }
});

test('a fourth question still gets its card', () => {
  const s = setup();
  for (const id of ['q1', 'q2', 'q3', 'q4']) s.ask(PQ(id));
  assert.deepEqual(qCards(s.thread.id).map((b) => b.card.questionId), ['q1', 'q2', 'q3', 'q4']);
  assert.deepEqual(waitingNotices(s.thread.id), []);
});

test('answered by the chat\'s owner: the card is answered by you and one line follows', async () => {
  const s = setup();
  s.ask(PQ());
  const [block] = qCards(s.thread.id);
  const out = mod.answerRun(s.runId, 'q1', ANSWER, 'local');
  assert.equal(out, undefined);
  assert.deepEqual(s.answered, [{ id: 'q1', payload: ANSWER, by: 'local' }]);
  const now = findCard(s.thread.id, block.id).block;
  assert.equal(now.state, 'answered');
  assert.equal(now.card.by, 'you');
  const lines = youAnswered(s.thread.id);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, 'You answered: Write these four plans? Yes, all four');
  assert.deepEqual(lines[0].blocks, [{ kind: 'notice', lead: 'You answered', text: 'Write these four plans? Yes, all four' }]);
  // Resolved once: a second resolution finds nothing open and adds nothing.
  assert.equal(mod.resolvePending(s.entry, { reason: 'answered' }), false);
  assert.equal(youAnswered(s.thread.id).length, 1);
});

test('on a shared deployment another person\'s answer reads Answered elsewhere, with no line', () => {
  process.env.WORCA_IDENTITY_HEADER = 'X-Forwarded-User';
  try {
    const a = setup({ createdBy: 'ada' });
    a.ask(PQ());
    mod.answerRun(a.runId, 'q1', ANSWER, 'bob');
    const [ba] = qCards(a.thread.id);
    assert.deepEqual([ba.state, ba.card.by], ['answered', 'elsewhere']);
    assert.deepEqual(youAnswered(a.thread.id), []);
    // The owner answering on the same deployment is "you".
    const b = setup({ createdBy: 'ada' });
    b.ask(PQ());
    mod.answerRun(b.runId, 'q1', ANSWER, 'ada');
    const [bb] = qCards(b.thread.id);
    assert.deepEqual([bb.state, bb.card.by], ['answered', 'you']);
    assert.equal(youAnswered(b.thread.id).length, 1);
  } finally { delete process.env.WORCA_IDENTITY_HEADER; }
});

test('Away mode and a recovery that settled itself: Answered elsewhere, no line', () => {
  for (const reason of ['night-mode', 'network-back']) {
    const s = setup();
    s.ask(PQ('q1', { kind: 'recovery' }));
    assert.equal(mod.resolvePending(s.entry, { id: 'q1', reason }), true);
    const [b] = qCards(s.thread.id);
    assert.deepEqual([b.state, b.card.by], ['answered', 'elsewhere'], reason);
    assert.deepEqual(youAnswered(s.thread.id), [], reason);
  }
});

test('a pause, a stop and a failure close the card with their words; a restart\'s boot sweep closes what is left', async () => {
  for (const reason of ['paused', 'stopped', 'error', 'done']) {
    const s = setup();
    s.ask(PQ());
    mod.resolvePending(s.entry, { reason });
    const [b] = qCards(s.thread.id);
    const want = reason === 'done' ? 'other' : reason;
    assert.deepEqual([b.state, b.card.reason], ['closed', want], reason);
    assert.ok(CLOSED_WORDS[b.card.reason], reason);
    assert.equal(b.card.by, undefined, reason);
  }
  const open = setup();
  open.ask(PQ('q1'));
  const other = setup();
  other.ask(PQ('q7'));
  const count = sweepRunQuestionCards();
  assert.ok(count >= 2, `swept ${count}`);
  for (const s of [open, other]) {
    const [b] = qCards(s.thread.id);
    assert.deepEqual([b.state, b.card.reason], ['closed', 'restart']);
  }
  assert.equal(sweepRunQuestionCards(), 0, 'nothing left open');
  // The server's boot runs the sweep in bootMaintenance's synchronous head (review cycle 1, issue 4): a card open before
  // the boot is closed before its first await; a run that asks while the boot's later sweeps await keeps its card open.
  const stale = setup();
  stale.ask(PQ('q3'));
  const boot = mod.bootMaintenance();
  const [sb] = qCards(stale.thread.id);
  assert.deepEqual([sb.state, sb.card.reason], ['closed', 'restart'], 'swept before the first await');
  const live = setup();
  live.ask(PQ('q4'));
  await boot;
  const [lb] = qCards(live.thread.id);
  assert.equal(lb.state, 'proposed', 'a question asked during the boot stays open');
});

test('a resumed run that asks the same question again gets a new card; the closed one stays closed', () => {
  const s = setup();
  s.ask(PQ());
  mod.resolvePending(s.entry, { reason: 'paused' });
  // The resume builds a new orchestrator and a fresh follower on the same link.
  const orch2 = new EventEmitter();
  orch2.state = { ...s.orch.state };
  orch2.getState = () => ({ ...orch2.state });
  orch2.answer = () => true;
  s.entry.orch = orch2;
  mod._testing.attachAskFollower(orch2, { threadId: s.thread.id, runId: s.runId, cardId: s.cardId });
  s.entry.pendingQuestion = PQ();
  orch2.emit('question', PQ());
  const cards = qCards(s.thread.id);
  assert.deepEqual(cards.map((b) => b.state), ['closed', 'proposed']);
  mod.answerRun(s.runId, 'q1', ANSWER, 'local');
  assert.deepEqual(qCards(s.thread.id).map((b) => [b.state, b.card.reason || b.card.by]), [['closed', 'paused'], ['answered', 'you']]);
});

test('the cards: line names it', async () => {
  const s = setup();
  s.ask(PQ());
  const [b] = qCards(s.thread.id);
  const ctx = await mod._testing.resolveAskContext(s.thread.id, {});
  assert.ok(ctx.cards.some((c) => c.id === b.id && c.type === 'run-question' && c.state === 'proposed' && c.summary === 'A question from Split'),
    JSON.stringify(ctx.cards));
});

test('a chat channel gets one plain line', () => {
  const links = { thread: 'https://w.example/#chat/ask_0123abcd', run: (id) => `https://w.example/#running/${id}` };
  const issue = () => 'ref';
  const block = { kind: 'card', id: 'card_00000001', state: 'proposed', card: { type: 'run-question', run: '3f9a1c2e', runId: 'uuid-1',
    questionId: 'q1', step: 'Split', questionKind: 'clarify', summary: 'A question from Split' } };
  const p = renderCardPost(block, { issue, links });
  assert.equal(p.text, '**A question from Split**\nAnswer it in worca.');
  assert.deepEqual(p.controls, [{ kind: 'link', label: 'Open run', url: 'https://w.example/#running/uuid-1' }]);
  const done = renderCardPost({ ...block, state: 'answered', card: { ...block.card, by: 'you' } }, { issue, links });
  assert.equal(done.text, '**A question from Split**\n_answered_');
  assert.deepEqual(done.controls, []);
});
