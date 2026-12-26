import { MAP_VERSION } from './limits.mjs';
import { KINDS, checkOverrides } from './schema.mjs';
import { manualEdgeId } from './ids.mjs';
import { normBody, normKey } from './keys.mjs';

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const clean = (overrides) => checkOverrides(overrides ?? emptyOverrides()).value;
const text = (v) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

export function emptyOverrides() {
  return { version: MAP_VERSION, edges: {}, manual: [] };
}

const synthetic = (o, state, extra) => ({
  id: o.id, from: o.from, to: o.to, kind: o.kind, norm: null, display: o.display, label: null,
  detail: o.detail ?? '', confidence: state === 'missing' ? 'verified' : null, sources: [state === 'manual' ? 'manual' : 'override'],
  evidence: { from: [], to: [] }, ...extra, state,
});

export function effectiveEdges(map, overrides) {
  const ov = clean(overrides);
  const edges = Array.isArray(map?.edges)
    ? map.edges.filter((e) => e && typeof e.id === 'string' && typeof e.from === 'string' && typeof e.to === 'string' && typeof e.kind === 'string')
    : [];
  const present = new Set(edges.map((e) => e.id));
  const out = edges.map((e) => ({ ...e, state: Object.hasOwn(ov.edges, e.id) ? ov.edges[e.id].state : 'auto' }));
  for (const [id, o] of Object.entries(ov.edges)) {
    if (!present.has(id)) out.push(synthetic({ id, ...o }, o.state === 'confirmed' ? 'missing' : 'stale', { at: o.at }));
  }
  for (const m of ov.manual) out.push(synthetic(m, 'manual', { createdAt: m.createdAt }));
  return out.sort((a, b) => byStr(a.from, b.from) || byStr(a.to, b.to) || byStr(a.kind, b.kind)
    || byStr(text(a.display), text(b.display)) || byStr(a.id, b.id));
}

export function setEdgeState(overrides, edge, state, at) {
  if (!edge || typeof edge.id !== 'string' || !/^x_[0-9a-f]{12}$/.test(edge.id)) throw new TypeError('setEdgeState: edge.id must be an x_ edge id');
  if (state !== null && state !== 'confirmed' && state !== 'rejected') throw new TypeError(`setEdgeState: bad state ${state}`);
  const next = clean(overrides);
  if (state === null) delete next.edges[edge.id];
  else next.edges[edge.id] = { state, from: edge.from, to: edge.to, kind: edge.kind, display: text(edge.display).slice(0, 300), at: String(at) };
  return next;
}

export function addManualEdge(overrides, input, at) {
  const { from, to, kind, display, detail: rawDetail } = input && typeof input === 'object' ? input : {};
  const detail = rawDetail ?? '';
  const next = clean(overrides);
  const d = typeof display === 'string' ? display.trim() : '';
  let error = null;
  if (typeof from !== 'string' || !from.trim() || typeof to !== 'string' || !to.trim()) error = 'from and to must be member keys';
  else if (from === to) error = 'from and to must differ';
  else if (!KINDS.includes(kind)) error = `kind must be one of ${KINDS.join(', ')}`;
  else if (!d || d.length > 300) error = 'display must be 1-300 chars';
  else if (typeof detail !== 'string' || detail.length > 200) error = 'detail must be at most 200 chars';
  if (error) return { overrides: next, edge: null, error };
  const createdAt = String(at);
  const id = manualEdgeId(from, to, kind, d, createdAt);
  const existing = next.manual.find((m) => m.id === id);
  if (existing) return { overrides: next, edge: existing };
  const edge = { id, from, to, kind, display: d, detail, createdAt };
  next.manual.push(edge);
  return { overrides: next, edge };
}

export function removeManualEdge(overrides, id) {
  const next = clean(overrides);
  next.manual = next.manual.filter((m) => m.id !== id);
  return next;
}

const SEP = String.fromCharCode(0);

function softKey(kind, display) {
  const d = text(display).replace(/\s+/g, ' ').trim();
  if (!d) return null;
  const norm = normKey(kind, d);
  if (!norm) return `text:${d.toLowerCase()}`;
  if (kind !== 'http') return norm;
  const body = normBody(norm);
  return `http:${body.slice(body.indexOf(' ') + 1)}`;
}

function methodOf(kind, display) {
  const body = kind === 'http' ? normBody(normKey('http', text(display))) : '';
  return body ? body.slice(0, body.indexOf(' ')) : '*';
}

export function rekeyOverrides(overrides, map) {
  const ov = clean(overrides);
  const edges = Array.isArray(map?.edges)
    ? map.edges.filter((e) => e && typeof e.id === 'string' && typeof e.from === 'string' && typeof e.to === 'string' && typeof e.kind === 'string')
    : [];
  const present = new Set(edges.map((e) => e.id));
  const keyOf = (x) => { const s = softKey(x.kind, x.display); return s === null ? null : `${x.from}${SEP}${x.to}${SEP}${x.kind}${SEP}${s}`; };
  const put = (into, k, v) => { if (k === null) return; if (!into.has(k)) into.set(k, []); into.get(k).push(v); };
  const orphans = new Map();
  for (const [id, o] of Object.entries(ov.edges)) if (!present.has(id)) put(orphans, keyOf(o), id);
  if (!orphans.size) return overrides;
  const targets = new Map();
  for (const e of edges) if (e.agentKeyed === true && /^x_[0-9a-f]{12}$/.test(e.id)) put(targets, keyOf(e), e);
  let moved = false;
  for (const [k, ids] of orphans) {
    const hits = targets.get(k) || [];
    if (ids.length !== 1 || hits.length !== 1 || Object.hasOwn(ov.edges, hits[0].id)) continue;
    const o = ov.edges[ids[0]];
    const e = hits[0];
    const a = methodOf(o.kind, o.display);
    const b = methodOf(e.kind, e.display);
    if (a !== b && a !== '*' && b !== '*') continue;
    delete ov.edges[ids[0]];
    ov.edges[e.id] = { state: o.state, from: e.from, to: e.to, kind: e.kind, display: text(e.display).slice(0, 300), at: o.at };
    moved = true;
  }
  return moved ? ov : overrides;
}

const LIVE_STATES = Object.freeze(['auto', 'confirmed', 'manual']);
export const liveEdges = (edges, overrides) => effectiveEdges({ edges }, rekeyOverrides(overrides, { edges })).filter((e) => LIVE_STATES.includes(e.state));
