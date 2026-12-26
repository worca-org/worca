import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync, writeFileSync, existsSync, readdirSync, chmodSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DatabaseSync } from 'node:sqlite';
import { getDb, _resetForTests, migrate, dbPath } from '../src/core/db.mjs';
import { maybeMigrateFromFs } from '../src/core/migrate-fs-to-db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { checkRows } from './helpers/rows.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

const homes = [];
function freshHome() {
  const dir = tmpDir('worca-cc-fsmig-');
  homes.push(dir);
  _resetForTests();
  process.env.WORCA_HOME = dir;
  return dir;
}

beforeEach(() => { freshHome(); });

after(() => {
  _resetForTests();
  delete process.env.WORCA_HOME;
  // Why: On Windows a just-closed handle can still block the delete: that must not fail the file.
  for (const d of homes) { try { rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {} }
});

function tempGitRepo(label) {
  const dir = tmpDir(`worca-cc-fsmig-${label}-`);
  homes.push(dir);
  try { execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' }); } catch {}
  return dir;
}

function writeJson(p, obj) {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}
function writeText(p, text) {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text, 'utf8');
}
function registerProjects(home, projects) {
  for (const { path } of projects) assert.ok(path.startsWith(tmpdir()), `the import moves .worca-cc/config.json out of ${path}, which is no temp folder`);
  writeJson(join(home, 'projects.json'), projects);
}

function buildFixture(home) {
  const projA = tempGitRepo('a');
  const projB = tempGitRepo('b');
  const keyA = projectKey(projA);
  const keyB = projectKey(projB);

  registerProjects(home, [
    { name: 'Worca CC', path: projA },
    { name: 'sandbox', path: projB },
  ]);

  writeJson(join(home, 'workflows', 'wf_quick-fix.json'), {
    id: 'wf_quick-fix', name: 'Quick Fix', version: 1,
    steps: [[{ id: 's0_0', key: 'planner' }], [{ id: 's1_0', key: 'implementer' }],
            [{ id: 's2_0', key: 'reviewer' }]],
    feedbacks: [{ id: 'fb_0', from: 's2_0', to: 's1_0' }],
    createdAt: '2026-06-02T20:20:00.708Z', updatedAt: '2026-06-02T20:20:00.708Z',
  });

  writeJson(join(projA, '.worca-cc', 'config.json'), {
    steps: {
      planner: { model: 'claude-opus-4-8', effort: 'max' },
      refiner: { model: 'claude-opus-4-8', effort: 'max', fanOut: true },
    },
    customModels: [{ id: 'my-model', label: 'My Model' }],
    activeWorkflowId: 'wf_quick-fix',
    workflows: {
      'wf_quick-fix': {
        nodes: {
          s0_0: { model: 'claude-opus-4-8[1m]', effort: 'xhigh' },
          s1_0: { model: 'claude-opus-4-8', effort: 'high', fanOut: false },
        },
        feedbacks: { fb_0: { maxCycles: 2 } },
      },
    },
    webUiTesting: { enabled: true },
  });

  const keyDir = join(home, 'store', keyA);
  writeJson(join(keyDir, 'meta.json'), {
    key: keyA, path: projA, name: 'Worca CC', firstSeenAt: '2026-06-03T12:22:12.230Z',
  });
  const runId = 'abcd1234';
  const runDir = join(keyDir, 'pipelines', `06-06-26-history-rework-${runId}`);
  writeJson(join(runDir, 'state.json'), {
    id: runId, title: 'History rework', projectDir: projA,
    status: 'done', phase: 'done', cycle: 0,
    startedAt: '2026-06-06T07:04:14.625Z', updatedAt: '2026-06-06T08:15:13.099Z',
    steps: [
      { key: 'preflight', phase: 'preflight', cycle: 0, status: 'done',
        startedAt: '2026-06-06T07:04:14.629Z', updatedAt: '2026-06-06T07:04:15.030Z',
        activeMs: 401, runningSince: null },
      { key: '0:s0_0', phase: 'planner', nodeId: 's0_0', stepIndex: 0, cycle: 1,
        status: 'done', startedAt: '2026-06-06T07:13:26.120Z',
        updatedAt: '2026-06-06T07:25:31.006Z', activeMs: 724886, runningSince: null,
        costUsd: 4.9647 },
      { key: 'done', phase: 'done', cycle: 0, status: 'done',
        startedAt: '2026-06-06T08:15:13.099Z', updatedAt: '2026-06-06T08:15:13.099Z',
        activeMs: 0, runningSince: null },
    ],
    stepper: { version: 1, steps: [{ kind: 'preflight', nodes: [] }], feedbacks: [] },
    tools: { graphify: true, tool: 'graphify', kind: 'cli', instruction: 'x' },
    checkpointRef: 'd50b0b46bd29f6997352f30c7265158b77e5a4b1',
    totalCostUsd: 25.1017, totalActiveMs: 3932418,
    branch: { source: 'main', feature: 'worca-cc/history-rework-abcd1234',
              worktreeDir: '/tmp/wt/abcd1234', reusedExisting: false },
    baseName: 'history-rework', datePrefix: '06-06-26',
  });
  writeText(join(runDir, 'prompt.md'), '# History fast-load plan\n\nbody text\n');
  writeText(join(runDir, 'pipeline.md'),
    '# Pipeline: History rework\n\n- **id**: abcd1234\n\n## Prompt\n\n' +
    '- `not a timeline line` should be ignored (pre-Timeline backtick line)\n\n' +
    '## Timeline\n\n' +
    '- `2026-06-06T07:04:15.010Z` Pipeline created (id abcd1234).\n' +
    '- `2026-06-06T07:04:15.029Z` Git checkpoint at `d50b0b46bd`.\n' +
    '- `2026-06-06T08:15:13.099Z` Pipeline finished with status **done**.\n');
  writeJson(join(runDir, 'clarify.json'), {
    questions: [{ id: 'q1', question: 'Which approach?', options: ['a', 'b', 'c'],
                  allowFreeText: true }],
  });
  writeJson(join(runDir, 'clarify-answers.json'), {
    answers: [{ id: 'q1', question: 'Which approach?', choice: 'a' }],
  });
  writeJson(join(runDir, 'impl-review-cycle1.json'), {
    issues: [{ severity: 'minor', title: 'x', detail: 'y', location: 'z' }],
    summary: 'impl ok',
  });
  writeJson(join(runDir, 'refine-review-cycle1.json'), {
    issues: [], summary: 'refine ok',
  });
  writeJson(join(runDir, 'webui-review-cycle1.json'), {
    issues: [], summary: 'webui ok',
  });
  writeText(join(runDir, 'manual-tests-checklist.md'), '# checklist\n- [ ] do thing\n');
  writeText(join(runDir, 'webui-review-cycle1.md'), '# webui review\nPASS\n');
  writeText(join(runDir, 'DEVIATIONS.md'), '# deviations\nnone\n');
  writeText(join(runDir, 'extras', 'attachment.txt'), 'user attachment\n');
  writeText(join(keyDir, 'plans', '06-06-26-history-rework.md'), '# plan v1\n');
  writeText(join(keyDir, 'plans', '06-06-26-history-rework-v2.md'), '# plan v2\n');
  writeText(join(keyDir, 'reviews', '06-06-26-history-rework-impl-review.md'), '# review\n');

  writeJson(join(home, 'settings.json'), { root: '/some/where' });

  return { projA, projB, keyA, keyB, runId, runDir, keyDir };
}

test('maybeMigrateFromFs imports the full legacy tree into every table', POSIX_SHIM, () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const fx = buildFixture(home);

  const db = getDb();
  maybeMigrateFromFs(db);

  const projCount = db.prepare('SELECT count(*) AS n FROM projects').get().n;
  assert.equal(projCount, 2, 'both registry projects imported');
  const pa = db.prepare('SELECT * FROM projects WHERE key = ?').get(fx.keyA);
  assert.equal(pa.name, 'Worca CC');
  assert.equal(pa.path, fx.projA);
  assert.ok(pa.created_at, 'created_at synthesized');

  const wf = db.prepare('SELECT * FROM workflows WHERE id = ?').get('wf_quick-fix');
  assert.equal(wf.name, 'Quick Fix');
  assert.deepEqual(JSON.parse(wf.steps)[0], [{ id: 's0_0', key: 'planner' }]);
  assert.ok(wf.archived_at, 'v1 template archived by the v2 upgrade');

  const fsReport = JSON.parse(db.prepare(
    "SELECT data FROM store_meta WHERE key = 'migration:v24:fs-import'").get().data);
  assert.deepEqual(fsReport.archived, ['wf_quick-fix'], 'the import path archived the row it just created');
  const ladderReport = JSON.parse(db.prepare(
    "SELECT data FROM store_meta WHERE key = 'migration:v24'").get().data);
  assert.deepEqual(ladderReport.archived, [], 'the ladder report is untouched — it ran on an empty DB');

  const cfg = db.prepare('SELECT * FROM project_config WHERE project_key = ?').get(fx.keyA);
  assert.equal(cfg.active_workflow_id, 'wf_default', 'an archived active workflow falls back to the graph default');
  assert.deepEqual(JSON.parse(cfg.steps).planner, { model: 'claude-opus-4-8', effort: 'max' });
  assert.deepEqual(JSON.parse(cfg.custom_models), [{ id: 'my-model', label: 'My Model' }]);
  assert.deepEqual(JSON.parse(cfg.extra), { webUiTesting: { enabled: true } });
  const nodeRows = db.prepare(
    'SELECT * FROM config_workflow_nodes WHERE project_key = ? AND workflow_id = ? ORDER BY node_id'
  ).all(fx.keyA, 'wf_quick-fix');
  assert.equal(nodeRows.length, 2);
  assert.equal(nodeRows[0].node_id, 'n_impl');
  assert.equal(nodeRows[0].fan_out, 0, 's1_0 fanOut:false → 0');
  assert.equal(nodeRows[1].node_id, 'n_plan');
  assert.equal(nodeRows[1].fan_out, null, 's0_0 had no fanOut → NULL');
  const fbRows = db.prepare(
    'SELECT * FROM config_workflow_feedbacks WHERE project_key = ?'
  ).all(fx.keyA);
  assert.equal(fbRows.length, 1);
  assert.equal(fbRows[0].max_cycles, 2);

  const meta = db.prepare('SELECT * FROM store_meta WHERE key = ?').get(fx.keyA);
  assert.equal(meta.kind, 'project');
  assert.equal(JSON.parse(meta.data).name, 'Worca CC');

  const pl = db.prepare('SELECT * FROM pipelines WHERE id = ?').get(fx.runId);
  assert.ok(pl, 'pipeline row present');
  assert.equal(pl.project_key, fx.keyA);
  assert.equal(pl.workspace_key, null, 'single-project run has null workspace_key');
  assert.equal(pl.target, 'project');
  assert.equal(pl.status, 'done');
  assert.equal(pl.base_name, 'history-rework');
  assert.equal(pl.date_prefix, '06-06-26');
  assert.equal(pl.total_cost_usd, 25.1017);
  assert.equal(pl.total_active_ms, 3932418);
  assert.match(pl.prompt, /History fast-load plan/, 'prompt body from prompt.md');
  assert.equal(JSON.parse(pl.branch).feature, 'worca-cc/history-rework-abcd1234');
  assert.equal(JSON.parse(pl.stepper).version, 1);
  assert.equal(JSON.parse(pl.tools).tool, 'graphify');

  const steps = db.prepare(
    'SELECT * FROM pipeline_steps WHERE pipeline_id = ? ORDER BY key'
  ).all(fx.runId);
  assert.equal(steps.length, 3);
  const planner = steps.find((s) => s.key === '0:s0_0');
  assert.equal(planner.node_id, 's0_0');
  assert.equal(planner.step_index, 0);
  assert.equal(planner.cost_usd, 4.9647);
  assert.equal(planner.active_ms, 724886);
  const pre = steps.find((s) => s.key === 'preflight');
  assert.equal(pre.node_id, null, 'preflight carries no nodeId');
  assert.equal(pre.step_index, null);

  const events = db.prepare(
    'SELECT * FROM pipeline_events WHERE pipeline_id = ? ORDER BY id'
  ).all(fx.runId);
  assert.equal(events.length, 3, 'exactly the 3 timeline lines');
  assert.equal(events[0].ts, '2026-06-06T07:04:15.010Z');
  assert.match(events[0].text, /Pipeline created/);
  assert.match(events[2].text, /finished with status/);

  const cl = db.prepare('SELECT * FROM clarify WHERE pipeline_id = ?').get(fx.runId);
  assert.equal(JSON.parse(cl.questions).questions[0].id, 'q1');
  assert.equal(JSON.parse(cl.answers).answers[0].choice, 'a');

  const reviews = db.prepare(
    'SELECT * FROM reviews WHERE pipeline_id = ? ORDER BY kind'
  ).all(fx.runId);
  assert.deepEqual(reviews.map((r) => r.kind), ['impl', 'refine', 'webui']);
  assert.equal(reviews.every((r) => r.cycle === 1), true);
  const impl = reviews.find((r) => r.kind === 'impl');
  assert.equal(JSON.parse(impl.verdict).summary, 'impl ok');

  const arts = db.prepare(
    'SELECT kind, rel_path FROM artifacts WHERE pipeline_id = ? ORDER BY kind, rel_path'
  ).all(fx.runId);
  const byKind = (k) => arts.filter((a) => a.kind === k).map((a) => a.rel_path);
  assert.deepEqual(byKind('manual-checklist'), ['manual-tests-checklist.md']);
  assert.deepEqual(byKind('webui-review'), ['webui-review-cycle1.md']);
  assert.deepEqual(byKind('extra'), ['extras/attachment.txt']);
  assert.deepEqual(byKind('extra-md'), ['DEVIATIONS.md']);
  assert.deepEqual(byKind('plan').sort(),
    ['plans/06-06-26-history-rework-v2.md', 'plans/06-06-26-history-rework.md']);
  assert.deepEqual(byKind('review'), ['reviews/06-06-26-history-rework-impl-review.md']);
});

test('no-op when there is no legacy JSON at all', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  writeJson(join(home, 'settings.json'), { root: '/x' });
  const db = getDb();
  assert.doesNotThrow(() => maybeMigrateFromFs(db));
  const counts = tableCounts(db);
  assert.equal(counts.projects, 0);
  assert.equal(counts.pipelines, 0);
  assert.ok(existsSync(join(home, 'settings.json')), 'settings.json left in place');
  assert.equal(readdirSync(home).some((n) => n.startsWith('backup-')), false);
});

test('a projects.json that is a link is imported like the file it leads to', { skip: process.platform === 'win32' }, () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const kept = join(home, 'dotfiles-projects.json');
  writeJson(kept, [{ name: 'Linked', path: join(home, 'a-project') }]);
  symlinkSync(kept, join(home, 'projects.json'));
  const db = getDb();
  maybeMigrateFromFs(db);
  assert.deepEqual(db.prepare('SELECT name FROM projects').all().map((r) => r.name), ['Linked']);
});

test('a corrupt projects.json imports nothing, and once it is repaired the next open imports it', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  writeText(join(home, 'projects.json'), '{ this is not valid json');
  const db = getDb();
  assert.doesNotThrow(() => maybeMigrateFromFs(db));
  assert.equal(tableCounts(db).projects, 0, 'corrupt registry imported nothing');
  registerProjects(home, [{ name: 'Repaired', path: join(home, 'a-project') }]);
  maybeMigrateFromFs(db);
  assert.deepEqual(db.prepare('SELECT name FROM projects').all().map((r) => r.name), ['Repaired']);
});

function tableCounts(db) {
  const tables = ['projects', 'workspaces', 'workspace_projects', 'workflows',
    'project_config', 'config_workflow_nodes', 'config_workflow_feedbacks', 'pipelines',
    'pipeline_steps', 'pipeline_events', 'clarify', 'reviews', 'store_meta', 'artifacts'];
  const out = {};
  for (const t of tables) out[t] = db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
  out.store_meta = db.prepare(
    "SELECT count(*) AS n FROM store_meta WHERE key NOT LIKE 'migration:v24%'").get().n;
  return out;
}

test('archives consumed JSON into backup-<ts>/ mirroring layout; leaves md/extras/settings', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const fx = buildFixture(home);
  const db = getDb();
  maybeMigrateFromFs(db);

  const backups = readdirSync(home).filter((n) => n.startsWith('backup-'));
  assert.equal(backups.length, 1, 'one backup dir created');
  const backup = join(home, backups[0]);

  assert.ok(!existsSync(join(home, 'projects.json')), 'projects.json moved');
  assert.ok(!existsSync(join(fx.runDir, 'state.json')), 'state.json moved');
  assert.ok(!existsSync(join(fx.runDir, 'pipeline.md')), 'pipeline.md moved (consumed)');
  assert.ok(!existsSync(join(fx.runDir, 'clarify.json')), 'clarify.json moved');
  assert.ok(!existsSync(join(fx.runDir, 'impl-review-cycle1.json')), 'review json moved');
  assert.ok(!existsSync(join(fx.keyDir, 'meta.json')), 'meta.json moved');
  assert.ok(!existsSync(projectConfigPath(fx.projA)), 'per-project config.json moved');

  assert.ok(existsSync(join(backup, 'projects.json')), 'projects.json mirrored');
  assert.ok(existsSync(join(backup, 'workflows', 'wf_quick-fix.json')), 'workflow mirrored');
  const relRun = relativeToHome(home, fx.runDir);
  assert.ok(existsSync(join(backup, relRun, 'state.json')), 'state.json mirrored under store/.../');
  assert.ok(existsSync(join(backup, relRun, 'pipeline.md')), 'pipeline.md mirrored');
  assert.ok(existsSync(join(backup, relRun, 'clarify.json')), 'clarify.json mirrored');
  assert.ok(existsSync(join(backup, relRun, 'impl-review-cycle1.json')), 'review mirrored');
  assert.ok(existsSync(join(backup, 'project-config', fx.keyA, 'config.json')),
    'per-project config namespaced in backup');

  assert.ok(existsSync(join(fx.runDir, 'prompt.md')), 'prompt.md stays');
  assert.ok(existsSync(join(fx.runDir, 'manual-tests-checklist.md')), 'checklist md stays');
  assert.ok(existsSync(join(fx.runDir, 'webui-review-cycle1.md')), 'webui review md stays');
  assert.ok(existsSync(join(fx.runDir, 'DEVIATIONS.md')), 'stray md stays');
  assert.ok(existsSync(join(fx.runDir, 'extras', 'attachment.txt')), 'extras stay');
  assert.ok(existsSync(join(fx.keyDir, 'plans', '06-06-26-history-rework.md')), 'plan md stays');
  assert.ok(existsSync(join(fx.keyDir, 'reviews', '06-06-26-history-rework-impl-review.md')),
    'review md stays');
  assert.ok(existsSync(join(home, 'settings.json')), 'settings.json NEVER moved');
  assert.ok(!existsSync(join(backup, relRun, 'prompt.md')), 'prompt.md not in backup');
  assert.ok(!existsSync(join(backup, relRun, 'manual-tests-checklist.md')), 'checklist not in backup');
  assert.ok(!existsSync(join(backup, relRun, 'extras', 'attachment.txt')), 'extras not in backup');
  assert.ok(!existsSync(join(backup, 'settings.json')), 'settings.json not in backup');
});

import { relative as _relative } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';
function relativeToHome(home, p) { return _relative(home, p); }
function projectConfigPath(projectDir) { return join(projectDir, '.worca-cc', 'config.json'); }

test('imports a workspace registry + workspace-store pipeline correctly', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const a = tempGitRepo('wsa');
  const b = tempGitRepo('wsb');
  const ka = projectKey(a);
  const kb = projectKey(b);
  const wkey = 'wks-demo-12345678';

  registerProjects(home, [
    { name: 'A', path: a }, { name: 'B', path: b },
  ]);
  writeJson(join(home, 'workspaces.json'), [{
    id: wkey, name: 'Demo WS', description: 'two repos',
    projectPaths: [a, b],
    createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-02T00:00:00.000Z',
  }]);

  const sortedKeys = [ka, kb].sort();
  const wsKeyDir = join(home, 'store', 'workspaces', wkey);
  writeJson(join(wsKeyDir, 'meta.json'), {
    key: wkey, id: wkey, name: 'Demo WS',
    projectKeys: sortedKeys, projectPaths: [a, b], firstSeenAt: '2026-06-01T00:00:00.000Z',
  });
  const runId = 'ws00ff11';
  const runDir = join(wsKeyDir, 'pipelines', `06-06-26-add-pagination-${runId}`);
  writeJson(join(runDir, 'state.json'), {
    id: runId, title: 'add pagination', projectDir: a,
    status: 'done', phase: 'done', cycle: 0,
    startedAt: '2026-06-06T00:00:00.000Z', updatedAt: '2026-06-06T01:00:00.000Z',
    steps: [{ key: 'preflight', phase: 'preflight', cycle: 0, status: 'done', activeMs: 1, runningSince: null }],
    target: 'workspace', workspaceId: wkey, workspaceKey: wkey, workspaceName: 'Demo WS',
    workspaceDescription: '# Workspace: Demo\nlots of detail',
    projectKeys: sortedKeys,
    projects: sortedKeys.map((k, i) => ({ projectKey: k, projectDir: i === 0 ? a : b, projectName: i === 0 ? 'A' : 'B' })),
    checkpointRefs: {}, branches: {},
    baseName: 'add-pagination', datePrefix: '06-06-26',
  });
  writeText(join(runDir, 'prompt.md'), 'add pagination\n');

  const db = getDb();
  maybeMigrateFromFs(db);

  const ws = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(wkey);
  assert.equal(ws.name, 'Demo WS');
  assert.equal(ws.created_at, '2026-06-01T00:00:00.000Z');
  const members = db.prepare(
    'SELECT project_key, ordinal FROM workspace_projects WHERE workspace_id = ? ORDER BY ordinal'
  ).all(wkey).map((r) => ({ project_key: r.project_key, ordinal: r.ordinal }));
  assert.deepEqual(members, [
    { project_key: a, ordinal: 0 },
    { project_key: b, ordinal: 1 },
  ]);

  const meta = db.prepare('SELECT * FROM store_meta WHERE key = ?').get(wkey);
  assert.equal(meta.kind, 'workspace');

  const pl = db.prepare('SELECT * FROM pipelines WHERE id = ?').get(runId);
  assert.equal(pl.target, 'workspace');
  assert.equal(pl.workspace_key, `workspaces/${wkey}`, 'composite workspace_key tag');
  assert.equal(pl.project_key, sortedKeys[0], 'primary (first sorted) member key');
  const wm = JSON.parse(pl.workspace_meta);
  assert.equal(wm.workspaceName, 'Demo WS');
  assert.equal(wm.workspaceDescription, '# Workspace: Demo\nlots of detail');
  assert.deepEqual(wm.projectKeys, sortedKeys);
  assert.equal(wm.projects.length, 2);
  assert.deepEqual(wm.checkpointRefs, {});
});

test('m14: CI-name-colliding workspaces.json migrates without rolling back', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const a = tempGitRepo('m14a');
  const b = tempGitRepo('m14b');
  const c = tempGitRepo('m14c');

  registerProjects(home, [
    { name: 'A', path: a }, { name: 'B', path: b }, { name: 'C', path: c },
  ]);
  writeJson(join(home, 'workspaces.json'), [
    {
      id: 'wks-demo-aaaaaaaa', name: 'Demo', description: 'first',
      projectPaths: [a, b],
      createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
    },
    {
      id: 'wks-demo-bbbbbbbb', name: 'demo', description: 'collides on name',
      projectPaths: [b, c],
      createdAt: '2026-06-02T00:00:00.000Z', updatedAt: '2026-06-02T00:00:00.000Z',
    },
  ]);

  const db = getDb();
  assert.doesNotThrow(() => maybeMigrateFromFs(db));

  assert.equal(db.prepare('SELECT count(*) AS n FROM projects').get().n, 3,
    'all projects imported (proves the tx committed, not rolled back)');

  const wsRows = db.prepare('SELECT id, name FROM workspaces ORDER BY id').all();
  assert.equal(wsRows.length, 1, 'only the first CI-name workspace inserted');
  assert.equal(wsRows[0].id, 'wks-demo-aaaaaaaa');

  const survivors = db.prepare(
    'SELECT ordinal FROM workspace_projects WHERE workspace_id = ? ORDER BY ordinal'
  ).all('wks-demo-aaaaaaaa');
  assert.equal(survivors.length, 2, 'surviving workspace has both members');
  const orphans = db.prepare(
    'SELECT count(*) AS n FROM workspace_projects WHERE workspace_id = ?'
  ).get('wks-demo-bbbbbbbb').n;
  assert.equal(orphans, 0, 'dropped workspace contributed no member rows');
});

test('a DB error mid-import rolls back ALL rows and leaves the legacy JSON untouched', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const fx = buildFixture(home);

  const db = new DatabaseSync(dbPath());
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);

  db.exec("CREATE TRIGGER _force_fail BEFORE INSERT ON pipeline_events " +
          "BEGIN SELECT RAISE(ABORT, 'forced'); END;");
  try {
    assert.throws(() => maybeMigrateFromFs(db), /forced/, 'the DB error propagates');
  } finally {
    db.exec('DROP TRIGGER _force_fail');
  }

  const counts = tableCounts(db);
  for (const [t, n] of Object.entries(counts)) {
    const expected = t === 'workflows' ? 5 : 0;
    assert.equal(n, expected, `table ${t} has only pre-import rows after rollback`);
  }

  assert.ok(existsSync(join(home, 'projects.json')), 'projects.json not archived on failure');
  assert.ok(existsSync(join(fx.runDir, 'state.json')), 'state.json not archived on failure');
  assert.equal(readdirSync(home).some((n) => n.startsWith('backup-')), false,
    'no backup dir created on a failed migration');

  assert.doesNotThrow(() => maybeMigrateFromFs(db));
  assert.equal(tableCounts(db).projects, 2, 'retry imports successfully');
  assert.equal(readdirSync(home).filter((n) => n.startsWith('backup-')).length, 1,
    'backup dir created only after the successful retry commit');

  db.close();
});

test('an import whose commit fails leaves the legacy files where they are', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const db = getDb();
  registerProjects(home, [{ name: 'Kept', path: join(home, 'a-project') }]);
  const noCommit = {
    prepare: (sql) => db.prepare(sql),
    exec: (sql) => { if (sql === 'COMMIT') throw new Error('disk full'); return db.exec(sql); },
  };
  assert.throws(() => maybeMigrateFromFs(noCommit), /disk full/);
  assert.ok(existsSync(join(home, 'projects.json')));
  assert.deepEqual(readdirSync(home).filter((n) => n.startsWith('backup-')), []);
});

test('a failure in the post-import archive pass propagates out of getDb(), and the next call does not hand out that database', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  buildFixture(home);

  const armed = new DatabaseSync(dbPath());
  migrate(armed);
  armed.exec("CREATE TRIGGER _force_archive_fail BEFORE UPDATE ON workflows "
    + "BEGIN SELECT RAISE(ABORT, 'forced'); END;");
  armed.close();

  _resetForTests();
  try {
    assert.throws(() => getDb(), /forced/, 'the archive failure is not swallowed');
    assert.throws(() => getDb(), /forced/, 'the next call');
  } finally {
    _resetForTests();
    const cleanup = new DatabaseSync(dbPath());
    cleanup.exec('DROP TRIGGER IF EXISTS _force_archive_fail');
    cleanup.close();
    _resetForTests();
  }
});

test('getDb() runs the fs->db migration automatically on first open', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const fx = buildFixture(home);

  const db = getDb();

  assert.equal(db.prepare('SELECT count(*) AS n FROM projects').get().n, 2,
    'projects imported during getDb() open');
  assert.ok(db.prepare('SELECT 1 FROM pipelines WHERE id = ?').get(fx.runId),
    'pipeline imported during getDb() open');

  const counts = tableCounts(db);
  const seededTables = Object.keys(counts).filter(
    (t) => t !== 'workspaces' && t !== 'workspace_projects');
  for (const t of seededTables) {
    assert.ok(counts[t] > 0, `table ${t} populated during getDb() open (got ${counts[t]})`);
  }
  assert.equal(counts.workspaces, 0, 'single-project fixture seeds no workspaces (see Task 4.4)');
  assert.equal(counts.workspace_projects, 0, 'single-project fixture seeds no workspace members');

  assert.ok(!existsSync(join(home, 'projects.json')), 'projects.json archived on open');
  assert.equal(readdirSync(home).filter((n) => n.startsWith('backup-')).length, 1,
    'exactly one backup-<ts>/ created on open');

  _resetForTests();
  const db2 = getDb();
  const counts2 = tableCounts(db2);
  assert.deepEqual(counts2, counts, 'reopen imported nothing (count-guard no-op)');
  assert.equal(readdirSync(home).filter((n) => n.startsWith('backup-')).length, 1,
    'reopen created no second backup dir');
});

const MIGRATION_MARKER_KEY = '__fs_migration__';
function markerRow(db) {
  return db.prepare('SELECT kind, data FROM store_meta WHERE key = ?').get(MIGRATION_MARKER_KEY);
}

test('M3: a successful import stamps the _meta completion marker, and re-runs are gated on it, not on row counts', async () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  buildFixture(home);
  const db = getDb();
  maybeMigrateFromFs(db);

  await checkRows([
    { name: 'M3: a successful import stamps the completion marker inside the tx', run: () => {
      const m = markerRow(db);
      assert.ok(m, 'marker row present after a successful import');
      assert.equal(m.kind, '_meta', 'marker uses the reserved _meta kind');
      const data = JSON.parse(m.data);
      assert.equal(data.migrated, true, 'marker payload records completion');
      assert.ok(typeof data.at === 'string' && data.at.length > 0, 'marker stamps a timestamp');
    } },
    { name: 'M3: re-run is gated on the marker, not the row counts', run: () => {
      assert.ok(markerRow(db), 'marker stamped on first import');

      db.exec('DELETE FROM pipelines; DELETE FROM projects;');
      assert.equal(db.prepare('SELECT count(*) AS n FROM projects').get().n, 0);
      assert.doesNotThrow(() => maybeMigrateFromFs(db));
      assert.equal(db.prepare('SELECT count(*) AS n FROM projects').get().n, 0,
        're-import suppressed by the marker even with zero project rows');
    } },
  ]);
});

test('a legacy file that comes back after the import brings no deleted project back', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const legacy = () => registerProjects(home, [{ name: 'Deleted', path: join(home, 'a-project') }]);
  const names = () => getDb().prepare('SELECT name FROM projects').all().map((r) => r.name);
  legacy();
  assert.deepEqual(names(), ['Deleted']);
  getDb().exec('DELETE FROM projects');
  _resetForTests();
  legacy();
  assert.deepEqual(names(), []);
});

test('M3: a DB with rows but NO marker still imports (handles a pre-marker DB)', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  buildFixture(home);
  const db = getDb();
  maybeMigrateFromFs(db);

  db.exec('DELETE FROM store_meta WHERE key = \'__fs_migration__\';');
  assert.equal(markerRow(db), undefined, 'marker removed');
  registerProjects(home, [{ name: 'Reappear', path: home }]);

  assert.doesNotThrow(() => maybeMigrateFromFs(db));
  assert.ok(markerRow(db), 'marker re-stamped after a marker-less re-import');
});

test('M-min3a: a header-less pipeline.md fabricates no pipeline_events', () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const proj = tempGitRepo('nohdr');
  const key = projectKey(proj);
  registerProjects(home, [{ name: 'NoHdr', path: proj }]);

  const keyDir = join(home, 'store', key);
  writeJson(join(keyDir, 'meta.json'), { key, path: proj, name: 'NoHdr', firstSeenAt: '2026-06-01T00:00:00.000Z' });
  const runId = 'deadbeef';
  const runDir = join(keyDir, 'pipelines', `06-06-26-no-header-${runId}`);
  writeJson(join(runDir, 'state.json'), {
    id: runId, title: 'No header', projectDir: proj, status: 'done', phase: 'done',
    cycle: 0, startedAt: '2026-06-06T00:00:00.000Z', updatedAt: '2026-06-06T01:00:00.000Z',
    baseName: 'no-header', datePrefix: '06-06-26', steps: [],
  });
  writeText(join(runDir, 'pipeline.md'),
    '# Pipeline: No header\n\n## Prompt\n\n' +
    'Please fix the thing.\n' +
    '- `2026-06-06T07:04:15.010Z` this is quoted prompt text, NOT a timeline event\n' +
    '- `2026-06-06T07:04:15.029Z` also prose, must be ignored\n');

  const db = getDb();
  maybeMigrateFromFs(db);

  const n = db.prepare('SELECT count(*) AS n FROM pipeline_events WHERE pipeline_id = ?').get(runId).n;
  assert.equal(n, 0, 'no events when pipeline.md has no "## Timeline" header');
  assert.ok(db.prepare('SELECT 1 FROM pipelines WHERE id = ?').get(runId), 'pipeline imported');
});

test('M-min3b: an archive failure is swallowed but logged', {
  skip: (process.platform === 'win32' && 'POSIX file modes are not modelled on Windows')
    || (typeof process.getuid === 'function' && process.getuid() === 0
      ? 'requires non-root: chmod perms are ignored as root' : false),
}, () => {
  const home = worcaHome();
  mkdirSync(home, { recursive: true });
  const fx = buildFixture(home);

  const db = new DatabaseSync(dbPath());
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
  try {
    chmodSync(fx.runDir, 0o500);
    assert.doesNotThrow(() => maybeMigrateFromFs(db), 'archive failure must not crash open');
  } finally {
    chmodSync(fx.runDir, 0o700);
    console.warn = origWarn;
  }

  assert.equal(db.prepare('SELECT count(*) AS n FROM projects').get().n, 2, 'import committed');
  assert.ok(warnings.some((w) => /archive/i.test(w)),
    'an archive failure is logged via console.warn');
  db.close();
});
