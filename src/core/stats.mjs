import { prepare } from './db.mjs';
import { flagEnabled } from './flags.mjs';
import { parseTag, formatTag, MAX_TAGS, TAG_KEY_RE } from '../shared/run-tags.mjs';
import { actorLabel } from './identity.mjs';
import { readTagsFor } from './run-tags-store.mjs';
import {
  budgetStatus, costWindowStart, costWindowEnd, roundUsd,
  askWindowedSpendUsd, requirementsWindowedSpendUsd, designWindowedSpendUsd, testJudgeWindowedSpendUsd, utilityTotals,
  REAL_RUN_HOURS,
} from './cost-budget.mjs';
import { REAL_RUN_SQL } from './real-run.mjs';
import { savedUsd } from '../shared/human-estimate.mjs';
import { LIVE, PARKED, sqlStatuses } from '../shared/run-status.mjs';
import { effectiveHumanRateUsd } from './human-rate.mjs';
import { aggregateReviewQuality, REVIEW_STATS_VERSION } from '../shared/review/quality.mjs';

const RANGES = ['today', 'week', 'month', 'lastMonth', 'custom', 'all'];
const DAY_MS = 86400000;
const MAX_CUSTOM_MS = 5 * 366 * DAY_MS;

function hourStart(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()); }
function dayStart(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function monthStart(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }

function localDay(s, name) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof s === 'string' ? s : '');
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  if (!d || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) throw new RangeError(`${name} must be a date YYYY-MM-DD`);
  return d;
}

function customWindow(from, to) {
  const start = localDay(from, 'from');
  const last = localDay(to, 'to');
  if (last < start) throw new RangeError('to is before from');
  const end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
  if (end - start > MAX_CUSTOM_MS) throw new RangeError('a custom range is at most 5 years');
  return { start, end };
}

const NO_FILTER = Object.freeze({ tags: [], person: null });
const EMPTY_ASK = Object.freeze({ spendUsd: 0, sessions: 0, turns: 0 });
const EMPTY_REQUIREMENTS = Object.freeze({ spendUsd: 0, features: 0 });
const EMPTY_DESIGN = Object.freeze({ spendUsd: 0, designs: 0 });
const isFiltered = (f) => f.tags.length > 0 || f.person != null;
const NOT_TEST = ' AND p.is_test IS NULL';

export function normaliseStatsFilter(filter = {}) {
  const tags = [];
  for (const raw of [].concat(filter?.tags ?? [])) {
    const r = parseTag(raw);
    if (r.error) throw new RangeError(`bad tag filter: ${r.error}`);
    const t = formatTag(r.tag);
    if (!tags.includes(t)) tags.push(t);
  }
  if (tags.length > MAX_TAGS) throw new RangeError(`at most ${MAX_TAGS} tag filters`);
  const person = typeof filter?.person === 'string' && filter.person.trim() ? filter.person.trim() : null;
  return { tags, person };
}

function filterSql(filter) {
  let sql = NOT_TEST; const params = [];
  for (const t of filter.tags) {
    const { tag } = parseTag(t);
    sql += " AND EXISTS (SELECT 1 FROM run_tags ft WHERE ft.pipeline_id = p.id AND ft.key = ? AND (? = '' OR ft.value = ?))";
    params.push(tag.key, tag.value, tag.value);
  }
  if (filter.person != null) { sql += ' AND p.started_by = ?'; params.push(filter.person); }
  return { sql, params };
}

const iso = (ms) => new Date(ms).toISOString();
const WINDOWS = {
  cohort: (a, b) => ({ sql: 'COALESCE(p.started_at, p.updated_at) >= ? AND COALESCE(p.started_at, p.updated_at) < ?', params: [iso(a), iso(b)] }),
  active: (a, b) => ({ sql: 'COALESCE(p.started_at, p.updated_at) < ? AND COALESCE(p.updated_at, p.started_at) >= ?', params: [iso(b), iso(a)] }),
  updated: (a, b) => ({ sql: 'COALESCE(p.updated_at, p.started_at) >= ? AND COALESCE(p.updated_at, p.started_at) < ?', params: [iso(a), iso(b)] }),
};

const TOTALS_COLUMNS = `COUNT(*) AS runs,
      COALESCE(SUM(status = 'done'), 0)                                      AS finished,
      COALESCE(SUM(status = 'stopped'), 0)                                   AS stopped,
      COALESCE(SUM(status = 'error'), 0)                                     AS failed,
      COALESCE(SUM(status IN (${sqlStatuses(PARKED)})), 0)                    AS paused,
      COALESCE(SUM(status IN (${sqlStatuses(LIVE)})), 0)                      AS running,
      COALESCE(SUM(pr_url IS NOT NULL), 0)                                   AS prsOpened,
      COALESCE(SUM(pr_state = 'MERGED'), 0)                                  AS prsMerged,
      COALESCE(SUM(CASE WHEN p.total_cost_usd  > 0 THEN p.total_cost_usd  ELSE COALESCE(s.sc, 0) END), 0) AS spend,
      COALESCE(SUM(CASE WHEN p.total_active_ms > 0 THEN p.total_active_ms ELSE COALESCE(s.sa, 0) END), 0) AS active,
      COALESCE(SUM(${REAL_RUN_HOURS}), 0) AS humanHours,
      COALESCE(SUM(${REAL_RUN_SQL('p')}), 0) AS realRuns`;
const TOTALS_FROM = `
    FROM pipelines p
    LEFT JOIN (SELECT pipeline_id, SUM(cost_usd) sc, SUM(active_ms) sa
               FROM pipeline_steps GROUP BY pipeline_id) s ON s.pipeline_id = p.id`;
const TOTALS_SELECT = `
    SELECT ${TOTALS_COLUMNS}${TOTALS_FROM}`;

export function spendOfPipelines(ids) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!list.length) return { usd: 0, byPipeline: {} };
  const rows = prepare(`SELECT p.id AS id,
      CASE WHEN p.total_cost_usd > 0 THEN p.total_cost_usd ELSE COALESCE(s.sc, 0) END AS usd ${TOTALS_FROM}
    WHERE p.id IN (${list.map(() => '?').join(', ')})`).all(...list);
  const byPipeline = Object.fromEntries(rows.map((r) => [r.id, roundUsd(r.usd)]));
  return { usd: roundUsd(rows.reduce((a, r) => a + Number(r.usd || 0), 0)), byPipeline };
}

const REVIEW_QUALITY_SELECT = `
    SELECT review_stats FROM pipelines
    WHERE status = 'done' AND review_stats IS NOT NULL AND is_test IS NULL
      AND COALESCE(started_at, updated_at) >= ?
      AND COALESCE(started_at, updated_at) <  ?
    ORDER BY COALESCE(started_at, updated_at) DESC`;

export function reviewQuality(fromMs, toMs) {
  const summaries = [];
  for (const r of prepare(REVIEW_QUALITY_SELECT).all(new Date(fromMs).toISOString(), new Date(toMs).toISOString())) {
    let summary;
    try { summary = JSON.parse(r.review_stats); } catch { continue; }
    if (summary?.v === REVIEW_STATS_VERSION) summaries.push(summary);
  }
  return { runs: summaries.length, roles: aggregateReviewQuality(summaries) };
}

function shapeTotals(row) {
  return {
    runs: row.runs, finished: row.finished, stopped: row.stopped, failed: row.failed,
    paused: row.paused, running: row.running,
    prsOpened: row.prsOpened, prsMerged: row.prsMerged,
    workedMs: Number(row.active || 0),
    cohortSpendUsd: roundUsd(row.spend || 0),
    humanHours: Math.round(Number(row.humanHours || 0) * 100) / 100,
    realRuns: Number(row.realRuns || 0),
  };
}

function totalsRow(win, filter) {
  const f = filterSql(filter);
  return shapeTotals(prepare(`${TOTALS_SELECT} WHERE ${win.sql}${f.sql}`).get(...win.params, ...f.params));
}

function cohortTotals(fromMs, toMs, filter = NO_FILTER) { return totalsRow(WINDOWS.cohort(fromMs, toMs), filter); }

function activeTotals(fromMs, toMs, filter = NO_FILTER) { return totalsRow(WINDOWS.active(fromMs, toMs), filter); }

function updatedTotals(fromMs, toMs, filter = NO_FILTER) { return totalsRow(WINDOWS.updated(fromMs, toMs), filter); }

function ledgerSpend(fromMs, toMs, filter = NO_FILTER) {
  if (!isFiltered(filter)) {
    const row = prepare(`SELECT SUM(l.amount_usd) AS s FROM cost_ledger l LEFT JOIN pipelines p ON p.id = l.pipeline_id
      WHERE l.ts >= ? AND l.ts < ?${NOT_TEST}`).get(fromMs, toMs);
    return roundUsd(row?.s || 0);
  }
  const f = filterSql(filter);
  const row = prepare(`SELECT SUM(l.amount_usd) AS s FROM cost_ledger l JOIN pipelines p ON p.id = l.pipeline_id
    WHERE l.ts >= ? AND l.ts < ?${f.sql}`).get(fromMs, toMs, ...f.params);
  return roundUsd(row?.s || 0);
}

function filteredAllTime(filter) {
  const c = totalsRow({ sql: '1 = 1', params: [] }, filter);
  return { spendUsd: c.cohortSpendUsd, activeMs: c.workedMs, humanHours: c.humanHours };
}

function peopleInUse() {
  const names = prepare('SELECT DISTINCT started_by AS who FROM pipelines WHERE started_by IS NOT NULL AND is_test IS NULL').all()
    .map((r) => actorLabel(r.who)).filter(Boolean);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

const COUNT_KEYS = ['runs', 'finished', 'stopped', 'failed', 'paused', 'running', 'prsOpened', 'prsMerged'];
const NONE_ORDER = { value: 0, none: 1, ask: 2, requirements: 3, design: 4 };

export function parseGroupBy(groupBy) {
  if (groupBy == null || groupBy === '') return null;
  if (groupBy === 'person') return { kind: 'person', key: null };
  const m = /^tag:(.*)$/.exec(String(groupBy));
  if (m && TAG_KEY_RE.test(m[1])) return { kind: 'tag', key: m[1] };
  throw new RangeError(`unknown groupBy "${groupBy}"`);
}

function groupSql(g) {
  return g.kind === 'person'
    ? { join: '', col: 'p.started_by', params: [] }
    : { join: ' LEFT JOIN run_tags gt ON gt.pipeline_id = p.id AND gt.key = ?', col: 'gt.value', params: [g.key] };
}

function rowIdentity(g, raw) {
  if (g.kind === 'person') {
    const who = actorLabel(raw);
    return who ? { kind: 'value', key: who, label: who } : { kind: 'none', key: null, label: '(unknown person)' };
  }
  if (raw == null) return { kind: 'none', key: null, label: `(no ${g.key})` };
  return { kind: 'value', key: raw, label: raw || g.key };
}

function groupedRows(g, { win, fromMs, toMs, filter, allTime, ask, requirements, design, totalUsd }) {
  const { join, col, params: jp } = groupSql(g);
  const f = filterSql(filter);
  const rows = new Map();
  const rowFor = (raw) => {
    const id = rowIdentity(g, raw);
    const k = `${id.kind}\u0000${id.key}`;
    if (!rows.has(k)) rows.set(k, { ...id, spentUsd: 0, ...Object.fromEntries(COUNT_KEYS.map((c) => [c, 0])) });
    return rows.get(k);
  };
  for (const r of prepare(`SELECT ${col} AS g, ${TOTALS_COLUMNS}${TOTALS_FROM}${join}
      WHERE ${win.sql}${f.sql} GROUP BY g`).all(...jp, ...win.params, ...f.params)) {
    const row = rowFor(r.g);
    for (const c of COUNT_KEYS) row[c] += r[c];
  }
  const money = allTime
    ? prepare(`SELECT ${col} AS g, ${TOTALS_COLUMNS}${TOTALS_FROM}${join} WHERE 1 = 1${f.sql} GROUP BY g`)
        .all(...jp, ...f.params).map((r) => ({ g: r.g, usd: r.spend }))
    : prepare(`SELECT ${col} AS g, SUM(l.amount_usd) AS usd
        FROM cost_ledger l LEFT JOIN pipelines p ON p.id = l.pipeline_id${join}
        WHERE l.ts >= ? AND l.ts < ?${f.sql} GROUP BY g`).all(...jp, fromMs, toMs, ...f.params);
  for (const r of money) rowFor(r.g).spentUsd += r.usd || 0;

  const out = [...rows.values()].map((r) => ({ ...r, spentUsd: roundUsd(r.spentUsd) }));
  if (ask) out.push({ kind: 'ask', key: null, label: 'Chat', spentUsd: ask.spendUsd,
    sessions: ask.sessions, ...Object.fromEntries(COUNT_KEYS.map((c) => [c, 0])) });
  if (requirements) out.push({ kind: 'requirements', key: null, label: 'Requirements', spentUsd: requirements.spendUsd,
    features: requirements.features, ...Object.fromEntries(COUNT_KEYS.map((c) => [c, 0])) });
  if (design) out.push({ kind: 'design', key: null, label: 'Design', spentUsd: design.spendUsd,
    designs: design.designs, ...Object.fromEntries(COUNT_KEYS.map((c) => [c, 0])) });
  const kept = out.filter((r) => r.spentUsd !== 0 || r.runs !== 0)
    .sort((a, b) => NONE_ORDER[a.kind] - NONE_ORDER[b.kind] || b.spentUsd - a.spentUsd
      || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const drift = roundUsd(totalUsd - kept.reduce((a, r) => a + r.spentUsd, 0));
  if (drift && kept.length) {
    const top = kept.reduce((m, r) => (r.spentUsd > m.spentUsd ? r : m), kept[0]);
    top.spentUsd = roundUsd(top.spentUsd + drift);
  }
  return kept;
}

const MAX_TAG_KEYS = 50;

function normaliseTagKeys(tagKeys) {
  if (tagKeys == null) return null;
  const out = [];
  for (const raw of [].concat(tagKeys)) {
    const k = String(raw);
    if (!TAG_KEY_RE.test(k)) throw new RangeError(`bad tagKey "${k}"`);
    if (!out.includes(k)) out.push(k);
  }
  if (out.length > MAX_TAG_KEYS) throw new RangeError(`at most ${MAX_TAG_KEYS} tag keys`);
  return out;
}

function tagGroupsFor(configured, ctx) {
  const table = (key, isConfigured) => ({ key, configured: isConfigured, rows: groupedRows({ kind: 'tag', key }, ctx) });
  const valueUsd = (t) => t.rows.reduce((a, r) => a + (r.kind === 'value' ? r.spentUsd : 0), 0);
  const others = prepare('SELECT DISTINCT key FROM run_tags ORDER BY key').all().map((r) => r.key)
    .filter((k) => !configured.includes(k))
    .map((k) => table(k, false))
    .filter((t) => t.rows.some((r) => r.kind === 'value'))
    .sort((a, b) => valueUsd(b) - valueUsd(a) || (a.key < b.key ? -1 : 1));
  return configured.map((k) => table(k, true)).concat(others);
}

const FACT_SELECT = `
    SELECT p.id AS id, p.project_key AS projectKey, pj.name AS projectName, p.started_by AS who, p.status AS status,
      p.pr_url AS prUrl, p.pr_state AS prState, COALESCE(${REAL_RUN_HOURS}, 0) AS hours,
      COALESCE(p.started_at, p.updated_at) AS startedAt,
      json_extract(CASE WHEN json_valid(p.stepper) THEN p.stepper END, '$.template.name') AS wfName,
      json_extract(CASE WHEN json_valid(p.stepper) THEN p.stepper END, '$.template.id') AS wfId,
      CASE WHEN p.total_cost_usd > 0 THEN p.total_cost_usd ELSE COALESCE(s.sc, 0) END AS totalUsd${TOTALS_FROM}
    LEFT JOIN projects pj ON pj.key = p.project_key`;
const FACT_STATUS = { done: 'finished', stopped: 'stopped', error: 'failed', paused: 'paused', interrupted: 'paused' };
// Why: A deleted run keeps its ledger rows: without a fact of its own, its money lands on another run.
const ORPHAN_FACT = Object.freeze({ person: null, project: null, workflow: null, status: null, pr: null,
  usd: 0, hours: 0, inCohort: false, orphan: true, startedMs: null, hourBucket: -1 });

function projectOf(name, key) {
  if (name) return String(name);
  const k = String(key || '');
  return k ? k.replace(/-[0-9a-f]{8}$/, '') || k : null;
}

function factOf(r, inCohort) {
  return {
    id: r.id, person: actorLabel(r.who) || null, project: projectOf(r.projectName, r.projectKey),
    workflow: r.wfName || r.wfId || null, status: FACT_STATUS[r.status] || 'running',
    pr: r.prUrl ? (r.prState === 'MERGED' ? 'merged' : 'opened') : null,
    tags: {}, usd: 0, hours: inCohort ? Math.round(Number(r.hours || 0) * 100) / 100 : 0, inCohort,
    startedMs: Date.parse(r.startedAt) || null, hourBucket: -1, spend: [],
  };
}

function ledgerByRun(fromMs, toMs, filter) {
  if (!isFiltered(filter)) {
    return prepare(`SELECT l.pipeline_id AS id, SUM(l.amount_usd) AS usd FROM cost_ledger l LEFT JOIN pipelines p ON p.id = l.pipeline_id
      WHERE l.ts >= ? AND l.ts < ?${NOT_TEST} GROUP BY l.pipeline_id`).all(fromMs, toMs);
  }
  const f = filterSql(filter);
  return prepare(`SELECT l.pipeline_id AS id, SUM(l.amount_usd) AS usd FROM cost_ledger l JOIN pipelines p ON p.id = l.pipeline_id
    WHERE l.ts >= ? AND l.ts < ?${f.sql} GROUP BY l.pipeline_id`).all(fromMs, toMs, ...f.params);
}

function reportFacts({ win, fromMs, toMs, allTime, filter, pipelineSpendUsd, buckets = null }) {
  const f = filterSql(filter);
  const facts = new Map();
  for (const r of prepare(`${FACT_SELECT} WHERE ${win.sql}${f.sql}`).all(...win.params, ...f.params)) {
    const x = factOf(r, true);
    if (allTime) x.usd = roundUsd(r.totalUsd || 0);
    facts.set(r.id, x);
  }
  if (!allTime) {
    const money = ledgerByRun(fromMs, toMs, filter);
    const missing = money.map((m) => m.id).filter((id) => id && !facts.has(id));
    for (let i = 0; i < missing.length; i += 500) {
      const chunk = missing.slice(i, i + 500);
      for (const r of prepare(`${FACT_SELECT} WHERE p.id IN (${chunk.map(() => '?').join(', ')})`).all(...chunk)) {
        facts.set(r.id, factOf(r, false));
      }
    }
    for (const m of money) {
      let x = facts.get(m.id);
      if (!x) { x = { ...ORPHAN_FACT, id: `orphan:${m.id}`, tags: {}, spend: [] }; facts.set(x.id, x); }
      x.usd = roundUsd(x.usd + (m.usd || 0));
    }
  }
  for (const [id, list] of readTagsFor([...facts.values()].filter((x) => !x.orphan).map((x) => x.id))) {
    const x = facts.get(id);
    for (const t of list) { const { tag } = parseTag(t); if (tag) x.tags[tag.key] = tag.value; }
  }
  const list = [...facts.values()];
  const drift = roundUsd(pipelineSpendUsd - list.reduce((a, x) => a + x.usd, 0));
  if (drift && list.length) {
    const top = list.reduce((m, x) => (x.usd > m.usd ? x : m), list[0]);
    top.usd = roundUsd(top.usd + drift);
  }
  if (buckets && buckets.length) {
    buckets.forEach(({ startMs, endMs }, i) => {
      for (const m of ledgerByRun(startMs, endMs, filter)) {
        const x = facts.get(m.id) || facts.get(`orphan:${m.id}`);
        if (x && m.usd) x.spend.push([i, roundUsd(m.usd)]);
      }
    });
    for (const x of list) {
      if (!x.inCohort || x.startedMs == null) continue;
      const at = Math.max(x.startedMs, buckets[0].startMs);
      x.hourBucket = buckets.findIndex((b) => at >= b.startMs && at < b.endMs);
    }
  }
  return list;
}

function askTotals(fromMs, toMs) {
  const row = prepare(`
    SELECT COALESCE(SUM(amount_usd), 0)                        AS s,
           COUNT(DISTINCT thread_id)                           AS sessions,
           COUNT(DISTINCT COALESCE(message_id, 'row:' || id))  AS turns
    FROM ask_cost_ledger WHERE ts >= ? AND ts < ?`).get(fromMs, toMs);
  return { spendUsd: roundUsd(row?.s || 0), sessions: row?.sessions || 0, turns: row?.turns || 0 };
}

function requirementsTotals(fromMs, toMs) {
  const row = prepare(`
    SELECT COALESCE(SUM(amount_usd), 0) AS s, COUNT(DISTINCT CASE WHEN amount_usd > 0 THEN NULLIF(feature_seq, 0) END) AS features
    FROM req_cost_ledger WHERE ts >= ? AND ts < ?`).get(fromMs, toMs);
  return { spendUsd: roundUsd(row?.s || 0), features: row?.features || 0 };
}

function designTotals(fromMs, toMs) {
  const row = prepare(`
    SELECT COALESCE(SUM(amount_usd), 0) AS s, COUNT(DISTINCT design_id) AS designs
    FROM design_cost_ledger WHERE ts >= ? AND ts < ?`).get(fromMs, toMs);
  return { spendUsd: roundUsd(row?.s || 0), designs: row?.designs || 0 };
}

export function budgetWindowSavings(budget) {
  const row = prepare(`
    SELECT COALESCE(SUM(${REAL_RUN_HOURS}), 0) AS humanHours
    FROM pipelines p
    WHERE COALESCE(p.started_at, p.updated_at) >= ?
      AND COALESCE(p.started_at, p.updated_at) <  ?
      AND p.is_test IS NULL`)
    .get(new Date(budget.windowStartMs).toISOString(), new Date(budget.windowEndMs).toISOString());
  const windowHumanHours = Math.round(Number(row?.humanHours || 0) * 100) / 100;
  const testRow = prepare(`SELECT SUM(l.amount_usd) AS s FROM cost_ledger l JOIN pipelines p ON p.id = l.pipeline_id
    WHERE l.ts >= ? AND p.is_test IS NOT NULL`).get(budget.windowStartMs);
  const spendUsd = roundUsd(budget.windowSpendUsd - (testRow?.s || 0) - testJudgeWindowedSpendUsd(budget.windowStartMs));
  return {
    windowHumanHours,
    windowSavedUsd: savedUsd(windowHumanHours, effectiveHumanRateUsd(), spendUsd),
  };
}

function buildBuckets(windowStart, now, bucket) {
  const out = [];
  if (bucket === 'hour') {
    for (let h = hourStart(windowStart); h <= now;
         h = new Date(h.getFullYear(), h.getMonth(), h.getDate(), h.getHours() + 1)) {
      out.push({ startMs: h.getTime(),
        endMs: new Date(h.getFullYear(), h.getMonth(), h.getDate(), h.getHours() + 1).getTime() });
    }
  } else if (bucket === 'day') {
    for (let d = dayStart(windowStart); d <= now; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      out.push({ startMs: d.getTime(), endMs: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() });
    }
  } else {
    for (let m = monthStart(windowStart); m <= now; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) {
      out.push({ startMs: m.getTime(), endMs: new Date(m.getFullYear(), m.getMonth() + 1, 1).getTime() });
    }
  }
  return out;
}

export function getStats({ range = 'month', now = new Date(), from = null, to = null, filter: rawFilter = null, groupBy = null, tagKeys = null, report = false,
  requirementsEnabled = undefined, designEnabled = undefined } = {}) {
  if (!RANGES.includes(range)) throw new RangeError(`unknown stats range: ${range}`);
  const filter = normaliseStatsFilter(rawFilter || {});
  const filtered = isFiltered(filter);
  const group = parseGroupBy(groupBy);
  const tagKeyList = normaliseTagKeys(tagKeys);
  const budget = budgetStatus(now);
  const rate = effectiveHumanRateUsd();

  let windowStart, windowEnd, prevStart, prevEnd, bucket;
  if (range === 'today') {
    windowStart = dayStart(now);
    windowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    prevStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    prevEnd = windowStart; bucket = 'hour';
  } else if (range === 'week') {
    windowStart = costWindowStart(now, 'weekly'); windowEnd = costWindowEnd(now, 'weekly');
    prevStart = new Date(windowStart.getFullYear(), windowStart.getMonth(), windowStart.getDate() - 7);
    prevEnd = windowStart; bucket = 'day';
  } else if (range === 'month') {
    windowStart = costWindowStart(now, 'monthly'); windowEnd = costWindowEnd(now, 'monthly');
    prevStart = new Date(windowStart.getFullYear(), windowStart.getMonth() - 1, 1);
    prevEnd = windowStart; bucket = 'day';
  } else if (range === 'lastMonth') {
    windowStart = new Date(now.getFullYear(), now.getMonth() - 1, 1); windowEnd = monthStart(now);
    prevStart = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    prevEnd = windowStart; bucket = 'day';
  } else if (range === 'custom') {
    ({ start: windowStart, end: windowEnd } = customWindow(from, to));
    // Why: Summer time leaves a fraction here; unrounded, the previous window can start a day off.
    const days = Math.round((windowEnd - windowStart) / DAY_MS);
    prevStart = new Date(windowStart.getFullYear(), windowStart.getMonth(), windowStart.getDate() - days);
    prevEnd = windowStart; bucket = days > 92 ? 'month' : 'day';
  } else {
    windowStart = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    windowEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    prevStart = null; prevEnd = null; bucket = 'month';
  }

  const windowTotalsFn = range === 'today' ? activeTotals : cohortTotals;
  const shapeWindow = (fromMs, toMs) => {
    const c = windowTotalsFn(fromMs, toMs, filter);
    const pipelineSpendUsd = ledgerSpend(fromMs, toMs, filter);
    const ask = filtered ? EMPTY_ASK : askTotals(fromMs, toMs);
    const requirements = filtered ? EMPTY_REQUIREMENTS : requirementsTotals(fromMs, toMs);
    const design = filtered ? EMPTY_DESIGN : designTotals(fromMs, toMs);
    const spentUsd = roundUsd(pipelineSpendUsd + ask.spendUsd + requirements.spendUsd + design.spendUsd);
    return {
      spentUsd, pipelineSpendUsd, ask, requirements, design,
      humanHours: c.humanHours, savedUsd: savedUsd(c.humanHours, rate, spentUsd),
      workedMs: c.workedMs,
      runs: c.runs, finished: c.finished, stopped: c.stopped, failed: c.failed,
      paused: c.paused, running: c.running,
      prsOpened: c.prsOpened, prsMerged: c.prsMerged, realRuns: c.realRuns,
    };
  };

  let totals;
  if (range === 'all') {
    const at = filteredAllTime(filter);
    const c = cohortTotals(0, windowEnd.getTime(), filter);
    const ask = filtered ? EMPTY_ASK : askTotals(0, windowEnd.getTime());
    const requirements = filtered ? EMPTY_REQUIREMENTS : requirementsTotals(0, windowEnd.getTime());
    const design = filtered ? EMPTY_DESIGN : designTotals(0, windowEnd.getTime());
    const spentUsd = roundUsd(at.spendUsd + ask.spendUsd + requirements.spendUsd + design.spendUsd);
    totals = {
      spentUsd,
      pipelineSpendUsd: at.spendUsd, ask, requirements, design,
      humanHours: at.humanHours,
      savedUsd: savedUsd(at.humanHours, rate, spentUsd),
      workedMs: at.activeMs,
      runs: c.runs, finished: c.finished, stopped: c.stopped, failed: c.failed,
      paused: c.paused, running: c.running,
      prsOpened: c.prsOpened, prsMerged: c.prsMerged, realRuns: c.realRuns,
    };
  } else {
    totals = shapeWindow(windowStart.getTime(), windowEnd.getTime());
  }

  const prev = prevStart ? shapeWindow(prevStart.getTime(), prevEnd.getTime()) : null;

  const bucketTotalsFn = range === 'today' ? updatedTotals : cohortTotals;
  // Why: A month bucket reaches past a custom range: unclamped, it counts money from outside the window.
  const seriesEnd = new Date(Math.min(now.getTime(), windowEnd.getTime() - 1));
  const seriesWindows = buildBuckets(windowStart, seriesEnd, bucket).map(({ startMs: s0, endMs: e0 }) => ({
    startMs: Math.max(s0, windowStart.getTime()), endMs: Math.min(e0, windowEnd.getTime()),
  }));
  const series = seriesWindows.map(({ startMs, endMs }) => {
    const c = bucketTotalsFn(startMs, endMs, filter);
    return {
      bucketStartMs: startMs,
      spentUsd: roundUsd(ledgerSpend(startMs, endMs, filter)
        + (filtered ? 0 : askWindowedSpendUsd(startMs, endMs) + requirementsWindowedSpendUsd(startMs, endMs)
          + designWindowedSpendUsd(startMs, endMs))),
      finished: c.finished, stopped: c.stopped, failed: c.failed,
    };
  });

  const groupCtx = {
    win: range === 'all' ? WINDOWS.cohort(0, windowEnd.getTime())
      : (range === 'today' ? WINDOWS.active : WINDOWS.cohort)(windowStart.getTime(), windowEnd.getTime()),
    fromMs: windowStart.getTime(), toMs: windowEnd.getTime(), filter,
    allTime: range === 'all', ask: filtered ? null : totals.ask,
    requirements: filtered ? null : totals.requirements, design: filtered ? null : totals.design,
    totalUsd: totals.spentUsd,
  };
  const groups = group ? {
    by: groupBy,
    label: group.kind === 'person' ? 'person' : group.key,
    rows: groupedRows(group, groupCtx),
  } : null;
  const tagGroups = tagKeyList ? tagGroupsFor(tagKeyList, groupCtx) : null;

  const out = {
    range, bucket,
    windowStartMs: windowStart.getTime(), windowEndMs: windowEnd.getTime(),
    totals, prev, budget, series, humanRateUsd: rate,
    filter, filtered, groupBy: group ? groupBy : null, groups, tagGroups, people: peopleInUse(),
    utility: filtered ? { naming: { usd: 0, count: 0 } } : utilityTotals(range === 'all' ? 0 : windowStart.getTime(), windowEnd.getTime()),
  };
  if (report) {
    const winOf = range === 'today' ? WINDOWS.active : WINDOWS.cohort;
    out.report = {
      buckets: seriesWindows.map((b) => b.startMs),
      runs: reportFacts({ win: groupCtx.win, fromMs: groupCtx.fromMs, toMs: groupCtx.toMs, allTime: range === 'all',
        filter, pipelineSpendUsd: totals.pipelineSpendUsd, buckets: seriesWindows }),
      prevRuns: prev ? reportFacts({ win: winOf(prevStart.getTime(), prevEnd.getTime()), fromMs: prevStart.getTime(),
        toMs: prevEnd.getTime(), allTime: false, filter, pipelineSpendUsd: prev.pipelineSpendUsd }) : null,
      ask: filtered ? null : {
        spentUsd: totals.ask.spendUsd,
        prevSpentUsd: prev ? prev.ask.spendUsd : null,
        series: seriesWindows.map((b) => roundUsd(askWindowedSpendUsd(b.startMs, b.endMs))),
      },
      requirements: filtered ? null : {
        spentUsd: totals.requirements.spendUsd,
        prevSpentUsd: prev ? prev.requirements.spendUsd : null,
        series: seriesWindows.map((b) => roundUsd(requirementsWindowedSpendUsd(b.startMs, b.endMs))),
      },
      design: filtered ? null : {
        spentUsd: totals.design.spendUsd,
        prevSpentUsd: prev ? prev.design.spendUsd : null,
        series: seriesWindows.map((b) => roundUsd(designWindowedSpendUsd(b.startMs, b.endMs))),
      },
    };
  }
  if (!(requirementsEnabled ?? flagEnabled('requirements'))) {
    delete totals.requirements;
    if (prev) delete prev.requirements;
    const r = out.report && out.report.requirements;
    if (out.report && !(r && (r.spentUsd || r.prevSpentUsd || r.series.some((x) => x)))) delete out.report.requirements;
  }
  if (!(designEnabled ?? flagEnabled('design'))) {
    delete totals.design;
    if (prev) delete prev.design;
    const r = out.report && out.report.design;
    if (out.report && !(r && (r.spentUsd || r.prevSpentUsd || r.series.some((x) => x)))) delete out.report.design;
  }
  return out;
}
