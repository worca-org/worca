import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';

const GUARD = resolve('test/helpers/no-real-claude/claude');

test('a test that starts claude reaches the guard, never the real program, and turns the suite red', { skip: process.platform === 'win32' && 'the guard is a POSIX sh script' }, () => {
  const file = join(tmpDir('worca-cc-guard-'), 'asks-claude.test.mjs');
  // Why: The path is compared before anything starts, so a lost guard can not lead to a paid call.
  writeFileSync(file, `import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
test('asks claude', () => {
  const found = spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).stdout.trim();
  console.log('found:', found);
  if (found === ${JSON.stringify(GUARD)}) console.log('exit:', spawnSync('claude', ['-p', 'x']).status);
});
`);
  const { status, stdout, stderr } = spawnSync(process.execPath, ['tools/test.mjs', file], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  assert.deepEqual(stdout.match(/^(found|exit): .*$/gm), [`found: ${GUARD}`, 'exit: 97'], stdout + stderr);
  assert.match(stdout, /^. fail 0$/m);
  assert.equal(status, 1);
});
