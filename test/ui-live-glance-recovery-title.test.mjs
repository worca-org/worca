import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askHeading } from '../ui/public/run-page/live-glance.mjs';

const FINDING = { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };
const run = { stepper: [{ id: 'build', label: 'Build' }] };

test('askHeading of a recovery question with a finding is the finding title', () => {
  const pq = { kind: 'recovery', nodeId: 'build', recovery: { cls: 'cli', finding: FINDING } };
  assert.equal(askHeading(run, pq), "Claude Code can't run");
});

test('askHeading of a recovery question without a finding is today\'s title', () => {
  const pq = { kind: 'recovery', recovery: { cls: 'auth' } };
  assert.equal(askHeading(run, pq), 'A step failed');
});
