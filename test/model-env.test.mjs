import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareModelEnv } from '../src/core/model-env.mjs';

test('a model entry cannot set what would switch off the guard hooks, change the permission mode or change what the CLI loads', () => {
  const keys = ['PATH', 'HOME', 'TMPDIR', 'SHELL', 'USER', 'LOGNAME', 'TERM', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS',
    'CLAUDECODE', 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_FORK_SUBAGENT',
    'CLAUDE_CODE_SIMPLE', 'CLAUDE_CODE_SAFE_MODE', 'WORCA_HOME'];
  assert.deepEqual(prepareModelEnv(Object.fromEntries(keys.map((k) => [k, '1'])), {}), { env: {}, dropped: keys });
});

