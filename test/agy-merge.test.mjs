// test/agy-merge.test.mjs — merging the catalogue's Antigravity effort-variant entries into one base model.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';

// Sandbox BEFORE src/core loads: settings.json lives under HOME, the DB under WORCA_HOME.
const home = tmpDir('worca-cc-agy-merge-home-');
const whome = tmpDir('worca-cc-agy-merge-whome-');
const dirs = [home, whome];
const prevEnv = {
  HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_HOME: process.env.WORCA_HOME,
  WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK,
};
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = whome;
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';

const { agyVariantGroups, mergeAgyVariants } = await import('../src/core/agy-merge.mjs');
const { setNodeModel, projectModelPicks } = await import('../src/core/config.mjs');
const { settingsFile, addGlobalModel, listGlobalModels } = await import('../src/core/settings.mjs');
const { addProject } = await import('../src/core/projects.mjs');
const { _resetForTests } = await import('../src/core/db.mjs');

after(() => {
  _resetForTests();
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const writeSettings = (s) => {
  mkdirSync(join(home, '.worca-cc'), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(s));
};
const readBack = () => JSON.parse(readFileSync(settingsFile(), 'utf8'));
const variant = (id, tier) => addGlobalModel({ id, label: `Gemini Carbon (${tier}) (AGY)`, engine: 'gemini' });

test('mergeAgyVariants creates the base, rewrites picks, removes the variants', async () => {
  writeSettings({
    modelRoles: { gemini: { plan: { model: 'gemini-4-carbon-high' } } },
    askModels: { gemini: { model: 'gemini-4-carbon-low' } },
  });
  await variant('gemini-4-carbon-low', 'Low');
  await variant('gemini-4-carbon-high', 'High');
  const pA = tmpDir('worca-cc-agy-merge-pa-');
  dirs.push(pA);
  await addProject({ name: 'demo', path: pA });
  await setNodeModel(pA, 'wf_x', 's1_0', { model: 'gemini-4-carbon-low' });

  const r = await mergeAgyVariants('gemini-4-carbon');
  assert.deepEqual(r, { base: 'gemini-4-carbon', created: true, removed: ['gemini-4-carbon-low', 'gemini-4-carbon-high'], rewrittenPicks: 3 });
  const m = listGlobalModels().find((x) => x.id === 'gemini-4-carbon');
  assert.deepEqual([m.label, m.efforts, m.engine], ['Gemini Carbon (AGY)', ['low', 'high'], 'gemini']);
  assert.deepEqual(readBack().modelRoles.gemini.plan, { model: 'gemini-4-carbon', effort: 'high' });
  assert.deepEqual(readBack().askModels.gemini, { model: 'gemini-4-carbon', effort: 'low' });
  assert.equal(listGlobalModels().some((x) => /carbon-(low|high)$/.test(x.id)), false);
  assert.deepEqual(projectModelPicks().filter((p) => p.model === 'gemini-4-carbon').map((p) => p.nodeId), ['s1_0']);
});

test('mergeAgyVariants into an existing base keeps its label and price and adds efforts', async () => {
  writeSettings({});
  await addGlobalModel({ id: 'gemini-4-neon', label: 'My Neon', engine: 'gemini', efforts: ['medium'], cost: { free: true } });
  await addGlobalModel({ id: 'gemini-4-neon-low', label: 'Gemini Neon (Low) (AGY)', engine: 'gemini' });
  assert.equal(agyVariantGroups().find((g) => g.base === 'gemini-4-neon').baseExists, true);
  const r = await mergeAgyVariants('gemini-4-neon');
  assert.equal(r.created, false);
  const m = listGlobalModels().find((x) => x.id === 'gemini-4-neon');
  assert.deepEqual([m.label, m.efforts], ['My Neon', ['low', 'medium']]);
  assert.ok(m.cost);
});

test('agyVariantGroups ignores single models and other harnesses', async () => {
  writeSettings({});
  await addGlobalModel({ id: 'gemini-pro-orchestrator', label: 'Orchestrator (AGY)', engine: 'gemini' });
  await addGlobalModel({ id: 'claude-x-high', label: 'X High' });
  await addGlobalModel({ id: 'claude-x-low', label: 'X Low' });
  await addGlobalModel({ id: 'lone-high', label: 'Lone (High) (AGY)', engine: 'gemini' });
  assert.deepEqual(agyVariantGroups(), []);
});

test('mergeAgyVariants refuses an unknown base', async () => {
  await assert.rejects(mergeAgyVariants('nope'), /no Antigravity effort variants of "nope" to merge/);
});

test('mergeAgyVariants rewrites project settings, role picks, deciders, saved runs and presets, and carries the price', async () => {
  writeSettings({});
  const { getDb } = await import('../src/core/db.mjs');
  const { projectKey } = await import('../src/core/store.mjs');
  await addGlobalModel({ id: 'gemini-4-argon-low', label: 'Gemini Argon (Low) (AGY)', engine: 'gemini', cost: { free: true } });
  await addGlobalModel({ id: 'gemini-4-argon-high', label: 'Gemini Argon (High) (AGY)', engine: 'gemini' });
  const pB = tmpDir('worca-cc-agy-merge-pb-');
  dirs.push(pB);
  await addProject({ name: 'demo-b', path: pB });
  await setNodeModel(pB, 'wf_y', 'n1', { model: 'gemini-4-argon-low' });
  const db = getDb();
  const key = projectKey(pB);
  const extra = { settings: { stepModels: { gemini: { plan: { model: 'gemini-4-argon-high' } } }, utilityModels: { gemini: { title: { model: 'gemini-4-argon-low' } } } },
    nightMode: { deciderModel: 'gemini-4-argon-high' } };
  db.prepare("INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra) VALUES (?, '{}', '[]', NULL, ?) ON CONFLICT(project_key) DO UPDATE SET extra = excluded.extra").run(key, JSON.stringify(extra));
  db.prepare('UPDATE config_workflow_nodes SET roles = ? WHERE project_key = ?').run(JSON.stringify({ sec: { model: 'gemini-4-argon-high' } }), key);
  const request = JSON.stringify({ workflowId: 'wf_y', overlay: { nodes: { n1: { model: 'gemini-4-argon-high' } } } });
  const now = new Date().toISOString();
  db.prepare('INSERT INTO schedules (id, request, rule, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('sch_test0001', request, '{}', now, now);
  db.prepare('INSERT INTO run_presets (id, name, setup, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('rp_test00000001', 'p', request, now, now);

  const r = await mergeAgyVariants('gemini-4-argon');
  assert.equal(r.base, 'gemini-4-argon');
  const row = db.prepare('SELECT extra FROM project_config WHERE project_key = ?').get(key);
  const got = JSON.parse(row.extra);
  assert.deepEqual(got.settings.stepModels.gemini.plan, { model: 'gemini-4-argon', effort: 'high' });
  assert.deepEqual(got.settings.utilityModels.gemini.title, { model: 'gemini-4-argon', effort: 'low' });
  assert.equal(got.nightMode.deciderModel, 'gemini-4-argon');
  assert.equal(got.nightMode.deciderEffort, 'high');
  assert.deepEqual(JSON.parse(db.prepare('SELECT roles FROM config_workflow_nodes WHERE project_key = ?').get(key).roles), { sec: { model: 'gemini-4-argon', effort: 'high' } });
  for (const q of ['SELECT request AS b FROM schedules WHERE id = ?', 'SELECT setup AS b FROM run_presets WHERE id = ?']) {
    const b = JSON.parse(db.prepare(q).get(q.includes('schedules') ? 'sch_test0001' : 'rp_test00000001').b);
    assert.deepEqual(b.overlay.nodes.n1, { model: 'gemini-4-argon', effort: 'high' });
  }
  assert.ok(listGlobalModels().find((x) => x.id === 'gemini-4-argon').cost);
});

test('a second merge while one runs is refused, and one after it finishes says there is nothing to merge', async () => {
  writeSettings({});
  await addGlobalModel({ id: 'gemini-4-xenon-low', label: 'Gemini Xenon (Low) (AGY)', engine: 'gemini' });
  await addGlobalModel({ id: 'gemini-4-xenon-high', label: 'Gemini Xenon (High) (AGY)', engine: 'gemini' });
  const first = mergeAgyVariants('gemini-4-xenon');
  await assert.rejects(mergeAgyVariants('gemini-4-xenon'), /already running/);
  await first;
  await assert.rejects(mergeAgyVariants('gemini-4-xenon'), /no Antigravity effort variants/);
});

test('a pick saved on a variant while another is being removed is rewritten by the final sweep', async () => {
  writeSettings({});
  await addGlobalModel({ id: 'gemini-4-kryp-low', label: 'Gemini Kryp (Low) (AGY)', engine: 'gemini' });
  await addGlobalModel({ id: 'gemini-4-kryp-high', label: 'Gemini Kryp (High) (AGY)', engine: 'gemini' });
  const { removeGlobalModel } = await import('../src/core/settings.mjs');
  let first = true;
  const remove = async (id) => {
    await removeGlobalModel(id);
    if (first) { first = false; writeSettings({ askModels: { gemini: { model: 'gemini-4-kryp-high' } } }); }   // saved while -high still exists
  };
  await mergeAgyVariants('gemini-4-kryp', { remove });
  assert.deepEqual(readBack().askModels.gemini, { model: 'gemini-4-kryp', effort: 'high' });
});

test('a project that keeps the id as a legacy custom model keeps its picks; steps and graph pins are rewritten', async () => {
  writeSettings({});
  const { getDb } = await import('../src/core/db.mjs');
  const { projectKey } = await import('../src/core/store.mjs');
  await addGlobalModel({ id: 'gemini-4-zen-low', label: 'Gemini Zen (Low) (AGY)', engine: 'gemini' });
  await addGlobalModel({ id: 'gemini-4-zen-high', label: 'Gemini Zen (High) (AGY)', engine: 'gemini' });
  const pKeep = tmpDir('worca-cc-agy-merge-keep-'); const pMove = tmpDir('worca-cc-agy-merge-move-');
  dirs.push(pKeep, pMove);
  await addProject({ name: 'keep', path: pKeep });
  await addProject({ name: 'move', path: pMove });
  await setNodeModel(pKeep, 'wf_k', 'n1', { model: 'gemini-4-zen-low' });
  await setNodeModel(pMove, 'wf_m', 'n1', { model: 'gemini-4-zen-low' });
  const db = getDb();
  const stepKey = 'planner';
  const steps = (m) => JSON.stringify({ [stepKey]: { model: m } });
  const upsert = db.prepare("INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra) VALUES (?, ?, ?, NULL, ?) ON CONFLICT(project_key) DO UPDATE SET steps = excluded.steps, custom_models = excluded.custom_models, extra = excluded.extra");
  const night = JSON.stringify({ nightMode: { deciderModel: 'gemini-4-zen-high' } });
  upsert.run(projectKey(pKeep), steps('gemini-4-zen-high'), JSON.stringify([{ id: 'gemini-4-zen-high', label: 'Mine' }, { id: 'gemini-4-zen-low', label: 'Mine low' }]), night);
  upsert.run(projectKey(pMove), steps('gemini-4-zen-high'), '[]', night);
  const now = new Date().toISOString();
  db.prepare("INSERT INTO workflows (id, name, version, domain, steps, feedbacks, graph, created_at, updated_at) VALUES (?, 'g', 2, 'x', '[]', '[]', ?, ?, ?)")
    .run('wf_zen_graph', JSON.stringify({ nodes: [{ id: 'a', config: { model: 'gemini-4-zen-low' } }], wires: [] }), now, now);

  await mergeAgyVariants('gemini-4-zen');
  const get = (dir) => db.prepare('SELECT steps, extra FROM project_config WHERE project_key = ?').get(projectKey(dir));
  const keep = get(pKeep); const move = get(pMove);
  assert.equal(JSON.parse(keep.steps)[stepKey].model, 'gemini-4-zen-high');
  assert.equal(JSON.parse(keep.extra).nightMode.deciderModel, 'gemini-4-zen-high');
  assert.deepEqual(JSON.parse(move.steps)[stepKey], { model: 'gemini-4-zen', effort: 'high' });
  assert.equal(JSON.parse(move.extra).nightMode.deciderModel, 'gemini-4-zen');
  const nodeModel = (dir) => db.prepare('SELECT model FROM config_workflow_nodes WHERE project_key = ?').get(projectKey(dir)).model;
  assert.equal(nodeModel(pKeep), 'gemini-4-zen-low');
  assert.equal(nodeModel(pMove), 'gemini-4-zen');
  const graph = JSON.parse(db.prepare('SELECT graph FROM workflows WHERE id = ?').get('wf_zen_graph').graph);
  assert.deepEqual(graph.nodes[0].config, { model: 'gemini-4-zen', effort: 'low' });
});
