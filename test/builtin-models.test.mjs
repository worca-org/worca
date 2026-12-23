// test/builtin-models.test.mjs — the built-in models, one row each in src/shared/builtin-models.mjs: every table read
// from those rows, as the literal ids, values and order the pickers, the price estimates and the broker rely on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREDEFINED_MODELS } from '../src/core/config.mjs';
import { PREDEFINED_LIST_PRICES, CODEX_PRICES } from '../src/core/list-prices.mjs';
import { CODEX_BUILTIN_MODELS } from '../src/core/codex-catalog.mjs';
import { modelFacts } from '../src/core/model-tiers.mjs';
import { ONE_M_BUILTINS } from '../src/shared/builtin-models.mjs';

const FOUR = ['medium', 'high', 'xhigh', 'max'];
const NO_XHIGH = ['medium', 'high', 'max'];
const CODEX_SIX = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const CODEX_FIVE = ['low', 'medium', 'high', 'xhigh', 'max'];
const CODEX_DEFAULT_FOUR = ['minimal', 'low', 'medium', 'high'];

test('PREDEFINED_MODELS: the Claude built-ins in picker order, each exactly { id, label, efforts }', () => {
  assert.deepEqual(PREDEFINED_MODELS, [
    { id: 'claude-opus-5-6', label: 'Opus 5.6', efforts: FOUR },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: FOUR },
    { id: 'claude-opus-5', label: 'Opus 5', efforts: FOUR },
    { id: 'claude-fable-5-2', label: 'Fable 5.2', efforts: FOUR },
    { id: 'claude-fable-5-1', label: 'Fable 5.1 (1M)', efforts: FOUR },
    { id: 'claude-mythos-5-2', label: 'Mythos 5.2', efforts: FOUR },
    { id: 'claude-mythos-5-1', label: 'Mythos 5.1', efforts: FOUR },
    { id: 'claude-opus-4-8', label: 'Opus 4.8', efforts: FOUR },
    { id: 'claude-opus-4-8[1m]', label: 'Opus 4.8 (1M)', efforts: FOUR },
    { id: 'claude-opus-4-7', label: 'Opus 4.7', efforts: FOUR },
    { id: 'claude-opus-4-7[1m]', label: 'Opus 4.7 (1M)', efforts: FOUR },
    { id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: NO_XHIGH },
    { id: 'claude-opus-4-6[1m]', label: 'Opus 4.6 (1M)', efforts: NO_XHIGH },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', efforts: FOUR },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: FOUR },
    { id: 'claude-sonnet-5', label: 'Sonnet 5', efforts: FOUR },
    { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', efforts: NO_XHIGH },
    { id: 'claude-sonnet-4-6[1m]', label: 'Sonnet 4.6 (1M)', efforts: NO_XHIGH },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: FOUR },
    { id: 'claude-haiku-4-5', label: 'Haiku 4.5', efforts: ['medium', 'high'] },
  ]);
});

test('PREDEFINED_LIST_PRICES: one row per Claude base id, USD per million tokens; a [1m] twin has none of its own', () => {
  // The order of the ids is no part of the contract: every reader looks an id up.
  assert.deepEqual(PREDEFINED_LIST_PRICES, {
    'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16 },
    'claude-fable-5-1': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5, cacheWrite1h: 20 },
    'claude-mythos-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16 },
    'claude-mythos-5-1': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5, cacheWrite1h: 20 },
    'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
    'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
    'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
    'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
    'claude-opus-4-7': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
    'claude-opus-4-6': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
    'claude-sonnet-5-6': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 },
    'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 },
    'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 },
    'claude-sonnet-4-6': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2 },
    'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, cacheWrite1h: 2 },
  });
});

test('CODEX_PRICES: the Codex built-ins in picker order, as [input, output] or [input, output, cachedInput]', () => {
  assert.deepEqual(Object.entries(CODEX_PRICES), [
    ['gpt-6.3-astra', [8, 40, 0.4]],
    ['gpt-6.2-sol', [2, 10, 0.1]],
    ['gpt-6.2-astra', [8, 40, 0.4]],
    ['gpt-6.1-terra', [1, 5, 0.05]],
    ['gpt-6.1-sol', [2, 10, 0.1]],
    ['gpt-6-astra', [10, 50]],
    ['gpt-6-sol', [2, 10]],
    ['gpt-6-luna', [0.1, 0.5]],
    ['gpt-5.6-sol', [4, 20]],
    ['gpt-5.6-terra', [2, 12]],
    ['gpt-5.6-luna', [0.2, 1.2]],
    ['gpt-5.5', [5, 30]],
    ['gpt-5.3-codex-spark', [0.5, 3]],
  ]);
});

test('Codex efforts: each built-in its own list; the two whose support is unknown take the four defaults, never none', () => {
  assert.deepEqual(CODEX_BUILTIN_MODELS.map((m) => [m.id, m.efforts]), [
    ['gpt-6.3-astra', CODEX_SIX],
    ['gpt-6.2-sol', CODEX_SIX],
    ['gpt-6.2-astra', CODEX_SIX],
    ['gpt-6.1-terra', CODEX_SIX],
    ['gpt-6.1-sol', CODEX_SIX],
    ['gpt-6-astra', CODEX_SIX],
    ['gpt-6-sol', CODEX_SIX],
    ['gpt-6-luna', CODEX_FIVE],
    ['gpt-5.6-sol', CODEX_SIX],
    ['gpt-5.6-terra', CODEX_SIX],
    ['gpt-5.6-luna', CODEX_FIVE],
    ['gpt-5.5', CODEX_DEFAULT_FOUR],
    ['gpt-5.3-codex-spark', CODEX_DEFAULT_FOUR],
  ]);
});

test('ONE_M_BUILTINS: the ids that are 1M under their plain name, never a [1m] row', () => {
  assert.deepEqual([...ONE_M_BUILTINS], ['claude-opus-5-6', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-mythos-5-2', 'claude-mythos-5-1',
    'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5']);
});

test('the 1M windows: the 1M-only built-ins and every [1m] twin; a twin\'s base row keeps the default window', () => {
  const facts = modelFacts([...PREDEFINED_MODELS, ...CODEX_BUILTIN_MODELS]);
  assert.deepEqual(facts.filter((f) => f.context === 1_000_000).map((f) => f.id), [
    'claude-opus-5-6', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-mythos-5-2', 'claude-mythos-5-1',
    'claude-opus-4-8[1m]', 'claude-opus-4-7[1m]', 'claude-opus-4-6[1m]',
    'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6[1m]', 'claude-haiku-5-5',
  ]);
  const base = facts.find((f) => f.id === 'claude-opus-4-8');
  assert.deepEqual([base.context, base.contextFrom], [200_000, 'default']);
});
