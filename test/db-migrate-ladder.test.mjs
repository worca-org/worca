import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, shape, version } from './helpers/db-shape.mjs';

const LOWEST = 11;

test('the shape tells a missing column, table or index from a fresh database, and a repaired one from neither', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  for (const gap of ['ALTER TABLE pipelines DROP COLUMN run_setup', 'DROP TABLE run_labels', 'DROP INDEX idx_pipelines_round_of']) {
    db.exec(gap);
    assert.notDeepEqual(shape(db), FRESH, gap);
    migrate(db);
    assert.deepEqual(shape(db), FRESH, `${gap}, then opened again`);
  }
  db.close();
});

test(`a complete database stamped with any version from ${LOWEST} up reaches the current version with a fresh database's shape`, () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  for (let stamp = LOWEST; stamp < SCHEMA_VERSION; stamp += 1) {
    db.exec(`PRAGMA user_version = ${stamp}`);
    assert.doesNotThrow(() => migrate(db), `stamped ${stamp}`);
    assert.equal(version(db), SCHEMA_VERSION, `stamped ${stamp}`);
    assert.deepEqual(shape(db), FRESH, `stamped ${stamp}: every table, column and index a fresh database has, and no other`);
  }
  db.close();
});
