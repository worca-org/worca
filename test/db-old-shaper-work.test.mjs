import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDb, _resetForTests } from '../src/core/db.mjs';
import { closeOldShaperWork } from '../src/core/migrations/old-shaper.mjs';
import { seedOldShaperWork, SEEDED } from './helpers/old-shaper-seed.mjs';

useTempHome(after);

const homes = [];
after(() => { _resetForTests(); for (const h of homes) rmSync(h, { recursive: true, force: true }); });
function freshDb() {
  const home = mkdtempSync(join(tmpdir(), 'worca-cc-osw-'));
  homes.push(home);
  process.env.WORCA_HOME = home;
  _resetForTests();
  return getDb();
}
const statusOf = (db, table, id) => db.prepare(`SELECT status FROM ${table} WHERE id = ?`).get(id).status;
const UNTOUCHED = { shape_features: ['f_shipped'], pipelines: ['r_plain', 'r_mine', 'r_stopped', 'r_error', 'r_sl1'],
  scheduled_runs: ['t_fired', 't_mine', 't_bad', 't_sl2'], schedules: ['s_plans', 's_ended', 's_bad'],
  run_presets: ['rp_000000000002', 'rp_000000000003'], workflows: ['wf_mine_1', 'wf_mine_2', 'wf_mine_3', 'wf_mine_4'] };
const rowsOf = (db) => Object.fromEntries(Object.entries(UNTOUCHED).map(([t, ids]) => [t,
  ids.map((id) => db.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id))]));

test('the step closes the ten pieces and nothing else', () => {
  const db = freshDb();
  seedOldShaperWork(db);
  const before = rowsOf(db);
  const reqBefore = db.prepare('SELECT * FROM req_starts').all();
  const projectBefore = db.prepare("SELECT * FROM project_config WHERE project_key = 'lib-00000002'").get();
  assert.ok(closeOldShaperWork(db));
  for (const id of SEEDED.features) assert.equal(statusOf(db, 'shape_features', id), 'canceled', id);
  for (const id of SEEDED.runs) assert.equal(statusOf(db, 'pipelines', id), 'stopped', id);
  for (const id of SEEDED.tickets) {
    const t = db.prepare('SELECT status, fail_reason FROM scheduled_runs WHERE id = ?').get(id);
    assert.deepEqual([t.status, !!t.fail_reason], ['canceled', true], id);
  }
  const s = db.prepare("SELECT status, pause_reason FROM schedules WHERE id = 's_old'").get();
  assert.deepEqual([s.status, s.pause_reason], ['paused', 'user']);
  assert.deepEqual(JSON.parse(db.prepare("SELECT setup FROM run_presets WHERE id = 'rp_000000000001'").get().setup), { title: 'Kept' });
  assert.equal(db.prepare("SELECT active_workflow_id FROM project_config WHERE project_key = 'app-00000001'").get().active_workflow_id, null);
  assert.equal(statusOf(db, 'shape_features', 'f_release'), 'active', 'a shipped feature keeps its status');
  assert.deepEqual(rowsOf(db), before, 'the rows that only look old are untouched');
  assert.deepEqual(db.prepare("SELECT * FROM project_config WHERE project_key = 'lib-00000002'").get(), projectBefore);
  assert.deepEqual(db.prepare('SELECT * FROM req_starts').all(), reqBefore, 'req_starts is Requirements\' own');
});

