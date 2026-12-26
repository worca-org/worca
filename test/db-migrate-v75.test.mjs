import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { cols, version } from './helpers/db-shape.mjs';

test('a DB stamped 74 without the columns gets both and is stamped current', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('ALTER TABLE ask_threads DROP COLUMN pinned_at; ALTER TABLE ask_threads DROP COLUMN archived_at; PRAGMA user_version = 74');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'ask_threads').includes('archived_at'));
  assert.ok(cols(db, 'ask_threads').includes('pinned_at'));
});
