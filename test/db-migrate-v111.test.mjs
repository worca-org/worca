// test/db-migrate-v111.test.mjs — v111 (run groups): expression indexes on scheduled_runs.request for a feature's
// tickets (featurePipelineIds). Created by the ladder rung and by INCREMENTAL_INDEXES (heals a divergent stamp).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';

const NAMES = ['idx_scheduled_runs_slice_feature', 'idx_scheduled_runs_verify_feature'];
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;
const indexes = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'scheduled_runs'")
  .all().map((r) => r.name);
const dropBoth = (db) => { for (const n of NAMES) db.exec(`DROP INDEX ${n}`); };
const ticket = (db, request) => db.prepare(`INSERT INTO scheduled_runs (id, status, request, run_at, created_at, updated_at, title)
  VALUES ('t1', 'scheduled', ?, 't', 't', 't', 'T')`).run(request);

test('v111: a fresh DB has idx_scheduled_runs_slice_feature and idx_scheduled_runs_verify_feature', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  assert.ok(SCHEMA_VERSION >= 111);
  for (const n of NAMES) assert.ok(indexes(db).includes(n), n);
});

test('v111: a DB at the previous version gains both indexes and keeps its tickets', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  ticket(db, '{"shape":{"slice":{"feature":"f1"}}}');
  dropBoth(db);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  for (const n of NAMES) assert.ok(indexes(db).includes(n), n);
  assert.equal(db.prepare("SELECT count(*) AS n FROM scheduled_runs WHERE id = 't1'").get().n, 1);
});

test('v111: a DB stamped current without the indexes heals on open (INCREMENTAL_INDEXES)', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  dropBoth(db);
  migrate(db);
  for (const n of NAMES) assert.ok(indexes(db).includes(n), n);
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
});

test('v111: a non-JSON request still writes', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  assert.doesNotThrow(() => ticket(db, 'not json'));
  assert.doesNotThrow(() => db.exec("UPDATE scheduled_runs SET request = 'still not json' WHERE id = 't1'"));
});
