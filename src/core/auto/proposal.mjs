import { buildGraphManifest } from '../../shared/graph/manifest.mjs';
import { cleanText } from '../../shared/graph/assemble.mjs';
import { slugify } from '../../shared/slug.mjs';
import { GRAPH_DEFAULT_WORKFLOW, AUTO_WORKFLOW_ID, MEMORY_DEFRAG_WORKFLOW_ID, workspaceVariants } from '../workflows.mjs';

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export function remapTunables(tunables, nodeMap) {
  const out = {};
  for (const [id, sel] of Object.entries(tunables || {})) {
    const to = nodeMap?.get?.(id);
    if (to) out[to] = { ...sel };
  }
  return out;
}

export function buildProposal({ round, shape, template, match = null, tunables = {}, registry = {}, scripts = {}, models = [], warnings = [], costUsd = 0, fingerprint = '', ignoredProjectOverrides = false, isWorkspace = false, members = [] }) {
  const name = shape?.name || template?.name || 'Auto workflow';
  const variants = isWorkspace ? workspaceVariants(registry) : {};
  const agentsByKey = {};
  for (const n of template.nodes || []) if (n.kind === 'agent' && registry[n.key]) agentsByKey[n.key] = registry[n.key];
  const nodes = {};
  const overlays = {};
  for (const n of template.nodes || []) {
    if (n.kind !== 'agent') continue;
    const meta = registry[n.key] || {};
    const variant = variants[n.key] || null;
    const runs = variant || meta;
    const fanOutLocked = isWorkspace && !!runs.workspaceFanOut;
    const cfg = n.config || {};
    const t = tunables[n.id] || {};
    const effort = t.effort ?? (t.model ? '' : (cfg.effort ?? ''));
    overlays[n.id] = t.model && t.effort === undefined ? { ...t, effort: '' } : { ...t };
    const asks = !!meta.asksQuestions;
    nodes[n.id] = {
      key: n.key,
      ...(variant ? { runKey: variant.key } : {}),
      label: runs.displayName || (variant ? variant.key : n.key),
      model: t.model ?? cfg.model ?? '',
      effort,
      fanOut: fanOutLocked ? true : !!(t.fanOut ?? cfg.fanOut ?? meta.fanOut ?? false),
      askQuestions: asks ? (meta.questionsLocked ? !!meta.questionsDefault : !!(t.askQuestions ?? cfg.askQuestions ?? meta.questionsDefault ?? false)) : false,
      asksQuestions: asks,
      questionsLocked: asks && !!meta.questionsLocked,
      canFanOut: !!meta.fanOut && !fanOutLocked,
      ...(fanOutLocked ? { fanOutLocked: true } : {}),
    };
  }
  const manifest = buildGraphManifest({ ...template, id: match ? match.id : AUTO_WORKFLOW_ID, name }, agentsByKey, { overlays: { nodes: overlays }, scripts });
  const order = (manifest.steps || [])
    .filter((s) => s.kind === 'agents')
    .flatMap((s) => s.nodes.filter((n) => n.key).map((n) => n.id));
  return {
    round,
    name,
    reasoning: shape?.reasoning || '',
    taskKind: shape?.taskKind || 'prompt',
    size: shape?.size || 'medium',
    signals: Array.isArray(shape?.signals) ? [...shape.signals] : [],
    warnings: (warnings || []).map((w) => (typeof w === 'string' ? w : w.message)).filter(Boolean),
    match: match ? { id: match.id, name: match.name } : null,
    manifest,
    order,
    nodes,
    models: models.filter((m) => m && !m.hidden).map((m) => ({ id: m.id, label: m.label || m.id, efforts: [...(m.efforts || [])] })),
    costUsd: Number.isFinite(costUsd) ? costUsd : 0,
    fingerprint: typeof fingerprint === 'string' ? fingerprint : '',
    ignoredProjectOverrides: !!ignoredProjectOverrides,
    target: isWorkspace ? 'workspace' : 'project',
    members: isWorkspace ? (members || []).map((s) => cleanText(s, 80)).filter(Boolean).slice(0, 64) : [],
  };
}

export function sanitizeProposalAnswer(payload, { proposal, models = [], registry = {} }) {
  if (!isObject(payload)) return null;
  const d = payload.decision;
  if (d === 'cancel') return { decision: 'cancel' };
  if (d === 'revise') {
    const text = typeof payload.text === 'string' ? payload.text.trim().slice(0, 4096) : '';
    return text ? { decision: 'revise', text } : null;
  }
  if (d !== 'accept') return null;
  const name = cleanText(payload.name, 60) || proposal.name;
  const byId = new Map(models.map((m) => [String(m.id).toLowerCase(), m]));
  const nodes = {};
  for (const [nodeId, sel] of Object.entries(isObject(payload.nodes) ? payload.nodes : {})) {
    const known = proposal.nodes?.[nodeId];
    if (!known || !isObject(sel)) continue;
    const meta = registry[known.key] || {};
    const out = {};
    if (typeof sel.model === 'string') {
      const m = byId.get(sel.model.trim().toLowerCase());
      if (m) out.model = m.id;
      else if (sel.model.trim() === '') { out.model = ''; out.effort = ''; }
    }
    if (typeof sel.effort === 'string') {
      const mid = out.model !== undefined ? out.model : known.model;
      const m = mid ? byId.get(String(mid).toLowerCase()) : null;
      if (m && (m.efforts || []).includes(sel.effort)) out.effort = sel.effort;
    }
    if (typeof sel.fanOut === 'boolean' && meta.fanOut && !known.fanOutLocked) out.fanOut = sel.fanOut;
    if (typeof sel.askQuestions === 'boolean' && meta.asksQuestions && !meta.questionsLocked) out.askQuestions = sel.askQuestions;
    if (Object.keys(out).length) nodes[nodeId] = out;
  }
  return { decision: 'accept', name, nodes };
}

export async function mintAutoWorkflowId(name, exists) {
  let stem = `wf_${slugify(name)}`;
  if (stem === GRAPH_DEFAULT_WORKFLOW.id || stem === AUTO_WORKFLOW_ID || stem === MEMORY_DEFRAG_WORKFLOW_ID || stem === 'wf_untitled') stem = 'wf_auto-workflow';
  let id = stem;
  for (let n = 2; await exists(id); n += 1) id = `${stem}-${n}`;
  return id;
}
