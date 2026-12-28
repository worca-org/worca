import test from 'node:test';
import assert from 'node:assert/strict';
import { importClosure } from '../tools/import-graph.mjs';
import * as spawnFinding from '../src/core/cli-spawn-finding.mjs';
import * as cliCheck from '../src/core/cli-check.mjs';

test('the spawn finding module imports neither spawn, settings, model uses nor an engine', () => {
  const { modules } = importClosure('src/core/cli-spawn-finding.mjs');
  assert.deepEqual(modules.filter((m) => /^src\/core\/(engines\/spawn|settings|model-uses|cli-check)\.mjs$/.test(m)), []);
  assert.deepEqual(modules.filter((m) => m.startsWith('src/core/engines/')), ['src/core/engines/cli-specs.mjs']);
});

test('spawning no longer loads the CLI check', () => {
  const { modules } = importClosure('src/core/engines/spawn.mjs');
  assert.ok(modules.includes('src/core/cli-spawn-finding.mjs'), 'the closure was walked');
  assert.equal(modules.includes('src/core/cli-check.mjs'), false);
});

test('the CLI check hands on the same functions', () => {
  assert.equal(cliCheck.cliTarget, spawnFinding.cliTarget);
  assert.equal(cliCheck.findingFromSpawnError, spawnFinding.findingFromSpawnError);
});

test('findings of a failed spawn', () => {
  const env = { PATH: '/nonexistent' };
  assert.deepEqual(spawnFinding.findingFromSpawnError('claude', { code: 'ENOENT' }, { env }), { engine: 'claude', state: 'missing', reason: 'not-found' });
  assert.deepEqual(spawnFinding.findingFromSpawnError('claude', { code: 'EACCES' }, { env }), { engine: 'claude', state: 'cli', reason: 'not-executable' });
  assert.equal(spawnFinding.cliTarget('claude', { WORCA_CLAUDE_BIN: '/x/claude' }).variable, 'WORCA_CLAUDE_BIN');
});
