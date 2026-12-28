import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveCap, effectiveDefault } from '../src/core/policy/effective.mjs';

test('effectiveCap: default starts the developer off, soft takes the tighter, ties go to local', () => {
  assert.deepEqual(effectiveCap({ local: null, team: null }), { cap: null, binding: null, team: null });
  assert.equal(effectiveCap({ local: 7, team: null }).binding, 'local');
  const dflt = { kind: 'default', value: 20 };
  assert.deepEqual(effectiveCap({ local: null, team: dflt }), { cap: 20, binding: 'team-default', team: dflt });
  assert.deepEqual(effectiveCap({ local: 50, team: dflt }), { cap: 50, binding: 'local', team: dflt });
  const soft = { kind: 'soft', value: 10 };
  assert.equal(effectiveCap({ local: null, team: soft }).binding, 'team');
  assert.deepEqual(effectiveCap({ local: 25, team: soft }), { cap: 10, binding: 'team', team: soft });
  assert.deepEqual(effectiveCap({ local: 5, team: soft }), { cap: 5, binding: 'local', team: soft });
  assert.equal(effectiveCap({ local: 10, team: soft }).binding, 'local', 'equal numbers: no team pause');
  assert.deepEqual(effectiveDefault({ local: { value: 'monthly', set: true }, team: { value: 'weekly' } }), { value: 'monthly', source: 'local' });
  assert.deepEqual(effectiveDefault({ local: { value: 'monthly', set: false }, team: { value: 'weekly' } }), { value: 'weekly', source: 'team-default' });
});

