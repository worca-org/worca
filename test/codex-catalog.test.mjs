// test/codex-catalog.test.mjs — live Codex model discovery from $CODEX_HOME/models_cache.json + static fallback.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseCodexModelsCache, readCodexModelsCache, codexBuiltinModels, isCodexBuiltinId, codexModelLabel,
  CODEX_BUILTIN_MODELS, _resetCodexCatalogCacheForTests,
} from '../src/core/codex-catalog.mjs';
import { listModels, engineOfModel, catalogHasModel } from '../src/core/config.mjs';
import { modelFacts } from '../src/core/model-tiers.mjs';
import { estimateCodexCostUsd, codexModelPriced } from '../src/core/engines/codex.mjs';
import { openaiListRates } from '../src/core/engines/chat-descriptor.mjs';
import { CODEX_DEFAULT_EFFORTS } from '../src/core/model-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dirs = [];
const prev = { CODEX_HOME: process.env.CODEX_HOME };
let codexHome;

beforeEach(() => {
  codexHome = tmpDir('worca-codex-cache-');
  dirs.push(codexHome);
  delete process.env.CODEX_HOME;
  _resetCodexCatalogCacheForTests();
});

after(() => {
  _resetCodexCatalogCacheForTests();
  if (prev.CODEX_HOME === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = prev.CODEX_HOME;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

test('parseCodexModelsCache filters visibility, orders by priority, and keeps per-model supported efforts', () => {
  const rows = parseCodexModelsCache({
    models: [
      { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide', priority: 0 },
      {
        slug: 'gpt-6.2-sol',
        display_name: 'GPT-6.2-Sol',
        visibility: 'list',
        priority: 2,
        supported_reasoning_levels: [
          { effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }, { effort: 'max' }, { effort: 'ultra' },
          { effort: 'unknown-tier' },
        ],
      },
      {
        slug: 'gpt-6.3-astra',
        display_name: 'GPT-6.3-Astra',
        visibility: 'list',
        priority: 1,
        supported_reasoning_levels: [{ effort: 'high' }, { effort: 'xhigh' }, { effort: 'max' }],
      },
      { slug: 'gpt-no-levels', visibility: 'list', priority: 3 },
    ],
  });
  assert.deepEqual(rows.map((r) => r.id), ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-no-levels']);
  assert.equal(rows[0].label, 'GPT-6.3-Astra');
  assert.deepEqual([...rows[0].efforts], ['high', 'xhigh', 'max']);
  assert.deepEqual([...rows[1].efforts], ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.deepEqual([...rows[2].efforts], CODEX_DEFAULT_EFFORTS, 'no levels listed: support unknown, the four defaults');
  assert.equal(parseCodexModelsCache('not-json'), null);
  assert.equal(parseCodexModelsCache({ models: [] }), null);
});

test('parseCodexModelsCache: an empty level list, or one of levels worca does not know, gives no efforts', () => {
  const rows = parseCodexModelsCache({ models: [
    { slug: 'gpt-empty', visibility: 'list', priority: 1, supported_reasoning_levels: [] },
    { slug: 'gpt-none', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'none' }] },
    { slug: 'gpt-strings', visibility: 'list', priority: 3, supported_reasoning_levels: ['low', 'persistent', 'high'] },
  ] });
  assert.deepEqual(rows.map((r) => [r.id, [...r.efforts]]), [['gpt-empty', []], ['gpt-none', []], ['gpt-strings', ['low', 'high']]]);
});

test('codexBuiltinModels reads $CODEX_HOME/models_cache.json live without restart and keeps hidden fallbacks resolvable', async () => {
  // Without CODEX_HOME under node:test, falls back deterministically to static CODEX_BUILTIN_MODELS.
  assert.equal(readCodexModelsCache(), null);
  assert.deepEqual(codexBuiltinModels(), CODEX_BUILTIN_MODELS);

  const cacheFile = join(codexHome, 'models_cache.json');
  writeFileSync(cacheFile, JSON.stringify({
    models: [
      {
        slug: 'gpt-6.4-nova',
        display_name: 'GPT-6.4 Nova',
        visibility: 'list',
        priority: 1,
        context_window: 500000,
        supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }, { effort: 'ultra' }],
      },
      { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6 Sol', visibility: 'hide', priority: 9 },
    ],
  }));
  process.env.CODEX_HOME = codexHome;

  const builtIns = codexBuiltinModels();
  assert.equal(builtIns[0].id, 'gpt-6.4-nova');
  assert.equal(builtIns[0].label, 'GPT-6.4 Nova');
  assert.equal(builtIns[0].contextWindow, 500000);
  assert.deepEqual([...builtIns[0].efforts], ['medium', 'high', 'xhigh', 'ultra']);
  assert.equal(builtIns[0].cacheHidden, undefined);
  assert.equal(isCodexBuiltinId('gpt-6.4-nova'), true);
  assert.equal(engineOfModel('gpt-6.4-nova'), 'codex');
  assert.equal(catalogHasModel('gpt-6.4-nova', { engine: 'codex' }), true);

  // Hidden/omitted CODEX_PRICES model stays resolvable for old pins, but is hidden in composed catalog pickers.
  const catalog = await listModels('');
  const nova = catalog.find((m) => m.id === 'gpt-6.4-nova');
  const legacy = catalog.find((m) => m.id === 'gpt-5.6-sol');
  assert.equal(nova?.hidden, undefined);
  assert.equal(nova?.capabilities?.maxPromptTokens, 500000);
  assert.equal(modelFacts([nova])[0].context, 500000);
  assert.equal(legacy?.hidden, true);
  assert.equal(engineOfModel('gpt-5.6-sol'), 'codex');

  // Updating models_cache.json on disk is picked up on the next read without restart.
  const next = new Date(Date.now() + 5000);
  writeFileSync(cacheFile, JSON.stringify({
    models: [
      { slug: 'gpt-6.5-orbit', display_name: 'GPT-6.5 Orbit', visibility: 'list', priority: 1, supported_reasoning_levels: [{ effort: 'high' }] },
    ],
  }));
  utimesSync(cacheFile, next, next);
  assert.equal(codexBuiltinModels()[0].id, 'gpt-6.5-orbit');
});

test('codexModelLabel formats gpt-* slugs cleanly and preserves non-gpt slugs', () => {
  assert.equal(codexModelLabel('gpt-6.2-sol'), 'GPT-6.2 Sol');
  assert.equal(codexModelLabel('o4-mini'), 'o4-mini');
  assert.equal(codexModelLabel('codex-auto-review'), 'codex-auto-review');
});

test('OpenAI API list prices for GPT-6.3/6.2/6.1 models and case-insensitive pricing lookup', () => {
  assert.equal(estimateCodexCostUsd('gpt-6.3-astra', { input: 1_000_000, cached: 0, output: 1_000_000 }), 48);
  assert.equal(estimateCodexCostUsd('gpt-6.3-astra', { input: 1_000_000, cached: 1_000_000, output: 0 }), 0.4);
  assert.equal(estimateCodexCostUsd('gpt-6.2-astra', { input: 1_000_000, cached: 1_000_000, output: 0 }), 0.4);
  assert.equal(estimateCodexCostUsd('gpt-6.2-sol', { input: 1_000_000, cached: 1_000_000, output: 1_000_000 }), 10.1);
  assert.equal(estimateCodexCostUsd('gpt-6.1-terra', { input: 1_000_000, cached: 1_000_000, output: 1_000_000 }), 5.05);
  assert.equal(estimateCodexCostUsd('GPT-6.2-Sol', { input: 1_000_000, cached: 0, output: 0 }), 2);
  assert.equal(codexModelPriced('GPT-6.2-Sol'), true);
  assert.deepEqual(openaiListRates('GPT-6.1-Terra'), { input: 1, output: 5, cacheRead: 0.05 });
});
