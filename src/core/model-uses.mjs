// src/core/model-uses.mjs — who uses a model (U2b, PAN-6), the clear a delete runs (PAN-7) and the rewrite a merge of
// models runs (agy-merge.mjs). A "use" is a job whose stored pick names the model: a role, a step, a helper job, a
// Design job (user level, settings.json) or a project's step or workflow node (config.mjs projectModelPicks). Not
// sources (L21): askModels, workspaces.scan.scanModel, nightMode.deciderModel. The rewrite moves those too, and what a
// project's saved runs, presets and workflow graphs name. config.mjs never imports this module.
import { prepare, tx } from './db.mjs';
import { agentSteps, allProjectConfigRows, engineOfModel, NIGHT_MODE_KEY, PROJECT_SETTINGS_KEY, projectModelPicks } from './config.mjs';
import { assertTestSettingsAccess, homeGuarded, readSettings, writeSettingsKeys } from './settings.mjs';
import { HELPER_JOBS, DESIGN_JOBS } from '../shared/model-jobs.mjs';
import { ROLE_LABELS, jobSlot } from '../shared/model-roles.mjs';
import { flagEnabled } from './flags.mjs';
import { parseJsonOr } from './json-file.mjs';
import { isObj } from '../shared/is.mjs';

const idOf = (v) => (typeof v === 'string' ? v.trim() : '');
// A { model?, effort? } pair names a model only through `model` (an effort alone names none).
const pairModel = (pair) => (isObj(pair) ? idOf(pair.model) : '');
// Engine, role and job keys come from settings.json as written: one named after an Object.prototype member
// (`constructor`, `toString`) is a plain key, never the prototype's.
// A job behind a flag that is off reads its offLabel when it has one (a saved pick outlives the flag).
const helperLabel = (engine, key) => {
  const job = Object.hasOwn(HELPER_JOBS, engine) ? HELPER_JOBS[engine].find((j) => j.key === key) : null;
  if (job?.flag && typeof job.offLabel === 'string' && !flagEnabled(job.flag)) return job.offLabel;
  return job?.label || key;
};
const designLabel = (key) => DESIGN_JOBS.find((j) => j.key === key)?.label || key;
const roleLabel = (key) => (Object.hasOwn(ROLE_LABELS, key) ? ROLE_LABELS[key] : '') || key;

// A pick that names a model goes whole (model and effort); the entry's other keys stay, and the entry goes once empty.
function dropPair(owner, key) {
  const { model: _model, effort: _effort, ...rest } = owner[key];
  if (Object.keys(rest).length) owner[key] = rest; else delete owner[key];
}
// `<top>.<engine>.<key>`: an engine block or top-level map left empty goes too.
const clearNested = (top, engine, key) => (next) => {
  dropPair(next[top][engine], key);
  if (!Object.keys(next[top][engine]).length) delete next[top][engine];
  if (!Object.keys(next[top]).length) delete next[top];
};
// The pair names `to`'s model, and its effort when `to` has one; the entry's other keys stay.
const setPair = (owner, key, to) => {
  owner[key] = { ...owner[key], model: to.model, ...(to.effort ? { effort: to.effort } : {}) };
};
// memory.defrag also holds the defragment thresholds (writes, files, bytesPct, alwaysOnBytes): only the pick goes,
// and defrag / memory only when left empty (as settings.mjs setMemoryDefragModel).
const clearDefrag = (next) => {
  delete next.memory.defrag.model;
  delete next.memory.defrag.effort;
  if (!Object.keys(next.memory.defrag).length) delete next.memory.defrag;
  if (!Object.keys(next.memory).length) delete next.memory;
};

/** Every user-level pick in `s` that names a model: { top, model, use, clear(next), rewrite(next, to) }. `top` is the
 *  settings key the clear or the rewrite changes, `to` the { model, effort? } a rewrite puts there; `stepLabel(key)`
 *  names a step. */
function userPicks(s, stepLabel) {
  const picks = [];
  const nested = (top, kind, labelOf) => {
    if (!isObj(s[top])) return;
    for (const [engine, block] of Object.entries(s[top])) {
      if (!isObj(block)) continue;
      for (const [key, pair] of Object.entries(block)) {
        const model = pairModel(pair);
        if (model) picks.push({ top, model, use: { kind, engine, key, label: labelOf(key, engine) }, clear: clearNested(top, engine, key), rewrite: (next, to) => setPair(next[top][engine], key, to) });
      }
    }
  };
  nested('modelRoles', 'role', roleLabel);
  nested('stepModels', 'step', (key) => stepLabel(key));
  nested('utilityModels', 'helper', (key, engine) => helperLabel(engine, key));
  // Claude's helper jobs keep their picks in top-level keys: a bare id where the job takes no effort, else a
  // { model, effort } pair. The defragment one is stored under memory.defrag, not under its settings key.
  for (const { key, modelOnly } of HELPER_JOBS.claude) {
    const top = key === 'memoryDefrag' ? 'memory' : jobSlot('claude', key);
    const pick = key === 'memoryDefrag' ? (isObj(s.memory) ? s.memory.defrag : null) : s[top];
    const model = modelOnly ? idOf(pick) : pairModel(pick);
    const [clear, rewrite] = key === 'memoryDefrag' ? [clearDefrag, (next, to) => setPair(next.memory, 'defrag', to)]
      : modelOnly ? [(next) => { delete next[top]; }, (next, to) => { next[top] = to.model; }]
        : [(next) => dropPair(next, top), (next, to) => setPair(next, top, to)];
    if (model) picks.push({ top, model, use: { kind: 'helper', engine: 'claude', key, label: helperLabel('claude', key) }, clear, rewrite });
  }
  nested('designModels', 'design', (key) => designLabel(key));
  return picks;
}

/** Use = { kind: 'role'|'step'|'helper'|'design'|'project-step'|'project-node', engine, key, label, project? } */
/** Every model id some job names → its uses, keyed by the LOWER-CASED id. `projects:false` = user level only. */
export function modelUses({ projects = true } = {}) {
  if (homeGuarded()) return {};
  const steps = new Map(agentSteps().map((st) => [st.key, st.label]));
  const stepLabel = (key) => steps.get(key) || key;
  // A Map, so an id named `constructor` or `__proto__` is a key like any other (the result has own keys only).
  const uses = new Map();
  const add = (model, use) => {
    const lc = model.toLowerCase();
    if (!uses.has(lc)) uses.set(lc, []);
    uses.get(lc).push(use);
  };
  for (const p of userPicks(readSettings(), stepLabel)) add(p.model, p.use);
  if (!projects) return Object.fromEntries(uses);
  const names = new Map();
  const projectName = (key) => {
    if (!names.has(key)) names.set(key, prepare('SELECT name FROM projects WHERE key = ?').get(key)?.name ?? key);
    return names.get(key);
  };
  const engines = new Map();
  const engineOf = (model) => {
    if (!engines.has(model)) engines.set(model, engineOfModel(model) || 'claude');
    return engines.get(model);
  };
  for (const p of projectModelPicks()) {
    add(p.model, p.kind === 'project-step'
      ? { kind: p.kind, engine: 'claude', key: p.step, label: stepLabel(p.step), project: projectName(p.projectKey) }
      // A node may name a Codex or Copilot model: its engine is the model's.
      : { kind: p.kind, engine: engineOf(p.model), key: p.nodeId, label: `${p.workflowId} › ${p.nodeId}`, project: projectName(p.projectKey) });
  }
  return Object.fromEntries(uses);
}

/** Clears every USER-level pick naming `id` (case-insensitive); returns how many it cleared. */
export async function clearModelUses(id) {
  assertTestSettingsAccess();
  const lc = idOf(id).toLowerCase();
  const settings = readSettings();
  const hits = lc ? userPicks(settings, (key) => key).filter((p) => p.model.toLowerCase() === lc) : [];
  if (!hits.length) return 0;
  const next = structuredClone(settings);
  for (const p of hits) p.clear(next);
  // ONE write of the touched top-level keys; `undefined` deletes a key left empty.
  await writeSettingsKeys(Object.fromEntries([...new Set(hits.map((p) => p.top))].map((top) => [top, next[top]])));
  return hits.length;
}

/**
 * Rewrites every USER-level pick whose model is a key of `map` (lower-cased id → `{ model, effort? }`): the model, and
 * the effort when the target carries one. Beyond the picks `userPicks` finds (the ones a delete clears), it covers the
 * source picks a delete does not touch: Chat (`askModels.<engine>`), Away mode's decider (`nightMode.deciderModel` /
 * `deciderEffort`) and the workspace scan (`workspaces.scan.scanModel` / `scanEffort`). One settings write.
 * @param {Map<string, {model: string, effort?: string}>} map
 * @returns {Promise<number>} how many picks it rewrote
 */
export async function rewriteModelUses(map) {
  assertTestSettingsAccess();
  const settings = readSettings();
  const next = structuredClone(settings);
  const target = (model) => (map.get(idOf(model).toLowerCase()) || null);
  const tops = new Set();
  let count = 0;
  for (const p of userPicks(settings, (key) => key)) {
    const to = target(p.model);
    if (!to) continue;
    p.rewrite(next, to); tops.add(p.top); count += 1;
  }
  if (isObj(next.askModels)) {
    for (const [engine, pair] of Object.entries(next.askModels)) {
      const to = isObj(pair) ? target(pair.model) : null;
      if (to) { setPair(next.askModels, engine, to); tops.add('askModels'); count += 1; }
    }
  }
  if (isObj(next.nightMode)) {
    const to = target(next.nightMode.deciderModel);
    if (to) {
      next.nightMode.deciderModel = to.model;
      if (to.effort) next.nightMode.deciderEffort = to.effort;
      tops.add('nightMode'); count += 1;
    }
  }
  if (isObj(next.workspaces) && isObj(next.workspaces.scan)) {
    const to = target(next.workspaces.scan.scanModel);
    if (to) {
      next.workspaces.scan.scanModel = to.model;
      if (to.effort) next.workspaces.scan.scanEffort = to.effort;
      tops.add('workspaces'); count += 1;
    }
  }
  if (!count) return 0;
  await writeSettingsKeys(Object.fromEntries([...tops].map((top) => [top, next[top]])));
  return count;
}

/** Rewrites, in place, every `{ model }` object under `node` whose model is a key of `map` to its target (setPair's rule);
 *  returns how many. A stored document is a tree, the depth is a guard. */
function rewritePicksDeep(node, map, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return 0;
  let n = 0;
  if (!Array.isArray(node) && typeof node.model === 'string') {
    const to = map.get(node.model.trim().toLowerCase());
    if (to) { node.model = to.model; if (to.effort) node.effort = to.effort; n += 1; }
  }
  for (const v of Object.values(node)) n += rewritePicksDeep(v, map, depth + 1);
  return n;
}

/** Stored JSON columns that carry picks: saved runs, sequence members, presets, workflow graphs. Each row's project key
 *  (SQL; NULL for a global row: a workflow graph, a global or workspace preset) decides the legacy carve-out, as for
 *  steps and nodes: a project that keeps the id as its own legacy custom model keeps the picks of its rows. */
const PICK_JSON_COLUMNS = [
  { table: 'schedules', col: 'request', project: 'project_key' },
  { table: 'scheduled_runs', col: 'request', project: 'project_key' },
  { table: 'run_sequence_members', col: 'request', project: '(SELECT s.project_key FROM run_sequences s WHERE s.id = run_sequence_members.sequence_id)' },
  { table: 'run_presets', col: 'setup', project: "CASE WHEN scope_kind = 'project' THEN scope_ref END" },
  { table: 'workflows', col: 'graph', project: 'NULL' },
];

/**
 * Rewrites every project-level pick whose model is a key of `map` (lower-cased id → `{ model, effort? }`) to the target
 * (the effort too, when it has one): step picks (project_config.steps), a project's own harness picks
 * (project_config.extra.settings stepModels / utilityModels / askModels), workflow node picks and per-role picks
 * (config_workflow_nodes), each project's Away decider (project_config.extra.nightMode), and the stored JSON of saved
 * runs, sequence members, presets and workflow graphs. A project whose legacy customModels carries the id keeps its
 * picks, its saved runs, sequence members and project presets included (config.mjs refsForModelId's carve-out); a global
 * row has none. One transaction; idempotent.
 * @param {Map<string, {model: string, effort?: string}>} map
 * @returns {{steps:number, nodes:number, deciders:number, settings:number, saved:number}}
 */
export function rewriteProjectModelPicks(map) {
  const counts = { steps: 0, nodes: 0, deciders: 0, settings: 0, saved: 0 };
  const rows = allProjectConfigRows();
  const targets = new Map(rows.map((r) => {
    const legacy = new Set(r.customModels.map((m) => m.id.toLowerCase()));
    return [r.projectKey, new Map([...map].filter(([id]) => !legacy.has(id)))];
  }));
  const targetsOf = (projectKey) => targets.get(projectKey) ?? map;
  /** The JSON `text` with its picks rewritten and how many, or null when it names none of the models. */
  const rewritten = (text, own) => {
    const lc = String(text || '').toLowerCase();
    if (![...own.keys()].some((id) => lc.includes(id))) return null;
    const doc = parseJsonOr(text, null, { accept: 'object' });
    const count = rewritePicksDeep(doc, own);
    return count ? { json: JSON.stringify(doc), count } : null;
  };
  tx(() => {
    for (const { projectKey, steps } of rows) {
      const own = targetsOf(projectKey);
      const inSteps = rewritePicksDeep(steps, own);
      if (inSteps) prepare('UPDATE project_config SET steps = ? WHERE project_key = ?').run(JSON.stringify(steps), projectKey);
      counts.steps += inSteps;
      const extra = parseJsonOr(prepare('SELECT extra FROM project_config WHERE project_key = ?').get(projectKey)?.extra, {}, { accept: 'object' });
      const night = extra[NIGHT_MODE_KEY];
      const decider = isObj(night) ? own.get(idOf(night.deciderModel).toLowerCase()) : null;
      if (decider) {
        night.deciderModel = decider.model;
        if (decider.effort) night.deciderEffort = decider.effort;
        counts.deciders += 1;
      }
      const inSettings = rewritePicksDeep(extra[PROJECT_SETTINGS_KEY], own);
      counts.settings += inSettings;
      if (decider || inSettings) prepare('UPDATE project_config SET extra = ? WHERE project_key = ?').run(JSON.stringify(extra), projectKey);
    }
    for (const n of prepare('SELECT rowid AS rid, project_key, model, roles FROM config_workflow_nodes WHERE model IS NOT NULL OR roles IS NOT NULL').all()) {
      const own = targetsOf(n.project_key);
      const to = own.get(idOf(n.model).toLowerCase());
      if (to) counts.nodes += prepare('UPDATE config_workflow_nodes SET model = ?, effort = COALESCE(?, effort) WHERE rowid = ?').run(to.model, to.effort ?? null, n.rid).changes;
      const roles = rewritten(n.roles, own);
      if (roles) { prepare('UPDATE config_workflow_nodes SET roles = ? WHERE rowid = ?').run(roles.json, n.rid); counts.nodes += roles.count; }
    }
    for (const { table, col, project } of PICK_JSON_COLUMNS) {
      for (const r of prepare(`SELECT rowid AS rid, ${col} AS body, ${project} AS pk FROM ${table}`).all()) {
        const saved = rewritten(r.body, targetsOf(r.pk));
        if (saved) { prepare(`UPDATE ${table} SET ${col} = ? WHERE rowid = ?`).run(saved.json, r.rid); counts.saved += saved.count; }
      }
    }
  });
  return counts;
}
