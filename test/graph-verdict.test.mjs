import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import * as verdict from '../src/shared/graph/verdict.mjs';
import * as protocol from '../src/core/protocol.mjs';

test('severities, the blocking set and normalizeSeverity (trim, lowercase, aliases, default major)', async () => {
  await checkRows([
    { name: 'severities and the blocking set', run: () => {
      assert.deepEqual(verdict.SEVERITIES, ['critical', 'major', 'minor', 'suggestion']);
      assert.deepEqual([...verdict.BLOCKING].sort(), ['critical', 'major']);
      assert.ok(verdict.SEVERITIES.slice(0, 2).every((s) => verdict.BLOCKING.has(s)));
      assert.ok(verdict.SEVERITIES.slice(2).every((s) => !verdict.BLOCKING.has(s)));
    } },
    { name: 'normalizeSeverity: trims, lowercases, defaults to major (E7: silence is not approval)', run: () => {
      assert.equal(verdict.normalizeSeverity('  CRITICAL '), 'critical');
      assert.equal(verdict.normalizeSeverity('Major'), 'major');
      for (const v of ['nonsense', 'catastrophic', 'majr', 'medium', 'error', '', 1, {}, [], undefined, null, { level: 'critical' }]) {
        assert.equal(verdict.normalizeSeverity(v), 'major', JSON.stringify(v));
      }
    } },
    { name: 'normalizeSeverity: a small alias table', run: () => {
      for (const v of ['blocker', 'P0', 'severe', 'fatal']) assert.equal(verdict.normalizeSeverity(v), 'critical', v);
      for (const v of ['high', 'p1', 'important']) assert.equal(verdict.normalizeSeverity(v), 'major', v);
      for (const v of ['low', 'nit', 'nitpick', 'p3', 'trivial']) assert.equal(verdict.normalizeSeverity(v), 'minor', v);
      for (const v of ['info', 'suggest', 'optional']) assert.equal(verdict.normalizeSeverity(v), 'suggestion', v);
    } },
    { name: 'isKnownSeverity: the four values and the aliases only', run: () => {
      assert.equal(verdict.isKnownSeverity(' Minor '), true);
      assert.equal(verdict.isKnownSeverity('high'), true);
      assert.equal(verdict.isKnownSeverity('nonsense'), false);
      assert.equal(verdict.isKnownSeverity(undefined), false);
    } },
  ]);
});

test('normalizeReview: a top-level reject verdict with no blocking issue blocks (1.3)', () => {
  for (const word of ['reject', 'rejected', 'fail', 'failed', 'changes_requested', 'Request Changes']) {
    const r = protocol.normalizeReview({ verdict: word, issues: [] });
    assert.equal(protocol.hasBlocking(r), true, word);
  }
  assert.equal(protocol.hasBlocking(protocol.normalizeReview({ verdict: 'approve', issues: [] })), false);
  const listed = protocol.normalizeReview({ verdict: 'reject', issues: [{ severity: 'major', title: 'x' }] });
  assert.equal(listed.issues.length, 1);
});
