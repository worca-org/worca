// The storage floor of src/core: the modules everything else stands on load without the modules that stand on them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { importClosure } from '../tools/import-graph.mjs';
import * as home from '../src/core/home.mjs';
import * as settings from '../src/core/settings.mjs';
import * as projects from '../src/core/projects.mjs';
import { tmpDir } from './helpers/tmp.mjs';

test('the database opens without loading the project registry or the settings', () => {
  const { modules } = importClosure('src/core/db.mjs');
  assert.ok(modules.includes('src/core/store.mjs'), 'the closure was walked');
  assert.deepEqual(modules.filter((m) => /^src\/core\/(projects|settings)\.mjs$/.test(m)), []);
});

test('finding the data folder takes nothing but node modules', () => {
  const { modules, bare } = importClosure('src/core/home.mjs');
  assert.deepEqual(modules, []);
  assert.deepEqual(bare.filter((name) => !name.startsWith('node:')), []);
});

test('isolating a home takes nothing but node:path, so a preload can do it before anything reads the environment', () => {
  const { modules, bare } = importClosure('src/core/isolated-home.mjs');
  assert.deepEqual({ modules, bare }, { modules: [], bare: ['node:path'] });
});

test('the settings and the project registry hand on the same answers, not copies of them', () => {
  for (const name of ['defaultRoot', 'settingsFile', 'getWorcaRoot', 'homeGuarded']) assert.equal(settings[name], home[name], name);
  assert.equal(projects.worcaHome, home.worcaHome);
});

test('the root is read fresh, and a settings file of an odd shape reads as no root', (t) => {
  const { HOME, WORCA_SETTINGS_FILE } = process.env;
  t.after(() => { for (const [k, v] of Object.entries({ HOME, WORCA_SETTINGS_FILE })) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  delete process.env.WORCA_SETTINGS_FILE;   // it outranks HOME, and this test writes the file
  process.env.HOME = tmpDir('worca-cc-floor-');
  assert.equal(home.getWorcaRoot(), '', 'no file');
  mkdirSync(dirname(home.settingsFile()), { recursive: true });
  const rootOf = (text) => { writeFileSync(home.settingsFile(), text); return home.getWorcaRoot(); };
  assert.equal(rootOf('{"root":"/some/root"}'), '/some/root');
  for (const text of ['', '{ not json', 'null', '[]', '"/a/root"', '{}', '{"root":7}', '{"root":"  "}']) assert.equal(rootOf(text), '', text);
  assert.equal(rootOf('{"root":"/moved"}'), '/moved');
});
