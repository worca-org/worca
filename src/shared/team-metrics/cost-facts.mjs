import { resolveRange, recordTags } from './aggregate.mjs';
import { canonicalMetricsSlug } from './slug.mjs';
import { personOf, personLabelOf } from './people.mjs';
import { parseTag } from '../run-tags.mjs';
import { allocate, valueOf, TOP_N } from '../cost/allocation.mjs';

const DAY = 86_400_000;
const MAX_ALL_DAYS = 3660;
const UNIT = 1e4;
const toUnits = (usd) => Math.round((Number(usd) || 0) * UNIT);
const STATUS = { done: 'finished', failed: 'failed', stopped: 'stopped' };
const startOf = (r) => Date.parse(r?.startedAt);

export function recordFact(r) {
  const tags = {};
  for (const t of recordTags(r)) {
    const { tag } = parseTag(t);
    if (tag && !(tag.key in tags)) tags[tag.key] = tag.value || '';
  }
  const t = r.target || {};
  const project = t.kind === 'workspace'
    ? (typeof t.workspace === 'string' && t.workspace ? t.workspace : null)
    : (typeof t.project === 'string' && t.project ? canonicalMetricsSlug(t.project) : null);
  return {
    id: r.id,
    person: personOf(r),
    ...(personLabelOf(r) !== personOf(r) ? { personLabel: personLabelOf(r) } : {}),
    project,
    workflow: r.workflow?.name || r.workflow?.id || null,
    status: STATUS[r.result] || null,
    pr: r.pr && (r.pr.url || r.pr.number != null) ? 'opened' : null,
    tags,
    usd: Number.isFinite(r.cost?.usd) ? r.cost.usd : 0,
    hours: Number.isFinite(r.human?.hours) ? r.human.hours : 0,
    inCohort: true,
    startedMs: startOf(r),
    spend: [],
    hourBucket: -1,
  };
}

export function costBuckets(startMs, endMs) {
  if (!(endMs > startMs)) return { bucket: 'day', buckets: [] };
  const out = [];
  if (endMs - startMs <= 62 * DAY) {
    for (let t = Math.floor(startMs / DAY) * DAY; t < endMs; t += DAY) out.push(t);
    return { bucket: 'day', buckets: out };
  }
  const d = new Date(startMs);
  for (let y = d.getUTCFullYear(), m = d.getUTCMonth(), t = Date.UTC(y, m, 1); t < endMs; t = Date.UTC(y, ++m, 1)) out.push(t);
  return { bucket: 'month', buckets: out };
}

const bucketIndex = (buckets, ms) => {
  let i = -1;
  for (let k = 0; k < buckets.length && buckets[k] <= ms; k++) i = k;
  return i;
};

export function recordFacts(records, { range = 'this-month', from = null, to = null, now = Date.now() } = {}) {
  const win = resolveRange(range, { now, from, to });
  const all = (records || []).filter((r) => r && typeof r.id === 'string' && Number.isFinite(startOf(r)));
  const within = (s, e) => all.filter((r) => { const t = startOf(r); return (s == null || t >= s) && (e == null || t < e); });
  const runs = within(win.startMs, win.endMs).map(recordFact);
  const first = runs.reduce((a, f) => Math.min(a, f.startedMs), now);
  const floor = Math.floor((now - MAX_ALL_DAYS * DAY) / DAY) * DAY;
  const windowStartMs = win.startMs ?? Math.max(floor, Math.floor(first / DAY) * DAY);
  const windowEndMs = win.endMs ?? now + 1;
  const { bucket, buckets } = costBuckets(windowStartMs, windowEndMs);
  for (const f of runs) {
    const i = bucketIndex(buckets, f.startedMs);
    f.hourBucket = i;
    f.spend = i >= 0 ? [[i, f.usd]] : [];
  }
  const prevRuns = win.prevStartMs == null ? null : within(win.prevStartMs, win.prevEndMs).map(recordFact);
  return { bucket, buckets, runs, prevRuns, windowStartMs, windowEndMs };
}

export function heatGrid(runs, { by, top = TOP_N } = {}) {
  if (!by || by === 'person') return null;
  const columns = allocate(runs, { by, top }).rows.filter((r) => r.kind !== 'ask');
  const colOf = new Map();
  for (const c of columns) {
    if (c.kind === 'value' || c.kind === 'none') colOf.set(c.value, c.key);
    if (c.kind === 'other') for (const m of c.members) colOf.set(m.value, c.key);
  }
  const people = allocate(runs, { by: 'person', top: Infinity }).rows;
  const personOf = new Map(people.map((p) => [p.value, p.key]));
  const acc = new Map();
  for (const r of runs) {
    const k = `${personOf.get(valueOf(r, 'person'))}\u0000${colOf.get(valueOf(r, by))}`;
    const a = acc.get(k) || { units: 0, runs: 0 };
    a.units += toUnits(r.usd);
    if (r.inCohort) a.runs += 1;
    acc.set(k, a);
  }
  const cells = [];
  let maxUnits = 0;
  for (const p of people) {
    for (const c of columns) {
      const a = acc.get(`${p.key}\u0000${c.key}`) || { units: 0, runs: 0 };
      maxUnits = Math.max(maxUnits, a.units);
      cells.push({ person: p.key, col: c.key, spentUsd: a.units / UNIT, runs: a.runs });
    }
  }
  return {
    by,
    people: people.map((p) => ({ key: p.key, label: p.label, spentUsd: p.spentUsd, runs: p.runs })),
    columns: columns.map((c) => ({ key: c.key, label: c.label, kind: c.kind })),
    cells,
    maxUsd: maxUnits / UNIT,
  };
}

export function missingKeyTodos(runs, dims = []) {
  const keys = (dims || []).filter((d) => d && d.required).map((d) => d.key);
  if (!keys.length) return { keys, rows: [] };
  const byPerson = new Map();
  for (const r of runs) {
    if (!r.inCohort) continue;
    const missing = keys.filter((k) => valueOf(r, `tag:${k}`) === null);
    if (!missing.length) continue;
    const p = valueOf(r, 'person');
    if (!byPerson.has(p)) byPerson.set(p, { person: p, label: p === null ? 'Unallocated' : r.personLabel || p, units: 0, runs: 0, keys: new Set() });
    const row = byPerson.get(p);
    row.runs += 1;
    row.units += toUnits(r.usd);
    for (const k of missing) row.keys.add(k);
  }
  const rows = [...byPerson.values()].map((x) => ({
    person: x.person, label: x.label, runs: x.runs, spentUsd: x.units / UNIT, keys: keys.filter((k) => x.keys.has(k)),
  })).sort((a, b) => b.spentUsd - a.spentUsd || b.runs - a.runs || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  return { keys, rows };
}
