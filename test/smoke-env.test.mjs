// test/smoke-env.test.mjs — the smoke scripts' environment (tools/smoke-env.mjs): the `NAME=value node …` prefix they used
// does not run under Windows cmd, so they go through a Node wrapper that sets the same two variables.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { smokeCommand } from '../tools/smoke-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const WRAPPER = fileURLToPath(new URL('../tools/smoke-env.mjs', import.meta.url));

test('a smoke always runs mocked in the throwaway home, whatever is exported; each argument stays whole', () => {
  const env = { PATH: '/bin', WORCA_MOCK: '0', WORCA_HOME: '/home/me/.worca-cc' };
  assert.deepEqual(smokeCommand(['src/cli/worca-cc.mjs', '--prompt', 'demo task'], env), {
    file: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', 'src/cli/worca-cc.mjs', '--prompt', 'demo task'],
    env: { PATH: '/bin', WORCA_MOCK: '1', WORCA_HOME: '.worca-cc-smoke' },
  });
  assert.equal(env.WORCA_MOCK, '0', "the caller's environment is not changed");
});

// a real child: the exit code is what tells CI that a smoke failed
test("the wrapper exits with the script's own code", () => {
  const script = join(tmpDir('smoke-env-'), 'exit.mjs');
  writeFileSync(script, 'process.stdout.write(`${process.env.WORCA_MOCK} ${process.argv[2]}`); process.exitCode = 3;\n');
  const r = spawnSync(process.execPath, [WRAPPER, script, 'demo task'], { encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout], [3, '1 demo task']);
});

test('no package.json script sets a variable with a shell prefix; the four smoke scripts go through the wrapper', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const [name, line] of Object.entries(scripts)) {
    for (const command of line.split(/&&|\|\||;/)) assert.doesNotMatch(command.trim(), /^[A-Za-z_]\w*=/, name);
  }
  for (const name of ['smoke', 'smoke:auto', 'smoke:workspace', 'smoke:plugin']) {
    assert.match(scripts[name], /^node tools\/smoke-env\.mjs /, name);
  }
});
