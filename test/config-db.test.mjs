import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';

import { setPrRemotePrefs, writeTeamMetricsPrefs, writeTeamPolicyPrefs, readTeamRepo, writeTeamRepo, writeActionsMeta, readProjectExecEnv, updateProjectExecEnv, writeNightModePrefs, writeSyncPrefs, writeProjectDefaultTags, setStep, setActiveWorkflow, setHumanInLoop, addCustomModel, removeCustomModel, promoteCustomModel, removeGlobalModelAndRefs, resetWorkflowConfig } from '../src/core/config.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { addGlobalModel, listGlobalModels } from '../src/core/settings.mjs';
import { DatabaseSync } from 'node:sqlite';
import { dbPath, getDb, _resetForTests } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

const homes = [];
const projects = [];
async function freshHome() {
  const dir = tmpDir('worca-cc-cfgdb-home-');
  homes.push(dir);
  _resetForTests();
  process.env.WORCA_HOME = dir;
  return dir;
}
async function freshProject() {
  const d = tmpDir('worca-cc-cfgdb-proj-');
  projects.push(d);
  return d;
}
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
beforeEach(freshHome);
after(async () => {
  _resetForTests();
  delete process.env.WORCA_HOME;
  delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
  await Promise.all([...homes, ...projects].map((d) => rm(d, { recursive: true, force: true })));
});

const extraOf = (key) => {
  const row = getDb().prepare('SELECT extra FROM project_config WHERE project_key = ?').get(key);
  return row ? JSON.parse(row.extra) : null;
};
const storeExtra = (key, extra) => getDb().prepare(`
  INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra) VALUES (?, '{}', '[]', NULL, ?)
  ON CONFLICT(project_key) DO UPDATE SET extra = excluded.extra`).run(key, JSON.stringify(extra));

const COLUMNS = {
  steps: { planner: { model: 'claude-opus-5-5', effort: 'high', fanOut: true }, reviewer: { askQuestions: false } },
  custom_models: [{ id: 'acme-1', label: 'Acme 1' }], active_workflow_id: 'wf_mine', human_in_loop: 0,
};
const PICKS = {
  'wf_mine n_plan': { model: 'claude-opus-5-5', effort: 'high', fan_out: 1 }, 'wf_mine n_rev': { model: 'claude-sonnet-5-5', effort: null, fan_out: null },
  'wf_other n_plan': { model: 'claude-opus-5-5', effort: 'low', fan_out: null },
};
const LOOPS = { 'wf_mine w5': 7, 'wf_other w5': 2 };
const storeColumns = (key) => {
  const db = getDb();
  db.prepare('UPDATE project_config SET steps = ?, custom_models = ?, active_workflow_id = ?, human_in_loop = ? WHERE project_key = ?')
    .run(JSON.stringify(COLUMNS.steps), JSON.stringify(COLUMNS.custom_models), COLUMNS.active_workflow_id, COLUMNS.human_in_loop, key);
  for (const [at, p] of Object.entries(PICKS)) db.prepare('INSERT INTO config_workflow_nodes (project_key, workflow_id, node_id, model, effort, fan_out) VALUES (?, ?, ?, ?, ?, ?)').run(key, ...at.split(' '), p.model, p.effort, p.fan_out);
  for (const [at, n] of Object.entries(LOOPS)) db.prepare('INSERT INTO config_workflow_wires (project_key, workflow_id, wire_id, max_cycles) VALUES (?, ?, ?, ?)').run(key, ...at.split(' '), n);
};
const picksOf = (key) => ({
  picks: Object.fromEntries(getDb().prepare('SELECT * FROM config_workflow_nodes WHERE project_key = ?').all(key).map((r) => [`${r.workflow_id} ${r.node_id}`, { model: r.model, effort: r.effort, fan_out: r.fan_out }])),
  loops: Object.fromEntries(getDb().prepare('SELECT * FROM config_workflow_wires WHERE project_key = ?').all(key).map((r) => [`${r.workflow_id} ${r.wire_id}`, r.max_cycles])),
});
const columnsOf = (key) => {
  const row = getDb().prepare('SELECT steps, custom_models, active_workflow_id, human_in_loop FROM project_config WHERE project_key = ?').get(key);
  return { ...row, steps: JSON.parse(row.steps), custom_models: JSON.parse(row.custom_models) };
};

test('project prefs: a write changes its own key only, in its own project only, and an emptied key goes', async () => {
  const other = { webUiTesting: { enabled: true }, keyOfALaterVersion: { a: [1] } };
  const OWN = { pipelineCostLimitUsd: 5, secretPaths: ['*.tfvars'], chat: { sourceBranch: 'fixed', sourceBranchFixed: 'main' }, watch: { later: 1 }, settingOfALaterVersion: true };
  const settings = (patch) => (key) => writeProjectSettings({ projectKey: key }, patch);
  const { reviewer } = COLUMNS.steps;
  const rows = [
    { key: 'teamMetrics', write: (k) => writeTeamMetricsPrefs(k, { b: 2 }), stored: { a: 1 }, next: { a: 1, b: 2 }, returns: { a: 1, b: 2 } },
    { key: 'teamPolicy', write: (k) => writeTeamPolicyPrefs(k, { b: 2 }), stored: { a: 1 }, next: { a: 1, b: 2 }, returns: { a: 1, b: 2 } },
    { key: 'actionsMeta', write: (k) => writeActionsMeta(k, { b: 2 }), stored: { a: 1 }, next: { a: 1, b: 2 } },
    { key: 'prRemotes', write: (k, dir) => setPrRemotePrefs(dir, { pushRemote: 'fork' }), stored: { pushRemote: 'origin', baseRemote: 'upstream' }, next: { pushRemote: 'fork', baseRemote: null } },
    { key: 'teamRepo', write: (k) => writeTeamRepo(k, 'acme/shop'), stored: 'acme/old', next: 'acme/shop' },
    { key: 'teamRepo', emptied: true, write: (k) => writeTeamRepo(k, null), stored: 'acme/old' },
    { key: 'runTags', write: (k) => writeProjectDefaultTags(k, ['kind:spike']), stored: { defaults: ['kind:old'] }, next: { defaults: ['kind:spike'] }, returns: ['kind:spike'] },
    { key: 'runTags', emptied: true, write: (k) => writeProjectDefaultTags(k, []), stored: { defaults: ['kind:old'] }, returns: [] },
    { key: 'sync', write: (k) => writeSyncPrefs(k, { remote: null, beforeRun: false }), stored: { remote: 'origin', onDiverged: 'ask' }, next: { onDiverged: 'ask', beforeRun: false }, returns: { onDiverged: 'ask', beforeRun: false } },
    { key: 'sync', emptied: true, write: (k) => writeSyncPrefs(k, { remote: null }), stored: { remote: 'origin' }, returns: null },
    { key: 'nightMode', write: (k) => writeNightModePrefs(k, { maxDecisions: 5, __unset: ['strategy'] }), stored: { strategy: 'weights', enabled: true }, next: { enabled: true, maxDecisions: 5 }, returns: { enabled: true, maxDecisions: 5 } },
    { key: 'nightMode', emptied: true, write: (k) => writeNightModePrefs(k, { __unset: ['strategy'] }), stored: { strategy: 'weights' }, returns: null },
    { key: 'nightMode', emptied: true, write: (k) => writeNightModePrefs(k, null), stored: { strategy: 'weights' }, returns: null },
    { key: 'nightMode', write: settings({ 'nightMode.maxDecisions': 5, 'nightMode.strategy': null }), stored: { strategy: 'weights', enabled: true, later: 1 }, next: { enabled: true, later: 1, maxDecisions: 5 } },
    { key: 'settings', write: settings({ 'watch.trustedReviewers': ['ada'] }), stored: OWN, next: { ...OWN, watch: { later: 1, trustedReviewers: ['ada'] } } },
    { key: 'settings', write: settings({ 'chat.sourceBranchFixed': 'develop', pipelineCostLimitUsd: null }), stored: OWN,
      next: { secretPaths: OWN.secretPaths, chat: { sourceBranch: 'fixed', sourceBranchFixed: 'develop' }, watch: OWN.watch, settingOfALaterVersion: true } },
    { key: 'settings', emptied: true, write: settings({ askMaxTurns: null }), stored: { askMaxTurns: 7 } },
    { key: 'settings', write: settings({ 'models.claude.steps.planner': { model: 'claude-sonnet-5-5' } }), stored: OWN, next: OWN, columns: { steps: { planner: { model: 'claude-sonnet-5-5', fanOut: true }, reviewer } } },
    { key: 'settings', write: settings({ 'models.claude.steps.planner': null }), stored: OWN, next: OWN, columns: { steps: { planner: { fanOut: true }, reviewer } } },
    { key: 'settings', write: async (k, dir) => { await setStep(dir, 'planner', { model: 'claude-sonnet-5-5' }); }, stored: OWN, next: OWN, columns: { steps: { planner: { model: 'claude-sonnet-5-5', fanOut: true }, reviewer } } },
    { key: 'settings', write: async (k, dir) => { await addCustomModel(dir, { id: 'acme-2' }); }, stored: OWN, next: OWN, columns: { custom_models: [...COLUMNS.custom_models, { id: 'acme-2', label: 'acme-2' }] } },
    { key: 'settings', write: async (k, dir) => { await removeCustomModel(dir, 'acme-1'); }, stored: OWN, next: OWN, columns: { custom_models: [] } },
    { key: 'settings', write: async (k, dir) => { await promoteCustomModel(dir, 'acme-1'); assert.ok(listGlobalModels().some((m) => m.id === 'acme-1' && m.label === 'Acme 1'), 'the model is on the machine now'); }, stored: OWN, next: OWN, columns: { custom_models: [] } },
    { key: 'settings', write: async (k, dir) => { await resetWorkflowConfig(dir, 'wf_mine'); }, stored: OWN, next: OWN, picks: { 'wf_other n_plan': PICKS['wf_other n_plan'] }, loops: { 'wf_other w5': 2 } },
    { key: 'settings', write: async (k) => {
      await addGlobalModel({ id: 'gone-1', label: 'Gone 1' });
      const db = getDb();
      db.prepare("UPDATE project_config SET steps = json_set(steps, '$.planner.model', 'gone-1') WHERE project_key = ?").run(k);
      db.prepare("UPDATE config_workflow_nodes SET model = 'gone-1' WHERE project_key = ? AND workflow_id = 'wf_mine' AND node_id = 'n_plan'").run(k);
      await removeGlobalModelAndRefs('gone-1');
      assert.equal(listGlobalModels().some((m) => m.id === 'gone-1'), false);
    }, stored: OWN, next: OWN, columns: { steps: { planner: { fanOut: true }, reviewer } }, picks: { ...PICKS, 'wf_mine n_plan': { model: null, effort: null, fan_out: 1 } } },
    { key: 'settings', write: (k, dir) => setActiveWorkflow(dir, 'wf_other'), stored: OWN, next: OWN, columns: { active_workflow_id: 'wf_other' } },
    { key: 'humanInLoopSet', write: (k, dir) => setHumanInLoop(dir, true), stored: true, next: true, columns: { human_in_loop: 1 } },
  ];
  const neighbour = projectKey(await freshProject());
  storeExtra(neighbour, other);
  storeColumns(neighbour);
  await checkRows(rows.map(({ key: name, emptied, write, stored, next, returns, columns, picks = PICKS, loops = LOOPS }, i) => ({ name: `${i}: ${name}${emptied ? ', emptied' : ''}`, run: async () => {
    const dir = await freshProject();
    const key = projectKey(dir);
    storeExtra(key, { ...other, [name]: stored });
    storeColumns(key);
    assert.deepEqual(await write(key, dir), returns);
    assert.deepEqual(extraOf(key), emptied ? other : { ...other, [name]: next });
    assert.deepEqual(columnsOf(key), { ...COLUMNS, ...columns });
    assert.deepEqual(picksOf(key), { picks, loops });
    assert.deepEqual([extraOf(neighbour), columnsOf(neighbour), picksOf(neighbour)], [other, COLUMNS, { picks: PICKS, loops: LOOPS }], 'another project');
  } })));
});

test('project prefs: a key that another process saves just before a write is not lost', async (t) => {
  const key = projectKey(await freshProject());
  storeExtra(key, { teamRepo: 'acme/old' });
  const other = new DatabaseSync(dbPath());
  const db = getDb();
  const exec = db.exec.bind(db);
  t.mock.method(db, 'exec', (sql) => {
    if (sql.startsWith('BEGIN')) other.prepare("UPDATE project_config SET extra = json_set(extra, '$.teamRepo', 'acme/shop') WHERE project_key = ?").run(key);
    return exec(sql);
  });
  try { updateProjectExecEnv(key, (rec) => { rec.spec = { a: 1 }; }); } finally { other.close(); }
  assert.deepEqual([readTeamRepo(key), readProjectExecEnv(key).spec], ['acme/shop', { a: 1 }]);
});

