import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRedactor } from '../src/core/redact.mjs';

test('createRedactor: the forms a value reaches output in — trimmed, one line at a time, JSON-escaped — and keys and past the depth cap', () => {
  const r = createRedactor(['ghp_abcdefgh12345678\n', '-----BEGIN KEY-----\n  line-two-BBBBBBBB\n', 'q"uo\\te-value']);
  assert.equal(r.text('t ghp_abcdefgh12345678.'), 't [redacted].', 'stored with a trailing newline, printed trimmed');
  assert.equal(r.text('stderr: line-two-BBBBBBBB'), 'stderr: [redacted]', 'one line of a multi-line value');
  assert.equal(r.text(JSON.stringify({ k: 'q"uo\\te-value' })), '{"k":"[redacted]"}', 'inside a raw JSON line');
  const nestedValues = ['pass-1234', 'pass-1234-and-the-rest', 'x-pass-1234-and-the-rest'];
  for (const values of [nestedValues, nestedValues.toReversed()]) {
    assert.equal(createRedactor(values).text(values.join(' ')), '[redacted] [redacted] [redacted]', 'one secret inside another leaves no rest');
  }
  assert.deepEqual(r.deep({ 'ghp_abcdefgh12345678': 1 }), { '[redacted]': 1 }, 'an object key');
  let nested = 'ghp_abcdefgh12345678';
  for (let i = 0; i < 40; i++) nested = { k: nested };
  assert.ok(!JSON.stringify(r.deep(nested)).includes('ghp_abcdefgh'), 'past the depth cap');
});

