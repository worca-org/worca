import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { writePluginsLock, pluginCurrentDir } from '../src/core/plugins-lock.mjs';
import { writePluginConfig } from '../src/core/plugin-config.mjs';
import { mockSentMessages, clearMockSentMessages } from '../src/core/chat/channel-host.mjs';
import { tmpDir } from './helpers/tmp.mjs';

process.env.WORCA_MOCK = '1';
useTempHome(after);

const NAME = 'fixture-chat';
const SCHEMA = [
  { key: 'botToken', type: 'text', label: 'Token', secret: true, required: true },
  { key: 'allowedChatIds', type: 'text', label: 'Allowed', secret: false, required: false },
];

let channelHost, chatActions, enqueueChatWork, runs, app, srv, base;
let home, prevHome, prevProfile;

before(async () => {
  home = tmpDir('worca-cc-chat-e2e-home-');
  prevHome = process.env.HOME; prevProfile = process.env.USERPROFILE;
  process.env.HOME = home; process.env.USERPROFILE = home;
  const cur = pluginCurrentDir(NAME);
  mkdirSync(join(cur, 'channel'), { recursive: true });
  writeFileSync(join(cur, 'worca-cc-plugin.json'), JSON.stringify({
    name: NAME,
    engines: { 'worca-cc-api': '>=2 <3' },
    chatChannels: [{ id: 'main', platform: 'testchat', module: './channel/worker.mjs', configSchema: SCHEMA }],
  }));
  writeFileSync(join(cur, 'channel', 'worker.mjs'), 'export function createChannelWorker() { return { start() {}, stop() {}, send() {} }; }');
  writePluginsLock({
    [NAME]: { repoUrl: 'https://example.test/f.git', subdir: '', pinnedSha: 'a'.repeat(40), version: null, enabled: true, installedAt: '2026-08-12T00:00:00.000Z' },
  });
  await writePluginConfig(NAME, SCHEMA, { botToken: 'sekret', allowedChatIds: '42' });

  const server = await import('../ui/server.mjs');
  ({ app, _testing: { ctx: { runs } } } = server);
  ({ channelHost, chatActions, enqueueChatWork } = server._testing);
  channelHost.start();
  srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  srv?.close(); await channelHost?.stop(); delete process.env.WORCA_MOCK;
  if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
  await rm(home, { recursive: true, force: true });
});

const lastReplyText = () => {
  const sent = mockSentMessages();
  return sent.length ? sent.at(-1).message.body.map((s) => s.value).join('\n') : null;
};

const inject = (text, chatId = '42') => {
  channelHost.injectInboundMessage(NAME, 'main', { chatId, userId: 'u1', text, meta: { isGroup: false } });
  return new Promise((r) => setTimeout(r, 25));
};

test('a live run is visible and a gate answered from chat clears pendingQuestion', async () => {
  const answered = [];
  runs.set('run-e2e-77', {
    id: 'run-e2e-77',
    orch: {
      answer: (id, payload) => answered.push([id, payload]),
      getState: () => ({ phase: 'review', totalCostUsd: 0.5, steps: [{ status: 'done' }] }),
    },
    projectDir: '/x/demo',
    title: 'E2E fixture run',
    status: 'running',
    startedAt: new Date().toISOString(),
    events: [],
    pendingQuestion: { id: 'gate-7', kind: 'gate' },
    pipelineId: 'pipe-e2e-77',
    kind: 'run',
  });
  try {
    clearMockSentMessages();
    await inject('/runs');
    assert.match(lastReplyText(), /E2E fixture run/);

    await inject('/status *e-77');
    assert.match(lastReplyText(), /waiting on you/);

    await inject('/approve *e-77');
    assert.deepEqual(answered, [['gate-7', { decision: 'continue' }]]);
    assert.equal(runs.get('run-e2e-77').pendingQuestion, null, 'resolvePending cleared the card');
  } finally {
    runs.delete('run-e2e-77');
  }
});
