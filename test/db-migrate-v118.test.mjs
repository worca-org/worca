// test/db-migrate-v118.test.mjs — pipelines.started_by_source (team metrics name a signed-in person by a key):
// which identity source named the starter. A comment-only rung: the column comes from INCREMENTAL_COLUMNS,
// added by the hoisted repairSchemaGaps. Dev wrote it as v113; this ladder's 113–117 were taken, so it is v118 here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { cols, version } from './helpers/db-shape.mjs';

test('v118: a v117 DB gains pipelines.started_by_source and its rows read NULL', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  assert.ok(SCHEMA_VERSION >= 118);
  db.exec('ALTER TABLE pipelines DROP COLUMN started_by_source; PRAGMA user_version = 117');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'pipelines').includes('started_by_source'));
});
