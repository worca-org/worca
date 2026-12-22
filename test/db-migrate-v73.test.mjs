// test/db-migrate-v73.test.mjs — req_starts (plans/requirements-a2-design.md §3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, shape, version } from './helpers/db-shape.mjs';

test('a DB stamped 72 gets req_starts', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('DROP TABLE req_starts; PRAGMA user_version = 72');
  migrate(db);
  assert.deepEqual(shape(db), FRESH);
  assert.equal(version(db), SCHEMA_VERSION);
});

test('a DB stamped past this version without the table is repaired', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec(`DROP TABLE req_starts; PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  migrate(db);
  assert.deepEqual(shape(db), FRESH);
});

const hasIndex = (db, name) => db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name=?").get(name).n === 1;

test('req_starts has an index on pipeline_id (startByPipelineId), fresh and on a DB already at this version', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  assert.ok(hasIndex(db, 'req_starts_pipeline'), 'a fresh DB');
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT * FROM req_starts WHERE pipeline_id = 'x'").all().map((r) => r.detail).join(' ');
  assert.match(plan, /req_starts_pipeline/);
  // a dev DB that got req_starts before the index existed: the reconcile path adds it
  db.exec('DROP INDEX req_starts_pipeline');
  migrate(db);
  assert.ok(hasIndex(db, 'req_starts_pipeline'), 'reconciled on a DB stamped current');
});
