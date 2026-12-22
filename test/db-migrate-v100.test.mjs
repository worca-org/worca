// test/db-migrate-v97.test.mjs — pipelines.finished_at (set once when a run first reaches done) and pipelines.credit_key.
// A comment-only rung: both columns come from INCREMENTAL_COLUMNS, added by the hoisted repairSchemaGaps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { cols, version } from './helpers/db-shape.mjs';

test('v97 adds finished_at and credit_key; a v96 DB upgrades; self-heal adds them', () => {
  assert.ok(SCHEMA_VERSION >= 97);
  const old = new DatabaseSync(':memory:'); migrate(old);
  old.exec('ALTER TABLE pipelines DROP COLUMN finished_at; ALTER TABLE pipelines DROP COLUMN credit_key; PRAGMA user_version = 96');
  assert.equal(cols(old, 'pipelines').includes('finished_at'), false);
  migrate(old);
  assert.equal(version(old), SCHEMA_VERSION);
  for (const c of ['finished_at', 'credit_key']) assert.ok(cols(old, 'pipelines').includes(c), `v96 DB gained ${c}`);

  const healed = new DatabaseSync(':memory:'); migrate(healed);
  healed.exec('ALTER TABLE pipelines DROP COLUMN finished_at; ALTER TABLE pipelines DROP COLUMN credit_key');
  migrate(healed);
  assert.equal(version(healed), SCHEMA_VERSION);
  for (const c of ['finished_at', 'credit_key']) assert.ok(cols(healed, 'pipelines').includes(c), `self-heal added ${c}`);
});
