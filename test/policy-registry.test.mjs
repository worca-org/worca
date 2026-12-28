import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePolicyDoc } from '../src/core/policy/registry.mjs';

test('malformed pieces are dropped one warning each; the rest survives', () => {
  const raw = {
    schema: 1,
    fields: {
      'cost.pipelineLimitUsd': { kind: 'soft', value: -3 },
      'cost.resetPeriod': { kind: 'soft', value: 'monthly' },
      'models.allowed': { kind: 'soft', value: 'claude-opus-5-5' },
      'guardrails.minimum': { kind: 'soft', value: 'normal', onBreach: 'x' },
      'bogus.key': { kind: 'default', value: 1 },
      'run.humanInLoop': 'yes',
      'worca.minVersion': { kind: 'soft', value: '1.4.0' },
    },
    workspaceRuns: 'nope',
    catalogs: { guardrailSets: [{ name: 'no id' }, { id: 'ok', deny: ['x'] }, { id: 'OK' }], models: [{ id: 'm1', env: { WORCA_X: '1' } }, { id: 'm2', env: { ANTHROPIC_AUTH_TOKEN: 'sk-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH' } }, { id: 'm3', env: { ANTHROPIC_BASE_URL: 'https://x' } }] },
  };
  const { doc, warnings } = normalizePolicyDoc(raw);
  assert.deepEqual(Object.keys(doc.fields), ['guardrails.minimum', 'worca.minVersion']);
  assert.deepEqual(doc.workspaceRuns, {});
  assert.deepEqual(doc.catalogs.guardrailSets.map((s) => s.id), ['ok']);
  assert.deepEqual(doc.catalogs.models.map((m) => m.id), ['m3']);
  assert.equal(warnings.length, 10);
});

