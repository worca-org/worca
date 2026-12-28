import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { createChatContext } from '../src/core/chat/chat-context.mjs';
import { createCommandRouter } from '../src/core/chat/command-router.mjs';

useTempHome(after);

const CONFIG = { allowedChatIds: '42, 77' };

function fixture(overrideActions = {}) {
  const calls = [];
  const state = {
    live: [
      { runId: 'run-aaaa1111', pipelineId: 'pipe-aaaa1111', title: 'Fix login', status: 'running', kind: 'run', projectDir: '/x/worca' },
    ],
    rows: [
      { id: 'pipe-bbbb2222', title: 'Old run', status: 'done', totalCostUsd: 2.5, totalActiveMs: 60000 },
      { id: 'pipe-cccc3333', title: 'Paused run', status: 'paused', totalCostUsd: 1, pauseReason: 'cost_pipeline' },
    ],
    pending: {},
    states: { 'run-aaaa1111': {
      totalCostUsd: 0.42,
      steps: [
        { key: 'x:preflight:1', status: 'done' },
        { key: 'x:n_plan:1', status: 'done' },
        { key: 'x:n_impl:1', status: 'running' },
        { key: 'x:done:1', status: 'done' },
      ],
      active: [{ nodeId: 'n_impl', executionId: 'x:n_impl:1' }],
      stepper: { version: 2, graph: { nodes: [
        { id: 'n_plan', label: 'Plan' }, { id: 'n_impl', label: 'Implementation' },
      ], wires: [] } },
    } },
  };
  const actions = {
    listRuns: () => state.live,
    runState: (id) => state.states[id] ?? null,
    pendingQuestion: (id) => state.pending[id] ?? null,
    answer: async (runId, id, payload) => calls.push(['answer', runId, id, payload]),
    stop: async (runId) => calls.push(['stop', runId]),
    pause: async (runId) => calls.push(['pause', runId]),
    stopPaused: async (pipelineId) => { calls.push(['stopPaused', pipelineId]); return { ok: true, pipelineId, status: 'stopped' }; },
    resume: async (pipelineId) => { calls.push(['resume', pipelineId]); return { ok: true }; },
    history: async () => state.rows,
    listProjects: async () => [{ name: 'worca', path: '/x/worca' }, { name: 'other', path: '/x/other' }],
    ...overrideActions,
  };
  const chatContext = createChatContext(join(worcaHome(), `chat-context-${Math.random().toString(36).slice(2)}.json`));
  const router = createCommandRouter({ actions, chatContext, logger: () => {} });
  const send = (text, chatId = '42') => router.handleIncoming({
    plugin: 'p', channelId: 'main', platform: 'testchat',
    channelConfig: CONFIG, msg: { chatId, userId: 'u1', text, meta: { isGroup: false } },
  });
  return { send, calls, state, chatContext, router };
}

test('allowlist: deny-by-default silent; unknown commands get a hint; non-commands ignored; what a chat has set stays', async () => {
  const { send } = fixture();
  assert.equal(await send('/status', '999'), null, 'not allow-listed -> silent drop');
  const emptyRouter = createCommandRouter({
    actions: { listRuns: () => [] }, chatContext: createChatContext(join(worcaHome(), 'cc-e.json')), logger: () => {},
  });
  assert.equal(await emptyRouter.handleIncoming({
    plugin: 'p', channelId: 'main', platform: 't', channelConfig: {}, msg: { chatId: '1', userId: 'u', text: '/status' },
  }), null, 'EMPTY allowedChatIds denies everyone (fail closed)');
  assert.ok(await send('/frobnicate'), 'an allowed chat gets an answer');
  assert.equal(await send('just chatting'), null);
  const { send: say, chatContext } = fixture();
  await say('/use other');
  await say('/mute 30m');
  chatContext.incrementMuted('testchat:42');
  const { active_project: project, mute_until: until, muted_messages: muted } = chatContext.get('testchat:42');
  assert.deepEqual([project, Date.parse(until) > Date.now(), muted], ['other', true, 1], 'muting a chat keeps the project it works on');
});
