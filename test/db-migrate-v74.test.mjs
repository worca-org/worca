// test/db-migrate-v74.test.mjs — req_briefs and req_cost_ledger.brief_id (plans/requirements-a7-design.md §3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { FRESH, cols, shape, version } from './helpers/db-shape.mjs';

const hasIndex = (db, name) => db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name=?").get(name).n === 1;
/** Every table, column and index the requirements lanes (v72-v74) and their neighbours own. */
function assertComplete(db) {
  assert.equal(version(db), SCHEMA_VERSION);
  assert.deepEqual(shape(db), FRESH, 'every table, column and index a fresh DB has');
  assert.ok(cols(db, 'req_cost_ledger').includes('brief_id'), 'req_cost_ledger.brief_id');
  for (const t of ['req_features', 'req_turns', 'req_contexts', 'req_cost_ledger', 'req_starts',
    'run_tags', 'run_tag_events', 'utility_cost_ledger']) {
    assert.ok(cols(db, t).length, `${t} exists`);
  }
  for (const i of ['req_starts_pipeline', 'req_starts_feature', 'req_cost_ledger_ts', 'req_features_scope', 'req_turns_feature']) {
    assert.ok(hasIndex(db, i), `index ${i}`);
  }
}

test('a DB stamped 73 (ledger without the column) gets both', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('DROP TABLE req_briefs; ALTER TABLE req_cost_ledger DROP COLUMN brief_id; PRAGMA user_version = 73');
  assert.ok(!cols(db, 'req_cost_ledger').includes('brief_id'));
  migrate(db);
  assertComplete(db);
});

test('a DB at upstream 70 or 71 (no requirements tables at all) reaches the current version with every table, column and index', () => {
  for (const [stamp, extra] of [[70, ' DROP TABLE utility_cost_ledger;'], [71, '']]) {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    db.exec(`DROP TABLE req_briefs; DROP TABLE req_starts; DROP TABLE req_cost_ledger; DROP TABLE req_contexts;
      DROP TABLE req_turns; DROP TABLE req_features;${extra} PRAGMA user_version = ${stamp}`);
    migrate(db);
    assertComplete(db);
  }
});

test('a DB stamped past this version without the table is repaired', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec(`DROP TABLE req_briefs; PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  migrate(db);
  assert.deepEqual(shape(db), FRESH);
});

test('one brief per scope', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const ins = () => db.prepare("INSERT INTO req_briefs (scope_type, scope_key, status, created_at, updated_at) VALUES ('project','p','empty','t','t')").run();
  ins();
  assert.throws(ins, /UNIQUE/);
});
