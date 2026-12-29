import { randomUUID, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

import { getDb, tx } from './db.mjs';
import { worcaHome } from './projects.mjs';
import { projectKey, isNoProjectKey } from './store.mjs';
import { NO_PROJECT_ERRORS } from '../shared/no-project.mjs';
import { CHANGED_NOTHING_CLAUSE } from '../shared/run-sequence-words.mjs';
import { LIVE } from '../shared/run-status.mjs';
import { addNotification, resolveNotifications } from './notifications.mjs';
import { usageLimitSwitches, engineList } from '../shared/engine-switch.mjs';
import { DEFAULT_WORKFLOW_ID } from '../shared/workflow-capabilities.mjs';
import { GONE_STEP_TEXT, holdsGoneStep, startedWorkflowId } from './memory/gone-step.mjs';
import { readyEnginesCached } from './engines/ready-cache.mjs';
import { readRunTags } from './run-tags-store.mjs';
import { parseJsonOr } from './json-file.mjs';
import {
  normalizeRule, nextOccurrence, countOccurrences, isSubDaily, describeRule, OVERLAP_POLICIES, MISSED_POLICIES,
} from '../shared/schedule/recurrence.mjs';
import { proseHead } from './ask/redact.mjs';
import { TICKET_AFTER_POLICIES, checkIfMissed, normGrace, normMaxFailures } from './schedule-fields.mjs';

export { AFTER_POLICIES, TICKET_AFTER_POLICIES, checkAfterPolicy, checkGraceMin, checkIfMissed, checkMaxFailures, checkRunAt } from './schedule-fields.mjs';

export const TICKET_STATUSES = ['scheduled', 'firing', 'fired', 'canceled', 'skipped', 'missed', 'failed'];
// Why: An older build on the same home must not see this ticket as due: it would start too early.
export const AFTER_RUN_AT = '9999-12-31T00:00:00.000Z';
const AFTER_KINDS = ['ticket', 'pipeline'];
const OPEN_TICKET = ['scheduled', 'firing'];
export const RETRY_BACKOFF_MIN = [1, 2, 5, 10, 15, 30];
export const ON_TIME_SLACK_MS = 90_000;
export const LATE_NOTICE_MS = 5 * 60_000;
const LIVE_PIPELINE = LIVE;
export const FIRED_UNKNOWN_LIVE_MS = 3 * 60_000;
export const TICKET_RETENTION_DAYS = 30;
const FOREIGN_OWNER_FRESH_MS = 2 * 60_000;
const STALE_FIRING_MS = 10 * 60_000;

const iso = (ms) => new Date(ms).toISOString();

export function defaultPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

export function scheduleStageDir(id) {
  return join(worcaHome(), 'scheduled', String(id).replace(/[^A-Za-z0-9_-]/g, ''));
}
function removeStage(id) {
  try { rmSync(scheduleStageDir(id), { recursive: true, force: true }); } catch {}
}

export function summarizeRequest(req) {
  const r = req && typeof req === 'object' ? req : {};
  const text = typeof r.prompt === 'string' && r.prompt ? r.prompt : (typeof r.promptMarkdown === 'string' ? r.promptMarkdown : '');
  const src = r.source && typeof r.source === 'object' ? r.source : null;
  return {
    target: r.workspaceId ? 'workspace' : 'project',
    workflowId: r.workflowId || DEFAULT_WORKFLOW_ID,
    guardrailsId: r.guardrailsId || null,
    prompt: text.length > 280 ? `${proseHead(text, 280)}…` : text,
    source: src ? { type: src.type || null, plugin: src.plugin || null, sourceId: src.sourceId || null, taskId: src.taskId || null, title: src.title || null, url: src.url || null } : null,
    sourceBranch: r.sourceBranch || null,
    featureBranch: r.featureBranch || null,
    scanRuns: typeof r.scanRuns === 'number' ? r.scanRuns : null,
    mock: !!r.mock,
    extras: Array.isArray(r.internal?.extrasPaths) ? r.internal.extrasPaths.length : 0,
    ...(r.sameAsSource === true ? { sameAsSource: true } : {}),
    ...(r.pr && typeof r.pr === 'object' ? { pr: { open: r.pr.open ?? null } } : {}),
  };
}

function rowToTicket(r, { withRequest = false } = {}) {
  if (!r) return null;
  const request = parseJsonOr(r.request, {});
  const t = {
    id: r.id,
    kind: 'once',
    scheduleId: r.schedule_id || null,
    title: r.title || null,
    projectKey: r.project_key || null,
    projectDir: r.project_dir || null,
    workspaceId: r.workspace_id || null,
    runAt: r.run_at,
    scheduledFor: r.run_at,
    status: r.status,
    ifMissed: r.if_missed,
    graceMin: r.grace_min,
    attempts: r.attempts,
    retryAt: r.retry_at || null,
    queued: !!r.queued,
    forced: !!r.forced,
    after: r.after_kind ? { kind: r.after_kind, id: r.after_id, policy: r.after_policy || 'done' } : null,
    resumePipelineId: r.resume_pipeline_id || null,
    sourceFromPrevious: !!r.source_from_previous,
    ownerPid: r.owner_pid ?? null,
    ownerHost: r.owner_host || null,
    pipelineId: r.pipeline_id || null,
    failReason: r.fail_reason || null,
    askThreadId: r.ask_thread_id || null,
    askCardId: r.ask_card_id || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    createdBy: r.created_by || null,
    updatedBy: r.updated_by || null,
    summary: summarizeRequest(request),
    ...(r.preset_id ? { presetId: r.preset_id } : {}),
    ...(r.schedule_id && request.internal?.extraRun === true ? { extraRun: true } : {}),
  };
  if (withRequest) t.request = request;
  return t;
}

const ENDED_LAST_RESULT = { done: 'completed', stopped: 'stopped', error: 'error', failed: 'error' };
function lastResultOf(r) {
  if (r.last_result !== 'paused') return r.last_result || null;
  const run = getDb().prepare(`SELECT p.status FROM scheduled_runs t JOIN pipelines p ON p.id = t.pipeline_id
    WHERE t.schedule_id = ? AND t.status = 'fired' ORDER BY p.started_at DESC LIMIT 1`).get(r.id);
  return (run && ENDED_LAST_RESULT[run.status]) || 'paused';
}

function lastSkipOf(scheduleId) {
  const last = getDb().prepare(`SELECT status, updated_at, fail_reason FROM scheduled_runs
    WHERE schedule_id = ? AND status IN ('skipped', 'fired') ORDER BY updated_at DESC, rowid DESC LIMIT 1`).get(scheduleId);
  return last?.status === 'skipped' ? { at: last.updated_at, reason: last.fail_reason } : null;
}

function rowToSchedule(r, { withRequest = false } = {}) {
  if (!r) return null;
  const request = parseJsonOr(r.request, {});
  const rule = parseJsonOr(r.rule, null);
  const s = {
    id: r.id,
    kind: 'recurring',
    title: r.title || null,
    projectKey: r.project_key || null,
    projectDir: r.project_dir || null,
    workspaceId: r.workspace_id || null,
    rule,
    sentence: describeRule(rule),
    tz: rule?.tz || null,
    overlap: r.overlap,
    maxFailures: r.max_failures,
    failureStreak: r.failure_streak,
    ifMissed: r.if_missed,
    graceMin: r.grace_min,
    status: r.status,
    pauseReason: r.pause_reason || null,
    runsCount: r.runs_count,
    nextRunAt: r.next_run_at || null,
    lastResult: lastResultOf(r),
    lastSkip: lastSkipOf(r.id),
    askThreadId: r.ask_thread_id || null,
    askCardId: r.ask_card_id || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    createdBy: r.created_by || null,
    updatedBy: r.updated_by || null,
    summary: summarizeRequest(request),
    ...(r.preset_id ? { presetId: r.preset_id } : {}),
  };
  if (withRequest) s.request = request;
  return s;
}

function targetCols({ projectDir = null, workspaceId = null }, { allowNoProject = false } = {}) {
  const key = projectDir ? projectKey(projectDir) : null;
  if (isNoProjectKey(key) && !allowNoProject) throw new Error(NO_PROJECT_ERRORS.schedule);
  return {
    project_key: key,
    project_dir: projectDir || null,
    workspace_id: workspaceId || null,
  };
}

function normPolicy(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function normAfter(after) {
  if (!after || typeof after !== 'object') return null;
  const kind = String(after.kind || '');
  const id = typeof after.id === 'string' ? after.id.trim() : '';
  return AFTER_KINDS.includes(kind) && id ? { kind, id } : null;
}

export function createTicket({
  id = randomUUID(), scheduleId = null, title = null, projectDir = null, workspaceId = null,
  runAtMs, request, ifMissed = 'run', graceMin = 360, ownerPid = null, ownerHost = null,
  askThreadId = null, askCardId = null, forced = false,
  after = null, afterPolicy = 'done', sourceFromPrevious = false,
  resumePipelineId = null,
  presetId = null,
  createdBy = null,
  now = Date.now(),
}) {
  const chained = normAfter(after);
  if (after && !chained) throw new Error('createTicket: after.kind must be ticket | pipeline and after.id a string');
  if (resumePipelineId != null && (typeof resumePipelineId !== 'string' || !resumePipelineId.trim())) throw new Error('createTicket: resumePipelineId must be a non-empty string');
  if (resumePipelineId && chained) {
    const why = resumeWaitError(chained, resumePipelineId.trim());
    if (why) throw new Error(`createTicket: ${why}`);
  }
  if (!chained && !Number.isFinite(runAtMs)) throw new Error('createTicket: runAtMs is required');
  const tc = targetCols({ projectDir, workspaceId }, { allowNoProject: !!resumePipelineId });
  const ts = iso(now);
  getDb().prepare(`
    INSERT INTO scheduled_runs (id, schedule_id, title, project_key, project_dir, workspace_id, run_at, request,
      status, if_missed, grace_min, owner_pid, owner_host, ask_thread_id, ask_card_id, forced,
      after_kind, after_id, after_policy, source_from_previous, resume_pipeline_id, preset_id, created_at, updated_at, created_by, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, scheduleId, title, tc.project_key, tc.project_dir, tc.workspace_id, chained ? AFTER_RUN_AT : iso(runAtMs), JSON.stringify(request || {}),
    normPolicy(ifMissed, MISSED_POLICIES, 'run'), normGrace(graceMin), ownerPid, ownerPid != null ? (ownerHost || hostname()) : null,
    askThreadId, askCardId, forced ? 1 : 0,
    chained ? chained.kind : null, chained ? chained.id : null, normPolicy(afterPolicy, TICKET_AFTER_POLICIES, 'done'), chained && sourceFromPrevious && !resumePipelineId ? 1 : 0,
    resumePipelineId ? resumePipelineId.trim() : null, presetId || null, ts, ts, byOf(createdBy), byOf(createdBy));
  return getTicket(id);
}

export function getTicket(id, opts = {}) {
  return rowToTicket(getDb().prepare('SELECT * FROM scheduled_runs WHERE id = ?').get(String(id)), opts);
}

export function listTickets({ projectDir = null, workspaceId = null, scheduleId = null, all = false, oneShotOnly = false, limit = 500, newestFirst = false } = {}) {
  const where = [];
  const args = [];
  if (projectDir) { where.push('project_key = ?'); args.push(projectKey(projectDir)); }
  if (workspaceId) { where.push('workspace_id = ?'); args.push(workspaceId); }
  if (scheduleId) { where.push('schedule_id = ?'); args.push(scheduleId); }
  if (oneShotOnly) where.push('schedule_id IS NULL');
  if (!all) where.push("status IN ('scheduled', 'firing', 'missed')");
  const sql = `SELECT * FROM scheduled_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY run_at ${newestFirst ? 'DESC' : 'ASC'} LIMIT ${Math.max(1, Math.min(2000, Number(limit) || 500))}`;
  return getDb().prepare(sql).all(...args).map((r) => rowToTicket(r));
}

function touchTicket(id, sets, args, now, by = undefined) {
  if (by !== undefined && byOf(by)) return getDb().prepare(`UPDATE scheduled_runs SET ${sets}, updated_at = ?, updated_by = ? WHERE id = ?`).run(...args, iso(now), byOf(by), id).changes;
  return getDb().prepare(`UPDATE scheduled_runs SET ${sets}, updated_at = ? WHERE id = ?`).run(...args, iso(now), id).changes;
}

function byOf(by) {
  const v = typeof by === 'string' ? by.trim() : '';
  return v && v.length <= 200 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v) ? v : null;
}

export function updateTicket(id, { runAtMs, ifMissed, graceMin, after, afterPolicy, sourceFromPrevious } = {}, { now = Date.now(), by = undefined } = {}) {
  const t = getTicket(id);
  if (!t || !['scheduled', 'missed'].includes(t.status)) return null;
  const sets = [];
  const args = [];
  if (Number.isFinite(runAtMs) && after) throw new Error('updateTicket: give runAtMs OR after, not both');
  if (Number.isFinite(runAtMs)) {
    sets.push('run_at = ?', "status = 'scheduled'", 'attempts = 0', 'retry_at = NULL', 'queued = 0', 'forced = 0', 'fail_reason = NULL',
      'after_kind = NULL', 'after_id = NULL', "after_policy = 'done'", 'source_from_previous = 0');
    args.push(iso(runAtMs));
  }
  const chained = after === undefined ? undefined : normAfter(after);
  if (after !== undefined && after !== null && !chained) throw new Error('updateTicket: after.kind must be ticket | pipeline and after.id a string');
  if (chained && t.resumePipelineId) {
    const why = resumeWaitError(chained, t.resumePipelineId);
    if (why) throw new Error(`updateTicket: ${why}`);
  }
  if (chained && chained.kind === 'ticket' && chained.id === t.id) throw new Error('updateTicket: a ticket cannot wait on itself; it is this run');
  if (chained && waitReaches(chained, { ticketId: t.id })) {
    const ref = afterRefOf(chained.id);
    throw new Error(`updateTicket: ‘${(ref && ref.title) || chained.id.slice(0, 8)}’ already waits for this run`);
  }
  if (chained) {
    sets.push('run_at = ?', 'after_kind = ?', 'after_id = ?', "status = 'scheduled'", 'attempts = 0', 'retry_at = NULL', 'queued = 0', 'forced = 0', 'fail_reason = NULL');
    args.push(AFTER_RUN_AT, chained.kind, chained.id);
  }
  if (afterPolicy !== undefined && !Number.isFinite(runAtMs) && TICKET_AFTER_POLICIES.includes(afterPolicy)) { sets.push('after_policy = ?'); args.push(afterPolicy); }
  if (sourceFromPrevious !== undefined && !t.resumePipelineId && (chained || (t.after && !Number.isFinite(runAtMs)))) { sets.push('source_from_previous = ?'); args.push(sourceFromPrevious ? 1 : 0); }
  if (ifMissed !== undefined) { sets.push('if_missed = ?'); args.push(normPolicy(ifMissed, MISSED_POLICIES, t.ifMissed)); }
  if (graceMin !== undefined) { sets.push('grace_min = ?'); args.push(normGrace(graceMin, t.graceMin)); }
  if (!sets.length) return t;
  touchTicket(id, sets.join(', '), args, now, by);
  if (Number.isFinite(runAtMs) || chained) resolveNotifications({ ticketId: id, kinds: ['missed', 'failed'] });
  return getTicket(id);
}

export function cancelTicket(id, { now = Date.now(), by = undefined } = {}) {
  const changed = getDb().prepare("UPDATE scheduled_runs SET status = 'canceled', updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ? AND status IN ('scheduled', 'missed')")
    .run(iso(now), byOf(by), String(id)).changes;
  if (!changed) return null;
  const t = getTicket(id);
  resolveNotifications({ ticketId: id });
  if (!t.scheduleId) removeStage(id);
  return t;
}

export function resumeTicketsFor(pipelineId) {
  if (typeof pipelineId !== 'string' || !pipelineId) return [];
  return getDb().prepare("SELECT * FROM scheduled_runs WHERE resume_pipeline_id = ? AND status IN ('scheduled', 'missed')")
    .all(pipelineId).map((r) => rowToTicket(r));
}

export function cancelResumeTicketsFor(pipelineId, { now = Date.now(), by = undefined, reason = 'the run was resumed or stopped by hand' } = {}) {
  const open = resumeTicketsFor(pipelineId);
  for (const t of open) {
    cancelTicket(t.id, { now, by });
    addNotification({
      kind: 'canceled', severity: 'info', scheduleId: null, ticketId: t.id,
      pipelineId, projectDir: t.projectDir, title: t.title,
      message: `was canceled: ${reason}${byOf(by) ? ` (by ${byOf(by)})` : ''}.`, now: new Date(now),
    });
  }
  return open.length;
}

const startsGoneStep = ({ request, presetId }) => holdsGoneStep(getDb(), startedWorkflowId(getDb(), { request, presetId }));

function refuseGoneStep(item) {
  if (startsGoneStep(item)) throw Object.assign(new Error(GONE_STEP_TEXT), { code: 'GONE_STEP' });
}

export function scheduleHoldsGoneStep(id) {
  const s = getSchedule(id, { withRequest: true });
  return !!s && startsGoneStep(s);
}

export function requestRunNow(id, { now = Date.now(), by = undefined } = {}) {
  const t = getTicket(id, { withRequest: true });
  if (t && t.scheduleId && ['scheduled', 'missed'].includes(t.status)) refuseGoneStep(t);
  const changed = getDb().prepare(`UPDATE scheduled_runs SET status = 'scheduled', forced = 1, retry_at = NULL, queued = 0, fail_reason = NULL, updated_at = ?,
    updated_by = COALESCE(?, updated_by)
    WHERE id = ? AND status IN ('scheduled', 'missed')`).run(iso(now), byOf(by), String(id)).changes;
  if (!changed) return null;
  resolveNotifications({ ticketId: id, kinds: ['missed', 'failed'] });
  return getTicket(id);
}

export function claimTicket(id, { pid = process.pid, host = hostname(), now = Date.now() } = {}) {
  const changed = getDb().prepare(`UPDATE scheduled_runs SET status = 'firing', owner_pid = ?, owner_host = ?, updated_at = ?
    WHERE id = ? AND status = 'scheduled' AND (owner_pid IS NULL OR (owner_pid = ? AND owner_host = ?))`)
    .run(pid, host, iso(now), String(id), pid, host).changes;
  return changed === 1;
}

export function heartbeatTicket(id, { now = Date.now() } = {}) {
  return touchTicket(String(id), 'attempts = attempts', [], now) > 0;
}

export function releaseTicket(id, { now = Date.now() } = {}) {
  return getDb().prepare("UPDATE scheduled_runs SET owner_pid = NULL, owner_host = NULL, updated_at = ? WHERE id = ? AND status = 'scheduled'")
    .run(iso(now), String(id)).changes > 0;
}

function markFired(id, pipelineId, now) {
  const t = getTicket(id);
  touchTicket(id, "status = 'fired', pipeline_id = COALESCE(?, pipeline_id), forced = 0, queued = 0, retry_at = NULL", [pipelineId || null], now);
  if (t) noteStartedAfterMiss(t, now);
}

function noteStartedAfterMiss(t, now) {
  const missed = getDb().prepare("SELECT 1 FROM notifications WHERE ticket_id = ? AND severity = 'problem' AND kind IN ('missed', 'failed') LIMIT 1").get(t.id);
  if (!missed) return;
  let when = '';
  if (t.after && !t.forced) {
    const p = predecessorState(t.after, { policy: t.after.policy, now });
    when = `, when ‘${p.title || 'the run before it'}’ ${p.status === 'done' ? 'finished' : 'ended'}`;
  }
  addNotification({
    kind: 'started', severity: 'info', scheduleId: t.scheduleId, ticketId: t.id,
    projectDir: t.projectDir, title: t.title, message: `started after all${when}.`, now: new Date(now),
  });
}

export function setTicketPipeline(id, pipelineId, { now = Date.now() } = {}) {
  if (!pipelineId) return;
  const t = getTicket(id);
  if (!t) return;
  if (t.pipelineId !== pipelineId) touchTicket(id, 'pipeline_id = ?', [pipelineId], now);
  getDb().prepare('UPDATE notifications SET pipeline_id = ? WHERE ticket_id = ? AND pipeline_id IS NULL').run(pipelineId, String(id));
  try {
    getDb().prepare('UPDATE pipelines SET scheduled_for = ?, schedule_id = ? WHERE id = ? AND scheduled_for IS NULL')
      .run(t.runAt, t.scheduleId || null, pipelineId);
  } catch {}
}

export const OPEN_PIPELINE = [...LIVE_PIPELINE, 'paused'];
const PIPELINE_REF_SQL = 'SELECT id, title, status, target, project_key, workspace_key, branch, workspace_meta, updated_at, archived_at, resume_point IS NOT NULL AS resumable, elapsed_ms, elapsed_since, CASE WHEN json_valid(outcome) THEN json_extract(outcome, \'$.nothingChanged\') END AS nothing_changed FROM pipelines WHERE id = ?';
const BAD_TICKET_REASON = { canceled: 'was canceled', missed: 'was missed', failed: 'could not start', skipped: 'was skipped' };
export const BAD_PIPELINE_REASON = { error: 'ended with an error', stopped: 'was stopped', interrupted: 'was interrupted' };
const resumableInterrupted = (row) => row.status === 'interrupted' && !!row.resumable;

export function runningSinceOf(row) {
  if (!row || row.elapsed_since == null || !LIVE_PIPELINE.includes(row.status)) return null;
  const since = Number(row.elapsed_since) - (Number(row.elapsed_ms) || 0);
  return Number.isFinite(since) ? since : null;
}

function pipelineRefRow(id) {
  return getDb().prepare(PIPELINE_REF_SQL).get(String(id)) || null;
}

export function afterRefOf(id) {
  if (typeof id !== 'string' || !id) return null;
  const t = getTicket(id);
  if (t) return { kind: 'ticket', id: t.id, title: t.title, status: t.status, pipelineId: t.pipelineId, projectKey: t.projectKey, workspaceId: t.workspaceId, scheduleId: t.scheduleId };
  const p = pipelineRefRow(id);
  if (!p) return null;
  return { kind: 'pipeline', id: p.id, title: p.title, status: p.status, pipelineId: p.id,
    projectKey: p.target === 'project' ? p.project_key : null, workspaceId: p.workspace_key || null, scheduleId: null,
    ...(p.status === 'interrupted' ? { resumable: !!p.resumable } : {}) };
}

export const MERGE_BACK_WAIT_MS = 10 * 60_000;
function mergeBackPending(row, now = Date.now()) {
  if (!row || row.status !== 'done') return false;
  const records = row.target === 'workspace'
    ? Object.values(parseJsonOr(row.workspace_meta, null)?.branches || {})
    : [parseJsonOr(row.branch, null)];
  if (!records.some((b) => b && b.sameAsSource === true && b.worktreeDir && !b.mergeBack)) return false;
  const age = now - Date.parse(row.updated_at);
  return !(age >= MERGE_BACK_WAIT_MS);
}
export const workBranchOf = (b) => (!b ? null
  : (b.branchKept === false || (b.sameAsSource === true && b.mergeBack && b.mergeBack.merged === true)) ? b.source : b.feature);

function pipelineGate(row, { policy, isLive, now = Date.now() }) {
  const since = runningSinceOf(row);
  const base = { pipelineId: row.id, title: row.title, status: row.status, ...(since != null ? { runningSince: since } : {}) };
  if (row.archived_at) return { state: 'gone', reason: 'was archived', ...base };
  if ((isLive && isLive({ id: row.id, pipelineId: row.id })) || OPEN_PIPELINE.includes(row.status) || resumableInterrupted(row)) return { state: 'waiting', ...base };
  if (mergeBackPending(row, now)) return { state: 'waiting', ...base };
  if (row.status === 'done' && row.nothing_changed === 1 && policy !== 'any') return { state: 'bad', reason: CHANGED_NOTHING_CLAUSE, ...base };
  if (row.status === 'done') return { state: 'ok', ...base };
  if (BAD_PIPELINE_REASON[row.status]) return policy === 'any' ? { state: 'ok', ...base } : { state: 'bad', reason: BAD_PIPELINE_REASON[row.status], ...base };
  return { state: 'waiting', ...base };
}

export function predecessorState(after, { policy = 'done', now = Date.now(), isLive = null } = {}) {
  if (!after || !after.kind || !after.id) return { state: 'gone', reason: 'was removed', pipelineId: null, title: null, status: null };
  if (after.kind === 'ticket') {
    const t = getTicket(after.id);
    if (!t) return { state: 'gone', reason: 'was removed', pipelineId: null, title: null, status: null };
    const base = { pipelineId: t.pipelineId, title: t.title, status: t.status };
    if (t.status === 'scheduled' || t.status === 'firing') return { state: 'waiting', ...base };
    if (BAD_TICKET_REASON[t.status]) return { state: 'bad', reason: BAD_TICKET_REASON[t.status], ...base };
    if (!t.pipelineId) {
      if (isLive && isLive({ id: t.id, pipelineId: null })) return { state: 'waiting', ...base };
      return now - Date.parse(t.updatedAt) < FIRED_UNKNOWN_LIVE_MS ? { state: 'waiting', ...base } : { state: 'bad', reason: 'could not start', ...base };
    }
    const row = pipelineRefRow(t.pipelineId);
    if (!row) return { state: 'gone', reason: 'was removed', ...base };
    return { ...pipelineGate(row, { policy, isLive: isLive ? (q) => isLive({ id: t.id, pipelineId: q.pipelineId }) : null, now }), title: t.title || row.title };
  }
  const row = pipelineRefRow(after.id);
  if (!row) return { state: 'gone', reason: 'was removed', pipelineId: null, title: null, status: null };
  return pipelineGate(row, { policy, isLive, now });
}

export function previousBranchesOf(pipelineId, { now = Date.now() } = {}) {
  const row = pipelineRefRow(pipelineId);
  if (!row) return null;
  if (mergeBackPending(row, now)) return { pending: true };
  if (row.target === 'workspace') {
    const meta = parseJsonOr(row.workspace_meta, null);
    const branches = meta && meta.branches && typeof meta.branches === 'object' ? meta.branches : null;
    if (!branches) return null;
    const byKey = {};
    for (const [key, b] of Object.entries(branches)) {
      const br = workBranchOf(b);
      if (typeof br === 'string' && br) byKey[key] = br;
    }
    return Object.keys(byKey).length ? { sourceBranchByKey: byKey } : null;
  }
  const br = workBranchOf(parseJsonOr(row.branch, null));
  return typeof br === 'string' && br ? { sourceBranch: br } : null;
}

const AFTER_TAG_HOPS = 10;
export function inheritedTagsAtCreation(after) {
  let cur = after;
  for (let hop = 0; cur && cur.id && hop < AFTER_TAG_HOPS; hop++) {
    if (cur.kind === 'pipeline') return readRunTags(cur.id);
    const t = getTicket(cur.id, { withRequest: true });
    if (!t) return [];
    if (Array.isArray(t.request?.tags)) return t.request.tags;
    if (t.pipelineId) return readRunTags(t.pipelineId);
    cur = t.after;
  }
  return [];
}

export function dependentsOfRun({ ticketId = null, pipelineId = null } = {}) {
  const ids = [];
  if (ticketId) ids.push(String(ticketId));
  if (pipelineId) {
    ids.push(String(pipelineId));
    for (const r of getDb().prepare('SELECT id FROM scheduled_runs WHERE pipeline_id = ?').all(String(pipelineId))) ids.push(r.id);
  }
  if (!ids.length) return [];
  return getDb().prepare(`SELECT id, title FROM scheduled_runs WHERE after_id IN (${ids.map(() => '?').join(', ')}) AND status IN ('scheduled', 'firing', 'missed') ORDER BY created_at ASC`)
    .all(...ids).map((r) => ({ id: r.id, kind: 'once', title: r.title || null }));
}

const CHAIN_DEPTH_CAP = 100;

function waitReaches(after, { ticketId = null, pipelineId = null } = {}) {
  const queue = [after];
  const seen = new Set();
  while (queue.length && seen.size < CHAIN_DEPTH_CAP) {
    const cur = queue.shift();
    const key = cur && `${cur.kind}:${cur.id}`;
    if (!cur || !cur.id || seen.has(key)) continue;
    seen.add(key);
    if (cur.kind === 'pipeline') {
      if (pipelineId && cur.id === pipelineId) return true;
      for (const r of resumeTicketsFor(cur.id)) if (r.after) queue.push(r.after);
      continue;
    }
    if (ticketId && cur.id === ticketId) return true;
    const t = getTicket(cur.id);
    if (!t) continue;
    if (t.pipelineId) queue.push({ kind: 'pipeline', id: t.pipelineId });
    if (t.resumePipelineId) queue.push({ kind: 'pipeline', id: t.resumePipelineId });
    if (t.after && !t.pipelineId) queue.push(t.after);
  }
  return false;
}

export function resumeWaitError(after, pipelineId) {
  const a = normAfter(after);
  if (!a || typeof pipelineId !== 'string' || !pipelineId) return null;
  const self = a.kind === 'pipeline' ? a.id === pipelineId : (() => {
    const t = getTicket(a.id);
    return !!t && (t.pipelineId === pipelineId || t.resumePipelineId === pipelineId);
  })();
  if (self) return 'a run cannot resume after itself';
  if (!waitReaches(a, { pipelineId })) return null;
  const ref = afterRefOf(a.id);
  return `‘${(ref && ref.title) || a.id.slice(0, 8)}’ already waits for this run`;
}

function chainPredecessorOf(pipelineId) {
  const t = getDb().prepare('SELECT after_kind, after_id, source_from_previous FROM scheduled_runs WHERE pipeline_id = ? ORDER BY updated_at DESC LIMIT 1').get(String(pipelineId));
  if (!t || !t.source_from_previous || !t.after_id) return null;
  return (t.after_kind === 'ticket' ? getTicket(t.after_id)?.pipelineId : t.after_id) || null;
}

export function chainBaseBranchesOf(pipelineId) {
  const branchOf = (row) => {
    const b = row && row.target !== 'workspace' ? parseJsonOr(row.branch, null) : null;
    return b && typeof b === 'object' ? b : null;
  };
  const row = pipelineRefRow(pipelineId);
  const rec = branchOf(row);
  const source = rec?.source;
  if (typeof source !== 'string' || !source) return [];
  const from = typeof rec.sourceFrom === 'string' && rec.sourceFrom && rec.sourceFrom !== source ? rec.sourceFrom : null;
  const chain = from ? [from, source] : [source];
  const seen = new Set([row.id]);
  let cur = row.id;
  for (let depth = 0; depth < CHAIN_DEPTH_CAP; depth++) {
    const predId = chainPredecessorOf(cur);
    if (!predId || seen.has(predId)) break;
    const pred = branchOf(pipelineRefRow(predId));
    if (!pred || pred.feature !== chain[0] || typeof pred.source !== 'string' || !pred.source) break;
    chain.unshift(pred.source);
    seen.add(predId);
    cur = predId;
  }
  return chain;
}

export function stackedPrBaseOf(pipelineId, chain) {
  if (!Array.isArray(chain) || chain.length < 2) return null;
  const row = pipelineRefRow(pipelineId);
  if (!row || row.target === 'workspace') return null;
  const predId = chainPredecessorOf(row.id);
  if (!predId) return null;
  const pr = getDb().prepare('SELECT pr_url, pr_state FROM pipelines WHERE id = ?').get(String(predId));
  return pr && pr.pr_url && pr.pr_state === 'MERGED' ? null : chain[chain.length - 1];
}

const CHAIN_TICKET_SQL = 'SELECT id, title, status, after_kind, after_id, pipeline_id, resume_pipeline_id, source_from_previous, project_key, project_dir, workspace_id, created_at FROM scheduled_runs';
const CHAIN_PIPELINE_SQL = 'SELECT id, title, status, target, project_key, workspace_key, branch, pr_url, pr_state, pr_base, archived_at, started_at, updated_at, resume_point IS NOT NULL AS resumable, elapsed_ms, elapsed_since FROM pipelines WHERE id = ?';
const WAITING_TICKET = new Set(['scheduled', 'firing']);
const PR_URL_RE = /^https:\/\/\S+$/i;

export const CHAIN_SHIP_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

function chainStillShipping(members, now) {
  if (members.some((m) => m.archived)) return false;
  const ended = new Map();
  for (const m of members.filter((x) => x.prUrl)) ended.set(m.prUrl, ended.get(m.prUrl) || m.prState === 'MERGED' || m.prState === 'CLOSED');
  if ([...ended.values()].some((e) => !e)) return true;
  if (!members.some((m) => !m.prUrl) || !members.every((m) => m.canPr)) return false;
  const last = Math.max(...members.map((m) => Date.parse(m.endedAt || '') || 0));
  return now - last <= CHAIN_SHIP_WINDOW_MS;
}

export function runChains({ isLive = null, keepDone = false, stoppedOnly = false, now = Date.now() } = {}) {
  const db = getDb();
  const linked = db.prepare(`${CHAIN_TICKET_SQL} WHERE after_id IS NOT NULL ORDER BY created_at ASC, id ASC`).all();
  if (!linked.length) return [];
  const tickets = new Map(linked.map((t) => [t.id, t]));
  const ticketRow = (id) => {
    if (!tickets.has(id)) tickets.set(id, db.prepare(`${CHAIN_TICKET_SQL} WHERE id = ?`).get(String(id)) || null);
    return tickets.get(id);
  };
  const keyOf = (t) => (t.pipeline_id || t.resume_pipeline_id ? `p:${t.pipeline_id || t.resume_pipeline_id}` : `t:${t.id}`);
  const nodes = new Map();
  const node = (key) => {
    if (!nodes.has(key)) nodes.set(key, { key, ticket: null, pipelineId: key.startsWith('p:') ? key.slice(2) : null, parent: null, children: [] });
    return nodes.get(key);
  };
  for (const t of linked) {
    const self = node(keyOf(t));
    self.ticket = t;
    if (!t.source_from_previous) continue;
    let parentKey;
    if (t.after_kind === 'ticket') {
      const pt = ticketRow(t.after_id);
      if (!pt) continue;
      parentKey = keyOf(pt);
      const p = node(parentKey);
      if (!p.ticket) p.ticket = pt;
    } else parentKey = `p:${t.after_id}`;
    if (parentKey === self.key || self.parent) continue;
    self.parent = parentKey;
    node(parentKey).children.push(self.key);
  }
  const created = (n) => (n.ticket && n.ticket.created_at) || '';
  const waitsForOf = (n) => {
    const t = n.ticket;
    if (!t || !t.after_id || t.source_from_previous) return null;
    const pt = t.after_kind === 'ticket' ? ticketRow(t.after_id) : null;
    const pid = t.after_kind === 'ticket' ? (pt && (pt.pipeline_id || pt.resume_pipeline_id)) : t.after_id;
    const row = pid ? db.prepare('SELECT title FROM pipelines WHERE id = ?').get(String(pid)) : null;
    const title = (pt && pt.title) || (row && row.title) || null;
    return title ? { title } : null;
  };
  const sources = new Map();
  const member = (n) => {
    const t = n.ticket;
    const row = n.pipelineId ? db.prepare(CHAIN_PIPELINE_SQL).get(n.pipelineId) || null : null;
    const since = row ? runningSinceOf(row) : null;
    let state;
    if (t && t.resume_pipeline_id && t.status !== 'fired' && t.status !== 'skipped') state = WAITING_TICKET.has(t.status) ? 'waiting' : 'failed';
    else if (n.pipelineId) {
      if (!row) state = 'failed';
      else if ((isLive && isLive({ id: t ? t.id : row.id, pipelineId: row.id })) || OPEN_PIPELINE.includes(row.status) || resumableInterrupted(row)) state = 'current';
      else if (row.status === 'done') state = 'done';
      else if (BAD_PIPELINE_REASON[row.status]) state = 'failed';
      else state = 'current';
    } else if (WAITING_TICKET.has(t.status)) state = 'waiting';
    else if (t.status === 'fired') state = 'current';
    else state = 'failed';
    const projectKey = (row && row.target === 'project' ? row.project_key : null) || (t && t.project_key) || null;
    const branch = row && row.target === 'project' ? parseJsonOr(row.branch, null) : null;
    if (branch && typeof branch.source === 'string' && branch.source) sources.set(n.key, branch.source);
    return {
      ticketId: t ? t.id : null, pipelineId: n.pipelineId, title: (t && t.title) || (row && row.title) || null, state,
      prUrl: row && typeof row.pr_url === 'string' && PR_URL_RE.test(row.pr_url) ? row.pr_url : null,
      prState: row && row.pr_state ? String(row.pr_state).toUpperCase() : null, archived: !!(row && row.archived_at),
      ...(row && row.pr_url && row.pr_base ? { prBase: String(row.pr_base) } : {}),
      canPr: !!(branch && branch.feature && !branch.branchDeleted), stacks: !!(t && t.source_from_previous),
      endedAt: (row && (row.updated_at || row.started_at)) || null,
      historyKey: !row ? null : row.target === 'workspace' && row.workspace_key ? `workspaces/${row.workspace_key}` : row.project_key || null,
      projectKey, workspaceId: (row && row.workspace_key) || (t && t.workspace_id) || null, projectDir: (t && t.project_dir) || null,
      ...(row ? { runStatus: row.status } : {}), ...(since != null ? { runningSince: since } : {}),
    };
  };
  const out = [];
  const seen = new Set();
  for (const root of nodes.values()) {
    if (root.parent) continue;
    const order = [];
    const walk = (n) => {
      if (!n || seen.has(n.key) || order.length >= CHAIN_DEPTH_CAP) return;
      seen.add(n.key);
      order.push(n);
      n.children.map((k) => nodes.get(k))
        .sort((a, b) => created(a).localeCompare(created(b)) || a.key.localeCompare(b.key))
        .forEach(walk);
    };
    walk(root);
    if (order.length < 2) continue;
    const members = order.map(member);
    order.forEach((n, i) => { const j = n.parent ? order.findIndex((x) => x.key === n.parent) : -1; members[i].after = j >= 0 ? j + 1 : null; });
    members[0].waitsFor = waitsForOf(root);
    const live = members.some((m) => m.state === 'current' || m.state === 'waiting');
    order.forEach((n, i) => { members[i].ticketStatus = n.ticket ? n.ticket.status : null; });
    if (stoppedOnly) {
      if (live || !order.some((n) => n.ticket && n.ticket.status === 'missed')) continue;
    } else if (!live && !(keepDone && members.every((m) => m.state === 'done') && (keepDone === 'all' || chainStillShipping(members, now)))) continue;
    const source = members.every((m, i) => i === 0 || m.after === i) ? sources.get(root.key) || null : null;
    out.push({ id: root.key, title: members[0].title, members, ...(source ? { source } : {}) });
  }
  return out;
}

export function resolveAfterRef(after, { projectDir = null, workspaceId = null, policy = 'done', selfId = null, isLive = null } = {}) {
  const id = after && typeof after === 'object' && typeof after.id === 'string' ? after.id.trim() : '';
  if (!id || !after || !AFTER_KINDS.includes(String(after.kind))) return { ok: false, error: 'after must be { kind: ticket | pipeline, id }' };
  if (id.startsWith('sch_')) return { ok: false, error: 'after a repeating schedule is not supported; give the id of one of its runs' };
  const ref = afterRefOf(id);
  if (!ref) return { ok: false, error: `no run or scheduled run has id ${id}` };
  if (ref.scheduleId) return { ok: false, error: 'after a repeating schedule is not supported; give the id of one of its runs' };
  const name = `‘${ref.title || id.slice(0, 8)}’`;
  const wantKey = projectDir ? projectKey(projectDir) : null;
  if (isNoProjectKey(wantKey) || isNoProjectKey(ref.projectKey)) return { ok: false, error: NO_PROJECT_ERRORS.schedule };
  if (workspaceId) {
    if (!ref.workspaceId) return { ok: false, error: `${name} targets a project; this run targets a workspace` };
    if (ref.workspaceId !== workspaceId) return { ok: false, error: `${name} targets another workspace; this run targets ${workspaceId}` };
  } else {
    if (ref.workspaceId) return { ok: false, error: `${name} targets a workspace; this run targets a project` };
    if (wantKey && ref.projectKey !== wantKey) return { ok: false, error: `${name} targets another project; this run targets ${projectDir}` };
  }
  if (selfId) {
    if (ref.kind === 'ticket' && ref.id === selfId) return { ok: false, error: `${name} is this run` };
    if (waitReaches({ kind: ref.kind, id: ref.id }, { ticketId: selfId })) return { ok: false, error: `${name} already waits for this run` };
  }
  const p = predecessorState({ kind: ref.kind, id: ref.id }, { policy, isLive });
  if (p.state === 'bad' || p.state === 'gone') return { ok: false, error: `${name} ${p.reason}; nothing to wait for` };
  return { ok: true, after: { kind: ref.kind, id: ref.id, title: ref.title || null, status: ref.status, pipelineId: ref.pipelineId || null } };
}

export function createSchedule({
  title = null, projectDir = null, workspaceId = null, request, rule, overlap = 'skip',
  maxFailures = 3, ifMissed = 'run', graceMin = 360, id = `sch_${randomBytes(4).toString('hex')}`,
  askThreadId = null, askCardId = null, presetId = null, createdBy = null, now = Date.now(),
}) {
  const norm = normalizeRule(rule, { todayLocal: rule?.anchor || null });
  if (!norm.ok) throw new Error(norm.error);
  const tc = targetCols({ projectDir, workspaceId });
  const ts = iso(now);
  tx(() => {
    getDb().prepare(`
      INSERT INTO schedules (id, title, project_key, project_dir, workspace_id, request, rule, overlap, max_failures,
        if_missed, grace_min, status, ask_thread_id, ask_card_id, preset_id, created_at, updated_at, created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)
    `).run(id, title, tc.project_key, tc.project_dir, tc.workspace_id, JSON.stringify(request || {}), JSON.stringify(norm.rule),
      normPolicy(overlap, OVERLAP_POLICIES, 'skip'), normMaxFailures(maxFailures), normPolicy(ifMissed, MISSED_POLICIES, 'run'),
      normGrace(graceMin), askThreadId, askCardId, presetId || null, ts, ts, byOf(createdBy), byOf(createdBy));
  });
  const ticket = materializeNext(id, { now });
  return { schedule: getSchedule(id), ticket };
}

export function getSchedule(id, opts = {}) {
  return rowToSchedule(getDb().prepare('SELECT * FROM schedules WHERE id = ?').get(String(id)), opts);
}

export function listSchedules({ projectDir = null, workspaceId = null, includeEnded = true } = {}) {
  const where = [];
  const args = [];
  if (projectDir) { where.push('project_key = ?'); args.push(projectKey(projectDir)); }
  if (workspaceId) { where.push('workspace_id = ?'); args.push(workspaceId); }
  if (!includeEnded) where.push("status != 'ended'");
  return getDb().prepare(`SELECT * FROM schedules ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`)
    .all(...args).map((r) => rowToSchedule(r));
}

function dropPendingTickets(scheduleId) {
  getDb().prepare("DELETE FROM scheduled_runs WHERE schedule_id = ? AND status = 'scheduled' AND owner_pid IS NULL").run(scheduleId);
}

export function materializeNext(scheduleId, { now = Date.now(), after = now } = {}) {
  const s = getSchedule(scheduleId, { withRequest: true });
  if (!s || s.status !== 'active') return null;
  const open = getDb().prepare(`SELECT * FROM scheduled_runs WHERE schedule_id = ? AND status IN (${OPEN_TICKET.map(() => '?').join(', ')}) AND forced = 0 ORDER BY run_at ASC LIMIT 1`)
    .get(scheduleId, ...OPEN_TICKET);
  if (open) return rowToTicket(open);
  const next = nextOccurrence(s.rule, Math.max(now, after), { firedCount: s.runsCount });
  if (next == null) {
    getDb().prepare("UPDATE schedules SET status = 'ended', next_run_at = NULL, updated_at = ? WHERE id = ?").run(iso(now), scheduleId);
    addNotification({ kind: 'ended', severity: 'info', scheduleId, projectDir: s.projectDir, title: s.title, message: 'reached its end and will not run again.', now: new Date(now) });
    return null;
  }
  const ticket = createTicket({
    scheduleId, title: s.title, projectDir: s.projectDir, workspaceId: s.workspaceId, runAtMs: next,
    request: s.request, ifMissed: s.ifMissed, graceMin: s.graceMin, presetId: s.presetId || null, createdBy: s.createdBy, now,
  });
  getDb().prepare('UPDATE schedules SET next_run_at = ?, updated_at = ? WHERE id = ?').run(iso(next), iso(now), scheduleId);
  return ticket;
}

export function updateSchedule(id, patch = {}, { now = Date.now(), by = undefined } = {}) {
  const s = getSchedule(id, { withRequest: true });
  if (!s) return null;
  const sets = [];
  const args = [];
  if (patch.title !== undefined) { sets.push('title = ?'); args.push(patch.title ? String(patch.title) : null); }
  if (patch.rule !== undefined) {
    const norm = normalizeRule({ anchor: s.rule?.anchor, ...patch.rule }, { todayLocal: s.rule?.anchor || null });
    if (!norm.ok) throw new Error(norm.error);
    sets.push('rule = ?'); args.push(JSON.stringify(norm.rule));
  }
  if (patch.overlap !== undefined) {
    if (!OVERLAP_POLICIES.includes(patch.overlap)) throw new Error(`overlap must be one of ${OVERLAP_POLICIES.join(' | ')}`);
    sets.push('overlap = ?'); args.push(patch.overlap);
  }
  if (patch.maxFailures !== undefined) { sets.push('max_failures = ?'); args.push(normMaxFailures(patch.maxFailures, s.maxFailures)); }
  if (patch.ifMissed !== undefined) {
    const v = checkIfMissed(patch.ifMissed, 'ifMissed');
    if (!v.ok) throw new Error(v.error);
    sets.push('if_missed = ?'); args.push(patch.ifMissed);
  }
  if (patch.graceMin !== undefined) { sets.push('grace_min = ?'); args.push(normGrace(patch.graceMin, s.graceMin)); }
  if (patch.request !== undefined) { sets.push('request = ?'); args.push(JSON.stringify(patch.request || {})); }
  if (!sets.length) return s;
  tx(() => {
    getDb().prepare(`UPDATE schedules SET ${sets.join(', ')}, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?`).run(...args, iso(now), byOf(by), id);
    dropPendingTickets(id);
  });
  materializeNext(id, { now });
  return getSchedule(id);
}

export function pauseSchedule(id, { reason = 'user', now = Date.now(), by = undefined } = {}) {
  const changed = getDb().prepare("UPDATE schedules SET status = 'paused', pause_reason = ?, next_run_at = NULL, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ? AND status = 'active'")
    .run(reason, iso(now), byOf(by), String(id)).changes;
  if (!changed) return null;
  dropPendingTickets(id);
  return getSchedule(id);
}

export function resumeSchedule(id, { now = Date.now(), by = undefined } = {}) {
  const s = getSchedule(id, { withRequest: true });
  if (!s || s.status !== 'paused') return null;
  refuseGoneStep(s);
  const changed = getDb().prepare("UPDATE schedules SET status = 'active', pause_reason = NULL, failure_streak = 0, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ? AND status = 'paused'")
    .run(iso(now), byOf(by), String(id)).changes;
  if (!changed) return null;
  resolveNotifications({ scheduleId: id });
  materializeNext(id, { now });
  return getSchedule(id);
}

export function skipNext(id, { now = Date.now(), by = undefined } = {}) {
  const s = getSchedule(id);
  if (!s || s.status !== 'active') return null;
  const row = getDb().prepare("SELECT * FROM scheduled_runs WHERE schedule_id = ? AND status = 'scheduled' AND forced = 0 ORDER BY run_at ASC LIMIT 1").get(id);
  if (!row) return s;
  touchTicket(row.id, "status = 'skipped', fail_reason = 'skipped by user'", [], now, by);
  if (byOf(by)) getDb().prepare('UPDATE schedules SET updated_at = ?, updated_by = ? WHERE id = ?').run(iso(now), byOf(by), id);
  materializeNext(id, { now, after: Date.parse(row.run_at) });
  return getSchedule(id);
}

export function runScheduleNow(id, { now = Date.now(), by = undefined } = {}) {
  const s = getSchedule(id, { withRequest: true });
  if (!s || s.status === 'ended') return null;
  refuseGoneStep(s);
  const request = { ...(s.request || {}), internal: { ...(s.request?.internal || {}), extraRun: true } };
  return createTicket({
    scheduleId: id, title: s.title, projectDir: s.projectDir, workspaceId: s.workspaceId, runAtMs: now,
    request, ifMissed: 'run', graceMin: s.graceMin, forced: true, presetId: s.presetId || null, createdBy: byOf(by) || s.createdBy, now,
  });
}

export function deleteSchedule(id) {
  const changed = getDb().prepare('DELETE FROM schedules WHERE id = ?').run(String(id)).changes;
  if (changed) {
    getDb().prepare('DELETE FROM scheduled_runs WHERE schedule_id = ?').run(String(id));
    resolveNotifications({ scheduleId: id });
    removeStage(id);
  }
  return changed > 0;
}

export function cancelForTarget({ projectDir = null, workspaceId = null } = {}) {
  let n = 0;
  for (const s of listSchedules({ projectDir, workspaceId })) { if (deleteSchedule(s.id)) n++; }
  for (const t of listTickets({ projectDir, workspaceId, oneShotOnly: true })) { if (!(t.after && t.after.policy === 'hold') && cancelTicket(t.id)) n++; }
  return n;
}

export function dependentsOfWorkflow(workflowId) {
  const out = [];
  for (const s of listSchedules({ includeEnded: false })) if (s.summary.workflowId === workflowId) out.push({ id: s.id, kind: 'recurring', title: s.title });
  for (const t of listTickets({ oneShotOnly: true })) if (t.summary.workflowId === workflowId) out.push({ id: t.id, kind: 'once', title: t.title });
  return out;
}

export function lastChangedSuffix(t, schedule = null) {
  const who = byOf(schedule?.updatedBy || schedule?.createdBy || t?.updatedBy || t?.createdBy || null);
  return who && who !== 'local' ? ` Last changed by ${who}.` : '';
}

function withLastChanged(reason, t, schedule) {
  const suffix = lastChangedSuffix(t, schedule);
  return suffix ? `${/[.!?]$/.test(String(reason)) ? '' : '.'}${suffix}` : '';
}

function bumpFailure(scheduleId, now) {
  const s = getSchedule(scheduleId);
  if (!s) return;
  const streak = s.failureStreak + 1;
  getDb().prepare('UPDATE schedules SET failure_streak = ?, updated_at = ? WHERE id = ?').run(streak, iso(now), scheduleId);
  if (s.status === 'active' && s.maxFailures > 0 && streak >= s.maxFailures) {
    pauseSchedule(scheduleId, { reason: 'failure_streak', now });
    addNotification({
      kind: 'paused', scheduleId, projectDir: s.projectDir, title: s.title,
      message: `paused itself after ${streak} failure${streak === 1 ? '' : 's'} in a row.${lastChangedSuffix(null, s)}`, now: new Date(now),
    });
  }
}

function setLastResult(scheduleId, result, now, { resetStreak = false } = {}) {
  if (!scheduleId) return;
  getDb().prepare(`UPDATE schedules SET last_result = ?${resetStreak ? ', failure_streak = 0' : ''}, updated_at = ? WHERE id = ?`).run(result, iso(now), scheduleId);
}

function ownerAlive(t, { host, pidAlive, now }) {
  if (t.ownerPid == null) return false;
  if (t.ownerHost === host) return pidAlive(t.ownerPid);
  return now - Date.parse(t.updatedAt) < FOREIGN_OWNER_FRESH_MS;
}

function previousStillRunning(t, { now, isLive }) {
  const rows = getDb().prepare("SELECT id, pipeline_id, updated_at FROM scheduled_runs WHERE schedule_id = ? AND status = 'fired' AND id != ? ORDER BY updated_at DESC LIMIT 5")
    .all(t.scheduleId, t.id);
  for (const r of rows) {
    if (isLive && isLive({ id: r.id, pipelineId: r.pipeline_id })) return true;
    if (r.pipeline_id) {
      const p = getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(r.pipeline_id);
      if (p && LIVE_PIPELINE.includes(p.status)) return true;
    } else if (now - Date.parse(r.updated_at) < FIRED_UNKNOWN_LIVE_MS) return true;
  }
  return false;
}

function effectiveGraceMs(t, schedule) {
  let grace = t.graceMin * 60_000;
  if (schedule?.rule && !isSubDaily(schedule.rule)) {
    const runAt = Date.parse(t.runAt);
    const next = nextOccurrence(schedule.rule, runAt, { firedCount: 0 });
    if (next != null) grace = Math.min(grace, next - runAt);
  }
  return grace;
}

function passedSlots(t, schedule, now) {
  return schedule?.rule && isSubDaily(schedule.rule) ? countOccurrences(schedule.rule, Date.parse(t.runAt), now) : { count: 0, last: null };
}
const slotsText = (n) => `${n} slot${n === 1 ? '' : 's'}`;

function miss(t, schedule, now, why) {
  touchTicket(t.id, "status = 'missed', fail_reason = ?", [why], now);
  const passed = passedSlots(t, schedule, now);
  const more = passed.count ? ` ${slotsText(passed.count)} after it, up to ${iso(passed.last)}, passed too.` : '';
  addNotification({
    kind: 'missed', scheduleId: t.scheduleId, ticketId: t.id, projectDir: t.projectDir, title: t.title,
    message: `was due at ${t.runAt}. ${why}${more}${lastChangedSuffix(t, schedule)}`, now: new Date(now),
  });
  if (schedule) {
    setLastResult(schedule.id, 'missed', now);
    if (!isSubDaily(schedule.rule)) bumpFailure(schedule.id, now);
    materializeNext(schedule.id, { now });
  }
}

function missAfter(t, now, p) {
  touchTicket(t.id, "status = 'missed', fail_reason = ?", [`The run before it ${p.reason}.`], now);
  addNotification({
    kind: 'missed', ticketId: t.id, projectDir: t.projectDir, title: t.title,
    message: `was waiting for ‘${p.title || 'the run before it'}’, which ${p.reason}.${lastChangedSuffix(t)}`, now: new Date(now),
  });
}

export function dueTickets({ now = Date.now() } = {}) {
  const ts = iso(now);
  return getDb().prepare(`SELECT * FROM scheduled_runs WHERE status = 'scheduled'
    AND (forced = 1 OR run_at <= ? OR after_id IS NOT NULL) AND (retry_at IS NULL OR retry_at <= ?) ORDER BY run_at ASC`)
    .all(ts, ts).map((r) => rowToTicket(r, { withRequest: true }));
}

export function skipTicket(t, reason, { now = Date.now(), schedule = t.scheduleId ? getSchedule(t.scheduleId) : null, quiet = false } = {}) {
  touchTicket(t.id, "status = 'skipped', fail_reason = ?, forced = 0", [reason], now);
  if (!quiet) {
    addNotification({
      kind: 'skipped', severity: 'info', scheduleId: t.scheduleId, ticketId: t.id,
      pipelineId: t.resumePipelineId || null, projectDir: t.projectDir, title: t.title,
      message: `was skipped: ${reason.replace(/\.$/, '')}.`, now: new Date(now),
    });
  }
  if (schedule) { setLastResult(schedule.id, 'skipped', now); materializeNext(schedule.id, { now }); }
  else removeStage(t.id);
}

export async function runDueTickets({
  now = Date.now(), start, isLive = null, pid = process.pid, host = hostname(), pidAlive = defaultPidAlive,
  onlyOwned = false, staggerMs = 0, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const out = { fired: [], missed: [], skipped: [], failed: [], retried: [], waiting: [], blocked: [] };
  let startedAny = false;
  for (const t of dueTickets({ now })) {
    const mine = t.ownerPid === pid && t.ownerHost === host;
    if (onlyOwned && !mine) continue;
    if (!mine && t.ownerPid != null) {
      if (ownerAlive(t, { host, pidAlive, now })) { out.waiting.push(t.id); continue; }
      releaseTicket(t.id, { now });
      t.ownerPid = null;
    }
    const schedule = t.scheduleId ? getSchedule(t.scheduleId) : null;
    if (t.scheduleId && !t.forced && (!schedule || schedule.status !== 'active')) {
      touchTicket(t.id, "status = 'canceled', fail_reason = 'schedule is not active'", [], now);
      continue;
    }

    if (t.after) {
      const p = predecessorState(t.after, { policy: t.after.policy, now, isLive });
      if (!t.forced) {
        if (p.state === 'waiting') { out.waiting.push(t.id); continue; }
        if ((p.state === 'bad' || p.state === 'gone') && t.after.policy === 'hold') { out.blocked.push(t.id); continue; }
        if (p.state !== 'ok') { missAfter(t, now, p); out.missed.push(t.id); continue; }
      }
      if (t.attempts === 0) { touchTicket(t.id, 'run_at = ?', [iso(now)], now); t.runAt = iso(now); }
    }

    const late = now - Date.parse(t.runAt);
    if (!t.forced && !t.queued && t.attempts === 0 && late > ON_TIME_SLACK_MS) {
      if (t.ifMissed === 'skip') { miss(t, schedule, now, 'Worca was not running, and this schedule skips missed slots.'); out.missed.push(t.id); continue; }
      if (late > effectiveGraceMs(t, schedule)) { miss(t, schedule, now, 'Worca was not running.'); out.missed.push(t.id); continue; }
    }

    if (schedule && !t.forced && schedule.overlap !== 'start' && previousStillRunning(t, { now, isLive })) {
      if (schedule.overlap === 'queue') {
        if (!t.queued) touchTicket(t.id, 'queued = 1', [], now);
        out.waiting.push(t.id);
        continue;
      }
      touchTicket(t.id, "status = 'skipped', fail_reason = 'the previous run was still going'", [], now);
      if (!isSubDaily(schedule.rule)) {
        addNotification({
          kind: 'skipped', severity: 'info', scheduleId: t.scheduleId, ticketId: t.id, projectDir: t.projectDir, title: t.title,
          message: 'was skipped because the previous run was still going.', now: new Date(now),
        });
      }
      setLastResult(schedule.id, 'skipped', now);
      materializeNext(schedule.id, { now });
      out.skipped.push(t.id);
      continue;
    }

    if (!claimTicket(t.id, { pid, host, now })) continue;
    const passed = !t.forced && !t.queued && t.attempts === 0 && late > ON_TIME_SLACK_MS ? passedSlots(t, schedule, now) : { count: 0 };
    if (passed.count) {
      addNotification({
        kind: 'missed', scheduleId: t.scheduleId, projectDir: t.projectDir, title: t.title,
        message: `missed ${slotsText(passed.count)}, up to ${iso(passed.last)}, while Worca was not running. Only the slot due at ${t.runAt} starts now, late.${lastChangedSuffix(t, schedule)}`,
        now: new Date(now),
      });
    }
    if (startedAny && staggerMs > 0) await sleep(staggerMs);
    startedAny = true;

    let res;
    try { res = await start(t); }
    catch (err) { res = { ok: false, error: err && err.message ? err.message : String(err), transient: false }; }

    if (res && res.ok) {
      markFired(t.id, res.pipelineId || null, now);
      if (res.pipelineId) setTicketPipeline(t.id, res.pipelineId, { now });
      if (!t.forced && late > LATE_NOTICE_MS) {
        addNotification({
          kind: 'late', severity: 'info', scheduleId: t.scheduleId, ticketId: t.id, projectDir: t.projectDir, title: t.title,
          message: `started late. It was due at ${t.runAt}.`, now: new Date(now),
        });
      }
      if (schedule) {
        resolveNotifications({ scheduleId: schedule.id, kinds: ['missed', 'failed'], now: new Date(now) });
        if (!t.extraRun) getDb().prepare('UPDATE schedules SET runs_count = runs_count + 1, updated_at = ? WHERE id = ?').run(iso(now), schedule.id);
        materializeNext(schedule.id, { now, after: Date.parse(t.runAt) });
      }
      out.fired.push(t.id);
      continue;
    }

    if (res && res.skip) {
      skipTicket(t, res.error || 'no longer applies', { now, schedule, quiet: res.quiet === true });
      out.skipped.push(t.id);
      continue;
    }

    const reason = (res && res.error) || 'the run could not be started';
    const backoff = RETRY_BACKOFF_MIN[Math.min(t.attempts, RETRY_BACKOFF_MIN.length - 1)] * 60_000;
    const deadline = Date.parse(t.runAt) + Math.max(effectiveGraceMs(t, schedule), ON_TIME_SLACK_MS);
    if (res && res.transient && now + backoff <= deadline) {
      touchTicket(t.id, "status = 'scheduled', attempts = attempts + 1, retry_at = ?, fail_reason = ?, owner_pid = NULL, owner_host = NULL",
        [iso(now + backoff), reason], now);
      if (t.attempts === 0) {
        addNotification({
          kind: 'retrying', severity: 'info', scheduleId: t.scheduleId, ticketId: t.id, projectDir: t.projectDir, title: t.title,
          message: `could not start yet (${reason}). Worca will retry.`, now: new Date(now),
        });
      }
      out.retried.push(t.id);
      continue;
    }
    touchTicket(t.id, "status = 'failed', fail_reason = ?, forced = 0", [reason], now);
    addNotification({
      kind: 'failed', scheduleId: t.scheduleId, ticketId: t.id, projectDir: t.projectDir, title: t.title,
      message: `could not start: ${reason}${withLastChanged(reason, t, schedule)}`, now: new Date(now),
    });
    if (schedule) { setLastResult(schedule.id, 'failed', now); bumpFailure(schedule.id, now); materializeNext(schedule.id, { now }); }
    else removeStage(t.id);
    out.failed.push(t.id);
  }
  return out;
}

export function recordOutcome(ticketId, { status, pipelineId = null, reason = null, detail = null, limitEngine = null, now = Date.now() } = {}) {
  const t = getTicket(ticketId);
  if (!t || t.status !== 'fired') return;
  if (pipelineId) setTicketPipeline(ticketId, pipelineId, { now });
  const base = { scheduleId: t.scheduleId, ticketId, pipelineId: pipelineId || t.pipelineId, projectDir: t.projectDir, title: t.title, now: new Date(now) };
  if (status === 'done') {
    addNotification({ ...base, kind: 'completed', severity: 'info', message: 'finished.' });
    resolveNotifications({ scheduleId: t.scheduleId, kinds: ['run_error'], now: new Date(now) });
    setLastResult(t.scheduleId, 'completed', now, { resetStreak: true });
  } else if (status === 'error') {
    addNotification({ ...base, kind: 'run_error', message: `ended with an error${detail ? `: ${detail}` : '.'}` });
    if (t.scheduleId) { setLastResult(t.scheduleId, 'error', now); bumpFailure(t.scheduleId, now); }
  } else if (status === 'paused') {
    const others = usageLimitSwitches({ reason, limitEngine }, readyEnginesCached());
    const hint = others.length ? `${detail ? ';' : ''} resume on ${engineList(others)} to continue now.` : '';
    if (reason) addNotification({ ...base, kind: 'run_paused', message: `paused (${String(reason).replace(/_/g, ' ')})${detail ? `: ${detail}` : '.'}${hint}` });
    setLastResult(t.scheduleId, 'paused', now);
  } else if (status === 'stopped') {
    setLastResult(t.scheduleId, 'stopped', now);
  } else return;
  if (!t.scheduleId && status !== 'paused') removeStage(ticketId);
}

export function recoverScheduler({ now = Date.now(), host = hostname(), pidAlive = defaultPidAlive } = {}) {
  let n = 0;
  const rows = getDb().prepare("SELECT * FROM scheduled_runs WHERE status = 'firing' AND pipeline_id IS NULL").all();
  for (const r of rows) {
    const dead = r.owner_host === host ? !pidAlive(r.owner_pid) : now - Date.parse(r.updated_at) > STALE_FIRING_MS;
    if (!dead) continue;
    n += getDb().prepare("UPDATE scheduled_runs SET status = 'scheduled', owner_pid = NULL, owner_host = NULL, updated_at = ? WHERE id = ? AND status = 'firing'")
      .run(iso(now), r.id).changes;
  }
  for (const s of getDb().prepare("SELECT id FROM schedules WHERE status = 'active'").all()) materializeNext(s.id, { now });
  return n;
}

export function purgeScheduler({ days = TICKET_RETENTION_DAYS, now = Date.now() } = {}) {
  const cutoff = iso(now - days * 86400000);
  const old = getDb().prepare("SELECT id, schedule_id FROM scheduled_runs WHERE status IN ('fired', 'canceled', 'skipped', 'failed') AND updated_at < ?").all(cutoff);
  for (const r of old) { if (!r.schedule_id) removeStage(r.id); }
  const tickets = getDb().prepare("DELETE FROM scheduled_runs WHERE status IN ('fired', 'canceled', 'skipped', 'failed') AND updated_at < ?").run(cutoff).changes;
  let schedules = 0;
  for (const s of getDb().prepare("SELECT id FROM schedules WHERE status = 'ended' AND updated_at < ?").all(cutoff)) { if (deleteSchedule(s.id)) schedules++; }
  return { tickets, schedules };
}

export function scheduleSignature() {
  const db = getDb();
  const a = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), \'\') AS m FROM scheduled_runs').get();
  const b = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), \'\') AS m FROM schedules').get();
  return `${a.n}:${a.m}|${b.n}:${b.m}`;
}

export function markTicketFired(id, { pipelineId = null, now = Date.now() } = {}) {
  markFired(String(id), pipelineId, now);
  if (pipelineId) setTicketPipeline(id, pipelineId, { now });
}

export function scheduleCounts() {
  const db = getDb();
  return {
    scheduled: db.prepare("SELECT COUNT(*) AS n FROM scheduled_runs WHERE status IN ('scheduled', 'firing')").get().n,
    missed: db.prepare("SELECT COUNT(*) AS n FROM scheduled_runs WHERE status = 'missed'").get().n,
    recurring: db.prepare("SELECT COUNT(*) AS n FROM schedules WHERE status != 'ended'").get().n,
  };
}
