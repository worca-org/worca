// Plan 08, C6 (08-4): `oldShaperWork(db)` counts the old Shaper work still open, read only, before 08-5 closes it.
// The seed is plan 08's Review focus 2: every row that is counted, beside rows that only look old.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb, OLD_SHAPER_IDS, oldShaperWork } from '../src/core/db.mjs';

useTempHome(after);

const NOW = '2026-12-04T10:00:00.000Z';
const PR_DONE = 'https://github.com/acme/app/pull/41';

/** The seed of Review focus 2 (no staged folders: the reader never looks at disk). `pipelines` has no workflow column:
 *  r_mine stands for a paused run of a person's own `wf_shaper`, with no shape_stats. */
function seedOldShaperWork(db) {
  const feature = db.prepare(`INSERT INTO shape_features (id, title, project_dir, origin_pipeline_id, outline, workflow_id, status,
    ship_mode, ship_pr_url, release_version, release_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  feature.run('f_open', 'Invites', '/p/app', 'r_paused', '{}', 'wf_shape', 'active', null, null, null, null, NOW, NOW);
  feature.run('f_replan', 'Charts', '/p/app', 'r_interrupted', '{}', 'wf_shape_ux', 'replanning', null, null, null, null, NOW, NOW);
  feature.run('f_release', 'Billing', '/p/app', 'r_done', '{}', 'wf_shape', 'active', 'one', PR_DONE, '1.4.0', null, NOW, NOW);
  feature.run('f_shipped', 'Search', '/p/app', 'r_done', '{}', 'wf_shape', 'active', 'one', null, null, null, NOW, NOW);
  const run = db.prepare(`INSERT INTO pipelines (id, project_key, status, phase, started_at, updated_at, shape_stats, pr_url,
    resume_point, owner_pid, owner_host, heartbeat_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const stats = JSON.stringify({ questions: 1 });
  run.run('r_paused', 'app-00000001', 'paused', 'plan', NOW, NOW, stats, null, null, null, null, null);
  run.run('r_interrupted', 'app-00000001', 'interrupted', 'implement', NOW, NOW, stats, null, null, null, null, null);
  run.run('r_running', 'app-00000001', 'running', 'review', NOW, NOW, stats, null, null, null, null, null);
  run.run('r_done', 'app-00000001', 'done', 'done', NOW, NOW, stats, PR_DONE, null, null, null, null);
  run.run('r_plain', 'app-00000001', 'paused', 'plan', NOW, NOW, null, null, null, null, null, null);
  run.run('r_mine', 'app-00000001', 'paused', 'plan', NOW, NOW, null, null, null, null, null, null);
  run.run('r_stopped', 'app-00000001', 'stopped', 'plan', NOW, NOW, stats, null, null, null, null, null);   // ended
  run.run('r_error', 'app-00000001', 'error', 'plan', NOW, NOW, stats, null, null, null, null, null);       // ended
  const ticket = db.prepare('INSERT INTO scheduled_runs (id, title, project_key, run_at, request, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)');
  ticket.run('t_shape', 'Shaped', 'app-00000001', NOW, JSON.stringify({ title: 'Shaped', shape: { perspectives: ['product'] } }), 'scheduled', NOW, NOW);
  ticket.run('t_id', 'By id', 'app-00000001', NOW, JSON.stringify({ title: 'By id', workflowId: 'wf_shape_req' }), 'scheduled', NOW, NOW);
  ticket.run('t_missed', 'Missed', 'app-00000001', NOW, JSON.stringify({ workflowId: 'wf_shape' }), 'missed', NOW, NOW);
  ticket.run('t_fired', 'Fired', 'app-00000001', NOW, JSON.stringify({ workflowId: 'wf_shape' }), 'fired', NOW, NOW);
  ticket.run('t_mine', 'Mine', 'app-00000001', NOW, JSON.stringify({ workflowId: 'wf_shaper' }), 'scheduled', NOW, NOW);
  ticket.run('t_firing', 'Firing', 'app-00000001', NOW, JSON.stringify({ workflowId: 'wf_shape' }), 'firing', NOW, NOW);
  ticket.run('t_bad', 'Bad', 'app-00000001', NOW, 'not json', 'scheduled', NOW, NOW);   // json_valid keeps the others readable
  const schedule = db.prepare('INSERT INTO schedules (id, title, project_key, request, rule, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)');
  schedule.run('s_old', 'Nightly shape', 'app-00000001', JSON.stringify({ shape: {} }), '{}', 'active', NOW, NOW);
  schedule.run('s_plans', 'Nightly plans', 'app-00000001', JSON.stringify({ workflowId: 'wf_plans' }), '{}', 'active', NOW, NOW);
  schedule.run('s_ended', 'Ended shape', 'app-00000001', JSON.stringify({ workflowId: 'wf_shape' }), '{}', 'ended', NOW, NOW);
  schedule.run('s_bad', 'Bad', 'app-00000001', 'not json', '{}', 'active', NOW, NOW);
  const preset = db.prepare('INSERT INTO run_presets (id, name, setup, created_at, updated_at) VALUES (?,?,?,?,?)');
  preset.run('rp_000000000001', 'Shape UX', JSON.stringify({ workflowId: 'wf_shape_ux' }), NOW, NOW);
  preset.run('rp_000000000002', 'Plans', JSON.stringify({ workflowId: 'wf_plans' }), NOW, NOW);
  preset.run('rp_000000000003', 'Bad', 'not json', NOW, NOW);
  const project = db.prepare('INSERT INTO project_config (project_key, active_workflow_id) VALUES (?,?)');
  project.run('app-00000001', 'wf_shape');
  project.run('lib-00000002', 'wf_shaper');
  const workflow = db.prepare('INSERT INTO workflows (id, name, version, graph, created_at, updated_at) VALUES (?,?,?,?,?,?)');
  const graph = (keys, extra = {}) => JSON.stringify({ nodes: keys.map((key, i) => ({ id: `n_${i}`, kind: 'agent', key, config: i === 0 ? extra : {} })), wires: [] });
  workflow.run('wf_mine_1', 'My Shaper', 2, graph(['planner', 'featureVerifier', 'implementer']), NOW, NOW);
  workflow.run('wf_mine_2', 'My copy', 2, graph(['planner', 'implementer'], { approve: true, roleReview: { source: 'picked', roles: ['qa', 'ux'] } }), NOW, NOW);
  workflow.run('wf_mine_3', 'My requirements', 2, graph(['requirementsDrafter', 'requirementsReviewer', 'requirementsRefiner', 'requirementsRefiner']), NOW, NOW);
  workflow.run('wf_mine_4', 'Archived', 2, graph(['featureVerifier']), NOW, NOW);
  db.prepare("UPDATE workflows SET archived_at = ? WHERE id = 'wf_mine_4'").run(NOW);
}

test('OLD_SHAPER_IDS holds the seven old ids, frozen', () => {
  assert.deepEqual([...OLD_SHAPER_IDS], ['wf_shape', 'wf_shape_ux', 'wf_shape_req', 'wf_shape_ux_req', 'wf_shape_slice_req', 'wf_shape_ux_slice_req', 'wf_shape_verify']);
  assert.ok(Object.isFrozen(OLD_SHAPER_IDS));
});

test('oldShaperWork counts each kind', () => {
  const db = getDb();
  seedOldShaperWork(db);
  const dump = () => ['shape_features', 'pipelines', 'scheduled_runs', 'schedules', 'run_presets', 'project_config', 'workflows']
    .map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all());
  const before = JSON.stringify(dump());
  const w = oldShaperWork(db);
  assert.deepEqual(w.features, [{ id: 'f_open', title: 'Invites', status: 'active' }, { id: 'f_replan', title: 'Charts', status: 'replanning' }]);
  assert.deepEqual(w.runs, [{ id: 'r_interrupted', status: 'interrupted' }, { id: 'r_paused', status: 'paused' }, { id: 'r_running', status: 'running' }]);
  assert.deepEqual(w.tickets, [{ id: 't_firing', status: 'firing' }, { id: 't_id', status: 'scheduled' }, { id: 't_missed', status: 'missed' }, { id: 't_shape', status: 'scheduled' }]);
  assert.deepEqual(w.schedules, [{ id: 's_old', title: 'Nightly shape' }]);
  assert.deepEqual(w.presets, [{ id: 'rp_000000000001', name: 'Shape UX', workflowId: 'wf_shape_ux' }]);
  assert.deepEqual(w.projects, [{ key: 'app-00000001', workflowId: 'wf_shape' }]);
  assert.deepEqual(w.releases, [{ featureId: 'f_release', version: '1.4.0', runId: 'r_done' }]);
  assert.deepEqual(w.workflows, [{ id: 'wf_mine_1', name: 'My Shaper', agents: ['featureVerifier'] },
    { id: 'wf_mine_3', name: 'My requirements', agents: ['requirementsDrafter', 'requirementsReviewer', 'requirementsRefiner'] }]);
  assert.equal(w.total, 10, 'features + runs + tickets + schedules');
  assert.equal(JSON.stringify(dump()), before, 'it reads only');
});

test('a promised release whose run already has a version, or has no pull request run, names no run', () => {
  const db = getDb();
  db.prepare("UPDATE pipelines SET release_version = '1.3.0' WHERE id = 'r_done'").run();
  db.prepare(`INSERT INTO shape_features (id, title, project_dir, origin_pipeline_id, outline, workflow_id, status, ship_mode, release_version,
    created_at, updated_at) VALUES ('f_nopr', 'Exports', '/p/app', 'r_done', '{}', 'wf_shape', 'active', 'stacked', '2.0.0', ?, ?)`).run(NOW, NOW);
  db.prepare("INSERT INTO pipelines (id, project_key, status, phase, pr_url) VALUES ('r_slice2', 'app-00000001', 'done', 'done', 'https://github.com/acme/app/pull/52')").run();
  db.prepare("INSERT INTO pipelines (id, project_key, status, phase, pr_url) VALUES ('r_slice1', 'app-00000001', 'done', 'done', 'https://github.com/acme/app/pull/51')").run();
  const slice = db.prepare('INSERT INTO shape_feature_slices (feature_id, idx, title, pipeline_id) VALUES (?,?,?,?)');
  slice.run('f_nopr', 1, 'One', 'r_slice1');
  slice.run('f_nopr', 2, 'Two', 'r_slice2');
  slice.run('f_nopr', 3, 'Three', null);
  db.prepare("INSERT INTO pipelines (id, project_key, status, phase) VALUES ('r_slice4', 'app-00000001', 'paused', 'plan')").run();
  slice.run('f_nopr', 4, 'Four', 'r_slice4');   // the highest slice has no pull request yet: never its run
  const feat = db.prepare(`INSERT INTO shape_features (id, title, project_dir, origin_pipeline_id, outline, workflow_id, status, ship_mode,
    release_version, release_at, created_at, updated_at) VALUES (?, ?, '/p/app', 'r_done', '{}', 'wf_shape', 'active', ?, ?, ?, ?, ?)`);
  feat.run('f_released', 'Released', 'one', '0.9.0', NOW, NOW, NOW);   // already released
  feat.run('f_noship', 'No ship', null, '0.8.0', null, NOW, NOW);      // a version with no ship mode promises nothing
  const w = oldShaperWork(db);
  assert.deepEqual(w.releases, [{ featureId: 'f_nopr', version: '2.0.0', runId: 'r_slice2' }, { featureId: 'f_release', version: '1.4.0', runId: null }]);
});

test('it never matches by prefix: rows on wf_shaper and wf_plans are not counted', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE pipelines (id TEXT PRIMARY KEY, status TEXT, shape_stats TEXT);
    CREATE TABLE scheduled_runs (id TEXT PRIMARY KEY, status TEXT, request TEXT);
    CREATE TABLE schedules (id TEXT PRIMARY KEY, title TEXT, status TEXT, request TEXT);
    CREATE TABLE run_presets (id TEXT PRIMARY KEY, name TEXT, setup TEXT);
    CREATE TABLE project_config (project_key TEXT PRIMARY KEY, active_workflow_id TEXT);`);
  for (const id of ['wf_shaper', 'wf_plans', 'wf_shape_mine', 'WF_SHAPE']) {
    db.prepare("INSERT INTO pipelines VALUES (?, 'paused', NULL)").run(`r_${id}`);
    db.prepare("INSERT INTO scheduled_runs VALUES (?, 'scheduled', ?)").run(`t_${id}`, JSON.stringify({ workflowId: id }));
    db.prepare("INSERT INTO schedules VALUES (?, 'x', 'active', ?)").run(`s_${id}`, JSON.stringify({ workflowId: id }));
    db.prepare('INSERT INTO run_presets VALUES (?, ?, ?)').run(`rp_${id}`, id, JSON.stringify({ workflowId: id }));
    db.prepare('INSERT INTO project_config VALUES (?, ?)').run(`k_${id}`, id);
  }
  db.prepare("INSERT INTO scheduled_runs VALUES ('t_bad', 'scheduled', 'not json')").run();
  const w = oldShaperWork(db);
  for (const k of ['features', 'runs', 'tickets', 'schedules', 'presets', 'projects', 'releases', 'workflows']) assert.deepEqual(w[k], [], k);
  assert.equal(w.total, 0);
});

test('a schema without the tables gives zeros; a feature table without the ship columns counts every active feature', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE pipelines (id TEXT PRIMARY KEY)');
  assert.deepEqual(oldShaperWork(db), { features: [], runs: [], tickets: [], schedules: [], presets: [], projects: [], releases: [], workflows: [], total: 0 });
  db.exec("CREATE TABLE shape_features (id TEXT PRIMARY KEY, title TEXT, status TEXT); CREATE TABLE workflows (id TEXT PRIMARY KEY, name TEXT, graph TEXT)");
  db.prepare("INSERT INTO shape_features VALUES ('f_a', 'A', 'active'), ('f_b', 'B', 'canceled'), ('f_c', 'C', 'replanning')").run();
  db.prepare("INSERT INTO workflows VALUES ('wf_x', 'X', 'not json'), ('wf_y', 'Y', ?)").run(JSON.stringify({ nodes: [{ id: 'n_1', key: 'requirementsDrafter' }] }));
  const w = oldShaperWork(db);
  assert.deepEqual(w.features, [{ id: 'f_a', title: 'A', status: 'active' }, { id: 'f_c', title: 'C', status: 'replanning' }]);
  assert.deepEqual(w.releases, [], 'no release is promised without the columns');
  assert.deepEqual(w.workflows, [], 'no archived_at column: no read');
  assert.equal(w.total, 2);
});
