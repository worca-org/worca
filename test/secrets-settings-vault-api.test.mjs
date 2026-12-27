import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFakeState } from './helpers/os-store-fake.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const ROOT = tmpDir('worca-settings-vault-api-');
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_TEST_OS_STORE', 'WORCA_PROJECTS_ROOT'];
const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const STATE = join(ROOT, 'fake', 'state.json');
const HOME = join(ROOT, 'home');
let srv;
let base;
let settings;
let isVaultRef;

before(async () => {
  writeFakeState(STATE, { state: 'available' });
  mkdirSync(HOME, { recursive: true });
  Object.assign(process.env, {
    HOME, USERPROFILE: HOME, WORCA_HOME: HOME, WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_TEST_OS_STORE: STATE,
  });
  delete process.env.WORCA_PROJECTS_ROOT;
  const r = spawnSync(process.execPath, ['test/fixtures/secrets/settings-child.mjs', 'save-settings-keys', '--value', 'sk-child-value-5555'],
    { cwd: REPO, env: process.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const { _resetForTests } = await import('../src/core/db.mjs');
  _resetForTests();
  settings = await import('../src/core/settings.mjs');
  ({ isVaultRef } = await import('../src/core/secrets/refs.mjs'));
  const { app } = await import('../ui/server.mjs');
  srv = http.createServer(app);
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
});

const call = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, text: await r.text() };
};
const VALUES = ['sk-child-value', 'sk-api-live', 'img-api-value', 'stt-api-value', 'snd-api-value', 'up-api-value', 'env-api-value'];
const clean = (label, text) => {
  assert.ok(!text.includes('worca:vault:'), `${label} holds a reference: ${text}`);
  for (const v of VALUES) assert.ok(!text.includes(v), `${label} holds ${v}`);
};

test('provider, model, images, speech and sound responses hold no vault reference and no resolved value', async () => {
  const patches = [
    ['PATCH', '/api/providers/openai', { apiKey: 'sk-api-live-7777' }],
    ['PATCH', '/api/providers/images', { apiKey: 'img-api-value-1', price: 0 }],
    ['PATCH', '/api/providers/speech', { stt: { apiKey: 'stt-api-value-1' } }],
    ['PATCH', '/api/providers/sound', { apiKey: 'snd-api-value-1' }],
    ['POST', '/api/models', { id: 'api-up', upstream: { provider: 'openai', api: 'openai-chat', model: 'm', apiKey: 'up-api-value-1' } }],
    ['POST', '/api/models', { id: 'api-env', env: { ANTHROPIC_AUTH_TOKEN: 'env-api-value-1', ANTHROPIC_BASE_URL: 'https://gw.example.test' } }],
  ];
  for (const [method, path, body] of patches) {
    const r = await call(method, path, body);
    assert.equal(r.status, 200, `${path}: ${r.text}`);
    clean(`${method} ${path}`, r.text);
  }
  const s = settings.readSettings();
  assert.ok(isVaultRef(s.providers.openai.apiKey) && isVaultRef(s.providers.images.apiKey) && isVaultRef(s.providers.sound.apiKey));
  for (const path of ['/api/providers', '/api/models', '/api/images', '/api/speech', '/api/sound']) {
    const r = await call('GET', path);
    assert.equal(r.status, 200, path);
    clean(`GET ${path}`, r.text);
  }
  const p = JSON.parse((await call('GET', '/api/providers')).text);
  assert.equal(p.openai.keyMasked, '••••••7777');
});

test('PATCH /api/models with a masked echo keeps the stored reference', async () => {
  const ref = settings.readSettings().models.find((m) => m.id === 'api-up').upstream.apiKey;
  const r = await call('PATCH', '/api/models/api-up', { label: 'Renamed', upstream: { provider: 'openai', api: 'openai-chat', model: 'm', apiKey: '••••••ue-1' } });
  assert.equal(r.status, 200, r.text);
  clean('PATCH /api/models', r.text);
  const after = settings.readSettings().models.find((m) => m.id === 'api-up');
  assert.equal(after.label, 'Renamed');
  assert.equal(after.upstream.apiKey, ref);
  const c = await call('POST', '/api/models', { id: 'api-up-copy', copyFrom: 'api-up', upstream: { provider: 'openai', api: 'openai-chat', model: 'm', apiKey: '••••••ue-1' } });
  assert.equal(c.status, 200, c.text);
  const copy = settings.readSettings().models.find((m) => m.id === 'api-up-copy').upstream.apiKey;
  assert.ok(isVaultRef(copy) && copy !== ref);
  assert.equal(settings.resolveProviderSecret(copy, process.env, 'models.upstream.apiKey'), 'up-api-value-1');
});

