import { classifyLoops } from './loops.mjs';
import { nodeSize, snap } from './geometry.mjs';

export const RANK_X0 = 60;
export const RANK_DX = 320;
export const RANK_Y0 = 60;
export const ROW_GAP = 64;
const SWEEPS = 2;

const isNode = (n) => Boolean(n) && typeof n === 'object' && !Array.isArray(n) && typeof n.id === 'string';

export function rankNodes(tpl, loops) {
  const nodes = (Array.isArray(tpl?.nodes) ? tpl.nodes : []).filter(isNode);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = nonLoopEdges(tpl, loops, ids);

  const rank = {};
  const indegree = {};
  for (const id of ids) { rank[id] = 0; indegree[id] = 0; }
  const out = new Map();
  for (const e of edges) {
    if (!out.has(e.from)) out.set(e.from, []);
    out.get(e.from).push(e.to);
    indegree[e.to] += 1;
  }
  const ready = [...ids].filter((id) => indegree[id] === 0).sort();
  const settled = new Set();
  while (ready.length) {
    const id = ready.shift();
    settled.add(id);
    for (const next of out.get(id) || []) {
      rank[next] = Math.max(rank[next], rank[id] + 1);
      indegree[next] -= 1;
      if (indegree[next] === 0) insertSorted(ready, next);
    }
  }
  for (const id of [...ids].filter((n) => !settled.has(n)).sort()) {
    rank[id] = edges.filter((e) => e.to === id && settled.has(e.from))
      .reduce((best, e) => Math.max(best, rank[e.from] + 1), 0);
    settled.add(id);
  }
  return rank;
}

export function autoLayout(tpl, portsFn, { x0 = RANK_X0, dx = RANK_DX, y0 = RANK_Y0, gap = ROW_GAP, describe = false, band = false } = {}) {
  const nodes = (Array.isArray(tpl?.nodes) ? tpl.nodes : []).filter(isNode);
  const loops = classifyLoops(tpl, portsFn);
  const rank = rankNodes(tpl, loops);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = nonLoopEdges(tpl, loops, ids);
  const loopFrom = loopOnlyCards(tpl, loops, ids, edges);
  // Why: Keep the pass limit: two cards wired only to each other by loop wires would never settle, a hang.
  for (let pass = 0; pass < loopFrom.size; pass += 1) {
    let moved = false;
    for (const [id, srcs] of loopFrom) {
      const r = Math.max(...srcs.map((src) => rank[src])) + 1;
      if (r > rank[id]) { rank[id] = r; moved = true; }
    }
    if (!moved) break;
  }

  const columns = new Map();
  for (const n of nodes) {
    if (!columns.has(rank[n.id])) columns.set(rank[n.id], []);
    columns.get(rank[n.id]).push(n.id);
  }
  const ranksAscending = [...columns.keys()].sort((a, b) => a - b);

  const preds = new Map(loopFrom);
  for (const e of edges) {
    if (!preds.has(e.to)) preds.set(e.to, []);
    preds.get(e.to).push(e.from);
  }
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    for (const r of ranksAscending) {
      const rowOf = new Map();
      for (const prevRank of ranksAscending) {
        if (prevRank >= r) break;
        columns.get(prevRank).forEach((id, i) => rowOf.set(id, i));
      }
      const keyed = columns.get(r).map((id, i) => ({ id, i, late: loopFrom.has(id) ? 1 : 0, bary: barycenter(preds.get(id), rowOf, i) }));
      keyed.sort((a, b) => a.bary - b.bary || a.late - b.late || a.i - b.i);
      columns.set(r, keyed.map((k) => k.id));
    }
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const heightOf = (node) => {
    const ports = (typeof portsFn === 'function' ? portsFn(node) : null) || { inputs: [], outputs: [] };
    return nodeSize(node, ports, { describe, band }).h;
  };
  const positions = {};
  for (const r of ranksAscending) {
    let cursor = y0;
    for (const id of columns.get(r)) {
      const node = byId.get(id);
      const h = heightOf(node);
      for (const src of loopFrom.get(id) || []) {
        if (positions[src]) cursor = Math.max(cursor, positions[src].y + heightOf(byId.get(src)) + gap);
      }
      const y = snap(cursor);
      positions[id] = { x: x0 + r * dx, y };
      cursor = y + h + gap;
    }
  }
  return positions;
}

function loopOnlyCards(tpl, loops, ids, edges) {
  const loopWireIds = loops?.loopWireIds instanceof Set ? loops.loopWireIds : new Set();
  const fed = new Set(edges.map((e) => e.to));
  const out = new Map();
  for (const w of Array.isArray(tpl?.wires) ? tpl.wires : []) {
    if (!loopWireIds.has(w?.id) || !ids.has(w?.from?.node) || !ids.has(w?.to?.node)) continue;
    if (w.from.node === w.to.node || fed.has(w.to.node)) continue;
    if (!out.has(w.to.node)) out.set(w.to.node, []);
    out.get(w.to.node).push(w.from.node);
  }
  return new Map([...out].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([id, srcs]) => [id, [...new Set(srcs)].sort()]));
}

function nonLoopEdges(tpl, loops, ids) {
  const loopWireIds = loops?.loopWireIds instanceof Set ? loops.loopWireIds : new Set();
  return (Array.isArray(tpl?.wires) ? tpl.wires : [])
    .filter((w) => ids.has(w?.from?.node) && ids.has(w?.to?.node)
      && w.from.node !== w.to.node && !loopWireIds.has(w.id))
    .map((w) => ({ from: w.from.node, to: w.to.node }));
}

function barycenter(predecessors, rowOf, fallback) {
  const rows = (predecessors || []).map((id) => rowOf.get(id)).filter((row) => row !== undefined);
  if (!rows.length) return fallback;
  return rows.reduce((sum, row) => sum + row, 0) / rows.length;
}

function insertSorted(list, id) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < id) lo = mid + 1; else hi = mid;
  }
  list.splice(lo, 0, id);
}
