import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { effortOn } from '../shared/connections.mjs';

import { getDb, prepare, tx } from './db.mjs';
import { runnableOf, readRunnableWorkflow, readRunTemplate, rowChanges, snapshotBeforeWrite } from './workflow-tests/runnable.mjs';
import { resolveRunConfig, readConfig, EFFORTS, stepSlotDefaults, modelForEngine, projectRolesFor, modelConnection, modelHasBaseUrlRouting, resolveModelEnv, listModels } from './config.mjs';
import { claudeAuthFromEnv } from './preflight.mjs';
import { factoryRolePick, needsClaudeSignIn, variedEffort } from './factory-models.mjs';
import { NO_PICK, resolveNodePick } from './node-pick.mjs';
import { utilityModelFor } from './settings-cascade.mjs';
import { isSubagentModelValue, SUBAGENT_MODELS, ALL_EFFORTS, effortsForEngine, MODEL_ENGINES } from './model-env.mjs';

const validSubagentModel = (v) => (isSubagentModelValue(v) ? v : undefined);
import { slugify } from '../shared/slug.mjs';
import { DEFAULT_AGENTS_DIR, loadAgentRegistry } from './agent-registry.mjs';
import { loadScriptRegistry } from './script-registry.mjs';
import { readPluginsLock } from './plugins-lock.mjs';
import { validateGraph, formatIssue, AGENT_TUNABLES } from '../shared/graph/validate.mjs';
import { classifyLoops } from '../shared/graph/loops.mjs';
import { KEYED_KINDS } from '../shared/graph/constants.mjs';
import { pickOrDrop, cleanPick, resolveRolePicks, overPick } from '../shared/graph/role-slots.mjs';
import { MODEL_ENGINE_NAMES } from '../shared/engine-switch.mjs';
import { roleReviewOf } from '../shared/graph/role-review-step.mjs';
import { pickTemplateExtras } from '../shared/graph/template.mjs';
import { scriptNodeCtx } from '../shared/graph/script-meta.mjs';
import { HINDSIGHT_NAME, HINDSIGHT_WORKFLOW_ID } from '../shared/hindsight.mjs';
import {
  GRAPH_DEFAULT_WORKFLOW, AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME, AUTO_WORKFLOW_STUB,
  GRAPH_LEAN_WORKFLOW, LEAN_WORKFLOW_ID,
  GRAPH_HINDSIGHT_WORKFLOW, isReservedWorkflowId,
  GRAPH_WORKSPACE_SCAN_WORKFLOW, WORKSPACE_SCAN_WORKFLOW_ID, GRAPH_PR_FIX_WORKFLOW, PR_FIX_WORKFLOW_ID,
  GRAPH_WORKSPACE_RESYNTH_WORKFLOW, WORKSPACE_RESYNTH_WORKFLOW_ID, capabilitiesOf,
} from './graph/builtin-workflows.mjs';
export { GRAPH_DEFAULT_WORKFLOW, GRAPH_LEAN_WORKFLOW, LEAN_WORKFLOW_ID, AUTO_WORKFLOW_ID, GRAPH_HINDSIGHT_WORKFLOW, WORKSPACE_SCAN_WORKFLOW_ID, GRAPH_WORKSPACE_RESYNTH_WORKFLOW, WORKSPACE_RESYNTH_WORKFLOW_ID, isReservedWorkflowId, runnableOf, readRunnableWorkflow, readRunTemplate };
import { GONE_WORKFLOW_NAMES, goneStepText, goneWorkflowText } from '../shared/workflow-capabilities.mjs';
import { registryPortsFn } from './graph/registry-ports.mjs';
import { roleOf, stepRolePick } from './model-roles.mjs';
import { roleDefaultFor } from './role-defaults.mjs';
import { intentEffortFor } from './effort-intents.mjs';
import { parseFrontmatter } from './frontmatter.mjs';

const DEFAULT_MAX_CYCLES = 3;

const GONE_NAMES = new Map(Object.values(GONE_WORKFLOW_NAMES).map((name) => [`wf_${slugify(name)}`, name]));

const goneError = (message, code) => Object.assign(new Error(message), { code, expose: true, status: 400 });

function refuseGoneWorkflow(id) {
  const text = goneWorkflowText(id);
  if (text) throw goneError(text, 'GONE');
}

const DOMAIN_RE = /^[a-z][a-z0-9-]{0,31}$/;
function normDomain(raw) {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return DOMAIN_RE.test(v) ? v : 'general';
}

export async function loadAgentFile(agentsDir, agentFile, agentPath = null) {
  if (!agentFile && !agentPath) return { prompt: '', tools: [] };
  let text = '';
  try {
    text = await readFile(agentPath || join(agentsDir, agentFile), 'utf8');
  } catch {
    return { prompt: '', tools: [] };
  }
  return { prompt: text, tools: parseFrontmatter(text)?.tools ?? [] };
}

export function sanitizeNodeDefaults(raw, nodeId = '?') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  const warn = (field, why) =>
    console.warn(`workflow node "${nodeId}": dropping defaults.${field} (${why})`);

  if (raw.model !== undefined) {
    const model = typeof raw.model === 'string' ? raw.model.trim() : '';
    if (model) out.model = model;
    else if (raw.model !== '' && raw.model !== null) warn('model', 'not a non-empty string');
  }
  if (raw.effort !== undefined) {
    const effort = typeof raw.effort === 'string' ? raw.effort.trim() : '';
    if (ALL_EFFORTS.includes(effort)) out.effort = effort;
    else if (effort) warn('effort', `unknown effort "${effort}"`);
  }
  if (out.effort && !out.model) {
    warn('effort', 'no model to interpret it');
    delete out.effort;
  }
  if (raw.engine !== undefined && raw.engine !== null && raw.engine !== '') {
    if (!MODEL_ENGINE_NAMES.includes(raw.engine)) warn('engine', 'not a harness name');
    else if (!out.model) warn('engine', 'no model to run on it');
    else out.engine = raw.engine;
  }
  for (const field of ['fanOut', 'askQuestions']) {
    if (raw[field] === undefined) continue;
    if (typeof raw[field] === 'boolean') out[field] = raw[field];
    else warn(field, 'not a boolean');
  }
  if (raw.subagentModel !== undefined) {
    if (isSubagentModelValue(raw.subagentModel)) out.subagentModel = raw.subagentModel;
    else if (raw.subagentModel !== '' && raw.subagentModel !== null) {
      warn('subagentModel', `unknown sub-agent model "${raw.subagentModel}"`);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export function sanitizeWorkflowSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.map((group) => (Array.isArray(group) ? group.map((node) => {
    if (!node || typeof node !== 'object') return node;
    const { defaults, ...rest } = node;
    const clean = sanitizeNodeDefaults(defaults, node.id);
    return clean ? { ...rest, defaults: clean } : rest;
  }) : group));
}

export function workflowNodeDefaults(tpl) {
  const out = {};
  if (Array.isArray(tpl?.nodes)) {
    for (const node of tpl.nodes) {
      if (node?.kind !== 'agent') continue;
      const clean = sanitizeNodeDefaults(node.config, node.id);
      if (clean) out[node.id] = clean;
    }
    return out;
  }
  for (const group of Array.isArray(tpl?.steps) ? tpl.steps : []) {
    for (const node of Array.isArray(group) ? group : []) {
      if (node && node.id && node.defaults && typeof node.defaults === 'object') out[node.id] = node.defaults;
    }
  }
  return out;
}

const SAFE_WORKFLOW_ID = /^[A-Za-z0-9_-]+$/;
const isInheritedName = (id) => Object.prototype.hasOwnProperty.call(Object.prototype, id);
export function isSafeWorkflowId(id) {
  return typeof id === 'string' && SAFE_WORKFLOW_ID.test(id) && !isInheritedName(id);
}

function parseArr(text) {
  if (typeof text !== 'string' || !text) return [];
  try { const v = JSON.parse(text); return Array.isArray(v) ? v : []; } catch { return []; }
}

function rowToTpl(r) {
  const base = {
    id: r.id,
    name: r.name,
    version: r.version,
    domain: r.domain || 'general',
    origin: r.origin || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    archivedAt: r.archived_at || null,
  };
  if (r.version === 2) {
    let graph = {};
    try { graph = JSON.parse(r.graph || '{}') || {}; } catch { graph = {}; }
    base.nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    base.wires = Array.isArray(graph.wires) ? graph.wires : [];
    Object.assign(base, pickTemplateExtras(graph, base.nodes));
    return base;
  }
  base.steps = parseArr(r.steps);
  base.feedbacks = parseArr(r.feedbacks);
  return base;
}

const ROW_COLS = 'id, name, version, domain, steps, feedbacks, graph, archived_at, created_at, updated_at, origin';

function readRaw(id, { includeArchived = false } = {}) {
  if (!isSafeWorkflowId(id)) return null;
  getDb();
  const r = prepare(`SELECT ${ROW_COLS} FROM workflows WHERE id = ?`).get(id);
  if (!r) return null;
  if (!includeArchived && r.archived_at) return null;
  const tpl = rowToTpl(r);
  if (tpl.version === 2) return Array.isArray(tpl.nodes) ? tpl : null;
  return Array.isArray(tpl.steps) ? tpl : null;
}

export async function writeWorkflow(tpl) {
  const now = new Date().toISOString();
  const name = (tpl && typeof tpl.name === 'string' && tpl.name.trim()) || 'Untitled';
  const id = (tpl && typeof tpl.id === 'string' && tpl.id.trim()) || `wf_${slugify(name)}`;
  const steps = sanitizeWorkflowSteps(tpl?.steps);
  const feedbacks = Array.isArray(tpl?.feedbacks) ? tpl.feedbacks : [];
  const domain = normDomain(tpl && tpl.domain);

  getDb();
  const existing = isSafeWorkflowId(id)
    ? prepare('SELECT created_at FROM workflows WHERE id = ?').get(id)
    : null;
  const createdAt =
    (tpl && typeof tpl.createdAt === 'string' && tpl.createdAt) ||
    (existing && existing.created_at) ||
    now;

  const stored = { id, name, version: 1, domain, steps, feedbacks, createdAt, updatedAt: now };
  tx(() => {
    prepare(`
      INSERT INTO workflows (id, name, version, domain, steps, feedbacks, created_at, updated_at)
      VALUES (?, ?, 1, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, version = 1, domain = excluded.domain,
        steps = excluded.steps, feedbacks = excluded.feedbacks,
        updated_at = excluded.updated_at
    `).run(id, name, domain, JSON.stringify(steps), JSON.stringify(feedbacks), createdAt, now);
  });
  return stored;
}

export async function writeGraphWorkflow(tpl, opts = {}) {
  const now = new Date().toISOString();
  const name = (tpl && typeof tpl.name === 'string' && tpl.name.trim()) || 'Untitled';
  const asked = tpl && typeof tpl.id === 'string' ? tpl.id.trim() : '';
  const reserved = (id) => isReservedWorkflowId(id);
  const minted = !(asked && isSafeWorkflowId(asked) && !reserved(asked));
  const id = minted ? `wf_${slugify(name)}` : asked;
  const goneName = minted ? GONE_NAMES.get(id) : undefined;
  if (goneName || reserved(id)) {
    const which = goneName
      ?? (id === AUTO_WORKFLOW_ID ? AUTO_WORKFLOW_NAME
        : id === HINDSIGHT_WORKFLOW_ID ? HINDSIGHT_NAME
          : GRAPH_DEFAULT_WORKFLOW.name);
    throw Object.assign(
      new Error(`the name "${which}" is reserved; choose another name`),
      { code: 'RESERVED_NAME' });
  }
  const domain = normDomain(tpl && tpl.domain);
  const origin = typeof tpl?.origin === 'string' && tpl.origin ? tpl.origin : null;
  const graph = { nodes: Array.isArray(tpl?.nodes) ? tpl.nodes : [], wires: Array.isArray(tpl?.wires) ? tpl.wires : [] };
  Object.assign(graph, pickTemplateExtras(tpl, graph.nodes));

  getDb();
  const existing = prepare('SELECT created_at, archived_at FROM workflows WHERE id = ?').get(id);
  if (opts?.rejectCollision && minted && existing && !existing.archived_at) {
    throw Object.assign(
      new Error(`a pipeline with the id "${id}" already exists; choose another name`),
      { code: 'ID_TAKEN', id });
  }
  const createdAt = (typeof tpl?.createdAt === 'string' && tpl.createdAt) || existing?.created_at || now;
  tx(() => {
    snapshotBeforeWrite(id, (p) => rowChanges(p, { name, domain, graph }), { source: opts?.revisionSource || 'save', by: opts?.by ?? null, now });
    prepare(`
      INSERT INTO workflows (id, name, version, domain, steps, feedbacks, graph, archived_at, created_at, updated_at, origin)
      VALUES (?, ?, 2, ?, '[]', '[]', ?, NULL, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, version = 2, domain = excluded.domain,
        steps = '[]', feedbacks = '[]', graph = excluded.graph, archived_at = NULL,
        updated_at = excluded.updated_at,
        -- COALESCE, never a plain overwrite: the composer's Save on a loaded row
        -- sends {id, name, nodes, wires} and NO origin, so a plain
        -- "origin = excluded.origin" would silently detach a plugin-owned wfp_* row
        -- from removePluginWorkflows' guard. v1's writeWorkflow never touches origin
        -- on conflict either. (SQL comments only: a backtick here would END the JS literal.)
        origin = COALESCE(excluded.origin, workflows.origin)
    `).run(id, name, domain, JSON.stringify(graph), createdAt, now, origin);
  });
  const stored = prepare('SELECT origin FROM workflows WHERE id = ?').get(id);
  return { id, name, version: 2, domain, origin: stored?.origin ?? null, ...graph, createdAt, updatedAt: now };
}

export async function readWorkflow(id, opts = {}) {
  if (id === GRAPH_DEFAULT_WORKFLOW.id) return GRAPH_DEFAULT_WORKFLOW;
  if (id === LEAN_WORKFLOW_ID) return GRAPH_LEAN_WORKFLOW;
  if (id === AUTO_WORKFLOW_ID) return AUTO_WORKFLOW_STUB;
  if (goneWorkflowText(id)) return null;
  if (id === HINDSIGHT_WORKFLOW_ID) return GRAPH_HINDSIGHT_WORKFLOW;
  if (id === WORKSPACE_SCAN_WORKFLOW_ID) return GRAPH_WORKSPACE_SCAN_WORKFLOW;
  if (id === WORKSPACE_RESYNTH_WORKFLOW_ID) return GRAPH_WORKSPACE_RESYNTH_WORKFLOW;
  if (id === PR_FIX_WORKFLOW_ID) return GRAPH_PR_FIX_WORKFLOW;
  return readRaw(id, opts);
}

function pluginDisabled(origin, lock) {
  if (typeof origin !== 'string' || !origin.startsWith('plugin:')) return false;
  const entry = lock[origin.slice('plugin:'.length)];
  return !!entry && entry.enabled === false;
}

export async function listWorkflows({ includeArchived = false, includeDisabled = false } = {}) {
  getDb();
  const where = includeArchived ? '' : 'WHERE archived_at IS NULL';
  const rows = prepare(`SELECT ${ROW_COLS} FROM workflows ${where} ORDER BY created_at DESC, id`).all();
  const lock = includeDisabled ? null : readPluginsLock();
  return rows
    .filter((r) => !isReservedWorkflowId(r.id))
    .filter((r) => includeDisabled || !pluginDisabled(r.origin, lock))
    .map(rowToTpl);
}

function assertValidGraph(tpl, registry, scripts) {
  const reg = registry && typeof registry === 'object' ? registry : loadAgentRegistry();
  const scr = scripts && typeof scripts === 'object' ? scripts : loadScriptRegistry({ agentKeys: Object.keys(reg) });
  const { ok, errors } = validateGraph(tpl, registryPortsFn(reg, scr), { allowUnplaceable: isReservedWorkflowId(tpl.id) });
  if (ok) return;
  const gone = errors.find((e) => e.gone);
  if (gone) throw goneError(gone.message, 'GONE_STEP');
  throw Object.assign(
    new Error(`workflow "${tpl.id}" no longer matches the agents it uses: `
      + `${errors.map(formatIssue).join('; ')}; open it in the Workflows view and re-wire it`),
    { code: 'INVALID_GRAPH', issues: errors },
  );
}

export async function assertRunnableWorkflow(id, { registry, scripts, checkGraph = true, use } = {}) {
  const wanted = typeof id === 'string' && id.trim() ? id.trim() : GRAPH_DEFAULT_WORKFLOW.id;
  if (wanted === AUTO_WORKFLOW_ID) return AUTO_WORKFLOW_STUB;
  refuseGoneWorkflow(wanted);
  const live = await readRunnableWorkflow(wanted, { use: use ?? (checkGraph ? 'live' : 'draft') });
  if (live) {
    if (pluginDisabled(live.origin, readPluginsLock())) {
      const plugin = live.origin.slice('plugin:'.length);
      throw Object.assign(new Error(`workflow "${wanted}" belongs to plugin "${plugin}", which is disabled; `
        + `enable the plugin (the Marketplace page, or: worca plugin enable ${plugin}) to use it`), { code: 'PLUGIN_DISABLED' });
    }
    if (checkGraph && live.version === 2) assertValidGraph(live, registry, scripts);
    return live;
  }
  const archived = await readWorkflow(wanted, { includeArchived: true });
  if (archived) {
    throw Object.assign(new Error(`workflow "${wanted}" was archived by the v2 upgrade `
      + '(v1 template, not runnable); pick a v2 pipeline or rebuild it in the Workflows view'), { code: 'ARCHIVED' });
  }
  throw workflowGone(wanted);
}

function workflowGone(id) {
  return Object.assign(new Error(`The workflow "${id}" no longer exists. Pick another one.`), { code: 'NOT_FOUND' });
}

export async function setWorkflowNodeDefaults(id, map) {
  if (id === GRAPH_DEFAULT_WORKFLOW.id) {
    throw new Error('the built-in Default workflow cannot store defaults; save a copy in the Workflows view first');
  }
  if (id === LEAN_WORKFLOW_ID) {
    throw new Error('the built-in Lean workflow cannot store defaults; save a copy in the Workflows view first');
  }
  refuseGoneWorkflow(id);
  if (id === HINDSIGHT_WORKFLOW_ID) throw new Error('the built-in Hindsight workflow cannot store defaults');
  const tpl = readRaw(id);
  if (!tpl) throw new Error(`workflow not found: ${id}`);
  const patch = map && typeof map === 'object' ? map : {};

  if (tpl.version === 2) {
    const nodes = tpl.nodes.map((node) => {
      if (!Object.prototype.hasOwnProperty.call(patch, node.id)) return node;
      const stored = node.config || {};
      const raw = patch[node.id];
      const clean = sanitizeNodeDefaults(raw, node.id) || {};
      if (raw && typeof raw === 'object' && !Object.hasOwn(raw, 'engine') && clean.model && clean.model === stored.model
        && MODEL_ENGINE_NAMES.includes(stored.engine)) clean.engine = stored.engine;
      const kept = Object.fromEntries(Object.entries(stored).filter(([k]) => !AGENT_TUNABLES.includes(k)));
      return { ...node, config: { ...kept, ...clean } };
    });
    const now = new Date().toISOString();
    tx(() => {
      snapshotBeforeWrite(id, (p) => p.graph !== JSON.stringify({ nodes, wires: tpl.wires, ...pickTemplateExtras(tpl, nodes) }), { source: 'defaults', now });
      prepare('UPDATE workflows SET graph = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify({ nodes, wires: tpl.wires, ...pickTemplateExtras(tpl, nodes) }), now, id);
    });
    return { ...tpl, nodes, updatedAt: now };
  }

  const steps = tpl.steps.map((group) => (Array.isArray(group) ? group.map((node) => {
    if (!node || typeof node !== 'object' || !Object.prototype.hasOwnProperty.call(patch, node.id)) return node;
    const { defaults, ...rest } = node;
    const clean = sanitizeNodeDefaults(patch[node.id], node.id);
    return clean ? { ...rest, defaults: clean } : rest;
  }) : group));

  const now = new Date().toISOString();
  tx(() => {
    prepare('UPDATE workflows SET steps = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(steps), now, id);
  });
  return { ...tpl, steps, updatedAt: now };
}

export async function deleteWorkflow(id) {
  refuseGoneWorkflow(id);
  if (id === GRAPH_DEFAULT_WORKFLOW.id) return false;
  if (id === AUTO_WORKFLOW_ID) return false;
  if (id === LEAN_WORKFLOW_ID) return false;
  if (id === HINDSIGHT_WORKFLOW_ID) return false;
  if (id === PR_FIX_WORKFLOW_ID) return false;
  if (!isSafeWorkflowId(id)) return false;
  getDb();
  let changed = 0;
  tx(() => {
    snapshotBeforeWrite(id, () => true, { source: 'delete' });
    changed = prepare('DELETE FROM workflows WHERE id = ?').run(id).changes;
  });
  return changed > 0;
}
function portSignature(meta) {
  return JSON.stringify({
    inputs: (meta?.inputs || []).map((p) => ({ id: p.id, type: p.type, required: p.required !== false,
      loop: !!p.loop, expands: !!p.expands })),
    outputs: (meta?.outputs || []).map((p) => ({ id: p.id, type: p.type, when: p.when || 'always' })),
    verdict: Boolean(meta?.verdict),
  });
}

const LAYER_RANK = (origin) => (origin === 'builtin' ? 0 : String(origin || '').startsWith('plugin:') ? 2 : 1);

export function workspaceVariants(registry) {
  const out = {};
  for (const meta of Object.values(registry || {})) {
    if (!meta || meta.scope !== 'workspace-only' || !meta.workspaceVariantOf) continue;
    const prev = out[meta.workspaceVariantOf];
    if (!prev || LAYER_RANK(meta.origin) < LAYER_RANK(prev.origin)) out[meta.workspaceVariantOf] = meta;
  }
  return out;
}

export function stepMeta(registry, key) {
  const meta = registry[key];
  const modelRole = meta?.modelRole || (meta?.scope === 'workspace-only' && registry[meta.workspaceVariantOf]?.modelRole);
  return modelRole ? { ...meta, modelRole } : meta;
}

function ownedPair(sel, engine, projectDir, pins = true) {
  return pickOrDrop(sel, engine, { ...harnessEnv(engine, projectDir), ...(pins ? { envOf: (h) => harnessEnv(h, projectDir) } : { dropPins: true }) });
}

function harnessEnv(engine, projectDir) {
  return { runs: engineRuns(engine, projectDir), efforts: effortsForEngine(engine), effortOn };
}

const engineRuns = (engine, projectDir) => (m) => !!modelForEngine(m, engine, { projectDir: projectDir || null });

export function graphNeedsRepo(tpl, registry) {
  const nodes = Array.isArray(tpl?.nodes) ? tpl.nodes : [];
  return nodes.some((n) => n?.kind === 'agent' && registry?.[n.key]?.needsRepo === true);
}

export async function workflowNeedsRepo(workflowId, { registry = loadAgentRegistry() } = {}) {
  if (capabilitiesOf(workflowId).decidesTopology) return false;
  return graphNeedsRepo(await readWorkflow(workflowId), registry);
}

export async function resolveGraph(projectDir, workflowId, registry, agentsDir = DEFAULT_AGENTS_DIR, opts = {}) {
  if (capabilitiesOf(workflowId).decidesTopology) {
    throw new Error('the Auto workflow is decided per run; resolveGraph needs the adopted workflow id');
  }
  refuseGoneWorkflow(workflowId);
  const stored = await readRunnableWorkflow(workflowId, { use: opts.use ?? 'live' });
  if (!stored) throw new Error(`The workflow "${workflowId}" no longer exists. Pick another one.`);
  if (stored.version !== 2) throw new Error('template is not a graph; runs on the v1 engine');
  const reg = registry && typeof registry === 'object' ? registry : {};
  const scripts = opts.scripts && typeof opts.scripts === 'object' ? opts.scripts : loadScriptRegistry({ agentKeys: Object.keys(reg) });
  const tpl = structuredClone(stored);
  const isWorkspace = !!opts.isWorkspace;
  const variants = isWorkspace ? workspaceVariants(reg) : {};
  const ignore = !!opts.ignoreProjectOverrides;
  const runCfg = ignore ? { nodes: {}, wires: {} } : await resolveRunConfig(projectDir, workflowId);
  const over = opts.overlay && typeof opts.overlay === 'object' ? opts.overlay : {};
  const mergeMaps = (base, extra) => {
    const out = { ...base };
    for (const [id, sel] of Object.entries(extra && typeof extra === 'object' ? extra : {})) {
      if (sel && typeof sel === 'object') out[id] = overPick(out[id], sel);
    }
    return out;
  };
  const nodeCfg = mergeMaps(runCfg.nodes, over.nodes);
  const wireCfg = mergeMaps(runCfg.wires, over.wires);
  const stepsCfg = (!ignore && capabilitiesOf(workflowId).takesRoleSteps && projectDir) ? (await readConfig(projectDir)).steps : {};
  const firstDefined = (...vals) => vals.find((v) => v !== undefined);
  const engine = MODEL_ENGINES.includes(opts.engine) ? opts.engine : 'claude';
  const slotDefaults = ignore ? {} : stepSlotDefaults(engine, { projectDir: projectDir || null, workspace: isWorkspace });
  const owned = (selection) => ownedPair(selection, engine, projectDir, !ignore);
  const runModel = typeof opts.runModel === 'string' && opts.runModel.trim() ? opts.runModel.trim() : null;
  const { roles: projectRoleSet } = ignore || runModel ? { roles: undefined } : await projectRolesFor(engine, isWorkspace ? null : projectDir);
  const roleFor = async (authored, meta, { floor = true } = {}) => {
    if (runModel) return NO_PICK;
    const role = roleOf(`steps.${authored}`, { name: meta?.displayName || '', modelRole: meta?.modelRole });
    const floorAuth = async () => (engine === 'claude' ? authState() : 'unknown');
    const step = { key: authored, name: meta?.displayName || '', modelRole: meta?.modelRole };
    let hit = ignore ? null : stepRolePick(engine, step, { ...(projectRoleSet ? { roles: projectRoleSet } : {}), floor: false });
    if (hit?.kind === 'cli-decides') return { ...NO_PICK, kind: 'cli-decides' };
    if (hit) return { ...owned(hit), raw: hit, kind: 'role' };
    if (!floor) return NO_PICK;
    hit = ignore ? roleDefaultFor(engine, role, { claudeAuth: await floorAuth() })
      : stepRolePick(engine, step, { ...(projectRoleSet ? { roles: projectRoleSet } : {}), claudeAuth: await floorAuth() });
    if (!hit) return NO_PICK;
    const o = owned(hit);
    return o.pick.model ? { ...o, kind: 'worca-default' } : NO_PICK;
  };
  const pair = opts.agentPair && typeof opts.agentPair.model === 'string' && opts.agentPair.model.trim()
    ? {
      model: opts.agentPair.model.trim(),
      effort: typeof opts.agentPair.effort === 'string' && opts.agentPair.effort ? opts.agentPair.effort : undefined,
    }
    : null;
  const subPin = opts.subagentPin && SUBAGENT_MODELS.includes(opts.subagentPin.model)
    ? { model: opts.subagentPin.model, effort: EFFORTS.includes(opts.subagentPin.effort) ? opts.subagentPin.effort : '' }
    : null;
  let authP = null;
  const authState = () => (authP ||= typeof opts.claudeAuth === 'function'
    ? Promise.resolve().then(opts.claudeAuth).then((r) => r?.state || 'unknown', () => 'unknown')
    : Promise.resolve('unknown'));
  const signInNeeds = new Map();
  const ownAuth = (m) => { try { return !!claudeAuthFromEnv(resolveModelEnv(m) || {}); } catch { return false; } };
  const needsSignIn = (id, harness = engine) => {
    if (harness !== 'claude') return false;
    if (!signInNeeds.has(id)) {
      signInNeeds.set(id, needsClaudeSignIn(id, {
        connection: (m) => modelConnection(m, { projectDir: projectDir || null }), routed: (m) => modelHasBaseUrlRouting(m) || ownAuth(m),
      }));
    }
    return signInNeeds.get(id);
  };
  const signedOutFor = async (id, harness = engine) => needsSignIn(id, harness) && (await authState()) === 'signed-out';
  const factorySource = isReservedWorkflowId(stored.id) ? 'template' : 'default';
  const secondOpinionSlot = ignore ? null : cleanPick(utilityModelFor(engine, 'secondOpinion', { projectDir: projectDir || null }));
  let catalogRows = null;
  const effortsOf = async (model, harness = engine) => {
    catalogRows ||= await listModels(projectDir || '');
    const row = model ? catalogRows.find((m) => m.id === model) : null;
    return Array.isArray(row?.efforts) && row.efforts.length ? row.efforts : effortsForEngine(harness);
  };
  const named = (v) => typeof v === 'string' && v.trim() !== '';
  const factoryNotes = [];
  const sourceOf = {};

  const nodes = {};
  const agentsByKey = {};
  const agentKeys = new Set();
  const scriptsByKey = {};
  const scriptKeys = new Set();
  for (const node of Array.isArray(tpl.nodes) ? tpl.nodes : []) {
    if (node.kind === 'script') {
      const meta = scripts[node.key];
      if (!meta) throw new Error(`unknown script "${node.key}"; no such key in the registry`);
      if (meta.placeable === false && !isReservedWorkflowId(stored.id)) throw new Error(`script "${node.key}" declares placeable: false and cannot be a graph node`);
      nodes[node.id] = scriptNodeCtx(node, meta);
      scriptsByKey[node.key] = meta;
      scriptKeys.add(node.key);
      continue;
    }
    if (node.kind !== 'agent') {
      nodes[node.id] = { nodeId: node.id, kind: node.kind, key: null, config: { ...(node.config || {}) } };
      continue;
    }
    const authored = node.key;
    const key = variants[authored]?.key || authored;
    if (key !== authored) node.key = key;
    const meta = stepMeta(reg, key);
    if (!meta && goneStepText(key)) throw goneError(goneStepText(key), 'GONE_STEP');
    if (!meta) throw new Error(`unknown agent "${key}"; no such key in the registry`);
    if (!Array.isArray(meta.inputs) || !Array.isArray(meta.outputs)) {
      throw new Error(`agent "${key}" has no v2 ports; port its sidecar to metaVersion 2`);
    }
    if (meta.placeable === false && !isReservedWorkflowId(stored.id)) throw new Error(`agent "${key}" declares placeable: false and cannot be a graph node`);
    if (key !== authored && portSignature(meta) !== portSignature(reg[authored] || {})) {
      throw new Error(`workspace variant "${key}" does not match the port signature of "${authored}"`);
    }
    const { prompt, tools } = await loadAgentFile(agentsDir, meta.agentFile ?? null, meta.agentPath ?? null);
    const sel = nodeCfg[node.id] || {};
    const legacy = stepsCfg[authored] || {};
    const cfg = node.config && typeof node.config === 'object' ? node.config : {};
    const rr = roleReviewOf(cfg);
    const np = await resolveNodePick({
      nodeId: node.id, authored, name: meta?.displayName || '', sel, over: over.nodes?.[node.id], legacy, slot: slotDefaults[authored], cfg, roleReview: rr,
      pair, runModel, auto: ignore, engine, factorySource, owned, signedOutFor, roleFor: (o) => roleFor(authored, meta, o),
      intentEffort: opts.fillIntents !== true ? null : ({ model, engine: harness }) => intentEffortFor({
        agentKey: authored, name: meta?.displayName || '', modelRole: meta?.modelRole, model, engine: harness, efforts: () => effortsOf(model, harness),
      }),
    });
    const { model: nodeModel, effort: nodeEffort, engine: nodeEngine, config: cfgEff } = np;
    if (np.factoryNote) factoryNotes.push(np.factoryNote);
    const spec = pair ? null : rr;
    const fr = spec ? factoryRolePick(spec) : null;
    const overRoles = over.nodes?.[node.id]?.roles;
    const projectRoles = runCfg.nodes?.[node.id]?.roles;
    let specRoles = spec?.roles;
    let roleDropped = false;
    let factoryRole = null;
    if (fr) {
      const authoredRole = spec.roles.find((r) => r.key === fr.roleKey);
      if (!named(authoredRole.model) && !named(authoredRole.effort)) {
        const byKey = (map) => (map && typeof map === 'object' && Object.hasOwn(map, fr.roleKey) ? cleanPick(map[fr.roleKey]) : null);
        const higher = !!(byKey(overRoles) || byKey(projectRoles) || secondOpinionSlot);
        if (!higher && await signedOutFor(fr.pick.model, nodeEngine)) roleDropped = true;
        else {
          specRoles = spec.roles.map((r) => (r.key === fr.roleKey ? { ...r, ...fr.pick } : r));
          factoryRole = fr.roleKey;
        }
      }
    }
    const rolePicks = spec ? resolveRolePicks({
      roles: specRoles, overlay: overRoles, project: projectRoles,
      slot: fr && secondOpinionSlot ? { [fr.roleKey]: secondOpinionSlot } : undefined,
      engine: nodeEngine, ...harnessEnv(nodeEngine, projectDir),
      ...(ignore ? { dropPins: true } : { envOf: (h) => harnessEnv(h, projectDir) }),
    }) : null;
    if (factoryRole && factorySource === 'default' && rolePicks[factoryRole]?.source === 'template') rolePicks[factoryRole].source = 'default';
    if (roleDropped && !rolePicks[fr.roleKey]) {
      const eff = variedEffort(await effortsOf(nodeModel ?? runModel), nodeEffort);
      rolePicks[fr.roleKey] = { ...(eff ? { effort: eff } : {}), source: 'default', wanted: fr.pick };
      factoryNotes.push({ setting: fr.setting, nodeId: node.id, role: fr.roleKey, wanted: fr.pick, used: { model: nodeModel ?? runModel, effort: eff } });
    }
    sourceOf[node.id] = { model: np.source, ...(np.modelRole ? { modelRole: np.modelRole } : {}), factoryRole };
    nodes[node.id] = {
      nodeId: node.id,
      kind: 'agent',
      key,
      authoredKey: authored,
      meta,
      runnerType: meta.runnerType || 'producer',
      agentFile: meta.agentFile ?? null,
      agentPrompt: prompt,
      promptHints: typeof meta.promptHints === 'string' ? meta.promptHints : '',
      tools,
      config: { ...cfg },
      model: nodeModel,
      effort: nodeEffort,
      engine: nodeEngine,
      ...(np.pinned ? { pinned: true } : {}),
      modelSource: sourceOf[node.id].model,
      fanOut: isWorkspace && meta.workspaceFanOut
        ? true
        : !!firstDefined(sel.fanOut, legacy.fanOut, cfg.fanOut, meta.fanOut, false),
      subagentModel: subPin ? subPin.model : (firstDefined(
        validSubagentModel(sel.subagentModel), validSubagentModel(legacy.subagentModel),
        validSubagentModel(cfgEff.subagentModel), '') || ''),
      subagentEffort: subPin ? subPin.effort : (EFFORTS.includes(cfgEff.subagentEffort) ? cfgEff.subagentEffort : ''),
      askQuestions: !meta.asksQuestions
        ? false
        : (meta.questionsLocked
          ? !!meta.questionsDefault
          : !!firstDefined(sel.askQuestions, legacy.askQuestions, cfg.askQuestions, meta.questionsDefault, false)),
      awaitAll: !!cfg.awaitAll,
      ...(rolePicks && Object.keys(rolePicks).length ? { roles: rolePicks } : {}),
      ...(np.wanted ? { wanted: np.wanted } : {}),
    };
    agentsByKey[key] = meta;
    agentKeys.add(key);
  }

  const keyCount = new Map();
  for (const nc of Object.values(nodes)) if (KEYED_KINDS.includes(nc.kind)) keyCount.set(nc.key, (keyCount.get(nc.key) || 0) + 1);
  for (const nc of Object.values(nodes)) if (KEYED_KINDS.includes(nc.kind)) nc.duplicateKey = (keyCount.get(nc.key) || 0) > 1;

  const portsFn = registryPortsFn(agentsByKey, scriptsByKey);
  const loops = classifyLoops(tpl, portsFn);
  const { loopWireIds } = loops;
  const wires = {};
  for (const w of Array.isArray(tpl.wires) ? tpl.wires : []) {
    if (!loopWireIds.has(w.id)) continue;
    const raw = Number(wireCfg[w.id]?.maxCycles ?? w.config?.maxCycles);
    wires[w.id] = { maxCycles: Number.isInteger(raw) && raw >= 1 ? raw : DEFAULT_MAX_CYCLES };
  }
  const signInBlocked = [];
  {
    const candidates = [];
    for (const nc of Object.values(nodes)) {
      if (nc.kind !== 'agent') continue;
      const src = sourceOf[nc.nodeId] || {};
      const node = nc.meta?.displayName || nc.key;
      if (nc.model && src.model !== 'factory' && needsSignIn(nc.model, nc.engine)) {
        candidates.push({ nodeId: nc.nodeId, node, model: nc.model, source: src.model, ...(src.modelRole ? { modelRole: src.modelRole } : {}) });
      }
      const spec = nc.roles ? roleReviewOf(nc.config) : null;
      for (const [key, rec] of Object.entries(nc.roles || {})) {
        if (!rec.model || (key === src.factoryRole && (rec.source === 'template' || rec.source === 'default')) || !needsSignIn(rec.model, rec.engine || nc.engine)) continue;
        const label = spec?.roles.find((r) => r.key === key)?.label || key;
        candidates.push({ nodeId: nc.nodeId, node, role: label, model: rec.model, source: rec.source });
      }
    }
    if (runModel && needsSignIn(runModel)) candidates.push({ model: runModel, source: 'runModel' });
    if (candidates.length && (await authState()) === 'signed-out') signInBlocked.push(...candidates);
  }
  const roleUnset = [];
  if (!ignore) {
    const empty = Object.values(nodes).filter((nc) => nc.kind === 'agent' && (nc.engine || engine) === 'claude' && !nc.model && nc.modelSource === null);
    if (empty.length && (await authState()) === 'signed-out') {
      for (const nc of empty) {
        roleUnset.push({ nodeId: nc.nodeId, node: nc.meta?.displayName || nc.key, role: roleOf(`steps.${nc.authoredKey || nc.key}`, { name: nc.meta?.displayName || '', modelRole: nc.meta?.modelRole }) });
      }
    }
  }
  const authSeen = authP ? await authP : 'unknown';
  return {
    template: tpl, ports: portsFn, loops, nodes, wires, agentsByKey, agentKeys, scriptsByKey, scriptKeys,
    ...(factoryNotes.length ? { factoryNotes } : {}), ...(signInBlocked.length ? { signInBlocked } : {}), ...(roleUnset.length ? { roleUnset } : {}),
    ...(authSeen === 'unknown' ? {} : { claudeAuth: authSeen }),
    ...(Number.isInteger(stored.versionNo) ? { versionNo: stored.versionNo } : {}),
  };
}

