import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';

const CLI = resolve(fileURLToPath(import.meta.url), '..', '..', 'src', 'cli', 'worca-cc.mjs');
const home = useTempHome(after);

function cli(args, env = {}) {
  const e = { ...process.env, WORCA_HOME: home, HOME: home, USERPROFILE: home, WORCA_MOCK: '1', ...env };
  delete e.WORCA_FLAGS;
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { encoding: 'utf8', env: { ...e, ...(env.WORCA_FLAGS ? { WORCA_FLAGS: env.WORCA_FLAGS } : {}) } });
}

test('--help lists --no-checkout-settings', () => {
  const r = cli(['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /--no-checkout-settings/);
});

test('--no-checkout-settings is not refused for want of a flag', () => {
  const proj = gitDir('cli-checkout-settings');
  const r = cli(['--project', proj, '--prompt', 'x', '--no-human', '--yes', '--no-checkout-settings']);
  assert.doesNotMatch(r.stderr, /Labs flag/);
  assert.notEqual(r.status, 2, r.stderr);
});
