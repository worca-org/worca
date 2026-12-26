import { createHash } from 'node:crypto';
import { canon, cleanConfig, wireConfig } from '../shared/graph/diff-graphs.mjs';

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const items = (a) => (Array.isArray(a) ? a.filter((x) => x && typeof x === 'object' && typeof x.id === 'string') : []);

export function graphShape(graph) {
  return {
    nodes: items(graph?.nodes).map((n) => ({ id: n.id, kind: n.kind ?? null, key: n.key ?? null, config: cleanConfig(n.config) })).sort(byId),
    wires: items(graph?.wires).map((w) => ({ id: w.id, from: w.from ?? null, to: w.to ?? null, config: wireConfig(w) })).sort(byId),
  };
}

export function workflowFingerprint(graph, parts = []) {
  const p = (Array.isArray(parts) ? parts : []).map((x) => [x.kind, x.key, x.hash]);
  return createHash('sha256').update(canon({ g: graphShape(graph), p })).digest('hex').slice(0, 16);
}
