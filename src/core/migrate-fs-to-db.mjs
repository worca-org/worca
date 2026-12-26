import {
  existsSync, readdirSync, statSync,
  mkdirSync, renameSync, cpSync, unlinkSync,
} from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';

import { worcaHome } from './home.mjs';
import { vcsAtUpgrade } from './project-kind.mjs';
import { readRegularTextSync } from './regular-file.mjs';
import { parseJsonOr } from './json-file.mjs';
import {
  projectKey, storeRoot, workspacesStoreRoot,
} from './store.mjs';

function readJsonSafe(file) {
  try { return parseJsonOr(readRegularTextSync(file, { follow: true }), undefined); } catch { return undefined; }
}
function readTextSafe(file) {
  try { return readRegularTextSync(file, { follow: true }); } catch { return undefined; }
}
function readDirSafe(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}
function isDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }

function jsonCol(value) {
  return value === undefined || value === null ? null : JSON.stringify(value);
}
function boolCol(v) { return typeof v === 'boolean' ? (v ? 1 : 0) : null; }

const nowIso = () => new Date().toISOString();

function projectConfigFile(projectDir) {
  return join(resolve(projectDir), '.worca-cc', 'config.json');
}

const REVIEW_FILE_RE = /^(refine|impl|plan|ws|webui)-review-cycle(\d+)\.json$/;

let _callCount = 0;

const MIGRATION_MARKER_KEY = '__fs_migration__';

export function maybeMigrateFromFs(db) {
  _callCount += 1;
  const home = worcaHome();
  if (!legacyPresent(home)) return;
  if (alreadyMigrated(db)) return;

  const plan = collectLegacy(home);
  // Why: No rows can mean an unreadable file: marking the import done would never read it again.
  if (!plan.hasRows) return;

  db.exec('BEGIN');
  try {
    insertAll(db, plan);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }

  // Why: Archiving before COMMIT would lose the legacy data when the commit fails or the process dies between the two.
  archive(home, plan.consumed);
}

function legacyPresent(home) {
  return (
    existsSync(join(home, 'projects.json')) ||
    existsSync(join(home, 'workspaces.json')) ||
    isDir(join(home, 'workflows')) ||
    isDir(join(home, 'store'))
  );
}

// Why: Without this check a legacy file still on disk is imported again at every
// open: deleted projects return and run events double.
function alreadyMigrated(db) {
  return db.prepare('SELECT 1 FROM store_meta WHERE key = ?').get(MIGRATION_MARKER_KEY) !== undefined;
}

function collectLegacy(home) {
  const plan = {
    projects: [], workspaces: [], workflows: [],
    projectConfig: [], configNodes: [], configFeedbacks: [],
    storeMeta: [], pipelines: [], pipelineSteps: [], pipelineEvents: [],
    clarify: [], reviews: [], artifacts: [],
    consumed: [],
    hasRows: false,
  };
  const ts = nowIso();

  const projectsFile = join(home, 'projects.json');
  const registry = readJsonSafe(projectsFile);
  const registryEntries = Array.isArray(registry)
    ? registry.filter((e) => e && typeof e.name === 'string' && typeof e.path === 'string')
    : [];
  const seenProjectKeys = new Set();
  for (const e of registryEntries) {
    const key = projectKey(e.path);
    if (seenProjectKeys.has(key)) continue;
    seenProjectKeys.add(key);
    plan.projects.push([key, e.name, e.path, ts, vcsAtUpgrade(e.path)]);
  }
  if (Array.isArray(registry)) plan.consumed.push({ src: projectsFile, rel: 'projects.json' });

  const workspacesFile = join(home, 'workspaces.json');
  const wsRegistry = readJsonSafe(workspacesFile);
  if (Array.isArray(wsRegistry)) {
    for (const w of wsRegistry) {
      if (!isValidWorkspace(w)) continue;
      const members = w.projectPaths.map((p, i) => [w.id, p, i]);
      plan.workspaces.push({
        row: [
          w.id, w.name, typeof w.description === 'string' ? w.description : '',
          (typeof w.createdAt === 'string' && w.createdAt) || ts,
          (typeof w.updatedAt === 'string' && w.updatedAt) || ts,
        ],
        members,
      });
    }
    plan.consumed.push({ src: workspacesFile, rel: 'workspaces.json' });
  }

  const wfDir = join(home, 'workflows');
  for (const ent of readDirSafe(wfDir)) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const file = join(wfDir, ent.name);
    const wf = readJsonSafe(file);
    if (!wf || typeof wf !== 'object' || !Array.isArray(wf.steps)) continue;
    const id = (typeof wf.id === 'string' && wf.id) || ent.name.slice(0, -'.json'.length);
    if (id === 'wf_default') {
      plan.consumed.push({ src: file, rel: join('workflows', ent.name) });
      continue;
    }
    plan.workflows.push([
      id, (typeof wf.name === 'string' && wf.name) || 'Untitled',
      Number(wf.version) || 1, JSON.stringify(wf.steps),
      JSON.stringify(Array.isArray(wf.feedbacks) ? wf.feedbacks : []),
      (typeof wf.createdAt === 'string' && wf.createdAt) || ts,
      (typeof wf.updatedAt === 'string' && wf.updatedAt) || ts,
    ]);
    plan.consumed.push({ src: file, rel: join('workflows', ent.name) });
  }

  for (const e of registryEntries) {
    const dir = e.path;
    if (!isDir(dir)) continue;
    const file = projectConfigFile(dir);
    const cfg = readJsonSafe(file);
    if (!cfg || typeof cfg !== 'object') continue;
    const key = projectKey(dir);
    collectProjectConfig(plan, key, cfg);
    plan.consumed.push({ src: file, rel: null, dest: join('project-config', key, 'config.json') });
  }

  collectStore(plan, home);

  plan.hasRows =
    plan.projects.length || plan.workspaces.length || plan.workflows.length ||
    plan.projectConfig.length || plan.storeMeta.length || plan.pipelines.length;
  return plan;
}

function isValidWorkspace(e) {
  return e && typeof e === 'object' && typeof e.id === 'string' &&
    typeof e.name === 'string' && Array.isArray(e.projectPaths) &&
    e.projectPaths.length >= 2 && e.projectPaths.every((p) => typeof p === 'string');
}

function collectProjectConfig(plan, key, cfg) {
  const steps = cfg.steps && typeof cfg.steps === 'object' ? cfg.steps : {};
  const customModels = Array.isArray(cfg.customModels) ? cfg.customModels : [];
  const activeWorkflowId =
    typeof cfg.activeWorkflowId === 'string' && cfg.activeWorkflowId.trim()
      ? cfg.activeWorkflowId.trim() : null;
  const extra = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (k === 'steps' || k === 'customModels' || k === 'activeWorkflowId' || k === 'workflows') continue;
    extra[k] = v;
  }
  plan.projectConfig.push([
    key, JSON.stringify(steps), JSON.stringify(customModels), activeWorkflowId,
    JSON.stringify(extra),
  ]);

  const workflows = cfg.workflows && typeof cfg.workflows === 'object' ? cfg.workflows : {};
  for (const [wfId, wf] of Object.entries(workflows)) {
    if (!wf || typeof wf !== 'object') continue;
    const nodes = wf.nodes && typeof wf.nodes === 'object' ? wf.nodes : {};
    for (const [nodeId, sel] of Object.entries(nodes)) {
      if (!sel || typeof sel !== 'object') continue;
      plan.configNodes.push([
        key, wfId, nodeId,
        typeof sel.model === 'string' ? sel.model : null,
        typeof sel.effort === 'string' ? sel.effort : null,
        boolCol(sel.fanOut),
      ]);
    }
    const feedbacks = wf.feedbacks && typeof wf.feedbacks === 'object' ? wf.feedbacks : {};
    for (const [fbId, fb] of Object.entries(feedbacks)) {
      if (!fb || typeof fb !== 'object') continue;
      const maxCycles = Math.max(1, Math.floor(Number(fb.maxCycles) || 0) || 1);
      plan.configFeedbacks.push([key, wfId, fbId, maxCycles]);
    }
  }
}

function collectStore(plan, home) {
  const root = storeRoot();
  for (const ent of readDirSafe(root)) {
    if (!ent.isDirectory()) continue;
    if (ent.name === 'workspaces') {
      const wsRoot = workspacesStoreRoot();
      for (const w of readDirSafe(wsRoot)) {
        if (!w.isDirectory()) continue;
        collectKeyDir(plan, home, join(wsRoot, w.name), w.name, 'workspace');
      }
      continue;
    }
    collectKeyDir(plan, home, join(root, ent.name), ent.name, 'project');
  }
}

function collectKeyDir(plan, home, keyDir, dirName, kind) {
  const metaFile = join(keyDir, 'meta.json');
  const meta = readJsonSafe(metaFile);
  if (meta && typeof meta === 'object') {
    const metaKey = typeof meta.key === 'string' && meta.key ? meta.key : dirName;
    plan.storeMeta.push([metaKey, kind, JSON.stringify(meta)]);
    plan.consumed.push({ src: metaFile, rel: relFromHome(home, metaFile) });
  }

  const pipelinesDir = join(keyDir, 'pipelines');
  const runEntries = readDirSafe(pipelinesDir).filter((e) => e.isDirectory());
  const runIndex = [];
  for (const run of runEntries) {
    const runDir = join(pipelinesDir, run.name);
    const idAndBases = collectPipeline(plan, home, runDir, run.name, dirName, kind, meta);
    if (idAndBases) runIndex.push(idAndBases);
  }

  collectSharedMarkdown(plan, keyDir, runIndex);
}

function collectPipeline(plan, home, runDir, runName, dirName, kind, keyMeta) {
  const state = readJsonSafe(join(runDir, 'state.json'));
  if (!state || typeof state !== 'object') return null;

  const id = (typeof state.id === 'string' && state.id) || runName;

  let projectKeyVal;
  if (kind === 'workspace') {
    projectKeyVal =
      (Array.isArray(state.projectKeys) && state.projectKeys[0]) ||
      (keyMeta && Array.isArray(keyMeta.projectKeys) && keyMeta.projectKeys[0]) || '';
  } else {
    projectKeyVal =
      (keyMeta && typeof keyMeta.key === 'string' && keyMeta.key) ||
      (typeof state.projectDir === 'string' ? projectKey(state.projectDir) : '') ||
      dirName;
  }
  const workspaceKeyVal = kind === 'workspace' ? `workspaces/${dirName}` : null;

  const prompt = readTextSafe(join(runDir, 'prompt.md')) ?? null;

  const workspaceMeta = state.target === 'workspace'
    ? pruneUndefined({
        workspaceId: state.workspaceId, workspaceKey: state.workspaceKey,
        workspaceName: state.workspaceName, workspaceDescription: state.workspaceDescription,
        projectKeys: state.projectKeys, projects: state.projects,
        checkpointRefs: state.checkpointRefs, branches: state.branches,
      })
    : null;

  plan.pipelines.push([
    id, projectKeyVal, workspaceKeyVal,
    typeof state.target === 'string' ? state.target : 'project',
    state.title ?? null, state.baseName ?? null, state.datePrefix ?? null,
    state.status || 'created', state.phase || 'created', Number(state.cycle) || 0,
    state.startedAt ?? null, state.updatedAt ?? null,
    Number(state.totalCostUsd) || 0, Number(state.totalActiveMs) || 0,
    prompt,
    jsonCol(state.branch), jsonCol(workspaceMeta), jsonCol(state.stepper), jsonCol(state.tools),
  ]);
  plan.consumed.push({ src: join(runDir, 'state.json'), rel: relFromHome(home, join(runDir, 'state.json')) });

  const seenStepKeys = new Set();
  for (const s of Array.isArray(state.steps) ? state.steps : []) {
    if (!s || typeof s !== 'object' || typeof s.key !== 'string' || !s.key) continue;
    if (seenStepKeys.has(s.key)) continue;
    seenStepKeys.add(s.key);
    plan.pipelineSteps.push([
      id, s.key, s.nodeId ?? null, s.phase ?? null,
      Number.isInteger(s.stepIndex) ? s.stepIndex : null,
      Number.isFinite(s.cycle) ? s.cycle : null,
      s.status ?? null, s.startedAt ?? null, s.updatedAt ?? null,
      Number(s.activeMs) || 0,
      s.runningSince == null ? null : String(s.runningSince),
      Number(s.costUsd) || 0,
    ]);
  }

  const md = readTextSafe(join(runDir, 'pipeline.md'));
  if (md !== undefined) {
    for (const ev of parseTimeline(md)) plan.pipelineEvents.push([id, ev.ts, ev.text]);
    plan.consumed.push({ src: join(runDir, 'pipeline.md'), rel: relFromHome(home, join(runDir, 'pipeline.md')) });
  }

  const clarify = readJsonSafe(join(runDir, 'clarify.json'));
  const answers = readJsonSafe(join(runDir, 'clarify-answers.json'));
  if (clarify !== undefined || answers !== undefined) {
    plan.clarify.push([id, jsonCol(clarify), jsonCol(answers)]);
    if (clarify !== undefined) plan.consumed.push({ src: join(runDir, 'clarify.json'), rel: relFromHome(home, join(runDir, 'clarify.json')) });
    if (answers !== undefined) plan.consumed.push({ src: join(runDir, 'clarify-answers.json'), rel: relFromHome(home, join(runDir, 'clarify-answers.json')) });
  }

  for (const ent of readDirSafe(runDir)) {
    if (!ent.isFile()) continue;
    const m = REVIEW_FILE_RE.exec(ent.name);
    if (m) {
      const body = readJsonSafe(join(runDir, ent.name));
      plan.reviews.push([id, m[1], Number(m[2]), jsonCol(body)]);
      plan.consumed.push({ src: join(runDir, ent.name), rel: relFromHome(home, join(runDir, ent.name)) });
      continue;
    }
    if (ent.name === 'manual-tests-checklist.md') {
      plan.artifacts.push([id, 'manual-checklist', ent.name]);
    } else if (/^webui-review-cycle\d+\.md$/.test(ent.name)) {
      plan.artifacts.push([id, 'webui-review', ent.name]);
    } else if (ent.name === 'workspace-description.md') {
      plan.artifacts.push([id, 'workspace-description', ent.name]);
    } else if (ent.name.endsWith('.md') && ent.name !== 'pipeline.md' && ent.name !== 'prompt.md') {
      plan.artifacts.push([id, 'extra-md', ent.name]);
    }
  }
  for (const ex of readDirSafe(join(runDir, 'extras'))) {
    if (ex.isFile()) plan.artifacts.push([id, 'extra', join('extras', ex.name)]);
  }

  return { id, datePrefix: state.datePrefix ?? null, bases: baseCandidates(state, runName) };
}

function baseCandidates(state, runName) {
  const bases = new Set();
  if (state && state.baseName) bases.add(String(state.baseName));
  const m = /^(\d{2}-\d{2}-\d{2})-(.+)$/.exec(runName);
  if (m && state && state.id) {
    const inner = m[2];
    const suffix = `-${String(state.id)}`;
    if (inner.endsWith(suffix)) bases.add(inner.slice(0, -suffix.length));
  }
  return bases;
}

function collectSharedMarkdown(plan, keyDir, runIndex) {
  const PLAN_RE = /^(\d{2}-\d{2}-\d{2})-(.+?)(?:-v\d+)?\.md$/;
  const REVIEW_RE = /^(\d{2}-\d{2}-\d{2})-(.+?)-(impl-review|plan-review|ws-review)\.md$/;
  const matchRun = (datePrefix, base) =>
    runIndex.find((r) => r.datePrefix === datePrefix && r.bases.has(base));

  for (const ent of readDirSafe(join(keyDir, 'plans'))) {
    if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
    const m = PLAN_RE.exec(ent.name);
    if (!m) continue;
    const run = matchRun(m[1], m[2]);
    if (run) plan.artifacts.push([run.id, 'plan', join('plans', ent.name)]);
  }
  for (const ent of readDirSafe(join(keyDir, 'reviews'))) {
    if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
    const m = REVIEW_RE.exec(ent.name);
    if (!m) continue;
    const run = matchRun(m[1], m[2]);
    if (run) plan.artifacts.push([run.id, 'review', join('reviews', ent.name)]);
  }
}

function parseTimeline(md) {
  const lines = md.split(/\r?\n/);
  const header = lines.findIndex((l) => l.trim() === '## Timeline');
  if (header === -1) return [];
  const RE = /^- `(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)` (.*)$/;
  const out = [];
  for (let i = header + 1; i < lines.length; i++) {
    const m = RE.exec(lines[i]);
    if (m) out.push({ ts: m[1], text: m[2] });
  }
  return out;
}

function pruneUndefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
}

function relFromHome(home, file) { return relative(home, file); }

function insertAll(db, plan) {
  const ins = {
    project: db.prepare('INSERT OR IGNORE INTO projects (key,name,path,created_at,vcs) VALUES (?,?,?,?,?)'),
    workspace: db.prepare('INSERT OR IGNORE INTO workspaces (id,name,description,created_at,updated_at) VALUES (?,?,?,?,?)'),
    wsProj: db.prepare('INSERT OR IGNORE INTO workspace_projects (workspace_id,project_key,ordinal) VALUES (?,?,?)'),
    workflow: db.prepare('INSERT OR IGNORE INTO workflows (id,name,version,steps,feedbacks,created_at,updated_at) VALUES (?,?,?,?,?,?,?)'),
    projectConfig: db.prepare('INSERT OR IGNORE INTO project_config (project_key,steps,custom_models,active_workflow_id,extra) VALUES (?,?,?,?,?)'),
    configNode: db.prepare('INSERT OR IGNORE INTO config_workflow_nodes (project_key,workflow_id,node_id,model,effort,fan_out) VALUES (?,?,?,?,?,?)'),
    configFb: db.prepare('INSERT OR IGNORE INTO config_workflow_feedbacks (project_key,workflow_id,fb_id,max_cycles) VALUES (?,?,?,?)'),
    storeMeta: db.prepare('INSERT OR IGNORE INTO store_meta (key,kind,data) VALUES (?,?,?)'),
    pipeline: db.prepare(`INSERT OR IGNORE INTO pipelines
      (id,project_key,workspace_key,target,title,base_name,date_prefix,status,phase,cycle,
       started_at,updated_at,total_cost_usd,total_active_ms,prompt,branch,workspace_meta,stepper,tools)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    step: db.prepare(`INSERT OR IGNORE INTO pipeline_steps
      (pipeline_id,key,node_id,phase,step_index,cycle,status,started_at,updated_at,active_ms,running_since,cost_usd)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`),
    event: db.prepare('INSERT INTO pipeline_events (pipeline_id,ts,text) VALUES (?,?,?)'),
    clarify: db.prepare('INSERT OR IGNORE INTO clarify (pipeline_id,questions,answers) VALUES (?,?,?)'),
    review: db.prepare('INSERT OR IGNORE INTO reviews (pipeline_id,kind,cycle,verdict) VALUES (?,?,?,?)'),
    artifact: db.prepare('INSERT OR IGNORE INTO artifacts (pipeline_id,kind,rel_path) VALUES (?,?,?)'),
    marker: db.prepare('INSERT OR REPLACE INTO store_meta (key,kind,data) VALUES (?,?,?)'),
  };
  for (const r of plan.projects) ins.project.run(...r);
  for (const w of plan.workspaces) {
    const inserted = ins.workspace.run(...w.row).changes === 1;
    if (!inserted) continue;
    for (const m of w.members) ins.wsProj.run(...m);
  }
  for (const r of plan.workflows) ins.workflow.run(...r);
  for (const r of plan.projectConfig) ins.projectConfig.run(...r);
  for (const r of plan.configNodes) ins.configNode.run(...r);
  for (const r of plan.configFeedbacks) ins.configFb.run(...r);
  for (const r of plan.storeMeta) ins.storeMeta.run(...r);
  for (const r of plan.pipelines) ins.pipeline.run(...r);
  for (const r of plan.pipelineSteps) ins.step.run(...r);
  for (const r of plan.pipelineEvents) ins.event.run(...r);
  for (const r of plan.clarify) ins.clarify.run(...r);
  for (const r of plan.reviews) ins.review.run(...r);
  for (const r of plan.artifacts) ins.artifact.run(...r);
  ins.marker.run(MIGRATION_MARKER_KEY, '_meta', JSON.stringify({ migrated: true, at: nowIso() }));
}

function archive(home, consumed) {
  if (!consumed.length) return;
  const ts = nowIso().replace(/[:.]/g, '-');
  const backupRoot = join(home, `backup-${ts}`);
  for (const item of consumed) {
    const rel = item.dest || item.rel;
    if (!rel) continue;
    const dest = join(backupRoot, rel);
    try {
      mkdirSync(dirname(dest), { recursive: true });
      try {
        renameSync(item.src, dest);
      } catch (e) {
        if (e && e.code === 'EXDEV') {
          cpSync(item.src, dest);
          unlinkSync(item.src);
        } else {
          throw e;
        }
      }
    } catch (err) {
      try { console.warn(`worca: fs->db archive failed for ${item.src} -> ${dest}: ${err && err.message ? err.message : err}`); } catch {}
    }
  }
}

export function _migrateFromFsCallCount() {
  return _callCount;
}

export function _resetMigrateFromFsCallCount() {
  _callCount = 0;
}
