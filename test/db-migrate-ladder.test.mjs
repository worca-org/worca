// test/db-migrate-ladder.test.mjs — a complete database that carries an older version number opens without error and ends
// with a fresh database's tables, columns and indexes.
// What it proves: every rung above the stamp runs again cleanly on a schema that already has its additions, as it must
// when another checkout's ladder gave one shared database a lower number. A new rung is covered with no edit here.
// What it does not prove: that a rung adds its own column or table. The schema-gap repair adds those back whatever the
// stamp says, so the pins for that drop the addition first: the db-migrate-vN files, and the ladder in test/db.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, shape, version } from './helpers/db-shape.mjs';

// The rungs up to 11 are plain CREATE and ALTER statements and cannot run a second time.
const LOWEST = 11;

// Every "equals FRESH" check is only as good as this: a shape blind to one of the three would pass them all.
test('the shape tells a missing column, table or index from a fresh database, and a repaired one from neither', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  for (const gap of ['ALTER TABLE pipelines DROP COLUMN run_setup', 'DROP TABLE run_labels', 'DROP INDEX idx_pipelines_round_of']) {
    db.exec(gap);
    assert.notDeepEqual(shape(db), FRESH, gap);
    migrate(db);   // the repair adds the column back as the last one: its place is not part of the shape
    assert.deepEqual(shape(db), FRESH, `${gap}, then opened again`);
  }
  db.close();
});

test(`a complete database stamped with any version from ${LOWEST} up reaches the current version with a fresh database's shape`, () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  // One database for every stamp: each climb is checked to end in the fresh shape, so the next one starts from it.
  for (let stamp = LOWEST; stamp < SCHEMA_VERSION; stamp += 1) {
    db.exec(`PRAGMA user_version = ${stamp}`);
    assert.doesNotThrow(() => migrate(db), `stamped ${stamp}`);
    assert.equal(version(db), SCHEMA_VERSION, `stamped ${stamp}`);
    assert.deepEqual(shape(db), FRESH, `stamped ${stamp}: every table, column and index a fresh database has, and no other`);
  }
  db.close();
});
