import { NODE_W, LABEL_H, nodeSize, portAnchor } from './geometry.mjs';
import { SWOOP_DROP } from './curves.mjs';
import { rankNodes } from './layout.mjs';
import { classifyLoops } from './loops.mjs';
import { portsOf } from './ports.mjs';
import { KEYED_KINDS } from './constants.mjs';
import { sessionsOf } from './sessions.mjs';

export const FLOW_SCALE = 0.65;
export const FLOW_PAD = 20;
export const FLOW_PAD_Y = 28;
export const FLOW_GAP = 40;
export const FLOW_ROW_GAP = 44;
export const FLOW_MIN_H = 120;
export const FLOW_DEFAULT_WIDTH = 702;
export const FLOW_LANE = 6;
export const FLOW_PAD_LANE = 5;
export const FLOW_GUT_ROOM = 12;
export const FLOW_BADGE_H = 18;
export const FLOW_RADIUS = 6;

const isNode = (n) => Boolean(n) && typeof n === 'object' && !Array.isArray(n) && typeof n.id === 'string';
const portsAt = (portsFn, node) => portsOf(portsFn, node);

export function flowOrder(tpl, portsFn, { agentOrder = null, keepSessions = true } = {}) {
  const nodes = (Array.isArray(tpl?.nodes) ? tpl.nodes : []).filter(isNode);
  const loops = classifyLoops(tpl, portsFn);
  const rank = rankNodes(tpl, loops);
  const nonLoopIn = new Map();
  for (const w of Array.isArray(tpl?.wires) ? tpl.wires : []) {
    if (!w?.to?.node || loops.loopWireIds.has(w.id)) continue;
    nonLoopIn.set(w.to.node, (nonLoopIn.get(w.to.node) || 0) + 1);
  }
  const given = new Map((Array.isArray(agentOrder) ? agentOrder : []).map((id, i) => [id, i]));
  const cls = (n) => (n.kind === 'task' ? 0 : n.kind === 'end' ? 3 : (!KEYED_KINDS.includes(n.kind) && !nonLoopIn.get(n.id) ? 2 : 1));
  const key = (n) => [cls(n), rank[n.id] ?? 0, given.has(n.id) ? given.get(n.id) : Number.MAX_SAFE_INTEGER, n.id];
  const ids = nodes.map((n) => ({ n, k: key(n) })).sort((a, b) => {
    for (let i = 0; i < 4; i += 1) if (a.k[i] !== b.k[i]) return a.k[i] < b.k[i] ? -1 : 1;
    return 0;
  }).map((x) => x.n.id);
  if (!keepSessions) return ids;
  const nextOf = new Map();
  for (const w of Array.isArray(tpl?.wires) ? tpl.wires : []) {
    if (!w?.from?.node || !w?.to?.node || loops.loopWireIds.has(w.id)) continue;
    if (!nextOf.has(w.from.node)) nextOf.set(w.from.node, []);
    nextOf.get(w.from.node).push(w.to.node);
  }
  let out = ids;
  const placed = new Map();
  for (const spec of sessionsOf(tpl, portsFn, { loops })) {
    if (spec.members.filter((id) => out.includes(id)).length < 2) continue;
    const keep = new Set(spec.closure);
    const block = out.filter((id) => keep.has(id));
    const first = out.indexOf(block[0]);
    const last = out.indexOf(block[block.length - 1]);
    const fed = new Set();
    const todo = [...block];
    while (todo.length) for (const o of nextOf.get(todo.pop()) || []) if (!keep.has(o) && !fed.has(o)) for (const x of placed.get(o) || [o]) if (!fed.has(x)) { fed.add(x); todo.push(x); }
    const units = new Map();
    for (const id of out.slice(first, last + 1)) {
      if (keep.has(id)) continue;
      const u = placed.get(id) || id;
      if (!units.has(u)) units.set(u, []);
      units.get(u).push(id);
    }
    const before = [];
    const after = [];
    for (const u of units.values()) (u.some((id) => fed.has(id)) ? after : before).push(...u);
    out = [...out.slice(0, first), ...before, ...block, ...after, ...out.slice(last + 1)];
    for (const id of block) placed.set(id, block);
  }
  return out;
}

export function flowPerRow(width, { scale = FLOW_SCALE, pad = FLOW_PAD, gap = FLOW_GAP } = {}) {
  const cw = NODE_W * scale;
  const g = gap * scale;
  return Math.max(1, Math.floor(((Number(width) || 0) - 2 * pad + g) / (cw + g)));
}

function bottomGutterTrunks(tpl, pos, lastR) {
  if (lastR < 0) return 0;
  const keys = new Set();
  for (const w of Array.isArray(tpl?.wires) ? tpl.wires : []) {
    const S = pos[w?.from?.node]; const T = pos[w?.to?.node];
    if (!S || !T || S.r !== lastR || T.r !== lastR || T.c === S.c + 1) continue;
    keys.add(`${w.from.node}.${w.from.port || ''}`);
  }
  return keys.size;
}

export function flowLayout(tpl, portsFn, {
  width = FLOW_DEFAULT_WIDTH, scale = FLOW_SCALE, band = true, order = null, agentOrder = null,
  pad = FLOW_PAD, padY = FLOW_PAD_Y, gap = FLOW_GAP, rowGap = FLOW_ROW_GAP, minHeight = FLOW_MIN_H,
} = {}) {
  const nodes = (Array.isArray(tpl?.nodes) ? tpl.nodes : []).filter(isNode);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const ids = (Array.isArray(order) ? order.filter((id) => byId.has(id)) : flowOrder(tpl, portsFn, { agentOrder }));
  for (const n of nodes) if (!ids.includes(n.id)) ids.push(n.id);
  const cw = NODE_W * scale;
  const g = gap * scale;
  const rg = rowGap * scale;
  const per = flowPerRow(width, { scale, pad, gap });
  const rows = [];
  const pos = {};
  ids.forEach((id, i) => {
    const node = byId.get(id);
    const r = Math.floor(i / per);
    const c = i % per;
    if (!rows[r]) rows[r] = { top: 0, h: 0, ids: [] };
    const { h } = nodeSize(node, portsAt(portsFn, node), { band, scale });
    rows[r].h = Math.max(rows[r].h, h);
    rows[r].ids.push(id);
    pos[id] = { r, c, h, x: 0, y: 0 };
  });
  let y = padY;
  for (const row of rows) { row.top = y + LABEL_H * scale; y = row.top + row.h + rg; }
  const trunks = bottomGutterTrunks(tpl, pos, rows.length - 1);
  const bottomBand = trunks ? SWOOP_DROP * scale + FLOW_BADGE_H / 2 + 1 : 0;
  const last = rows[rows.length - 1];
  const height = Math.max(minHeight, last ? last.top + last.h + bottomBand + padY : 2 * padY);
  const positions = {};
  for (const id of ids) {
    const p = pos[id];
    p.x = pad + p.c * (cw + g);
    p.y = rows[p.r].top;
    positions[id] = { x: p.x, y: p.y };
  }
  return { positions, pos, order: ids, rows, perRow: per, height, cardW: cw, gap: g, rowGap: rg, pad, padY, bottomBand, scale, width: Number(width) || 0, band };
}

export function flowAnchors(tpl, portsFn, lay) {
  const byId = new Map((tpl?.nodes || []).filter(isNode).map((n) => [n.id, { ...n, ...lay.positions[n.id] }]));
  const out = [];
  for (const w of Array.isArray(tpl?.wires) ? tpl.wires : []) {
    const S = byId.get(w?.from?.node); const T = byId.get(w?.to?.node);
    if (!S || !T) continue;
    const a = portAnchor(S, portsAt(portsFn, S), w.from.port, 'out', { band: lay.band, scale: lay.scale });
    const b = portAnchor(T, portsAt(portsFn, T), w.to.port, 'in', { band: lay.band, scale: lay.scale });
    if (a && b) out.push({ id: w.id, a, b, from: w.from.node, to: w.to.node, fromPort: w.from.port });
  }
  return out;
}

const CLEAR = 4;
const RUN_PAD = 8;
const PAD_OFF = 8;
const END_OFF = 8;
const EDGE = 2;

const pitchFor = (n, room, nominal) => (n <= 1 ? nominal : Math.min(nominal, Math.max(0, room) / (n - 1)));

function allocLanes(items, clear = CLEAR) {
  const ends = [];
  for (const it of [...items].sort((p, q) => p.a - q.a)) {
    let k = ends.findIndex((e) => e + clear < it.a);
    if (k < 0) { k = ends.length; ends.push(it.b); } else ends[k] = it.b;
    it.lane = k;
  }
  return ends.length;
}
function putIn(map, ch, a, b, key) {
  if (!map.has(ch)) map.set(ch, []);
  const list = map.get(ch);
  const lo = Math.min(a, b); const hi = Math.max(a, b);
  let it = key ? list.find((x) => x.key === key) : null;
  if (it) { it.a = Math.min(it.a, lo); it.b = Math.max(it.b, hi); return it; }
  it = { a: lo, b: hi, key: key || null, lane: 0, x: 0 };
  list.push(it);
  return it;
}
export function simplifyOrtho(pts) {
  const p = [];
  for (const q of pts) { const l = p[p.length - 1]; if (!l || Math.abs(l.x - q.x) > 0.01 || Math.abs(l.y - q.y) > 0.01) p.push({ x: q.x, y: q.y }); }
  for (let i = 1; i < p.length - 1;) {
    const a = p[i - 1]; const b = p[i]; const c = p[i + 1];
    const sameX = Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01;
    const sameY = Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01;
    if (sameX || sameY) p.splice(i, 1); else i += 1;
  }
  return p;
}

export function routeFlow(wires, lay) {
  const { pos, rows, perRow: per, cardW: cw, gap, pad, rowGap } = lay;
  const rightEdge = pad + per * cw + (per - 1) * gap;
  const W = Math.max(Number(lay.width) || 0, rightEdge + pad);
  const chanC = (ch) => (ch === 0 ? pad - 10 : ch === per ? rightEdge + 10 : pad + ch * (cw + gap) - gap / 2);
  const chanX = (ch, lane, n) => {
    if (ch === 0) return pad - PAD_OFF - pitchFor(n, pad - PAD_OFF - EDGE, FLOW_PAD_LANE) * lane;
    if (ch === per) return rightEdge + PAD_OFF + pitchFor(n, W - rightEdge - PAD_OFF - EDGE, FLOW_PAD_LANE) * lane;
    return chanC(ch) + (lane - (n - 1) / 2) * pitchFor(n, gap - 2 * EDGE, FLOW_LANE);
  };
  const gutY = (g, lane, n) => {
    const row = rows[g]; const bottom = row.top + row.h;
    if (g === rows.length - 1) return bottom + END_OFF + pitchFor(n, FLOW_GUT_ROOM, FLOW_LANE) * lane;
    return bottom + rowGap / 2 + (lane - (n - 1) / 2) * pitchFor(n, rowGap - 2 * EDGE, FLOW_LANE);
  };
  const R = [];
  for (const w of wires) {
    const S = pos[w.from]; const T = pos[w.to];
    if (!S || !T || !w.a || !w.b) continue;
    const direct = S.r === T.r && T.c === S.c + 1;
    const g = direct ? -1 : (T.r > S.r ? S.r : (T.r < S.r ? S.r - 1 : S.r));
    R.push({ w, xs: w.a.x, ys: w.a.y, xt: w.b.x, yt: w.b.y, direct, chA: S.c + 1, chB: T.c, g, key: `${w.from}.${w.fromPort || ''}` });
  }
  const gut = new Map();
  for (const r of R) { if (r.direct) continue; const a = chanC(r.chA); const b = chanC(r.chB); r.gi = putIn(gut, r.g, Math.min(a, b) - RUN_PAD, Math.max(a, b) + RUN_PAD, r.key); }
  const gn = new Map();
  for (const [g, items] of gut) gn.set(g, allocLanes(items));
  for (const r of R) if (!r.direct) r.yg = gutY(r.g, r.gi.lane, gn.get(r.g));
  const chan = new Map();
  for (const r of R) {
    if (r.direct) r.ia = putIn(chan, r.chA, r.ys, r.yt, r.key);
    else { r.ia = putIn(chan, r.chA, r.ys, r.yg, r.key); r.ib = putIn(chan, r.chB, r.yg, r.yt, null); }
  }
  for (const [ch, items] of chan) { const n = allocLanes(items); for (const it of items) it.x = chanX(ch, it.lane, n); }
  const routes = new Map(); const badges = new Map();
  for (const r of R) {
    const pts = simplifyOrtho(r.direct
      ? [{ x: r.xs, y: r.ys }, { x: r.ia.x, y: r.ys }, { x: r.ia.x, y: r.yt }, { x: r.xt, y: r.yt }]
      : [{ x: r.xs, y: r.ys }, { x: r.ia.x, y: r.ys }, { x: r.ia.x, y: r.yg }, { x: r.ib.x, y: r.yg }, { x: r.ib.x, y: r.yt }, { x: r.xt, y: r.yt }]);
    routes.set(r.w.id, pts);
    badges.set(r.w.id, r.direct ? { x: r.ia.x, y: (r.ys + r.yt) / 2 } : { x: (r.ia.x + r.ib.x) / 2, y: r.yg });
  }
  return { raw: routes, routes, badges };
}
