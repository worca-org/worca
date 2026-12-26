import { rankNodes } from './layout.mjs';
import { KEYED_KINDS } from './constants.mjs';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function graphOf(stepper) {
  if (!(stepper && stepper.version === 2 && stepper.graph && Array.isArray(stepper.graph.nodes))) return null;
  const nodes = stepper.graph.nodes.filter((n) => n && typeof n === 'object' && !Array.isArray(n) && typeof n.id === 'string');
  const byId = new Map();
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n);
  const allWires = Array.isArray(stepper.graph.wires) ? stepper.graph.wires.filter(Boolean) : [];
  const wires = allWires.filter((w) => w.from && w.to && byId.has(w.from.node) && byId.has(w.to.node));
  return { nodes, byId, wires, allWires };
}

const isStep = (n) => !!n && KEYED_KINDS.includes(n.kind);

function chainDepths(fed, inWires) {
  const senders = new Map();
  for (const id of fed) senders.set(id, inWires.get(id).map((w) => w.from.node).filter((f) => fed.has(f)));
  const index = new Map();
  const low = new Map();
  const open = [];
  const onOpen = new Set();
  const groupOf = new Map();
  const groups = [];
  const enter = (id) => { index.set(id, index.size); low.set(id, index.get(id)); open.push(id); onOpen.add(id); };
  for (const root of fed) {
    if (index.has(root)) continue;
    enter(root);
    const work = [[root, 0]];
    while (work.length) {
      const top = work[work.length - 1];
      const v = top[0];
      const from = senders.get(v);
      if (top[1] < from.length) {
        const u = from[top[1]++];
        if (!index.has(u)) { enter(u); work.push([u, 0]); }
        else if (onOpen.has(u)) low.set(v, Math.min(low.get(v), index.get(u)));
        continue;
      }
      work.pop();
      if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p), low.get(v))); }
      if (low.get(v) !== index.get(v)) continue;
      const group = [];
      let u;
      do { u = open.pop(); onOpen.delete(u); groupOf.set(u, groups.length); group.push(u); } while (u !== v);
      groups.push(group);
    }
  }
  const through = [];
  const depth = new Map();
  groups.forEach((group, g) => {
    let into = 0;
    for (const v of group) {
      for (const u of senders.get(v)) if (groupOf.get(u) !== g) into = Math.max(into, through[groupOf.get(u)]);
    }
    for (const v of group) depth.set(v, into + group.length - 1);
    through[g] = into + group.length;
  });
  return depth;
}

export function stepOrder(stepper) {
  const g = graphOf(stepper);
  if (!g) return [];
  const { nodes, byId, wires, allWires } = g;
  const loopWireIds = new Set(allWires.filter((w) => w.loop).map((w) => w.id));
  const ranks = rankNodes({ nodes, wires: allWires }, { loopWireIds });
  const rank = (id) => num(ranks[id]);

  const inWires = new Map(nodes.map((n) => [n.id, []]));
  for (const w of wires) if (w.from.node !== w.to.node) inWires.get(w.to.node).push(w);

  const fed = new Set();
  for (let added = true; added;) {
    added = false;
    for (const n of nodes) {
      const ins = inWires.get(n.id);
      if (fed.has(n.id) || !ins.length) continue;
      if (ins.every((w) => w.loop || fed.has(w.from.node))) { fed.add(n.id); added = true; }
    }
  }

  const anchor = (id) => {
    const seen = new Set([id]);
    const stack = [id];
    let best = null;
    while (stack.length) {
      for (const w of inWires.get(stack.pop())) {
        const from = w.from.node;
        if (seen.has(from)) continue;
        seen.add(from);
        if (fed.has(from)) stack.push(from);
        else if (best === null || rank(from) < best) best = rank(from);
      }
    }
    return best;
  };
  const depth = chainDepths(fed, inWires);
  const maxRank = nodes.reduce((m, n) => Math.max(m, rank(n.id)), 0);
  const key = (id) => {
    if (!fed.has(id)) return rank(id);
    const at = anchor(id);
    const d = depth.get(id) / 1000;
    return at === null ? maxRank + 1 + d : at - 0.5 + d;
  };

  const steps = nodes.filter(isStep).map((n) => ({ n, k: key(n.id) }));
  steps.sort((a, b) => a.k - b.k || num(a.n.y) - num(b.n.y) || num(a.n.x) - num(b.n.x)
    || (a.n.id < b.n.id ? -1 : a.n.id > b.n.id ? 1 : 0));
  let col = 0;
  return steps.map((s, i) => {
    if (i > 0 && s.k !== steps[i - 1].k) col += 1;
    return { id: s.n.id, col };
  });
}

export function loopSpans(stepper) {
  const g = graphOf(stepper);
  if (!g) return [];
  const { byId, wires, allWires } = g;
  const ends = (id, dir, seen) => {
    if (seen.has(id)) return [];
    seen.add(id);
    if (!byId.has(id)) return [];
    if (isStep(byId.get(id))) return [id];
    return wires.filter((w) => (dir === 'out' ? w.from.node : w.to.node) === id)
      .flatMap((w) => ends(dir === 'out' ? w.to.node : w.from.node, dir, seen));
  };
  return allWires.filter((w) => w.loop && w.from && w.to).map((w) => ({
    wireId: w.id,
    from: w.from.node,
    fromPort: w.from.port,
    to: w.to.node,
    senders: ends(w.from.node, 'in', new Set()),
    targets: ends(w.to.node, 'out', new Set()),
    maxCycles: w.maxCycles ?? null,
    onExhausted: w.onExhausted ?? null,
  }));
}
