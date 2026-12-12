// test/db-migrate-v119.test.mjs — Chat reply style (#1230): ask_threads.verbosity, the chat's own override.
// A comment-only rung: the column comes from INCREMENTAL_COLUMNS, added by the hoisted repairSchemaGaps. First written as v97,
// then v102, v113 and v114 (dev took 97–118). A DB this branch stamped 113 or 114 never ran dev's v113 seed rung.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { GRAPH_BUILD_PLAN_WORKFLOW } from '../src/core/graph/build-plan-workflow.mjs';

const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;
const thread = (db) => db.prepare("INSERT INTO ask_threads (id, created_at, updated_at) VALUES ('ask_00000001', 'x', 'x')").run();
const fresh = () => { const db = new DatabaseSync(':memory:'); migrate(db); return db; };

test('a v118 DB gains ask_threads.verbosity (null for old rows), stamped current', () => {
  const db = fresh(); assert.ok(SCHEMA_VERSION >= 119);
  db.exec('ALTER TABLE ask_threads DROP COLUMN verbosity'); db.exec('PRAGMA user_version = 118');
  assert.equal(cols(db, 'ask_threads').includes('verbosity'), false);
  thread(db);
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'ask_threads').includes('verbosity'));
  assert.equal(db.prepare("SELECT verbosity FROM ask_threads WHERE id = 'ask_00000001'").get().verbosity, null);
});
test('a DB this branch stamped 102 (verbosity, none of dev\'s 102 and later) keeps the picks and gets dev\'s schema', () => {
  const db = fresh();
  thread(db);
  db.exec("UPDATE ask_threads SET verbosity = 'terse'");
  // Dev's v102 rung is the one such a DB skips; v110's column stands for the later ones.
  db.exec('DROP TABLE workflow_revisions; ALTER TABLE workflows DROP COLUMN live_version_no; '
    + 'ALTER TABLE ask_threads DROP COLUMN active_design_id; PRAGMA user_version = 102');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'workflow_revisions').length, 'workflow_revisions (v102)');
  assert.ok(cols(db, 'workflows').includes('live_version_no'), 'workflows.live_version_no (v102)');
  assert.ok(cols(db, 'ask_threads').includes('active_design_id'), 'ask_threads.active_design_id (v110)');
  assert.equal(db.prepare("SELECT verbosity FROM ask_threads WHERE id = 'ask_00000001'").get().verbosity, 'terse');
});
test('a DB this branch stamped 113 (verbosity, no started_by_source) keeps the picks and gets dev\'s column', () => {
  const db = fresh();
  thread(db);
  db.exec("UPDATE ask_threads SET verbosity = 'terse'");
  db.exec('ALTER TABLE pipelines DROP COLUMN started_by_source; PRAGMA user_version = 113');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(cols(db, 'pipelines').includes('started_by_source'), 'pipelines.started_by_source (v113)');
  assert.equal(db.prepare("SELECT verbosity FROM ask_threads WHERE id = 'ask_00000001'").get().verbosity, 'terse');
});
// Dev's v113 is the one-shot seed of the Build a plan workflow. A DB this branch stamped 113 or 114 never ran it.
const hasBuildPlan = (db) => !!db.prepare('SELECT 1 FROM workflows WHERE id = ?').get(GRAPH_BUILD_PLAN_WORKFLOW.id);
for (const stamp of [113, 114]) {
  test(`a DB this branch stamped ${stamp} gains the Build a plan workflow and dev's columns, and keeps the picks`, () => {
    const db = fresh();
    thread(db);
    db.exec("UPDATE ask_threads SET verbosity = 'terse'");
    db.prepare('DELETE FROM workflows WHERE id = ?').run(GRAPH_BUILD_PLAN_WORKFLOW.id);
    db.exec('DROP TABLE run_sequence_members; DROP TABLE run_sequences; ALTER TABLE ask_threads DROP COLUMN widgets; '
      + `ALTER TABLE ask_threads DROP COLUMN read_outside; PRAGMA user_version = ${stamp}`);
    migrate(db);
    assert.equal(version(db), SCHEMA_VERSION);
    assert.ok(hasBuildPlan(db), 'the Build a plan workflow (dev v113)');
    for (const c of ['widgets', 'read_outside']) assert.ok(cols(db, 'ask_threads').includes(c), c);
    assert.ok(cols(db, 'run_sequences').length, 'run_sequences (dev v114)');
    assert.equal(db.prepare("SELECT verbosity FROM ask_threads WHERE id = 'ask_00000001'").get().verbosity, 'terse');
  });
}
test('a DB dev stamped 114 keeps a deleted Build a plan workflow deleted', () => {
  const db = fresh();
  db.prepare('DELETE FROM workflows WHERE id = ?').run(GRAPH_BUILD_PLAN_WORKFLOW.id);
  db.exec('ALTER TABLE ask_threads DROP COLUMN verbosity; PRAGMA user_version = 114');
  migrate(db);
  assert.equal(version(db), SCHEMA_VERSION);
  assert.equal(hasBuildPlan(db), false);
});
test('stamped current without it: healed on open, the stamp untouched', () => {
  const db = fresh();
  db.exec('ALTER TABLE ask_threads DROP COLUMN verbosity');
  migrate(db);
  assert.ok(cols(db, 'ask_threads').includes('verbosity'));
  assert.equal(version(db), SCHEMA_VERSION);
});
