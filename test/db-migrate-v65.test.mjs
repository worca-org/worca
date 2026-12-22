// test/db-migrate-v65.test.mjs — v65: run groups (the one new named state, runs redesign §3.3) and pipelines.deleted_at
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, cols, shape } from './helpers/db-shape.mjs';

test('v65: a fresh DB has pipelines.deleted_at and pipelines.pr_verdict, and a run is in one group at a time', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  assert.ok(cols(db, 'pipelines').includes('deleted_at'));
  assert.ok(cols(db, 'pipelines').includes('pr_verdict'), 'the PR chip verdict (D31)');
  const pk = db.prepare('PRAGMA table_info(run_group_members)').all().filter((c) => c.pk).map((c) => c.name);
  assert.deepEqual(pk, ['pipeline_id'], 'one group at a time');
});

test('v65 upgrades a v64 DB (dev\'s source_path, no run groups yet)', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('DROP TABLE run_group_members; DROP TABLE run_groups; PRAGMA user_version = 64');
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.deepEqual(shape(db), FRESH);
  assert.ok(cols(db, 'ask_attachments').includes('source_path'), 'dev\'s v64 column survives');
});
