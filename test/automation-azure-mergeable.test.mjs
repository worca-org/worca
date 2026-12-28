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
