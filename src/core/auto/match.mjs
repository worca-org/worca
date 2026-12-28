import { listWorkflows, runnableOf, GRAPH_DEFAULT_WORKFLOW } from '../workflows.mjs';
import { isomorphic } from '../../shared/graph/isomorphic.mjs';

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export async function autoCandidates() {
  const rows = (await listWorkflows()).map((t) => { try { return runnableOf(t); } catch { return null; } })
    .filter((t) => t && t.version === 2 && Array.isArray(t.nodes) && Array.isArray(t.wires));
  rows.sort((a, b) => byCodeUnit(String(a.createdAt ?? ''), String(b.createdAt ?? '')) || byCodeUnit(String(a.id), String(b.id)));
  return [GRAPH_DEFAULT_WORKFLOW, ...rows];
}

export function findEquivalentWorkflow(template, candidates) {
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const nodeMap = isomorphic(template, candidate);
    if (nodeMap) return { candidate, nodeMap };
  }
  return null;
}
