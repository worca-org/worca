import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { upstreamSettings, providerReadiness } from '../src/core/bridge/registry.mjs';
import { GEMINI_OPENAI_BASE_URL } from '../src/core/model-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home;
const prevEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK, WORCA_HOME: process.env.WORCA_HOME, GEMINI_TEST_KEY: process.env.GEMINI_TEST_KEY };
before(async () => {
  home = tmpDir('worca-cc-gemini-import-');
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  delete process.env.WORCA_HOME;
  process.env.GEMINI_TEST_KEY = 'AIza-from-env';
  await mkdir(join(home, '.worca-cc'), { recursive: true });
  await writeFile(join(home, '.worca-cc', 'settings.json'), JSON.stringify({ providers: { openai: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-secret' } } }));
});
after(async () => {
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(home, { recursive: true, force: true });
});

test('the bridge: an OpenRouter key on the provider card is never sent to Gemini; the entry\'s own key is', async () => {
  const gemini = { provider: 'openai', api: 'openai-chat', model: 'gemini-3-flash', baseUrl: GEMINI_OPENAI_BASE_URL };
  assert.equal(upstreamSettings(gemini).apiKey, '');
  const ready = providerReadiness(gemini);
  assert.equal(ready.ok, false);
  assert.equal(upstreamSettings({ ...gemini, apiKey: '${GEMINI_TEST_KEY}' }).apiKey, 'AIza-from-env');
  assert.equal(providerReadiness({ ...gemini, apiKey: '${GEMINI_TEST_KEY}' }).ok, true);
  const openrouter = { provider: 'openai', api: 'openai-chat', model: 'qwen/qwen3-max' };
  assert.equal(upstreamSettings(openrouter).apiKey, 'sk-or-secret', 'an entry on the provider\'s own host still gets its key');
});
