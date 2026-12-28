import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoModelsFor } from '../src/core/auto/runnable.mjs';
import { buildClassifierSystemPrompt, checkShapeModels } from '../src/core/auto/classify.mjs';
import { normalizeShape } from '../src/shared/graph/assemble.mjs';
import { checkRows } from './helpers/rows.mjs';

const CATALOG = [
  { id: 'claude-opus-5', efforts: ['high'] },
  { id: 'claude-sonnet-5', efforts: ['medium'] },
  { id: 'openrouter-nemotron', efforts: ['medium'], bridged: 'openai' },
  { id: 'gateway-model', efforts: ['medium'] },
  { id: 'copilot-gpt', efforts: ['medium'], bridged: 'copilot', needsSignIn: true },
];
const routed = (id) => id === 'openrouter-nemotron' || id === 'gateway-model' || id === 'copilot-gpt';

test('autoModelsFor per sign-in state: signed-in, signed-out, unknown, signed-out with nothing routed', async () => {
  await checkRows([
    { name: 'autoModelsFor: signed in — everything but a bridged model whose provider is not set up; no model required', run: () => {
      const r = autoModelsFor(CATALOG, { auth: 'signed-in', routed });
      assert.deepEqual(r.models.map((m) => m.id), ['claude-opus-5', 'claude-sonnet-5', 'openrouter-nemotron', 'gateway-model']);
      assert.equal(r.requireModel, false);
      assert.equal(r.note, null);
    } },
    { name: 'autoModelsFor: signed out — only endpoint-routed / bridged models that are ready, and every stage must name one', run: () => {
      const r = autoModelsFor(CATALOG, { auth: 'signed-out', routed });
      assert.deepEqual(r.models.map((m) => m.id), ['openrouter-nemotron', 'gateway-model']);
      assert.equal(r.requireModel, true);
      assert.match(r.note, /isn't signed in/);
      assert.match(r.note, /2 model/);
    } },
    { name: 'autoModelsFor: an unknown sign-in state changes nothing (never narrows on a guess)', run: () => {
      const r = autoModelsFor(CATALOG, { auth: 'unknown', routed });
      assert.equal(r.models.length, 4);
      assert.equal(r.requireModel, false);
    } },
    { name: 'autoModelsFor: signed out with nothing routed — keeps the list and says why the run will fail', run: () => {
      const r = autoModelsFor(CATALOG.slice(0, 2), { auth: 'signed-out', routed });
      assert.deepEqual(r.models.map((m) => m.id), ['claude-opus-5', 'claude-sonnet-5']);
      assert.equal(r.requireModel, false);
      assert.match(r.note, /no endpoint or provider model/i);
    } },
  ]);
});

test('classifier prompt: requireModel replaces "omit to use the default model" with "every stage names a model"', () => {
  const models = [{ id: 'openrouter-nemotron', efforts: ['medium'] }];
  const plain = buildClassifierSystemPrompt({ models });
  assert.match(plain, /omit both "model" and "effort" to run on the default model/);
  const req = buildClassifierSystemPrompt({ models, requireModel: true });
  assert.doesNotMatch(req, /omit both "model" and "effort" to run on the default model/);
  assert.match(req, /every stage MUST name one of these models/);
});

test('checkShapeModels: requireModel flags a stage without a model', () => {
  const models = [{ id: 'openrouter-nemotron', efforts: ['medium'] }];
  const shape = normalizeShape({ name: 'x', reasoning: 'r', size: 's', signals: [], stages: [{ agent: 'planner' }, { agent: 'implementer', model: 'openrouter-nemotron', effort: 'medium' }] });
  assert.deepEqual(checkShapeModels(shape, models), []);
  const issues = checkShapeModels(shape, models, { requireModel: true });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, 'MISSING_MODEL');
  assert.match(issues[0].message, /needs a model/);
});
