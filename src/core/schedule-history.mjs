import { getDb } from './db.mjs';
import { rowElapsedMs } from './runs/run-state.mjs';
import { AFTER_RUN_AT, OPEN_PIPELINE, BAD_PIPELINE_REASON } from './scheduler.mjs';

const START_STATUSES = ['fired', 'canceled', 'skipped', 'missed', 'failed'];
const NO_RUN = ['missed', 'skipped', 'canceled'];
const STARTED_BY_PERSON = 'started after all.';
const ENDED = new Set(['finished', 'error', 'stopped']);
const LIMIT_DEFAULT = 200;
const LIMIT_MAX = 500;
const MAX_DATE_MS = 8.64e15;

const isoOf = (ms) => (Number.isFinite(ms) && Math.abs(ms) <= MAX_DATE_MS ? new Date(ms).toISOString() : null);
const marks = (n) => Array.from({ length: n }, () => '?').join(', ');

function startsCte({ now, where = [], args = [] }) {
  return {
    sql: `WITH s AS (
      SELECT t.id, t.schedule_id, t.title, t.project_key, t.project_dir, t.workspace_id, t.pipeline_id, t.status, t.updated_by, t.fail_reason,
        CASE WHEN t.schedule_id IS NOT NULL AND json_valid(t.request) AND json_extract(t.request, '$.internal.extraRun') = 1 THEN 1 ELSE 0 END AS extra_run,
        CASE WHEN t.run_at = ? THEN COALESCE(CASE WHEN t.resume_pipeline_id IS NULL THEN p.started_at END, t.updated_at)
          WHEN t.status = 'fired' AND t.resume_pipeline_id IS NULL AND p.started_at IS NOT NULL AND p.started_at < t.run_at THEN p.started_at
          ELSE t.run_at END AS at,
        p.id AS p_id, p.status AS p_status, p.started_at AS p_started_at,
        p.elapsed_ms, p.elapsed_since, p.heartbeat_at, p.updated_at AS p_updated_at
      FROM scheduled_runs t LEFT JOIN pipelines p ON p.id = t.pipeline_id
      WHERE t.status IN (${marks(START_STATUSES.length)}) AND NOT (t.status = 'canceled' AND (t.run_at > ? OR t.updated_at < t.run_at))${where.map((w) => ` AND ${w}`).join('')}
    )`,
    args: [AFTER_RUN_AT, ...START_STATUSES, isoOf(now), ...args],
  };
}

function outcomeOf(r) {
  if (r.status !== 'fired') return r.status;
  if (r.p_id == null) return 'gone';
  const st = r.p_status;
  if (st === 'done') return 'finished';
  if (st === 'stopped') return 'stopped';
  if (st === 'paused') return 'paused';
  if (st === 'interrupted') return 'interrupted';
  if (OPEN_PIPELINE.includes(st)) return 'running';
  if (st === 'failed' || Object.hasOwn(BAD_PIPELINE_REASON, st)) return 'error';
  return 'running';
}

function durationOf(r, outcome) {
  if (!ENDED.has(outcome)) return null;
  return rowElapsedMs({ elapsed_ms: r.elapsed_ms, elapsed_since: r.elapsed_since, heartbeat_at: r.heartbeat_at, updated_at: r.p_updated_at });
}

export function listScheduleStarts({ limit = LIMIT_DEFAULT, offset = 0, fromMs = null, toMs = null, scheduleId = null, now = Date.now() } = {}) {
  const n = Math.trunc(Number(limit));
  const lim = Number.isFinite(n) ? Math.min(LIMIT_MAX, Math.max(1, n)) : LIMIT_DEFAULT;
  const o = Math.trunc(Number(offset));
  const skip = Number.isSafeInteger(o) && o > 0 ? o : 0;
  const where = [];
  const args = [];
  if (typeof scheduleId === 'string' && scheduleId) { where.push('t.schedule_id = ?'); args.push(scheduleId); }
  const cte = startsCte({ now, where, args });
  const bounds = ['s.at <= ?'];
  const boundArgs = [isoOf(now)];
  const from = fromMs == null ? null : isoOf(Number(fromMs));
  const to = toMs == null ? null : isoOf(Number(toMs));
  if (from) { bounds.push('s.at >= ?'); boundArgs.push(from); }
  if (to) { bounds.push('s.at <= ?'); boundArgs.push(to); }
  const rows = getDb().prepare(`${cte.sql},
    page AS (SELECT * FROM s WHERE ${bounds.join(' AND ')} ORDER BY s.at DESC, s.id ASC LIMIT ? OFFSET ?)
    SELECT page.*, n.problems, n.open_problems, sn.message AS started_message
    FROM page
    LEFT JOIN (
      SELECT ticket_id,
        SUM(severity = 'problem') AS problems,
        SUM(severity = 'problem' AND resolved_at IS NULL) AS open_problems,
        MAX(CASE WHEN kind = 'started' AND severity = 'info' THEN id END) AS started_id
      FROM notifications WHERE ticket_id IN (SELECT id FROM page) GROUP BY ticket_id
    ) n ON n.ticket_id = page.id
    LEFT JOIN notifications sn ON sn.id = n.started_id
    ORDER BY page.at DESC, page.id ASC`).all(...cte.args, ...boundArgs, lim, skip);
  return rows.map((r) => {
    const outcome = outcomeOf(r);
    const problems = Number(r.problems) || 0;
    return {
      ticketId: r.id,
      scheduleId: r.schedule_id || null,
      title: r.title || null,
      projectKey: r.project_key || null,
      projectDir: r.project_dir || null,
      workspaceId: r.workspace_id || null,
      pipelineId: r.pipeline_id || null,
      extraRun: r.extra_run === 1,
      at: r.at,
      startedAt: r.p_started_at || null,
      outcome,
      skipReason: outcome === 'skipped' ? r.fail_reason || null : null,
      durationMs: durationOf(r, outcome),
      late: r.started_message == null ? null : { byPerson: r.started_message === STARTED_BY_PERSON, by: r.updated_by || null },
      resolved: problems > 0 ? (Number(r.open_problems) || 0) === 0 : outcome !== 'missed',
    };
  });
}

export function lastRunsOf(scheduleIds, { now = Date.now() } = {}) {
  const ids = [...new Set((Array.isArray(scheduleIds) ? scheduleIds : []).filter((id) => typeof id === 'string' && id))];
  const out = new Map();
  if (!ids.length) return out;
  const cte = startsCte({
    now,
    where: [`t.schedule_id IN (${marks(ids.length)})`, `t.status NOT IN (${marks(NO_RUN.length)})`],
    args: [...ids, ...NO_RUN],
  });
  const rows = getDb().prepare(`${cte.sql}
    SELECT * FROM (
      SELECT s.*, ROW_NUMBER() OVER (PARTITION BY s.schedule_id ORDER BY s.at DESC, s.id ASC) AS rn FROM s WHERE s.at <= ?
    ) WHERE rn = 1`).all(...cte.args, isoOf(now));
  for (const r of rows) {
    const outcome = outcomeOf(r);
    out.set(r.schedule_id, { at: r.at, outcome, durationMs: durationOf(r, outcome), pipelineId: r.pipeline_id || null });
  }
  return out;
}

export function withLastRuns(schedules) {
  if (!Array.isArray(schedules) || !schedules.length) return Array.isArray(schedules) ? [...schedules] : [];
  const last = lastRunsOf(schedules.map((s) => s && s.id));
  return schedules.map((s) => ({ ...s, lastRun: last.get(s.id) || null }));
}
