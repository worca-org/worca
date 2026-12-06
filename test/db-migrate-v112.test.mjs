// test/db-migrate-v112.test.mjs — v112: every Shaper id's node picks move into wf_shape (best rank wins, wf_shape kept).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION, SHAPER_PICK_SOURCES_V112 } from '../src/core/db.mjs';
import { SHAPER_PICK_IDS } from '../src/shared/shape/pick-home.mjs';

const fresh = () => { const db = new DatabaseSync(':memory:'); migrate(db); return db; };
const put = (db, project, wf, node, model, extra = {}) => db.prepare(`INSERT INTO config_workflow_nodes
  (project_key, workflow_id, node_id, model, effort, fan_out, engine, roles, subagent_model) VALUES (?, ?, ?, ?, 'high', 1, ?, ?, 'opus')`)
  .run(project, wf, node, model, extra.engine ?? 'claude', extra.roles ?? '{"a":1}');
const rows = (db) => db.prepare('SELECT * FROM config_workflow_nodes ORDER BY project_key, workflow_id, node_id').all().map((r) => ({ ...r }));
const redo = (db) => { db.exec('PRAGMA user_version = 111'); migrate(db); };
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;

test('v112: a fresh DB is stamped and has no rows', () => {
  const db = fresh();
  assert.equal(version(db), SCHEMA_VERSION);
  assert.ok(SCHEMA_VERSION >= 112);
  assert.deepEqual(rows(db), []);
});

test('the frozen source list is the shared Shaper list minus wf_shape, in order', () => {
  assert.ok(Object.isFrozen(SHAPER_PICK_SOURCES_V112));
  assert.deepEqual([...SHAPER_PICK_SOURCES_V112], SHAPER_PICK_IDS.filter((i) => i !== 'wf_shape'));
});

test('each old id alone moves to wf_shape with every column kept', () => {
  for (const id of SHAPER_PICK_SOURCES_V112) {
    const db = fresh();
    put(db, 'p', id, 'n_plan', 'm-' + id, { engine: 'codex' });
    const [before] = rows(db);
    redo(db);
    assert.deepEqual(rows(db), [{ ...before, workflow_id: 'wf_shape' }], id);
  }
});

test('an existing wf_shape row wins; sources are still deleted', () => {
  const db = fresh();
  put(db, 'p', 'wf_shape', 'n_plan', 'home');
  put(db, 'p', 'wf_shape_ux', 'n_plan', 'ux');
  redo(db);
  assert.deepEqual(rows(db).map((r) => [r.workflow_id, r.model]), [['wf_shape', 'home']]);
});

test('several sources resolve in rank order', () => {
  for (let k = 0; k < SHAPER_PICK_SOURCES_V112.length; k++) {
    const db = fresh();
    for (const id of SHAPER_PICK_SOURCES_V112.slice(k).reverse()) put(db, 'p', id, 'n_plan', id);
    redo(db);
    assert.deepEqual(rows(db).map((r) => [r.workflow_id, r.model]), [['wf_shape', SHAPER_PICK_SOURCES_V112[k]]]);
  }
});

test('projects stay separate; other ids, feedbacks and wires are untouched', () => {
  const db = fresh();
  put(db, 'p1', 'wf_shape_ux', 'n_plan', 'a'); put(db, 'p2', 'wf_shape_req', 'n_plan', 'b');
  put(db, 'p1', 'wf_default', 'n_plan', 'd'); put(db, 'p1', 'wf_shape_custom', 'n_plan', 'c');
  db.prepare("INSERT INTO config_workflow_feedbacks (project_key, workflow_id, fb_id, max_cycles) VALUES ('p1', 'wf_shape_ux', 'w9', 2)").run();
  db.prepare("INSERT INTO config_workflow_wires (project_key, workflow_id, wire_id, max_cycles) VALUES ('p1', 'wf_shape_ux', 'w9', 2)").run();
  redo(db);
  assert.deepEqual(rows(db).map((r) => [r.project_key, r.workflow_id, r.model]),
    [['p1', 'wf_default', 'd'], ['p1', 'wf_shape', 'a'], ['p1', 'wf_shape_custom', 'c'], ['p2', 'wf_shape', 'b']]);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM config_workflow_feedbacks WHERE workflow_id = ?').get('wf_shape_ux').c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM config_workflow_wires WHERE workflow_id = ?').get('wf_shape_ux').c, 1);
});

test('idempotent, and a DB with no Shaper rows is unchanged', () => {
  const db = fresh();
  put(db, 'p', 'wf_default', 'n_plan', 'd');
  const plain = rows(db);
  redo(db);
  assert.deepEqual(rows(db), plain);
  put(db, 'p', 'wf_shape_ux', 'n_impl', 'x');
  redo(db);
  const once = rows(db);
  redo(db);
  assert.deepEqual(rows(db), once);
});
