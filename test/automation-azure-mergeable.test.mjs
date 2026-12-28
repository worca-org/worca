import test from 'node:test';
import assert from 'node:assert/strict';
import { azurePull } from '../src/core/automation-azure.mjs';

const C = { org: 'o', project: 'p', repo: 'r' };

test('azurePull maps mergeStatus to mergeable', () => {
  const at = (mergeStatus) => azurePull(C, { pullRequestId: 7, status: 'active', mergeStatus }).mergeable;
  assert.equal(at('conflicts'), false);
  assert.equal(at('succeeded'), true);
  assert.equal(at('queued'), null);
  assert.equal(at(undefined), null);
});

test('azure reviewBodies lists the first text comment of each thread with its author', async () => {
  const { _testing } = await import('../src/core/pr/azure.mjs');
  const { createAzureAutomationHost } = await import('../src/core/automation-azure.mjs');
  _testing.setFetch(async () => ({ status: 200, ok: true, text: async () => '', json: async () => ({ value: [
    { comments: [{ commentType: 'system', content: 'x' }, { commentType: 'text', content: 'review', author: { uniqueName: 'bot@x' } }] },
    { isDeleted: true, comments: [{ commentType: 'text', content: 'gone' }] },
  ] }) }));
  const host = createAzureAutomationHost({ env: { WORCA_ADO_TOKEN: 'pat' } });
  assert.deepEqual(await host.reviewBodies({ repo: 'dev.azure.com/o/p/r', number: 3 }), { ok: true, items: [{ login: 'bot@x', body: 'review', association: 'MEMBER' }] });
});
