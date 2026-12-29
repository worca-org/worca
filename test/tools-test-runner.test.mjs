import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers/tmp.mjs';

const RUNNER = fileURLToPath(new URL('../tools/test.mjs', import.meta.url));

test('npm test gives each file a fresh home without credentials, and is red when a test starts the real claude or stays silent', (t) => {
  const dir = tmpDir('runner-', t);
  const run = (name, body) => {
    writeFileSync(join(dir, name), `import { test } from 'node:test'; import assert from 'node:assert'; import { spawnSync } from 'node:child_process';\n${body}`);
    return spawnSync(process.execPath, [RUNNER, join(dir, name)], { encoding: 'utf8', env: { ...process.env, GH_TOKEN: 'x', MY_API_KEY: 'x', WORCA_SETTINGS_FILE: '/x' } });
  };
  const clean = run('clean.test.mjs', `test('clean', () => { for (const k of ['GH_TOKEN', 'MY_API_KEY', 'WORCA_SETTINGS_FILE']) assert.equal(process.env[k], undefined);
    assert.notEqual(process.env.HOME, ${JSON.stringify(process.env.HOME)}); assert.notEqual(process.env.WORCA_HOME, ${JSON.stringify(process.env.WORCA_HOME ?? '')}); });`);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const claude = run('claude.test.mjs', `test('asks claude', () => { spawnSync('claude', ['-p', 'hello']); });`);
  assert.equal(claude.status, 1);
  assert.match(claude.stdout, /started the real claude/);
  const lost = run('lost.test.mjs', `test('first', () => {}); test('ends the process', () => { process.exit(0); });`);
  assert.equal(lost.status, 1);
  assert.match(lost.stdout, /lost\.test\.mjs {2}did not finish/);
});
