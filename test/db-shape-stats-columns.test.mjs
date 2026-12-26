import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';

const cols = (db) => db.prepare('PRAGMA table_info(pipelines)').all().map((c) => c.name);

test('pipelines has review_stats on a fresh DB and on a current DB missing it; the stamp stays SCHEMA_VERSION', () => {
  assert.ok(SCHEMA_VERSION >= 84);
  const fresh = new DatabaseSync(':memory:');
  migrate(fresh);
  assert.ok(cols(fresh).includes('review_stats'));

  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('ALTER TABLE pipelines DROP COLUMN review_stats');
  migrate(db);
  assert.ok(cols(db).includes('review_stats'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});

test('pipelines has elapsed_ms and elapsed_since on a fresh DB and on a current DB missing them; the stamp stays SCHEMA_VERSION', () => {
  const fresh = new DatabaseSync(':memory:');
  migrate(fresh);
  assert.ok(cols(fresh).includes('elapsed_ms') && cols(fresh).includes('elapsed_since'));

  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('ALTER TABLE pipelines DROP COLUMN elapsed_ms; ALTER TABLE pipelines DROP COLUMN elapsed_since');
  migrate(db);
  assert.ok(cols(db).includes('elapsed_ms') && cols(db).includes('elapsed_since'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const info = db.prepare('PRAGMA table_info(pipelines)').all().find((c) => c.name === 'elapsed_ms');
  assert.equal(info.notnull, 1, 'elapsed_ms is NOT NULL');
  assert.equal(String(info.dflt_value), '0', 'elapsed_ms defaults to 0 (no figure)');
});

test('pipelines has rerun_of and extras_names on a fresh DB and on a current DB missing them; the stamp stays SCHEMA_VERSION', () => {
  const fresh = new DatabaseSync(':memory:');
  migrate(fresh);
  assert.ok(cols(fresh).includes('rerun_of') && cols(fresh).includes('extras_names'));

  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('ALTER TABLE pipelines DROP COLUMN rerun_of; ALTER TABLE pipelines DROP COLUMN extras_names');
  migrate(db);
  assert.ok(cols(db).includes('rerun_of') && cols(db).includes('extras_names'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});

test('pipelines has plan_ref on a fresh DB and on a current DB missing it; the stamp stays SCHEMA_VERSION', () => {
  const fresh = new DatabaseSync(':memory:');
  migrate(fresh);
  assert.ok(cols(fresh).includes('plan_ref'));

  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('ALTER TABLE pipelines DROP COLUMN plan_ref');
  migrate(db);
  assert.ok(cols(db).includes('plan_ref'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
});
