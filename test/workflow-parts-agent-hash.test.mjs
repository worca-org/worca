import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_HASH_FIELDS, workflowParts } from '../src/core/workflow-parts.mjs';

test('the agent fingerprint covers writes, so a saved workflow notices the key', async () => {
  assert.ok(AGENT_HASH_FIELDS.includes('writes'));
  const graph = { nodes: [{ id: 'n1', kind: 'agent', key: 'a' }] };
  const hashOf = async (meta) => (await workflowParts(graph, { registry: { a: { key: 'a', ...meta } }, scripts: {}, readText: async () => 'body' }))[0].hash;
  assert.notEqual(await hashOf({ writes: 'outputs' }), await hashOf({}));
});
