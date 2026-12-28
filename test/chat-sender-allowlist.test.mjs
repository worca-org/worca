import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { createChatContext } from '../src/core/chat/chat-context.mjs';
import { createCommandRouter } from '../src/core/chat/command-router.mjs';

useTempHome(after);

function fixture(config, { pending = null } = {}) {
  const calls = [];
  const actions = {
    listRuns: () => [{ runId: 'run-aaaa1111', pipelineId: 'pipe-aaaa1111', title: 'Deck', status: 'running', kind: 'run', projectDir: '/x/worca' }],
    runState: () => null,
    pendingQuestion: () => pending,
    answer: async (runId, qid, value) => { calls.push(['answer', runId, qid, value]); },
    stop: async (runId) => { calls.push(['stop', runId]); },
    pause: async () => {},
    resume: async () => ({ ok: true }),
    history: async () => [],
    listProjects: async () => [{ name: 'worca', path: '/x/worca' }],
    direct: async (runId, text) => { calls.push(['direct', runId, text]); return { id: 'd1' }; },
  };
  const chatContext = createChatContext(join(worcaHome(), `chat-context-${Math.random().toString(36).slice(2)}.json`));
  const router = createCommandRouter({ actions, chatContext, logger: () => {} });
  const send = (text, opts = {}) => router.handleIncoming({
    plugin: 'p', channelId: 'main', platform: 'testchat',
    channelConfig: config,
    msg: { chatId: '42', userId: opts.userId ?? 'u1', text, meta: 'isGroup' in opts && opts.isGroup === undefined ? {} : { isGroup: opts.isGroup ?? true } },
  });
  return { send, calls };
}

test('unlisted sender in an allowed chat is ignored: no command runs, no reply', async () => {
  const { send, calls } = fixture({ allowedChatIds: '42', allowedUserIds: 'u1', notifyChatIds: '42' });
  assert.equal(await send('/stop', { userId: 'intruder' }), null);
  assert.deepEqual(calls, []);
  const ok = await send('/runs', { userId: 'u1' });
  assert.ok(ok, 'listed sender still gets replies');

  const nobodyListed = fixture({ allowedChatIds: '42', notifyChatIds: '42' });
  const reply = await nobodyListed.send('/direct use the other one');
  assert.deepEqual(nobodyListed.calls, [], 'a stranger in the group directs no run');
  assert.match(JSON.stringify(reply), /off in group chats/);
});

