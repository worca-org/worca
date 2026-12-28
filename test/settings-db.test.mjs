import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readSettings, getWorcaRoot, settingsFile } from '../src/core/settings.mjs';
import { getDb, dbPath } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

const home = useTempHome(after, 'worca-cc-set-');

test('readSettings still reads settings.json from the fixed bootstrap path', async () => {
  await mkdir(join(home, '.worca-cc'), { recursive: true });
  await writeFile(settingsFile(), JSON.stringify({ root: '/some/root' }) + '\n', 'utf8');
  assert.equal(getWorcaRoot(), '/some/root', 'root is read from settings.json');
  assert.deepEqual(readSettings(), { root: '/some/root' });
});

test('db.mjs locates the file via worcaHome() with no import cycle', () => {
  const db = getDb();
  assert.ok(db, 'getDb() returns a handle (no cycle / TDZ error)');
  assert.equal(dbPath(), join(worcaHome(), 'worca-cc.db'), 'db path is under worcaHome()');
});
