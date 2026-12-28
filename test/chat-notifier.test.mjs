import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { writePluginConfig } from '../src/core/plugin-config.mjs';
import { createChatContext } from '../src/core/chat/chat-context.mjs';
import { createNotifier } from '../src/core/chat/notifier.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

const SCHEMA = [{ key: 'notifyChatIds', type: 'text', label: 'Notify', secret: false, required: false }];

async function fixture({ prefs, skipNotice } = {}) {
  await writePluginConfig('tg-chat', SCHEMA, { notifyChatIds: '100, 200' });
  const sent = [];
  const entries = [
    { plugin: 'tg-chat', channelId: 'main', platform: 'telegram', capabilities: { inbound: true, outbound: true }, configSchema: SCHEMA },
    { plugin: 'inonly', channelId: 'main', platform: 'x', capabilities: { inbound: true, outbound: false }, configSchema: SCHEMA },
  ];
  const channelHost = {
    list: () => entries,
    sendMessage: async (args) => { sent.push(args); },
  };
  const chatContext = createChatContext(join(worcaHome(), `cc-${Math.random().toString(36).slice(2)}.json`));
  const state = { prefs: prefs ?? { notify: { done: true, error: true, question: true, paused: true }, channels: {} } };
  const notifier = createNotifier({ channelHost, getPrefs: () => state.prefs, chatContext, logger: () => {},
    ...(skipNotice ? { skipNotice } : {}) });
  const orch = new EventEmitter();
  orch.state = { totalCostUsd: 0.5, totalActiveMs: 60000 };
  const entry = { title: 'Notify me' };
  notifier.attach(orch, { runId: 'run-abcd9999', entry });
  const settle = () => new Promise((r) => setTimeout(r, 25));
  return { orch, sent, settle, chatContext, state, notifier, entry, entries };
}

test('done, question and error events fan out to outbound notifyChatIds with their own messages', async () => {
  await checkRows([
    { name: 'done event fans out to every notifyChatIds of outbound channels only', run: async () => {
      const { orch, sent, settle } = await fixture();
      orch.emit('done', { status: 'done' });
      await settle();
      assert.equal(sent.length, 2, 'two chat ids, one outbound channel (inbound-only skipped)');
      assert.deepEqual(sent.map((s) => s.chatId).sort(), ['100', '200']);
      assert.ok(sent.every((s) => s.plugin === 'tg-chat'));
      assert.match(sent[0].message.body[0].value, /9999[\s\S]*Notify me|Notify me[\s\S]*9999/, 'names the run');
    } },
    { name: 'question and error events render their specific messages', run: async () => {
      const { orch, sent, settle } = await fixture();
      orch.emit('question', { id: 'gate-1', kind: 'gate', issues: [{ severity: 'major', summary: 'X' }] });
      await settle();
      assert.match(sent[0].message.body[0].value, /\/approve \*9999/);
      sent.length = 0;
      orch.emit('error', { message: 'boom' });
      orch.emit('done', { status: 'error' });
      await settle();
      assert.equal(sent.length, 2, "error renders once per chat id; done{status:'error'} is suppressed");
      assert.match(sent[0].message.body[0].value, /boom/);
    } },
  ]);
});
