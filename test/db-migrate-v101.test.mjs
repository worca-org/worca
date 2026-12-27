import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { cols, version } from './helpers/db-shape.mjs';

test('a DB stamped 100 without it gets it, keeps its rows (shown: NULL), and is stamped current', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  assert.ok(SCHEMA_VERSION >= 101);
  db.exec('ALTER TABLE ask_messages DROP COLUMN superseded_by; PRAGMA user_version = 100');
  db.exec("INSERT INTO ask_threads (id, created_at, updated_at) VALUES ('ask_00000001', 't', 't')");
  db.exec("INSERT INTO ask_messages (id, thread_id, seq, role, created_at) VALUES ('askm_00000001', 'ask_00000001', 1, 'user', 't')");
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'ask_messages').includes('superseded_by'));
  assert.equal(db.prepare('SELECT superseded_by FROM ask_messages').get().superseded_by, null);
});

test('a DB stamped 100 (superseded_by already there) is stamped current and keeps the column', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  assert.ok(SCHEMA_VERSION >= 101);
  db.exec('PRAGMA user_version = 100');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'ask_messages').includes('superseded_by'));
});

test('stamped current without it: healed on open, the stamp untouched', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('ALTER TABLE ask_messages DROP COLUMN superseded_by');
  migrate(db);
  assert.ok(cols(db, 'ask_messages').includes('superseded_by'));
  assert.equal(version(db), SCHEMA_VERSION);
});

test('ask_messages.suggestion: a DB without it gains it on open, keeps its rows, and they read null', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec("INSERT INTO ask_threads (id, created_at, updated_at) VALUES ('ask_00000001', 't', 't')");
  db.exec("INSERT INTO ask_messages (id, thread_id, seq, role, text, created_at) VALUES ('askm_00000001', 'ask_00000001', 1, 'assistant', 'a', 't')");
  db.exec('ALTER TABLE ask_messages DROP COLUMN suggestion');
  migrate(db);
  assert.ok(cols(db, 'ask_messages').includes('suggestion'));
  assert.equal(db.prepare('SELECT text, suggestion FROM ask_messages').get().suggestion, null);
  assert.equal(db.prepare('SELECT text FROM ask_messages').get().text, 'a');
});
