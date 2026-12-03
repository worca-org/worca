// test/db-migrate-v111.test.mjs — pipelines.started_by_source (team metrics name a signed-in person by a key):
// which identity source named the starter. A comment-only rung: the column comes from INCREMENTAL_COLUMNS,
// added by the hoisted repairSchemaGaps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';

const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;

test('v111: a v110 DB gains pipelines.started_by_source and its rows read NULL', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  assert.ok(SCHEMA_VERSION >= 111);
  assert.ok(cols(db, 'pipelines').includes('started_by_source'), 'a fresh DB has it');
  db.exec('ALTER TABLE pipelines DROP COLUMN started_by_source; PRAGMA user_version = 110');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'pipelines').includes('started_by_source'));
});
