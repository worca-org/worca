import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { writePluginsLock, pluginCurrentDir } from '../src/core/plugins-lock.mjs';
import { writePluginConfig } from '../src/core/plugin-config.mjs';
import { setMockChannelBehavior } from '../src/core/chat/channel-host.mjs';

process.env.WORCA_MOCK = '1';
useTempHome(after);

const NAME = 'teams-fixture';
const TOKEN = 'cap-token-123456';
const SCHEMA = [
  { key: 'appId', type: 'text', label: 'App', secret: false, required: true },
  { key: 'ingressToken', type: 'text', label: 'Ingress', secret: true, required: true },
];

let channelHost, srv, port;

before(async () => {
  const cur = pluginCurrentDir(NAME);
  mkdirSync(join(cur, 'channel'), { recursive: true });
  writeFileSync(join(cur, 'worca-cc-plugin.json'), JSON.stringify({
    name: NAME,
    engines: { 'worca-cc-api': '>=2 <3' },
    chatChannels: [{
      id: 'main', platform: 'teams', module: './channel/worker.mjs',
      ingress: 'webhook', configSchema: SCHEMA,
    }],
  }));
  writeFileSync(join(cur, 'channel', 'worker.mjs'), 'export function createChannelWorker() { return { start() {}, stop() {}, send() {}, handleWebhook() { return { statusCode: 200 }; } }; }');
  writePluginsLock({
    [NAME]: { repoUrl: 'https://example.test/t.git', subdir: '', pinnedSha: 'b'.repeat(40), version: null, enabled: true, installedAt: '2026-08-12T00:00:00.000Z' },
  });
  await writePluginConfig(NAME, SCHEMA, { appId: 'app-1', ingressToken: TOKEN });

  const server = await import('../ui/server.mjs');
  ({ channelHost } = server._testing);
  channelHost.start();
  srv = server.app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  port = srv.address().port;
});

after(async () => {
  setMockChannelBehavior(null);
  srv?.close();
  await channelHost?.stop();
  delete process.env.WORCA_MOCK;
});

function raw(path, { method = 'POST', host = 'tunnel.example.com', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { Host: host, ...headers } }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const PATH = (token = TOKEN, plugin = NAME) => `/api/ingress/teams/${plugin}/main/${token}`;

test('uniform 404: wrong token, unknown plugin/channel; traversal falls to the 403 guard', async () => {
  for (const p of [PATH('wrong-token'), PATH(TOKEN, 'ghost-plugin'), `/api/ingress/teams/${NAME}/other/${TOKEN}`]) {
    const res = await raw(p, { body: '{}' });
    assert.equal(res.status, 404, p);
    assert.doesNotMatch(res.body, /token|ingress|plugin "/i, 'no detail leaks');
  }
  const trav = await raw(`/api/ingress/teams/../../etc/${TOKEN}`, { body: '{}' });
  assert.equal(trav.status, 403);
});

