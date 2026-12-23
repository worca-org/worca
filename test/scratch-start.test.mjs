// test/scratch-start.test.mjs
// `npm start --scratch` starts the UI on a temp WORCA_HOME and a free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { wantsScratch, scratchEnv } from '../src/core/scratch-start.mjs';

const argv = (...rest) => ['node', 'ui/server.mjs', ...rest];

test('wantsScratch: the --scratch argument or npm config env asks for it', () => {
  assert.equal(wantsScratch({ argv: argv('--scratch'), env: {} }), true);
  assert.equal(wantsScratch({ argv: argv(), env: { npm_config_scratch: 'true' } }), true);
  assert.equal(wantsScratch({ argv: argv(), env: {} }), false);
  assert.equal(wantsScratch({ argv: argv(), env: { npm_config_scratch: '' } }), false);
});

test('scratchEnv: a new temp home and port 0 when neither is set', () => {
  const out = scratchEnv({ env: {}, mkdtemp: (p) => `${p}abc` });
  assert.match(out.WORCA_HOME, /worca-scratch-abc$/);
  assert.equal(out.PORT, '0');
});

test('scratchEnv: an explicit WORCA_HOME or PORT is kept', () => {
  const out = scratchEnv({ env: { WORCA_HOME: '/x', PORT: '4411' }, mkdtemp: () => assert.fail('no temp dir') });
  assert.deepEqual(out, {});
});

test("scratchEnv: a created home also isolates the settings file, never HOME", () => {
  const out = scratchEnv({ env: {}, mkdtemp: (p) => `${p}abc` });
  assert.match(out.WORCA_SETTINGS_FILE, /worca-scratch-abc[\\/]\.worca-cc[\\/]settings\.json$/);
  assert.equal('HOME' in out, false);
  assert.equal('USERPROFILE' in out, false);
  const kept = scratchEnv({ env: { WORCA_SETTINGS_FILE: '/mine/s.json' }, mkdtemp: (p) => `${p}abc` });
  assert.equal('WORCA_SETTINGS_FILE' in kept, false);
});

test("scratchEnv: a save lands in the scratch folder's settings file", async () => {
  const { tmpDir } = await import('./helpers/tmp.mjs');
  const { setAskMaxTurns, settingsFile } = await import('../src/core/settings.mjs');
  const { mkdirSync, existsSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const keys = ['HOME', 'USERPROFILE', 'WORCA_TEST_REAL_HOME', 'WORCA_SETTINGS_FILE', 'WORCA_HOME'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    const stand = tmpDir('worca-standin-');
    const scratch = tmpDir('worca-scratch-x-');
    Object.assign(process.env, { HOME: stand, USERPROFILE: stand, WORCA_TEST_REAL_HOME: stand });
    delete process.env.WORCA_SETTINGS_FILE;
    await assert.rejects(setAskMaxTurns(5), { code: 'SETTINGS_REAL_HOME' });
    Object.assign(process.env, scratchEnv({ env: {}, mkdtemp: () => scratch }));
    await setAskMaxTurns(5);
    assert.equal(settingsFile(), join(scratch, '.worca-cc', 'settings.json'));
    assert.equal(JSON.parse(readFileSync(settingsFile(), 'utf8')).askMaxTurns, 5);
    assert.equal(existsSync(join(stand, '.worca-cc', 'settings.json')), false);
    assert.equal(process.env.HOME, stand);
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});
