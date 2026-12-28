import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { personKey } from '../src/core/metrics/record.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

test('personKey: sha256("worca:" + lower email), 16 hex; machines and junk get none', () => {
  const expect = createHash('sha256').update('worca:sini@example.com').digest('hex').slice(0, 16);
  assert.equal(personKey('Sini@Example.com '), expect);
  assert.match(personKey('a@b.c'), /^[0-9a-f]{16}$/);
  assert.equal(personKey('orchestrator@local'), null, "Worca's own run commits");
  assert.equal(personKey('worca@local'), null, 'the metrics fallback identity');
  assert.equal(personKey(''), null);
  assert.equal(personKey(null), null);
  assert.equal(personKey('not-an-email'), null);
});

