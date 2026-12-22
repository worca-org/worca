// test/db-migrate-v76.test.mjs — ask_threads.group_id + ask_chat_groups (issue #948 slice 3, topic groups).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, cols, shape, version } from './helpers/db-shape.mjs';

test('fresh DB: ask_threads.group_id follows pinned_at (later rungs append after it)', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const names = cols(db, 'ask_threads');
  assert.equal(names[names.indexOf('pinned_at') + 1], 'group_id');
});

test('a DB stamped 75 without them gets both and is stamped current', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('ALTER TABLE ask_threads DROP COLUMN group_id; DROP TABLE ask_chat_groups; PRAGMA user_version = 75');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'ask_threads').includes('group_id'));
  assert.deepEqual(shape(db), FRESH);
});
