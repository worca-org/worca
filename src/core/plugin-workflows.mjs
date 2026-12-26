import { readdirSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';

import { getDb, prepare, tx } from './db.mjs';
import { slugify } from '../shared/slug.mjs';
import { loadAgentRegistry } from './agent-registry.mjs';
import { loadScriptRegistry } from './script-registry.mjs';
import { registryPortsFn } from './graph/registry-ports.mjs';
import { validateGraph } from '../shared/graph/validate.mjs';
import { pickTemplateExtras } from '../shared/graph/template.mjs';
import { NOT_GRAPH_V2 } from './plugin-manifest.mjs';
import { pluginCurrentDir } from './plugins-lock.mjs';

export class ReferencedError extends Error {
  constructor(message, references) {
    super(message);
    this.name = 'ReferencedError';
    this.references = references;
    this.status = 409;
    this.expose = true;
  }
  get extra() { return { references: this.references || [] }; }
}

const DOMAIN_RE = /^[a-z][a-z0-9-]{0,31}$/;
const normDomain = (raw) => {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return DOMAIN_RE.test(v) ? v : 'general';
};

export function readPluginWorkflows(name, versionDir, { registry = null, scripts = null, quiet = false } = {}) {
  const origin = `plugin:${name}`;
  const dir = join(versionDir, 'workflows');
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch {}
  const ready = [];
  const skipped = [];
  if (!files.length) return { ready, skipped };
  const reg = registry || loadAgentRegistry();
  const portsFn = registryPortsFn(reg, scripts || loadScriptRegistry({ agentKeys: Object.keys(reg) }));
  const warn = (msg) => { if (!quiet) console.warn(msg); };
  const skip = (f, errors) => {
    skipped.push({ file: f, errors });
    warn(`[plugin-workflows] ${name}/${f}: invalid template; skipped (${errors.join('; ')})`);
  };
  for (const f of files) {
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch (err) {
      skipped.push({ file: f, errors: [`unreadable JSON: ${err.message}`] });
      warn(`[plugin-workflows] ${name}/${f}: unreadable JSON; skipped`);
      continue;
    }
    if (Number(raw?.version) !== 2) { skip(f, [NOT_GRAPH_V2]); continue; }
    const id = `wfp_${name}_${slugify(basename(f, '.json'))}`;
    const rowName = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : basename(f, '.json');
    const domain = normDomain(raw.domain);
    const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
    const wires = Array.isArray(raw.wires) ? raw.wires : [];
    const extras = pickTemplateExtras(raw, nodes);
    const { errors, warnings } = validateGraph({ id, name: rowName, version: 2, domain, nodes, wires, ...extras }, portsFn);
    if (errors.length) { skip(f, errors.map((e) => `${e.code}: ${e.message}`)); continue; }
    for (const w of warnings) warn(`[plugin-workflows] ${name}/${f}: ${w.code}: ${w.message}`);
    const graph = { nodes, wires, ...extras };
    ready.push({ file: f, id, rowName, domain, graph, origin });
  }
  return { ready, skipped };
}

export async function importPluginWorkflows(name, versionDir) {
  const { ready, skipped } = readPluginWorkflows(name, versionDir);
  const imported = [];
  if (!ready.length && !skipped.length) return { imported, skipped };
  getDb();
  const now = new Date().toISOString();
  for (const r of ready) {
    tx(() => {
      prepare(`
        INSERT INTO workflows (id, name, version, domain, graph, steps, feedbacks, origin, created_at, updated_at, archived_at)
        VALUES (?, ?, 2, ?, ?, '[]', '[]', ?, ?, ?, NULL)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, version = 2, domain = excluded.domain,
          graph = excluded.graph, steps = '[]', feedbacks = '[]',
          origin = excluded.origin, updated_at = excluded.updated_at,
          archived_at = NULL
      `).run(r.id, r.rowName, r.domain, JSON.stringify(r.graph), r.origin, now, now);
    });
    imported.push(r.id);
  }
  return { imported, skipped };
}

export function pluginWorkflowPins(name) {
  getDb();
  const names = new Map(prepare('SELECT id, name FROM workflows WHERE origin = ?').all(`plugin:${name}`).map((r) => [r.id, r.name]));
  if (!names.size) return [];
  const projectName = (key) => prepare('SELECT name FROM projects WHERE key = ?').get(key)?.name ?? null;
  const pins = [];
  for (const cfg of prepare('SELECT project_key, active_workflow_id FROM project_config WHERE active_workflow_id IS NOT NULL').all()) {
    if (!names.has(cfg.active_workflow_id)) continue;
    pins.push({ kind: 'active-workflow', workflowId: cfg.active_workflow_id, workflowName: names.get(cfg.active_workflow_id),
      projectKey: cfg.project_key, projectName: projectName(cfg.project_key), pipelineId: null, pipelineTitle: null });
  }
  for (const p of prepare('SELECT id, project_key, title, resume_point FROM pipelines WHERE resume_point IS NOT NULL AND archived_at IS NULL').all()) {
    let rp = null;
    try { rp = JSON.parse(p.resume_point); } catch {}
    if (!rp || !names.has(rp.workflowId)) continue;
    pins.push({ kind: 'paused-run', workflowId: rp.workflowId, workflowName: names.get(rp.workflowId),
      projectKey: p.project_key, projectName: projectName(p.project_key), pipelineId: p.id, pipelineTitle: p.title || null });
  }
  return pins;
}

// Why: An interrupted run can resume as well as a paused one, so its template must stay too.
export async function removePluginWorkflows(name) {
  const origin = `plugin:${name}`;
  getDb();
  const rows = prepare('SELECT id FROM workflows WHERE origin = ?').all(origin);
  if (!rows.length) return { removed: [] };
  const references = pluginWorkflowPins(name).map((p) => ({
    workflowId: p.workflowId,
    referencedBy: [p.kind === 'active-workflow' ? `project_config ${p.projectKey}` : `pipeline ${p.pipelineId}`],
  }));
  if (references.length) {
    const lines = references.map((r) => `  - ${r.workflowId} (referenced by ${r.referencedBy.join(', ')})`);
    throw new ReferencedError(
      `cannot remove workflows of plugin "${name}"; still referenced:\n${lines.join('\n')}`,
      references,
    );
  }
  tx(() => { prepare('DELETE FROM workflows WHERE origin = ?').run(origin); });
  return { removed: rows.map((r) => r.id) };
}

function shippedKeys(name, subdir) {
  const keys = new Set();
  try {
    const dir = join(pluginCurrentDir(name), subdir);
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.meta.json')) continue;
      try {
        const k = JSON.parse(readFileSync(join(dir, f), 'utf8'))?.key;
        if (typeof k === 'string' && k.trim()) keys.add(k.trim());
      // Why: One damaged sidecar must not end the loop: the keys after it would lose their guard.
      } catch {}
    }
  } catch { return keys; }
  return keys;
}

function foreignWorkflowRows(name) {
  getDb();
  return prepare('SELECT id, name, steps, graph FROM workflows WHERE origin IS NULL OR origin != ?')
    .all(`plugin:${name}`);
}

export function referencedPluginAgents(name) {
  const keys = shippedKeys(name, 'agents');
  if (!keys.size) return [];
  const out = [];
  for (const row of foreignWorkflowRows(name)) {
    const found = new Set();
    let steps;
    try { steps = JSON.parse(row.steps); } catch { steps = null; }
    for (const group of Array.isArray(steps) ? steps : []) {
      for (const node of Array.isArray(group) ? group : []) if (node && keys.has(node.key)) found.add(node.key);
    }
    let graph;
    try { graph = JSON.parse(row.graph || 'null'); } catch { graph = null; }
    for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
      if (node && node.kind === 'agent' && keys.has(node.key)) found.add(node.key);
    }
    if (found.size) out.push({ workflowId: row.id, name: row.name, keys: [...found].sort() });
  }
  return out;
}

export function referencedPluginScripts(name) {
  const keys = shippedKeys(name, 'scripts');
  if (!keys.size) return [];
  let live = {};
  try { live = loadScriptRegistry(); } catch { live = {}; }
  for (const k of [...keys]) {
    const held = Object.hasOwn(live, k) ? live[k] : null;
    if (held && held.origin !== `plugin:${name}`) keys.delete(k);
  }
  if (!keys.size) return [];
  const out = [];
  for (const row of foreignWorkflowRows(name)) {
    const found = new Set();
    let graph;
    try { graph = JSON.parse(row.graph || 'null'); } catch { graph = null; }
    for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
      if (node && node.kind === 'script' && keys.has(node.key)) found.add(node.key);
    }
    if (found.size) out.push({ workflowId: row.id, name: row.name, keys: [...found].sort() });
  }
  return out;
}
