import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { fillParams, startLiveApp } from './helpers/live-app.mjs';
import { readMcpStore } from '../src/core/mcp/store.mjs';
import { readPluginConfig } from '../src/core/plugin-config.mjs';
import { pluginCurrentDir, writePluginsLock } from '../src/core/plugins-lock.mjs';
import { imagesConfig, listGlobalModels, openRouterConfig, providerConfig, soundConfig, speechConfig } from '../src/core/settings.mjs';

useTempHome(after);
const { ask, openSocket, routes } = await startLiveApp(after);

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
globalThis.fetch = async (_url, init) => Response.json({ error: { message: `bad key ${JSON.stringify([...new Headers(init?.headers)])}` } }, { status: 401 });

const STARTS_ANOTHER_PROGRAM = new Set(['/api/providers/opencode/models', '/api/providers/gemini/models', '/api/setup/detect']);
const SHOWS_IT_ON_PURPOSE = '/api/models/:id/env-value';
const CANARY = 'canary-secret';
const TOKEN = [{ key: 'token', type: 'text', label: 'Token', secret: true }];

const provider = (name, stored, shown = (state) => state[name].keyMasked, wrap = (apiKey) => ({ apiKey })) => ({
  name, save: (value) => ['PATCH', `/api/providers/${name}`, wrap(value)], masked: async (get) => shown(await get('/api/providers')), stored,
});
const PLACES = [
  { name: 'model environment', first: (value) => ['POST', '/api/models', { id: 'my-model', env: { ANTHROPIC_AUTH_TOKEN: value } }],
    save: (value) => ['PATCH', '/api/models/my-model', { env: { ANTHROPIC_AUTH_TOKEN: value } }],
    masked: async (get) => (await get('/api/models')).models[0].env.ANTHROPIC_AUTH_TOKEN, stored: () => listGlobalModels()[0].env.ANTHROPIC_AUTH_TOKEN },
  provider('openai', () => providerConfig('openai').apiKey),
  provider('anthropic', () => providerConfig('anthropic').apiKey),
  provider('openrouter', () => openRouterConfig().apiKey),
  provider('sound', () => soundConfig().apiKey),
  provider('images', () => imagesConfig().apiKey, undefined, (apiKey) => ({ apiKey, price: 0 })),
  provider('speech', () => speechConfig().stt.apiKey, (state) => state.speech.stt.keyMasked, (apiKey) => ({ stt: { apiKey } })),
  { name: 'plugin', save: (token) => ['PUT', '/api/plugins/keyed/config', { sourceId: 'main', values: { token } }],
    masked: async (get) => (await get('/api/plugins/keyed/config')).sources[0].values.token, stored: () => readPluginConfig('keyed', TOKEN).token },
  { name: 'mcp server', save: (token) => ['PUT', '/api/mcp/sets/general/members/manual%3Akeyed', { secrets: { token } }],
    masked: async (get) => (await get('/api/mcp/sets/general')).members[0].fields[0].state, stored: async () => (await readMcpStore()).secrets.general['manual:keyed'].token.value },
];

test('no saved secret comes back from the API or the socket, and saving the masked form keeps the real one', async () => {
  mkdirSync(pluginCurrentDir('keyed'), { recursive: true });
  writeFileSync(join(pluginCurrentDir('keyed'), 'worca-cc-plugin.json'), JSON.stringify({ name: 'keyed', version: '1.0.0',
    taskSources: [{ id: 'main', displayName: 'Keyed', module: './index.mjs', configSchema: TOKEN, inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }] }] }));
  writeFileSync(join(pluginCurrentDir('keyed'), 'index.mjs'), 'export default () => ({});\n');
  writePluginsLock({ keyed: { repoUrl: 'https://example.test/keyed.git', subdir: '', pinnedSha: 'f'.repeat(40), version: null, enabled: true, installedAt: '2026-08-12T00:00:00.000Z' } });

  const { frames } = await openSocket();
  const answers = [];
  const request = async (method, path, json) => {
    const r = await ask(method, path, { json });
    if (r.text.includes(CANARY)) answers.push(`${method} ${path}`);
    return r;
  };
  const get = async (path) => (await request('GET', path)).json;
  const send = async (name, [method, path, json]) => {
    const r = await request(method, path, json);
    assert.equal(r.status, 200, `${name}: ${r.text}`);
  };
  await send('mcp server', ['POST', '/api/mcp/servers', { name: 'keyed', type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: { field: 'token' } }, fields: TOKEN, description: 'x' }]);

  for (const { name, first, save, masked, stored } of PLACES) {
    const value = `${CANARY}-of-${name.replace(' ', '-')}`;
    await send(name, (first || save)(value));
    const seen = await masked(get);
    assert.ok(seen, `${name}: nothing shows that a key is saved`);
    await send(name, save(seen));
    assert.equal(await stored(), value, name);
  }

  const ids = { name: 'keyed', serverId: 'manual:keyed' };
  for (const { method, path } of routes) {
    if (method !== 'GET' || path === SHOWS_IT_ON_PURPOSE || STARTS_ANOTHER_PROGRAM.has(path)) continue;
    await request('GET', fillParams(path, (param) => ids[param] || (path.startsWith('/api/models/') ? 'my-model' : 'general')));
  }
  assert.deepEqual(answers, []);
  assert.ok(!JSON.stringify(frames).includes(CANARY));
  assert.ok((await ask('GET', fillParams(SHOWS_IT_ON_PURPOSE, 'my-model'))).text.includes(CANARY));
});
