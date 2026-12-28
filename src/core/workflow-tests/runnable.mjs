import { prepare } from '../db.mjs';
import { readWorkflow } from '../workflows.mjs';
import { snapshotRowTx, readVersion, liveVersionNo } from '../workflow-revisions.mjs';
import { flagEnabled } from '../flags.mjs';
import { isReservedWorkflowId } from '../graph/builtin-workflows.mjs';
import { pickTemplateExtras } from '../../shared/graph/template.mjs';

export function rowChanges(prev, { name, domain, graph }) {
  return prev.version !== 2 || prev.name !== name || (prev.domain || 'general') !== domain
    || prev.graph !== JSON.stringify(graph) || !!prev.archived_at;
}

export function snapshotBeforeWrite(id, changes, opts) {
  if (!flagEnabled('workflowTests')) return;
  const prev = prepare('SELECT * FROM workflows WHERE id = ?').get(id);
  if (prev && changes(prev)) snapshotRowTx(prev, opts);
}

export async function readRunnableWorkflow(id, o) { return runnableOf(await readWorkflow(id), o); }

export async function readRunTemplate(id) {
  try { return await readRunnableWorkflow(id); } catch (err) { if (err && err.code === 'NOT_FOUND') return null; throw err; }
}

export function runnableOf(row, { use = 'live' } = {}) {
  if (use !== 'live' && use !== 'draft' && !(Number.isInteger(use) && use > 0)) {
    throw Object.assign(new Error(`use must be 'live', 'draft' or a version number, not ${JSON.stringify(use)}`), { code: 'BAD_REQUEST' });
  }
  if (!row || row.version !== 2 || isReservedWorkflowId(row.id)
    || (typeof row.origin === 'string' && row.origin.startsWith('plugin:'))) return row;
  const id = row.id;
  let no = null;
  if (Number.isInteger(use) && use > 0) no = use;
  else if (use === 'live' && flagEnabled('workflowTests')) no = liveVersionNo(row.id);
  if (!no) return { ...row, versionNo: null };
  const v = readVersion(row.id, no);
  if (!v) throw Object.assign(new Error(`workflow "${id}" has no version ${no}`), { code: 'NOT_FOUND' });
  const g = v.graph && typeof v.graph === 'object' ? v.graph : {};
  const { canvas: _c, codeGraph: _g, sessions: _s, nodes: _n, wires: _w, ...rest } = row;
  const nodes = Array.isArray(g.nodes) ? g.nodes : [];
  return {
    ...rest, name: v.name, domain: v.domain || row.domain,
    nodes, wires: Array.isArray(g.wires) ? g.wires : [],
    ...pickTemplateExtras(g, nodes),
    versionNo: no,
  };
}
