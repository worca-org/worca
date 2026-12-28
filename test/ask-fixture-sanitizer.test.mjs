import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertLiveClaudeAllowed } from '../tools/ask-capture-fixtures.mjs';

test('the live-claude capture refuses to run without an explicit opt-in', () => {
  assert.throws(() => assertLiveClaudeAllowed({}), /WORCA_ALLOW_LIVE_CLAUDE/);
  for (const v of ['', '0', 'false', 'true', 'yes']) {
    assert.throws(() => assertLiveClaudeAllowed({ WORCA_ALLOW_LIVE_CLAUDE: v }),
      /WORCA_ALLOW_LIVE_CLAUDE/, `"${v}" is not an opt-in`);
  }
  assert.doesNotThrow(() => assertLiveClaudeAllowed({ WORCA_ALLOW_LIVE_CLAUDE: '1' }));
});
