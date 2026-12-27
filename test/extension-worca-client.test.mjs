import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorcaClient } from '../extension/src/worca-client.mjs';

test('a stored address that is not this machine gets neither a request nor the token', async () => {
  const sent = [];
  const c = createWorcaClient({ fetch: async (u) => { sent.push(u); return new Response('{}'); }, getConfig: async () => ({ baseUrl: 'http://worca.example.com', token: 'wex_abc' }) });
  await assert.rejects(c.call('/api/projects'), (e) => e.kind === 'offline');
  await assert.rejects(c.wsUrl(), (e) => e.kind === 'offline');
  assert.deepEqual(sent, []);
});
