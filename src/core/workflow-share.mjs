import { listModels } from './config.mjs';
import { runsOn, pickEffortsOn } from '../shared/connections.mjs';
import { MODEL_ENGINE_NAMES, engineLabel } from '../shared/engine-switch.mjs';
import { ALL_EFFORTS, subagentModelIssue } from './model-env.mjs';
import { loadAgentRegistry, DEFAULT_AGENTS_DIR } from './agent-registry.mjs';
import { loadScriptRegistry } from './script-registry.mjs';
import { registryPortsFn } from './graph/registry-ports.mjs';
import { validateGraph, blocksSaving, AGENT_TUNABLES } from '../shared/graph/validate.mjs';
import { effectiveScriptParams, CONFIRM_PARAM_TYPES } from '../shared/graph/script-meta.mjs';
import { pickTemplateExtras } from '../shared/graph/template.mjs';
import { NOT_SHARED_TEXT, capabilitiesOf, goneWorkflowText } from '../shared/workflow-capabilities.mjs';
import { readWorkflow, runnableOf, writeGraphWorkflow } from './workflows.mjs';

export const SUFFIX_CAP = 20;

function err(message, code, extra = {}) { return Object.assign(new Error(message), { code, ...extra }); }

export const SCRIPT_IMPORT_NOTICE = "These commands run on this machine with worca's privileges when the workflow runs.";

export function listScriptNodes(graph, scripts) {
  const out = [];
  for (const n of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    if (!n || n.kind !== 'script' || !n.key) continue;
    const meta = scripts?.[n.key];
    if (!meta) continue;
    const values = effectiveScriptParams(meta, n.config);
    const params = {};
    for (const p of meta.params || []) {
      if (CONFIRM_PARAM_TYPES.includes(p.type) && typeof values[p.id] === 'string') params[p.id] = values[p.id];
    }
    if (Object.keys(params).length) out.push({ nodeId: n.id, key: n.key, displayName: meta.displayName || n.key, runtime: meta.runtime, params });
  }
  return out;
}

function scriptValueRows(list) {
  const rows = [];
  for (const n of Array.isArray(list) ? list : []) {
    const params = n && typeof n === 'object' && n.params && typeof n.params === 'object' && !Array.isArray(n.params) ? n.params : {};
    for (const [id, value] of Object.entries(params)) {
      rows.push(JSON.stringify([typeof n.nodeId === 'string' ? n.nodeId : null, id, typeof value === 'string' ? value : null]));
    }
  }
  return rows.sort().join('\n');
}

export function scriptNodesConfirmed(shown, derived) {
  return Array.isArray(shown) && scriptValueRows(shown) === scriptValueRows(derived);
}

export function formatScriptNodes(list) {
  const lines = [SCRIPT_IMPORT_NOTICE];
  for (const n of list) {
    for (const [id, value] of Object.entries(n.params)) {
      lines.push(`- ${n.displayName} (${n.nodeId}, ${n.runtime}) ${id}:`);
      for (const l of String(value).split('\n')) lines.push(`    ${l}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function nodeDefaultsError(raw, models, where) {
  if (raw == null) return '';
  if (typeof raw !== 'object' || Array.isArray(raw)) return `defaults for ${where} must be an object`;
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  const effort = typeof raw.effort === 'string' ? raw.effort.trim() : '';
  const entry = model ? models.find((m) => m.id === model) : null;
  if (model && !entry) return `unknown model "${model}"`;
  const subIssue = subagentModelIssue(raw.subagentModel);
  if (subIssue) return subIssue;
  const engine = raw.engine === undefined || raw.engine === null || raw.engine === '' ? null : raw.engine;
  if (engine !== null) {
    if (typeof engine !== 'string') return 'engine must be a string';
    if (!MODEL_ENGINE_NAMES.includes(engine)) return `unknown harness "${engine.slice(0, 32)}"`;
    if (!model) return 'select a model before choosing a harness';
    if (!runsOn(entry, engine)) return `model "${model}" does not run on ${engineLabel(engine)}`;
  }
  if (!effort) return '';
  if (!ALL_EFFORTS.includes(effort)) return `unknown effort "${effort}"`;
  if (!entry) return 'select a model before choosing an effort';
  const efforts = engine ? pickEffortsOn(entry, engine) : entry.efforts;
  if (!efforts.includes(effort)) return `model "${model}" does not support effort "${effort}"`;
  return '';
}

export function isExportUse(use) { return use === 'draft' || (Number.isInteger(use) && use > 0); }

export function exportContentOf(row, use = 'draft') {
  if (!isExportUse(use)) throw err(`use must be 'draft' or a version number, not ${JSON.stringify(use)}`, 'BAD_REQUEST');
  if (capabilitiesOf(row?.id).scansRuns) throw err(NOT_SHARED_TEXT, 'UNSUPPORTED');
  return runnableOf(row, { use });
}

export async function exportGraphJson(id, { use = 'draft' } = {}) {
  const gone = goneWorkflowText(id);
  if (gone) throw err(gone, 'GONE');
  const tpl = exportContentOf(await readWorkflow(id), use);
  if (!tpl) throw err(`workflow not found: ${id}`, 'NOT_FOUND');
  if (tpl.auto) throw err('the Auto entry has no graph to export; it is decided per run', 'UNSUPPORTED');
  if (tpl.version !== 2) {
    throw err(`workflow ${id} is a v1 template; open and save it in the Workflows view first`, 'UNSUPPORTED');
  }
  const out = {
    version: 2,
    name: tpl.name,
    domain: tpl.domain || 'general',
    nodes: Array.isArray(tpl.nodes) ? tpl.nodes : [],
    wires: Array.isArray(tpl.wires) ? tpl.wires : [],
  };
  Object.assign(out, pickTemplateExtras(tpl, out.nodes));
  return out;
}

export function workflowFileSlug(id) {
  const stem = String(id || '').replace(/^wf_/, '');
  return stem.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'workflow';
}

export function summarizeUnknownAgents(errors) {
  const gone = (errors || []).find((e) => e?.gone)?.message;
  const keys = [];
  for (const e of errors || []) {
    if (e?.code !== 'V4') continue;
    const m = /unknown agent "([^"]+)"/.exec(String(e.message || ''));
    if (m && !keys.includes(m[1])) keys.push(m[1]);
  }
  if (!keys.length) return gone ?? null;
  const missing = `this workflow references ${keys.length} agent${keys.length === 1 ? '' : 's'} not installed here `
    + `(${keys.join(', ')}); ask its author to share it as a plugin `
    + '(worca workflow export <id> --format plugin), which bundles them';
  return gone ? `${gone} ${missing}` : missing;
}

function prepareGraph(body, { keepId, name }) {
  if (Number(body?.version) !== 2) {
    throw err('v1 pipeline templates are no longer accepted; save a graph (version 2)', 'BAD_REQUEST');
  }
  const override = typeof name === 'string' ? name.trim() : '';
  const graph = {
    id: keepId && typeof body.id === 'string' ? body.id : undefined,
    name: override || (typeof body.name === 'string' ? body.name.trim() : ''),
    domain: typeof body.domain === 'string' ? body.domain : undefined,
    nodes: Array.isArray(body.nodes) ? body.nodes : [],
    wires: Array.isArray(body.wires) ? body.wires : [],
    ...pickTemplateExtras(body, Array.isArray(body.nodes) ? body.nodes : []),
  };
  if (!graph.name) throw err('name is required', 'BAD_REQUEST');
  return graph;
}

async function validateForSave(graph, { registry, scripts, agentsDir }) {
  const models = await listModels('');
  for (const n of graph.nodes) {
    if (!n || n.kind !== 'agent' || !n.config || typeof n.config !== 'object') continue;
    const picked = Object.fromEntries(AGENT_TUNABLES.filter((k) => k in n.config).map((k) => [k, n.config[k]]));
    const bad = nodeDefaultsError(picked, models, `node "${n.id}"`);
    if (bad) throw err(bad, 'BAD_REQUEST');
  }
  const reg = registry || loadAgentRegistry(agentsDir || DEFAULT_AGENTS_DIR);
  const scr = scripts && typeof scripts === 'object' ? scripts : loadScriptRegistry({ agentKeys: Object.keys(reg) });
  const report = validateGraph({ ...graph, version: 2 }, registryPortsFn(reg, scr));
  const errors = report.errors.filter(blocksSaving);
  const warnings = [...report.errors.filter((e) => !blocksSaving(e)), ...report.warnings];
  if (errors.length) throw err('invalid graph', 'INVALID_GRAPH', { errors, warnings, summary: summarizeUnknownAgents(errors) });
  return { warnings, scripts: scr };
}

export async function saveGraphWorkflow(body, { registry, agentsDir, origin = null, confirmScripts = false, acceptScripts = null, revision = null } = {}) {
  const graph = prepareGraph(body || {}, { keepId: true });
  const { warnings, scripts } = await validateForSave(graph, { registry, agentsDir });
  if (confirmScripts === true) {
    const scriptNodes = listScriptNodes(graph, scripts);
    if (scriptNodes.length && !scriptNodesConfirmed(acceptScripts, scriptNodes)) {
      throw err(`this workflow runs commands on this machine (${scriptNodes.map((n) => `${n.displayName} · ${n.nodeId}`).join(', ')}); review them on the card, then save again`,
        'SCRIPTS_UNCONFIRMED', { scriptNodes });
    }
  }
  const workflow = await writeGraphWorkflow(typeof origin === 'string' && origin ? { ...graph, origin } : graph, {
    rejectCollision: true,
    ...(revision && typeof revision === 'object' ? { revisionSource: revision.source, by: revision.by ?? null } : {}),
  });
  return { workflow, warnings };
}

const SUFFIX_RE = /\s\((\d+)\)$/;

export async function importGraphWorkflow(body, { name, registry, scripts, agentsDir, dryRun = false, acceptScripts = false } = {}) {
  const graph = prepareGraph(body || {}, { keepId: false, name });
  const { warnings, scripts: scr } = await validateForSave(graph, { registry, scripts, agentsDir });
  const scriptNodes = listScriptNodes(graph, scr);
  const requestedName = graph.name;
  if (dryRun) return { workflow: null, warnings, requestedName, renamed: false, scriptNodes };
  if (scriptNodes.length && acceptScripts !== true) {
    throw err(`this workflow runs commands on this machine (${scriptNodes.map((n) => `${n.displayName} · ${n.nodeId}`).join(', ')}); review them, then import again with the scripts accepted`,
      'SCRIPTS_UNCONFIRMED', { scriptNodes });
  }
  const m = SUFFIX_RE.exec(requestedName);
  const base = m ? requestedName.slice(0, m.index) : requestedName;
  let n = m ? Number(m[1]) : 1;
  let candidate = requestedName;
  for (let attempt = 0; attempt <= SUFFIX_CAP; attempt++) {
    try {
      const workflow = await writeGraphWorkflow({ ...graph, name: candidate }, { rejectCollision: true });
      return { workflow, warnings, requestedName, renamed: candidate !== requestedName, scriptNodes };
    } catch (e) {
      if (e?.code === 'RESERVED_NAME') {
        throw err(`${e.message} (pass a different name to import it)`, 'RESERVED_NAME');
      }
      if (e?.code !== 'ID_TAKEN') throw e;
      n += 1;
      candidate = `${base} (${n})`;
    }
  }
  throw err(`could not find a free name for "${requestedName}" after ${SUFFIX_CAP} tries; pass --name`, 'ID_TAKEN');
}
