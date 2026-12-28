import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storeReadiness, cachedReadiness, readinessEpoch, readyEnginesCached, resetEngineReadiness, READINESS_TTL_MS } from '../src/core/engines/ready-cache.mjs';

test('nothing checked: null (callers offer every other engine); a fresh answer: the ready names; stale: null', () => {
  resetEngineReadiness();
  assert.equal(readyEnginesCached(1000), null);
  storeReadiness([{ name: 'claude', ready: true }, { name: 'codex', ready: true }, { name: 'cursor', ready: false }], 1000);
  assert.deepEqual(readyEnginesCached(1000 + READINESS_TTL_MS - 1), ['claude', 'codex']);
  assert.equal(readyEnginesCached(1000 + READINESS_TTL_MS), null);
});

test('a list read before a reset is not stored after it; without an epoch it is stored', () => {
  resetEngineReadiness();
  const seen = readinessEpoch();
  resetEngineReadiness();
  storeReadiness([{ name: 'claude', ready: true }], 1000, seen);
  assert.equal(cachedReadiness(1000), null);
  storeReadiness([{ name: 'claude', ready: true }], 1000, readinessEpoch());
  assert.ok(cachedReadiness(1000));
  resetEngineReadiness();
  storeReadiness([{ name: 'claude', ready: true }], 1000);
  assert.ok(cachedReadiness(1000));
  resetEngineReadiness();
});
