import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers/tmp.mjs';
import { settingsFile, setAskMaxTurns, setPersonNightModeToggle, awayPeopleFile } from '../src/core/settings.mjs';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'settings-real-home-write.mjs');
const SEED = JSON.stringify({ keep: 'me' }, null, 2) + '\n';

function standIn() {
  const home = tmpDir('worca-real-home-');
  const dir = join(home, '.worca-cc');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'settings.json'), SEED);
  return home;
}

function runFixture(env, mode) {
  const e = { ...process.env, ...env };
  delete e.NODE_TEST_CONTEXT;
  delete e.WORCA_TEST_ALLOW_HOME_FALLBACK;
  if (mode) e.FIXTURE_MODE = mode; else delete e.FIXTURE_MODE;
  return spawnSync(process.execPath, ['--test', FIXTURE], { env: e, encoding: 'utf8' });
}

describe('settings write guard under the node:test runner', () => {
  test('a plain node --test file cannot change the settings file of the home it started with', () => {
    const home = standIn();
    const r = runFixture({ HOME: home, USERPROFILE: home, WORCA_TEST_REAL_HOME: home, WORCA_HOME: tmpDir('worca-wh-') });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /useTempHome/);
    assert.equal(readFileSync(join(home, '.worca-cc', 'settings.json'), 'utf8'), SEED);
    assert.deepEqual(readdirSync(join(home, '.worca-cc')), ['settings.json']);
  });

  test('a file that calls useTempHome writes its own home', () => {
    const home = standIn();
    const r = runFixture({ HOME: home, USERPROFILE: home, WORCA_TEST_REAL_HOME: home, WORCA_HOME: tmpDir('worca-wh-') }, 'temp-home');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(join(home, '.worca-cc', 'settings.json'), 'utf8'), SEED);
  });

  test('an inherited WORCA_SETTINGS_FILE does not reach a file that calls useTempHome', () => {
    const home = standIn();
    const other = tmpDir('worca-scratch-');
    const file = join(other, 'settings.json');
    const e = { ...process.env, HOME: home, USERPROFILE: home, WORCA_TEST_REAL_HOME: home, WORCA_HOME: tmpDir('worca-wh-'),
      FIXTURE_MODE: 'temp-home', WORCA_SETTINGS_FILE: file };
    delete e.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', FIXTURE], { env: e, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(existsSync(file), false);
  });

  test('a temp HOME is written as before', () => {
    const real = standIn();
    const temp = tmpDir('worca-temp-home-');
    const r = runFixture({ HOME: temp, USERPROFILE: temp, WORCA_TEST_REAL_HOME: real, WORCA_HOME: temp });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(JSON.parse(readFileSync(join(temp, '.worca-cc', 'settings.json'), 'utf8')).askMaxTurns, 5);
    assert.equal(readFileSync(join(real, '.worca-cc', 'settings.json'), 'utf8'), SEED);
  });

  test('WORCA_TEST_ALLOW_HOME_FALLBACK allows the write', () => {
    const home = standIn();
    const e = { ...process.env, HOME: home, USERPROFILE: home, WORCA_TEST_REAL_HOME: home, WORCA_HOME: tmpDir('worca-wh-'),
      WORCA_TEST_ALLOW_HOME_FALLBACK: '1' };
    delete e.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', FIXTURE], { env: e, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(JSON.parse(readFileSync(join(home, '.worca-cc', 'settings.json'), 'utf8')).askMaxTurns, 5);
  });

  test('a symlinked HOME at the real home is refused', () => {
    const home = standIn();
    const link = join(tmpDir('worca-link-'), 'h');
    symlinkSync(home, link);
    const r = runFixture({ HOME: link, USERPROFILE: link, WORCA_TEST_REAL_HOME: home, WORCA_HOME: tmpDir('worca-wh-') });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /useTempHome/);
    assert.equal(readFileSync(join(home, '.worca-cc', 'settings.json'), 'utf8'), SEED);
  });

  test('a refused write releases no vault reference', () => {
    const home = standIn();
    const ref = 'worca:vault:v1:abc';
    const seeded = JSON.stringify({ key: ref }) + '\n';
    writeFileSync(join(home, '.worca-cc', 'settings.json'), seeded);
    const vault = join(home, '.worca-cc', 'vault.json');
    writeFileSync(vault, '{"entries":{}}\n');
    const r = runFixture({ HOME: home, USERPROFILE: home, WORCA_TEST_REAL_HOME: home, WORCA_HOME: tmpDir('worca-wh-') });
    assert.notEqual(r.status, 0);
    assert.equal(readFileSync(join(home, '.worca-cc', 'settings.json'), 'utf8'), seeded);
    assert.equal(readFileSync(vault, 'utf8'), '{"entries":{}}\n');
  });

  describe('in this process', () => {
    const saved = {};
    const keys = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_REAL_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'NODE_TEST_CONTEXT',
      'WORCA_SETTINGS_FILE', 'WORCA_AWAY_PER_PERSON'];
    for (const k of keys) saved[k] = process.env[k];
    after(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

    test('a refused away-people write changes nothing', async () => {
      const home = standIn();
      process.env.WORCA_AWAY_PER_PERSON = '1';
      Object.assign(process.env, { HOME: home, USERPROFILE: home, WORCA_TEST_REAL_HOME: home, NODE_TEST_CONTEXT: 'child-v8' });
      delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
      delete process.env.WORCA_SETTINGS_FILE;
      const before = readdirSync(join(home, '.worca-cc')).sort();
      await assert.rejects(setPersonNightModeToggle('ann@x.io', 'on'), { code: 'SETTINGS_REAL_HOME' });
      assert.deepEqual(readdirSync(join(home, '.worca-cc')).sort(), before);
      assert.equal(existsSync(awayPeopleFile()), false);
    });

    test('outside the test runner nothing is refused', async () => {
      const home = standIn();
      Object.assign(process.env, { HOME: home, USERPROFILE: home, WORCA_TEST_REAL_HOME: home });
      delete process.env.NODE_TEST_CONTEXT;
      delete process.env.WORCA_SETTINGS_FILE;
      await setAskMaxTurns(7);
      assert.equal(JSON.parse(readFileSync(settingsFile(), 'utf8')).askMaxTurns, 7);
    });
  });
});
