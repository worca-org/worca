// test/ui-chat-run-card-carded.test.mjs — plan 06 (C9, S21): a run whose questions come as their own cards in the chat
// draws no question in its run card. The unit (createChatRunCard with ctx.questionsCarded), and the panel's own rule
// (makePanel with registerChatRunCard): a link with origin `card` draws none, a `track` link draws it as today.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { snapshotFromState } from '../ui/public/ask-run-card.mjs';
import { createChatRunCard, registerChatRunCard } from '../ui/public/chat/run-card.mjs';
import { _resetChatExtensions } from '../ui/public/chat/extensions.mjs';
import { makePanel } from './helpers/ask-panel-harness.mjs';

const trackDom = useDomRelease(afterEach);
afterEach(() => _resetChatExtensions());

const agent = (id, key) => ({ id, kind: 'agent', key, x: 0, y: 0, label: key[0].toUpperCase() + key.slice(1), color: 'violet',
  ports: { inputs: [{ id: 'task', type: 'md', loop: false }], outputs: [{ id: 'out', type: 'md', when: 'always' }], await: true } });
const MANIFEST = { version: 2, template: { id: 'wf_t', name: 'T' }, graph: { nodes: [agent('n_plan', 'planner')], wires: [] } };
const STATE = (over = {}) => ({ id: 'abcd1234', title: 'Fix login', projectKey: 'proj-00000001', projectDir: '/repos/proj', status: 'running',
  stepper: MANIFEST, steps: [{ key: 'x:n_plan:1', executionId: 'x:n_plan:1', nodeId: 'n_plan', ordinal: 1, cycle: 1, status: 'running', activeMs: 1000, costUsd: 0.1, startedAt: '2026-08-26T10:00:00Z' }],
  active: [{ nodeId: 'n_plan', executionId: 'x:n_plan:1' }], totalCostUsd: 0.1, totalActiveMs: 5000, startedAt: '2026-09-07T10:00:00Z', ...over });
const PQ = { id: 'q-1', kind: 'questions', nodeId: 'n_plan', questions: [{ id: 'q1', question: 'Which database?', options: [] }] };
const live = (over = {}) => ({ ...snapshotFromState(STATE(), { now: 0 }), source: 'live', runId: 'run-uuid-1', ...over });
const IDENT = { cardId: 'card_00000001', pipelineId: 'abcd1234', runId: 'run-uuid-1', projectKey: 'proj-00000001', workspaceId: null, title: 'Fix login', label: 'proj' };

function questionStub() {
  const log = { painted: 0, released: 0 };
  return { log,
    paintQuestion(ref, host) {
      log.painted += 1;
      const panel = host.querySelector('.qpanel');
      if (!panel.querySelector('input')) { panel.innerHTML = '<input class="qfree" type="text">'; panel.classList.remove('hidden'); }
      return { id: 'q-1', kind: 'clarify', heading: 'A question from Planner', step: 'Planner' };
    },
    releaseQuestion(host) { log.released += 1; const p = host.querySelector('.qpanel'); p.innerHTML = ''; },
  };
}

test('a run card draws no question when ctx.questionsCarded is true, and draws it as today when it is false', () => {
  for (const carded of [true, false]) {
    const dom = trackDom(new JSDOM('<!doctype html><html><body></body></html>'));
    const q = questionStub();
    const asked = [];
    const ctx = { openRunPanel: () => {}, announce: () => {}, questionsCarded: (ref) => { asked.push(ref && ref.runId); return carded; } };
    const card = createChatRunCard({ doc: dom.window.document, win: dom.window, snapshot: null, ctx, controls: q, ident: IDENT });
    dom.window.document.body.appendChild(card.el);
    card.update(live({ pendingQuestion: PQ }));
    const sec = card.el.querySelector('.chat-rc-q');
    if (carded) {
      assert.equal(sec.hidden, true, 'the question section stays hidden');
      assert.equal(q.log.painted, 0, 'the run page renderer is never mounted');
      assert.ok(q.log.released >= 1, 'the slot is released');
      assert.equal(card.el.querySelector('.chat-rc-receipt').hidden, true, 'no receipt: nobody answered here');
      assert.equal(card.el.querySelector('.chat-rc-q .qfree'), null);
    } else {
      assert.equal(sec.hidden, false);
      assert.equal(q.log.painted, 1);
      assert.equal(card.el.querySelector('.chat-rc-q-head').textContent, 'A question from Planner');
      assert.ok(card.el.querySelector('.chat-rc-q .qfree'));
    }
    assert.ok(asked.includes('run-uuid-1'), 'asked about this run');
  }
  // No questionsCarded on the ctx (another host): as today.
  const dom = trackDom(new JSDOM('<!doctype html><html><body></body></html>'));
  const q = questionStub();
  const card = createChatRunCard({ doc: dom.window.document, win: dom.window, snapshot: null, ctx: {}, controls: q, ident: IDENT });
  card.update(live({ pendingQuestion: PQ }));
  assert.equal(card.el.querySelector('.chat-rc-q').hidden, false);
});

function fakeStore() {
  const snaps = new Map();
  const subs = new Set();
  return { snaps,
    get: (id) => snaps.get(id) || null,
    byPipeline: (pid) => [...snaps.values()].find((s) => s.pipelineId === pid) || null,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    poke(runId, type = 'state') { for (const fn of [...subs]) fn(runId, type); } };
}

test('in the panel: a link with origin card draws no question in the run card; track does; a card with shape no longer does (08-6)', async () => {
  const TID = 'ask_00000001';
  const PROPOSAL = (card) => ({ kind: 'card', id: 'card_00000001', state: 'started', runId: 'run-uuid-1', card });
  const cases = [
    { name: 'card', origin: 'card', card: { title: 'Fix login', brief: 'Fix it', workflowId: 'wf_default' }, drawn: false },
    { name: 'track', origin: 'track', card: { title: 'Fix login', brief: 'Fix it', workflowId: 'wf_default' }, drawn: true },
    { name: 'no origin (an older server)', origin: null, card: { title: 'Fix login', brief: 'Fix it', workflowId: 'wf_default' }, drawn: true },
    { name: 'card with shape (an old Shaper card, 08-6)', origin: 'card', card: { title: 'Fix login', brief: 'Fix it', workflowId: 'wf_default', shape: { lead: 'you' } }, drawn: false },
  ];
  for (const c of cases) {
    _resetChatExtensions();
    const store = fakeStore();
    store.snaps.set('run-uuid-1', live({ pendingQuestion: PQ }));
    const q = questionStub();
    registerChatRunCard({ controls: q, runStore: store, tickMs: 0 });
    const link = { runId: 'run-uuid-1', pipelineId: 'abcd1234', cardId: 'card_00000001', status: 'running', phase: null, ...(c.origin ? { origin: c.origin } : {}) };
    const snap = { thread: { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} },
      messages: [{ id: 'askm_00000001', threadId: TID, seq: 1, role: 'assistant', text: '', blocks: [PROPOSAL(c.card)], status: 'done', createdAt: 't' }],
      attachments: [], runLinks: [link], worktrees: [], inFlight: null };
    const ctx = makePanel({ fetchHandler: (url) => ({ ok: true, status: 200, json: async () => (url.startsWith(`/api/ask/threads/${TID}`) ? snap : {}) }) });
    ctx.storage.setItem('worca-cc.ask.thread', TID);
    ctx.panel.open();
    for (let i = 0; i < 6; i++) await ctx.tick();
    ctx.flush();
    const card = ctx.doc.querySelector('.chat-rc');
    assert.ok(card, `${c.name}: the run card is drawn`);
    assert.equal(card.querySelector('.chat-rc-q').hidden, !c.drawn, c.name);
    assert.equal(!!card.querySelector('.chat-rc-q .qfree'), c.drawn, c.name);
    // A later ask-run-status frame keeps the origin (it carries it), and one with no origin (an older server) keeps it too:
    // the run's next frame repaints the card, still with no question.
    if (!c.drawn) {
      for (const origin of ['card', undefined]) {
        ctx.panel.pushServerFrame({ type: 'ask-run-status', threadId: TID, runId: 'run-uuid-1', pipelineId: 'abcd1234', cardId: 'card_00000001', status: 'running', phase: 'n_plan', ...(origin ? { origin } : {}) });
        ctx.flush();
        await ctx.tick();
        store.poke('run-uuid-1');
        ctx.flush();
        await ctx.tick();
        assert.equal(card.querySelector('.chat-rc-q').hidden, true, `${c.name}: still carded after a status frame (${origin})`);
      }
      assert.equal(card.querySelector('.chat-rc-q').hidden, true, `${c.name}: still carded after a status frame`);
    }
  }
});
