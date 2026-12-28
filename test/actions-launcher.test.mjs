import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLauncherCommand } from '../src/core/actions/launcher.mjs';

const MAC = { platform: 'darwin', env: { HOME: '/Users/ada' } };

test('a value placed for one placeholder is never scanned again: a file named {branch}/{line} stays quoted once and unchanged', () => {
  const vars = { branch: 'feat/$(touch PWNED)', project: 'p', runId: 'r' };
  const c = buildLauncherCommand('subl {file}:{line} {branch}', { folder: '/w', file: '/w/src/{branch}{line}{folder}.js', line: 3, vars, ...MAC, exists: () => false });
  assert.equal(c.line, "subl '/w/src/{branch}{line}{folder}.js':3 'feat/$(touch PWNED)'");
  const f = buildLauncherCommand('code {folder}', { folder: '/w/{runId}', vars, ...MAC, exists: () => false });
  assert.equal(f.line, "code '/w/{runId}'", 'a folder holding a placeholder is not rescanned either');
});

