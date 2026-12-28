import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb, SCHEMA_VERSION, _resetForTests } from '../src/core/db.mjs';
import { cols } from './helpers/db-shape.mjs';

useTempHome(after);

test('a DB at the current version missing workspaces.scan_models_json gains it on open', () => {
  let db = getDb();
  assert.ok(cols(db, 'workspaces').includes('scan_models_json'));
  db.exec('ALTER TABLE workspaces DROP COLUMN scan_models_json');
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  assert.ok(!cols(db, 'workspaces').includes('scan_models_json'));
  _resetForTests();
  db = getDb();
  assert.ok(cols(db, 'workspaces').includes('scan_models_json'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});
