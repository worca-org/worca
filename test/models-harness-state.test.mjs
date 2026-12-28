import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notReadyWord } from '../ui/public/models/harness-state.mjs';

test('notReadyWord: the cause words it short; a lock or broker row wins; anything else is Not ready', () => {
  assert.equal(notReadyWord({ cause: 'missing' }), 'Not found');
  assert.equal(notReadyWord({ cause: 'cli', finding: { engine: 'codex', state: 'missing', reason: 'not-found' } }), 'Not found', 'a finding gives its word');
  assert.equal(notReadyWord({ cause: 'missing', finding: { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN' } }), "Can't run");
  assert.equal(notReadyWord({ cause: 'cli' }), "Can't run");
  assert.equal(notReadyWord({ cause: 'signin' }), 'Not signed in');
  assert.equal(notReadyWord({ cause: 'signin', broker: true }), 'Locked');
  assert.equal(notReadyWord({ cause: 'signin' }, { locked: true }), 'Locked');
  assert.equal(notReadyWord(null, { locked: true }), 'Locked');
  for (const row of [null, undefined, {}, { cause: 'other' }, { cause: 'toString' }]) assert.equal(notReadyWord(row), 'Not ready', JSON.stringify(row));
});
