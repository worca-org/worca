// test/db-migrate-v87.test.mjs — the PR-when-done columns: pipelines.pr_auto and workspaces.settings_json (the old
// Shaper's shape_features.pr_* left the lists in 08-12a).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { cols, version } from './helpers/db-shape.mjs';

const WANT = { pipelines: ['pr_auto'], workspaces: ['settings_json'] };
const hasAll = (db) => Object.entries(WANT).every(([t, cs]) => cs.every((c) => cols(db, t).includes(c)));

test('a DB stamped 86 without them gets them, existing rows read NULL, and is stamped current', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec(`ALTER TABLE pipelines DROP COLUMN pr_auto; ALTER TABLE workspaces DROP COLUMN settings_json;
    PRAGMA user_version = 86`);
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(hasAll(db));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pipelines WHERE pr_auto IS NOT NULL').get().n, 0);
});

test('a DB stamped current without them is healed, its stamp untouched', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec(`ALTER TABLE pipelines DROP COLUMN pr_auto; ALTER TABLE workspaces DROP COLUMN settings_json; PRAGMA user_version = ${SCHEMA_VERSION}`);
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(hasAll(db));
});
