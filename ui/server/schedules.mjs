// ui/server/schedules.mjs — runs that start later: what a start may ask for (parseScheduleRequest), the tick that fires what
// is due, the resume of a paused run at a limit's reset, and the verbs of a scheduled run or a series.
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { pruneOldRuns } from '../../src/core/run-retention.mjs';
import { limitResumeDecision } from '../../src/core/limit-resume.mjs';
import { readPipelineForResume } from '../../src/core/runs/run-ownership.mjs';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { readPromptFile } from '../../src/core/runs/run-create.mjs';
import { appendAuditById } from '../../src/core/runs/run-record.mjs';
import { ResumeError, projectDirForKey } from '../../src/core/run-resume.mjs';
import { workModeOfRow } from '../../src/core/project-kind.mjs';
import { gitAvailable, GIT_MISSING } from '../../src/core/git-available.mjs';
import { resumeAfterUsageLimit, scheduleDefaults, runLimits } from '../../src/core/settings.mjs';
import { readPreset } from '../../src/core/run-presets-store.mjs';
import { bodyFollowingPreset } from '../../src/shared/run-presets.mjs';
import { findCard as askFindCard } from '../../src/core/ask/store.mjs';
import { resolveIdentity, isSharedIdentity, byActor } from '../../src/core/identity.mjs';
import { defaultGuardrailSetId } from '../../src/core/guardrail-store.mjs';
import { followSeriesCard } from '../../src/core/ask/schedule-card.mjs';
import { V1_RUN_RETIRED } from '../../src/core/db.mjs';
import { isValidSourceRef, branchWithSuffix } from '../../src/core/worktree.mjs';
import { prAutoFinisher } from '../../src/core/pr-auto-finish.mjs';
import { readWorkspace } from '../../src/core/workspaces.mjs';
import { readRunTags } from '../../src/core/run-tags-store.mjs';
import { readRunLabels } from '../../src/core/run-labels-store.mjs';
import { applyTagRules } from '../../src/core/tag-dimensions.mjs';
import { projectKey, runProjectDir } from '../../src/core/store.mjs';
import { planCopyName } from '../../src/shared/plan-input.mjs';
import { stagePlanForTicket } from '../../src/core/run-plan-start.mjs';
import { SEQUENCE_TICKET_REFUSAL } from '../../src/core/run-sequences.mjs';
import { resolveTaskInput } from '../../src/core/sources.mjs';
import {
  createTicket, getTicket, updateTicket, cancelTicket, requestRunNow, createSchedule, getSchedule, updateSchedule, pauseSchedule, resumeSchedule,
  skipNext, runScheduleNow, deleteSchedule, runDueTickets, recoverScheduler, purgeScheduler, scheduleStageDir, scheduleSignature, resolveAfterRef,
  resumeWaitError, predecessorState, previousBranchesOf, dependentsOfRun, resumeTicketsFor, cancelResumeTicketsFor,
  checkGraceMin, checkMaxFailures, checkIfMissed, checkAfterPolicy, checkRunAt,
} from '../../src/core/scheduler.mjs';
import { latestNotificationId, purgeNotifications } from '../../src/core/notifications.mjs';
import {
  normalizeRule, nextOccurrence, localDate, isValidTimeZone, occurrenceStamp, OVERLAP_POLICIES,
} from '../../src/shared/schedule/recurrence.mjs';
import { REASON } from '../../src/core/failure-policy.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createSchedules(ctx) {
// ---------------------------------------------------------------------------
// Scheduled runs (schema v31, src/core/scheduler.mjs). A schedule is a TICKET, not a
// pipeline: POST /api/run with `scheduledFor` and/or `repeat` validates the request
// exactly like a run, stores it, and answers 202. The tick below claims due tickets
// and pushes each one back through startRun — so a scheduled run is validated
// twice and born through the one start path every run uses.
// ---------------------------------------------------------------------------
const TRANSIENT_SOURCE_KINDS = new Set(['network', 'rate-limit', 'timeout']);
const SCHEDULER_TICK_MS = 30_000;
const SCHEDULER_STAGGER_MS = 3_000;

/** Validate `scheduledFor` / `repeat` / `ifMissed` / `graceMin` on a run body. */
function parseScheduleRequest(body, { now = Date.now() } = {}) {
  const defaults = scheduleDefaults();
  const out = { ok: true, runAtMs: null, repeat: null, after: null, afterPolicy: 'done', sourceFromPrevious: false, ifMissed: defaults.ifMissed, graceMin: defaults.graceMin };
  const given = ['scheduledFor', 'repeat', 'after'].filter((k) => body[k] != null);
  if (given.length > 1) return { ok: false, error: 'provide scheduledFor, repeat OR after, not both' };
  if (body.sourceFromPrevious != null && typeof body.sourceFromPrevious !== 'boolean') return { ok: false, error: 'sourceFromPrevious must be true or false' };
  if (body.sourceFromPrevious === true && body.after == null) return { ok: false, error: 'sourceFromPrevious needs after' };
  if (body.after != null) {
    const a = body.after;
    if (!a || typeof a !== 'object' || Array.isArray(a) || !['ticket', 'pipeline'].includes(a.kind) || typeof a.id !== 'string' || !a.id.trim()) {
      return { ok: false, error: 'after must be { kind: ticket | pipeline, id }' };
    }
    if (body.ifMissed != null || body.graceMin != null) return { ok: false, error: 'ifMissed and graceMin do not apply to a run after another run' };
    const policy = body.afterPolicy != null ? checkAfterPolicy(body.afterPolicy, 'afterPolicy') : { ok: true };
    if (!policy.ok) return policy;
    if (body.sourceFromPrevious === true && (body.sourceBranch != null || body.sourceBranchByKey != null)) return { ok: false, error: 'sourceFromPrevious and sourceBranch / sourceBranchByKey cannot both be given' };
    out.after = { kind: a.kind, id: a.id.trim() };
    out.afterPolicy = body.afterPolicy || 'done';
    out.sourceFromPrevious = body.sourceFromPrevious === true;
    return out;
  }
  if (body.ifMissed != null) {
    const v = checkIfMissed(body.ifMissed, 'ifMissed');
    if (!v.ok) return v;
    out.ifMissed = body.ifMissed;
  }
  if (body.graceMin != null) {
    const v = checkGraceMin(body.graceMin, 'graceMin');
    if (!v.ok) return v;
    out.graceMin = body.graceMin;
  }
  if (body.repeat != null) {
    if (body.scheduledFor != null) return { ok: false, error: 'provide scheduledFor (run once) OR repeat (recurring), not both' };
    const rep = body.repeat;
    if (!rep || typeof rep !== 'object' || Array.isArray(rep)) return { ok: false, error: 'repeat must be an object: { rule, overlap?, maxFailures? }' };
    const tz = rep.rule && typeof rep.rule === 'object' ? rep.rule.tz : null;
    const norm = normalizeRule(rep.rule, { todayLocal: isValidTimeZone(tz) ? localDate(now, tz) : null });
    if (!norm.ok) return { ok: false, error: norm.error };
    if (rep.overlap != null && !OVERLAP_POLICIES.includes(rep.overlap)) return { ok: false, error: `repeat.overlap must be one of ${OVERLAP_POLICIES.join(' | ')}` };
    const failures = rep.maxFailures != null ? checkMaxFailures(rep.maxFailures, 'repeat.maxFailures') : { ok: true };
    if (!failures.ok) return failures;
    if (nextOccurrence(norm.rule, now) == null) return { ok: false, error: 'repeat.rule has no future occurrence' };
    out.repeat = { rule: norm.rule, overlap: rep.overlap || 'skip', maxFailures: rep.maxFailures ?? defaults.maxFailures };
    return out;
  }
  const at = checkRunAt(body.scheduledFor, 'scheduledFor', { now });
  if (!at.ok) return at;
  out.runAtMs = at.ms;
  return out;
}

/** Pause reasons a scheduled resume must never touch (clarify: both cap kinds refuse). */
const CAP_PAUSE_REASONS = new Set([REASON.COST_PIPELINE, REASON.COST_TOTAL, REASON.COST_PIPELINE_POLICY, REASON.COST_TOTAL_POLICY]);
const TEAM_CAP_PAUSE_REASONS = new Set([REASON.COST_PIPELINE_POLICY, REASON.COST_TOTAL_POLICY]);

/** The paused pipeline a resume ticket fires on, or null (any other ticket). */
function resumeTargetOf(ticket) {
  if (!ticket) return null;
  if (typeof ticket.resumePipelineId === 'string' && ticket.resumePipelineId) return ticket.resumePipelineId;
  const internal = ticket.request && ticket.request.internal;
  return internal && typeof internal.resumePipelineId === 'string' && internal.resumePipelineId ? internal.resumePipelineId : null;
}

/**
 * Validate a scheduled-resume target at CREATE time. Mirrors resumeRun's early guards,
 * plus the cap refusals a live decision may never be slept through.
 * @returns {Promise<{ok:true, row:object, resumePoint:object, projectDir:string|null, workspaceId:string|null}
 *          | {ok:false, status:number, body:object}>}
 */
async function validateResumeTarget(pipelineId) {
  if (typeof pipelineId !== 'string' || !pipelineId.trim()) return { ok: false, status: 400, body: { error: 'pipelineId is required' } };
  const saved = readPipelineForResume(pipelineId.trim());
  if (!saved) return { ok: false, status: 404, body: { error: 'pipeline not found' } };
  if (saved.row.status !== 'paused' && saved.row.status !== 'interrupted') {
    return { ok: false, status: 409, body: { error: `run is "${saved.row.status}". Only a paused run can get a scheduled resume` } };
  }
  if (!saved.resumePoint) return { ok: false, status: 400, body: { error: 'run has no resume point' } };
  if (saved.resumePoint.version !== 2) return { ok: false, status: 409, body: { code: 'ENGINE_RETIRED', error: V1_RUN_RETIRED } };
  if (saved.row.archived_at) return { ok: false, status: 409, body: { error: 'run is archived' } };
  const reason = saved.resumePoint.pauseReason || null;
  if (TEAM_CAP_PAUSE_REASONS.has(reason)) {
    return { ok: false, status: 409, body: { code: 'CAP_PAUSE', error: 'this run paused on a team cost cap. Continuing past it is a live decision and cannot be scheduled' } };
  }
  if (CAP_PAUSE_REASONS.has(reason)) {
    return { ok: false, status: 409, body: { code: 'CAP_PAUSE', error: 'this run paused on a cost cap. Continuing past it needs the explicit “Continue without cap” decision and cannot be scheduled' } };
  }
  if (resumeTicketsFor(saved.row.id).length) {
    return { ok: false, status: 409, body: { error: 'a scheduled resume already exists for this run. Change or cancel it in Schedules' } };
  }
  const workspaceId = saved.row.target === 'workspace' ? (saved.row.workspace_key || null) : null;
  let projectDir = null;
  if (!workspaceId && saved.row.project_key) {
    projectDir = await runProjectDir(saved.row, projectDirForKey);   // P3: a run without a project is its own work folder
  }
  return { ok: true, row: saved.row, resumePoint: saved.resumePoint, projectDir, workspaceId };
}

/** The request a ticket stores: the validated body minus schedule fields and uploads. */
async function storedRequestOf(body, stageId, projectDir, startedBy = null, preset = null, plan = null, startedBySource = null) {
  const request = { ...body };
  // presetId: the link lives in the ticket's preset_id column (v63), never in the replayed body.
  for (const k of ['scheduledFor', 'repeat', 'after', 'afterPolicy', 'sourceFromPrevious', 'ifMissed', 'graceMin', 'extras', 'internal', 'presetId', ...(body.repeat ? ['rerunOf'] : [])]) delete request[k];   // a one-off fire keeps rerunOf; a repeat's fires are not reruns
  // Why: The file can be gone or half edited when the ticket fires with nobody there, so its text is kept.
  if (request.source && request.source.type === 'markdown' && request.source.promptFile && !request.source.promptText) {
    const promptText = await readPromptFile(projectDir, request.source.promptFile);
    request.source = { type: 'markdown', promptText };
  }
  let extrasPaths;
  try {
    const reserved = plan ? [...(Array.isArray(plan.files) ? plan.files.map((f) => f.name) : []), planCopyName(plan.sha256)] : [];
    extrasPaths = await ctx.writeExtras(stageId, body.extras, path.join(scheduleStageDir(stageId), 'extras'), reserved);
  } catch (e) {
    fs.rmSync(scheduleStageDir(stageId), { recursive: true, force: true });
    throw e;
  }
  // The preset a ticket follows is named in `internal` for messages and read by its owner (D3).
  request.internal = { extrasPaths, ...(startedBy ? { startedBy, ...(startedBySource ? { startedBySource } : {}) } : {}),
    ...(preset ? { presetName: preset.name, ...(typeof preset.owner === 'string' && preset.owner ? { presetOwner: preset.owner } : {}),
      ...(Array.isArray(preset.overrides) && preset.overrides.length ? { presetOverrides: preset.overrides } : {}) } : {}) };
  return plan ? stagePlanForTicket(request, plan, path.join(scheduleStageDir(stageId), 'plan')) : request;   // plan 03 C7: read and copied now
}

/** Turn a validated run request into a ticket (or a recurring schedule). 202 body. */
async function scheduleRequest({ body, sched, title, askLink, budget, projectDir, workspaceId = null, startedBy = null, startedBySource = null, preset = null, plan = null }) {
  const target = workspaceId ? { workspaceId } : { projectDir };
  let ticket, schedule = null;
  // The card can move during storedRequestOf's awaits (a supersede, a Decline): re-read it with no await before scheduling.
  const cardMoved = (id) => { const still = askLink && askFindCard(askLink.threadId, askLink.cardId); if (!askLink || (still && still.block.state === 'proposed')) return null;
    fs.rmSync(scheduleStageDir(id), { recursive: true, force: true }); return { refused: `card is no longer proposed (${still ? still.block.state : 'gone'})` }; };
  if (sched.repeat) {
    const id = `sch_${randomBytes(4).toString('hex')}`;
    const request = await storedRequestOf(body, id, projectDir, startedBy, preset, plan, startedBySource);
    const moved = cardMoved(id); if (moved) return moved;
    ({ schedule, ticket } = createSchedule({
      id, title, ...target, request, rule: sched.repeat.rule, overlap: sched.repeat.overlap,
      maxFailures: sched.repeat.maxFailures, ifMissed: sched.ifMissed, graceMin: sched.graceMin,
      askThreadId: askLink ? askLink.threadId : null, askCardId: askLink ? askLink.cardId : null,
      presetId: preset ? preset.id : null, createdBy: startedBy,
    }));
    // An Ask card that became a repeating schedule follows the SERIES, not one run of it.
    if (askLink) {
      try { ctx.flipCard(askLink.threadId, askLink.cardId, { state: 'scheduled', runId: null, scheduleId: schedule.id, sentence: schedule.sentence, scheduledFor: ticket ? ticket.runAt : null }); }
      catch (err) { console.error(`[worca-ui] ask card schedule flip failed: ${err && err.message ? err.message : err}`); }
    }
  } else {
    const id = randomUUID();
    const request = await storedRequestOf(body, id, projectDir, startedBy, preset, plan, startedBySource);
    const moved = cardMoved(id); if (moved) return moved;
    // Why: Without these, a chained run moved to a time ignores Settings: a slot set to be skipped starts late.
    const chain = sched.after ? {
      after: { kind: sched.afterRef.kind, id: sched.afterRef.id }, afterPolicy: sched.afterPolicy, sourceFromPrevious: sched.sourceFromPrevious, ifMissed: sched.ifMissed, graceMin: sched.graceMin,
    } : { runAtMs: sched.runAtMs, ifMissed: sched.ifMissed, graceMin: sched.graceMin };
    ticket = createTicket({ id, title, ...target, request, ...chain, askThreadId: askLink ? askLink.threadId : null, askCardId: askLink ? askLink.cardId : null, presetId: preset ? preset.id : null, createdBy: startedBy });
    if (askLink) {
      try { ctx.flipCard(askLink.threadId, askLink.cardId, { state: 'scheduled', runId: id, scheduledFor: sched.after ? null : ticket.runAt, after: sched.after ? { kind: sched.afterRef.kind, id: sched.afterRef.id, title: sched.afterRef.title } : null }); }
      catch (err) { console.error(`[worca-ui] ask card schedule flip failed: ${err && err.message ? err.message : err}`); }
    }
  }
  ctx.emitChanged('schedules-changed', 'created');
  return {
    runId: ticket ? ticket.id : null,
    status: 'scheduled',
    scheduledFor: ticket && !ticket.after ? ticket.runAt : null,
    ...(ticket && ticket.after ? { after: { kind: sched.afterRef.kind, id: sched.afterRef.id, title: sched.afterRef.title }, sourceFromPrevious: ticket.sourceFromPrevious } : {}),
    ...(schedule ? { scheduleId: schedule.id, sentence: schedule.sentence } : {}),
    ...(budget && budget.blocked ? { budgetWarning: 'The total cost limit is reached right now. The run will only start if the budget allows it at that time.' } : {}),
  };
}

/** An Ask card that was scheduled goes back to `proposed` when its ticket dies or its series is deleted. */
function releaseAskCard(item) {
  if (!item || !item.askThreadId || !item.askCardId) return;
  try {
    const found = askFindCard(item.askThreadId, item.askCardId);
    const b = found && found.block;
    if (b && b.state === 'scheduled' && (item.kind === 'recurring' ? b.scheduleId === item.id : b.runId === item.id)) {
      ctx.flipCard(item.askThreadId, item.askCardId, { state: 'proposed', runId: null, scheduledFor: null, scheduleId: null, sentence: null });
    }
  } catch (err) { console.error(`[worca-ui] ask card release failed: ${err && err.message ? err.message : err}`); }
}

/** Ticket id -> who clicked "Run now" ({ by, source }, identity.mjs), consumed by the firing it causes. */
const RUN_NOW_BY = new Map();

/** A run resumed or stopped by hand kills its pending scheduled resume (feed entry per ticket). Idempotent + best-effort. */
function cancelScheduledResumes(pipelineId, { by = null, reason } = {}) {
  try {
    const n = cancelResumeTicketsFor(pipelineId, { by: by || undefined, reason });
    if (n) { ctx.emitChanged('schedules-changed', 'deleted'); ctx.emitChanged('notifications-changed'); }
  } catch (err) { console.error(`[worca-ui] scheduled-resume cancel failed: ${err && err.message ? err.message : err}`); }
}

const utcStamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

/**
 * D6/D7: with "Resume after a usage limit" on, a usage-limit pause whose reset time is known gets
 * its resume ticket now, for just after the reset. Best-effort; never throws.
 */
async function maybeScheduleLimitResume(entry, payload) {
  try {
    if (!payload || payload.status !== 'paused' || payload.reason !== 'usage_limit' || !payload.limitResetAt) return;
    if (!resumeAfterUsageLimit() || !entry.pipelineId) return;
    const v = await validateResumeTarget(entry.pipelineId);   // archived, cap pause, an existing ticket, status
    if (!v.ok) return;
    const d = limitResumeDecision({ enabled: true, rp: v.resumePoint });
    if (!d.schedule) {
      if (/times in a row/.test(d.why)) appendAuditById(v.row.id, `Not resumed automatically: ${d.why}.`);
      return;
    }
    // validateResumeTarget awaited: re-check with nothing awaited between here and createTicket.
    if (resumeTicketsFor(v.row.id).length) return;
    const by = (entry.lastAction && entry.lastAction.kind === 'resume' && entry.lastAction.by) || v.row.started_by || 'local';
    const name = v.row.title || v.row.id;
    createTicket({
      title: `Resume ‘${name}’ (after usage limit)`,
      projectDir: v.projectDir, workspaceId: v.workspaceId, runAtMs: d.at,
      request: { prompt: '', title: v.row.title || null, internal: { resumePipelineId: v.row.id, startedBy: by, autoLimitResume: true } },
      ifMissed: 'run', graceMin: 360, resumePipelineId: v.row.id, createdBy: by,
    });
    appendAuditById(v.row.id, `Resume scheduled automatically for ${utcStamp(d.at)} UTC (usage limit resets ${utcStamp(d.resetAt)} UTC)${byActor(by)}.`, { actor: by });
    ctx.emitChanged('schedules-changed', 'created');
  } catch (err) {
    console.error(`[worca-ui] automatic usage-limit resume not scheduled: ${err && err.message ? err.message : err}`);
  }
}

/**
 * Fire a "resume this paused run" ticket. The live row is re-checked at fire time:
 * a run resumed or stopped by hand makes the ticket SKIP (feed entry, run stays as it
 * is); a run that became cap-paused FAILS (a cap is never continued past unattended).
 * Everything else goes through resumeRun's own guard chain (budget gates included).
 */
async function fireResumeTicket(ticket, pipelineId) {
  const saved = readPipelineForResume(pipelineId);
  if (!saved) return { ok: false, skip: true, error: 'the run no longer exists' };
  if (saved.row.status !== 'paused' && saved.row.status !== 'interrupted') {
    return { ok: false, skip: true, error: `the run is now "${saved.row.status}". It was resumed or stopped meanwhile` };
  }
  const reason = saved.resumePoint && saved.resumePoint.pauseReason;
  if (reason && CAP_PAUSE_REASONS.has(reason)) {
    return { ok: false, error: 'the run paused on a cost cap meanwhile. Continuing past it needs a live decision', transient: false };
  }
  const scheduledBy = ticket.createdBy || null;
  try {
    const internal = (ticket.request && ticket.request.internal) || {};
    const engine = internal.resumeEngine;
    const out = await ctx.resumeRun(pipelineId, {
      by: scheduledBy || 'local',
      mock: ctx.serverMockMode(),
      ...(engine ? { engine } : {}),
      // Why: Without auto here, a run started with --yes stops at its next question and nobody answers it.
      ...(internal.autoLimitResume ? { autoLimitResume: true } : {}), ...(saved.resumePoint?.runAuto === true ? { auto: true } : {}),   // --yes stays
    });
    // The feed learns how the resumed run ends through the same recordOutcome hook a
    // schedule-started run uses (wireRun keys on entry.ticketId).
    const entry = out && out.runId ? ctx.runs.get(out.runId) : null;
    if (entry) entry.ticketId = ticket.id;
    return { ok: true, pipelineId };
  } catch (err) {
    if (err instanceof ResumeError) {
      return { ok: false, error: (err.body && err.body.error) || err.message, transient: false };
    }
    return { ok: false, error: errText(err), transient: false };
  }
}

/** Why the run before this one cannot be continued on `branch` of `dir`, or null. A git that gave no answer is asked again. */
async function branchProblem(dir, branch, where = '') {
  try { return await isValidSourceRef(dir, branch) ? null : { ok: false, error: `branch ${branch} no longer exists${where}`, transient: false }; }
  catch (err) { return { ok: false, error: errText(err), transient: true }; }
}

/** runDueTickets' `start`: a resume ticket goes to fireResumeTicket; anything else probes
 *  an external task first (transient errors retry), then starts a NEW run. */
async function fireTicket(ticket) {
  const resumePipelineId = resumeTargetOf(ticket);
  if (resumePipelineId) return fireResumeTicket(ticket, resumePipelineId);
  let body = { ...(ticket.request || {}) };
  // A ticket that follows a preset gets the preset's CURRENT setup before anything else reads the body (D4).
  // A missing preset is a permanent failure that names the preset; a broken one is the handler's 409.
  if (ticket.presetId) {
    const stored = body.internal && typeof body.internal === 'object' ? body.internal : {};
    const name = typeof stored.presetName === 'string' && stored.presetName ? stored.presetName : ticket.presetId;
    const preset = readPreset(ticket.presetId, { owner: typeof stored.presetOwner === 'string' && stored.presetOwner ? stored.presetOwner : null });
    if (!preset) return { ok: false, error: `Preset "${name}" no longer exists`, transient: false };
    const keep = Array.isArray(stored.presetOverrides) ? stored.presetOverrides.filter((k) => typeof k === 'string') : [];
    body = bodyFollowingPreset(body, preset, { keep });
    // An Ask card can never propose Permissive (D9 / R-sec-2), so an unattended run from one never starts on it,
    // whatever the preset says now. (A missing guardrailsId starts on the install default, defaultGuardrailSetId.)
    if (ticket.askCardId && (body.guardrailsId || defaultGuardrailSetId()) === 'permissive') {
      return { ok: false, error: `it was scheduled from Chat and the run preset "${name}" now resolves to Permissive guardrails; pick a stricter set in the preset or schedule it again`, transient: false };
    }
  }
  if (body.source && body.source.type === 'plugin') {
    try {
      await resolveTaskInput(body.source, { projectDir: ticket.projectDir || undefined });
    } catch (err) {
      return { ok: false, error: errText(err), transient: TRANSIENT_SOURCE_KINDS.has(err && err.kind) };
    }
  }
  if (ticket.after) {
    const p = predecessorState(ticket.after, { policy: ticket.after.policy, isLive: liveProbe }), fromPid = p.pipelineId;
    if (p.state === 'waiting' && !ticket.forced) return { ok: false, error: 'the run before it is still going', transient: true };
    // #718: a chained run that names no tags of its own takes the previous run's tags, read at fire
    // time so a retag of the parent before the chain fires is honoured. An explicit [] opts out.
    if (body.tags === undefined && fromPid) {
      const inherited = readRunTags(fromPid);
      if (inherited.length) body.tags = inherited;
    }
    if (body.labels === undefined && fromPid) {   // s2: labels inherit the same way; an explicit [] opts out
      const inherited = readRunLabels(fromPid);
      if (inherited.length) body.labels = inherited;
    }
    if (ticket.sourceFromPrevious) {
      // Before the branch checks: isValidSourceRef answers false while git is missing, and "no longer exists" would be stored as a fact.
      if (!gitAvailable()) return { ok: false, error: GIT_MISSING.message, transient: false };
      if (fromPid && workModeOfRow(findPipelineRowById(fromPid)) !== 'git') return { ok: false, error: "a Folder project run cannot start from the previous run's branch", transient: false };
      const prev = p.pipelineId ? previousBranchesOf(p.pipelineId) : null;
      // Why: A forced ticket skips the gate: without this it fails for good while that run still merges back.
      if (prev && prev.pending) return { ok: false, error: 'the run before it is still merging its work back', transient: true };
      if (!prev) return { ok: false, error: 'the run before it left no branch to start from', transient: false };
      if (prev.sourceBranch) {
        const problem = await branchProblem(ticket.projectDir, prev.sourceBranch);
        if (problem) return problem;
      } else {
        const ws = ticket.workspaceId ? await readWorkspace(ticket.workspaceId) : null;
        if (!ws) return { ok: false, error: 'workspace not found', transient: false };
        for (const dir of ws.projectPaths) {
          const key = projectKey(dir);
          const br = prev.sourceBranchByKey[key];
          // A member added after the run before it: no branch of its own yet, so it starts from
          // its default source branch (buildWorkspaceMembers' fallback for a key the map lacks).
          if (!br) continue;
          const problem = await branchProblem(dir, br, ` in ${path.basename(dir)}`);
          if (problem) return problem;
        }
      }
      delete body.sourceBranch; delete body.sourceBranchByKey;
      Object.assign(body, prev);
    }
  }
  // Every occurrence of a series needs its own feature branch: the local date, plus the time
  // when the series runs several times a day — except a run on its source branch, which has
  // none of its own (the server ignores featureBranch for it). A Run now extra stamps to the second (#1486).
  if (ticket.scheduleId && body.sameAsSource !== true && typeof body.featureBranch === 'string' && body.featureBranch.trim()) {
    const s = getSchedule(ticket.scheduleId);
    const stamp = occurrenceStamp(Date.parse(ticket.runAt), s && s.rule && s.tz ? s.rule : { tz: 'UTC' }, { extra: !!ticket.extraRun });
    body.featureBranch = branchWithSuffix(body.featureBranch.trim(), stamp);
  }
  // A "Run now" click names its clicker for this one firing (scheduleVerb records it).
  const { by: runNowBy = null, source: runNowBySource = null } = RUN_NOW_BY.get(ticket.id) || {}; RUN_NOW_BY.delete(ticket.id);
  // Enforced tags (D11): saved at creation; a firing fills only what became mandatory since (after #718
  // inheritance above), then re-checks. A start it would refuse is SKIPPED with the reason — never started
  // untagged, and never a failure (the handler gate exempts fired tickets, D10).
  const tagCheck = await applyTagRules({
    projectDir: ticket.workspaceId ? null : (body.projectDir || ticket.projectDir || null),
    workspaceId: ticket.workspaceId || null,
    tags: Array.isArray(body.tags) ? body.tags : [],
    person: runNowBy || (body.internal && body.internal.startedBy) || null,
  });
  if (tagCheck.error) return { ok: false, skip: true, error: tagCheck.error };
  if (tagCheck.enforced) body.tags = tagCheck.tags;
  const out = await ctx.invokeStartRun(body, { ticket, ...(runNowBy ? { runNowBy, ...(runNowBySource ? { runNowBySource } : {}) } : {}) });
  if (out.status === 200 && out.body && out.body.runId) return { ok: true };
  const error = (out.body && out.body.error) || `the run could not be started (HTTP ${out.status})`;
  return { ok: false, error, transient: out.status >= 500 };
}

/** The host's in-memory view of a run: by run id, or by the pipeline id it became. liveRunEntry is the
 *  house lookup: it skips scans / agentgens / benches and, on a resumed lineage (D23), prefers the entry
 *  still driving the pipeline over a settled same-pipeline entry that sits earlier in Map order. A run stays live
 *  until it settles (isFinishingRun): its done frame comes before the teardown that commits its work to its branch,
 *  and a chained run started on that frame branched off without that commit. */
function liveProbe({ id, pipelineId }) {
  const e = ctx.liveRunEntry(id) || (pipelineId ? ctx.liveRunEntry(pipelineId) : null);
  const pid = e?.pipelineId || pipelineId;
  // Why: A run commits its work after its done frame: a chained run started on that frame would miss it.
  return (!!e && !ctx.SETTLED_RUN.has(String(e.status || ''))) || (!!pid && ctx.isFinishingRun(pid));
}

// Run on the source branch: the merge back happens in teardown, AFTER `done` — the history row a client
// fetched on `done` predates it, and a chained run waits on it (pipelineGate answers `waiting` until then).
// orch.run()/orch.resume() settle only after teardown, so refresh both then. Best effort: never the run's outcome.
const ranMergeBack = (st) => !!st && [st.branch, ...Object.values(st.branches || {})].some((b) => b && b.mergeBack);
// PR when the run finishes runs here, after teardown (`done` fires before teardown). Returns its promise (the test awaits it).
function afterRunSettled(orch) {
  let card;
  // Git event automations (#711): a finished event run writes back now, not at the next tick.
  ctx.kickAutomations();
  try {
    // Why: Not caught, a throw here is an unhandled rejection in launchEntry, which ends the whole server.
    const st = orch.getState?.();
    // PR when the run finishes; never throws.
    card = Promise.resolve().then(() => prAutoFinisher()?.afterSettled(st)).catch((err) => console.error(`[worca-ui] PR when done failed: ${err?.message || err}`));
    if (ranMergeBack(st)) ctx.emitChanged('pipelines-changed', 'updated');
    // A run chained after this one may start only now (liveProbe: live until settled), not at the next 30 s tick.
    if (ranMergeBack(st) || (st?.id && dependentsOfRun({ pipelineId: st.id }).length)) setTimeout(() => { void schedulerTick(); }, 0);
  } catch { /* a refresh hint only */ }
  return card;
}

const SERIES_CARD_DEPS = { getSchedule, findCard: askFindCard, flipCard: (...a) => ctx.flipCard(...a), log: console.error };
let _schedulerBusy = false;
let _schedulerLastTickAt = 0;   // ms of the last finished pass; the platform heartbeat reports a stall (W3)
let _lastNotificationId = -1;
let _lastScheduleSig = null;

/** One scheduler pass. Exported for tests; the server calls it on a 30 s timer. */
async function schedulerTick({ now = Date.now() } = {}) {
  if (_schedulerBusy) return null;
  if (ctx.DRAIN.on) return null;   // B2: due tickets stay due; the next start's catch-up fires them
  _schedulerBusy = true;
  try {
    const out = await runDueTickets({ now, start: fireTicket, isLive: liveProbe, staggerMs: SCHEDULER_STAGGER_MS });
    for (const id of [...out.failed, ...out.missed, ...out.skipped]) releaseAskCard(getTicket(id));
    ctx.runSequences.noteSequenceTick(out);   // never throws
    for (const id of [...out.fired, ...out.failed, ...out.missed, ...out.skipped]) followSeriesCard(getTicket(id), SERIES_CARD_DEPS);   // #1567: a series card shows the next occurrence
    if (out.fired.length || out.missed.length || out.skipped.length || out.failed.length || out.retried.length) {
      ctx.emitChanged('schedules-changed', 'tick');
    }
    // A `--wait` CLI writes notifications from ITS process: notice them here.
    const latest = latestNotificationId();
    if (_lastNotificationId !== -1 && latest !== _lastNotificationId) ctx.emitChanged('notifications-changed');
    _lastNotificationId = latest;
    // ...and the CLI writes tickets straight into the shared DB: notice those too.
    const sig = scheduleSignature();
    if (_lastScheduleSig !== null && sig !== _lastScheduleSig && !out.fired.length) ctx.emitChanged('schedules-changed', 'external');
    _lastScheduleSig = sig;
    // ...and `worca stop` settles paused runs from ITS process: settle the entries this server holds for them.
    ctx.settleStaleParkedEntries();
    ctx.settleEndedPauseNotices();   // and close the "is paused" notice of every run that has ended
    _schedulerLastTickAt = Date.now();
    return out;
  } catch (err) {
    console.error(`[worca-ui] scheduler tick failed: ${err && err.message ? err.message : err}`);
    return null;
  } finally {
    _schedulerBusy = false;
  }
}

// Run retention (run-retention.mjs, runLimits.keepRunsDays): a sweep a minute after boot, then daily, and a
// few seconds after the setting is saved. Off while the setting is unset.
const RETENTION_EVERY_MS = 24 * 3600_000;
let _retentionTimer = null;
let _retentionBusy = false;
/** One sweep: archive the finished runs older than `days`, and close their shells (issue 1064: a run's tool panel
 *  terminals go with it, as on every other archive path). Returns pruneOldRuns' report; never throws. */
async function sweepRunRetention(days) {
  try {
    const out = await pruneOldRuns({ days });
    for (const id of out.archived) await ctx.terminals.closeWhere((s) => s.runId === id, 'system', 'run archived').catch(() => {});
    if (out.archived.length) {
      console.log(`[worca-ui] retention: archived ${out.archived.length} run(s) older than ${days} day(s)${out.skipped.length ? `, kept ${out.skipped.length}` : ''}`);
      // Named by pipeline, as every archive: a tab drops a parked copy it holds of one (#1659).
      ctx.broadcast({ type: 'pipelines-changed', action: 'updated', removedPipelineIds: out.archived });
    }
    return out;
  } catch (err) { console.warn(`[worca-ui] retention: ${err?.message || err}`); return { archived: [], skipped: [] }; }
}
function scheduleRunRetention(delayMs = 5000) {
  clearTimeout(_retentionTimer);
  _retentionTimer = setTimeout(async () => {
    _retentionTimer = null;
    const days = runLimits().keepRunsDays;
    if (days && !_retentionBusy) {
      _retentionBusy = true;
      try { await sweepRunRetention(days); } finally { _retentionBusy = false; }
    }
    scheduleRunRetention(RETENTION_EVERY_MS);
  }, delayMs);
  _retentionTimer.unref?.();
}

let _schedulerTimer = null;
/** Start the scheduler: recover, run one pass now (boot catch-up), then tick. */
function startScheduler() {
  if (_schedulerTimer) return () => {};
  try {
    const recovered = recoverScheduler();
    if (recovered) console.log(`[worca-ui] scheduler: returned ${recovered} interrupted ticket(s) to the queue`);
    const purged = purgeScheduler();
    purgeNotifications();
    if (purged.tickets || purged.schedules) console.log(`[worca-ui] scheduler: purged ${purged.tickets} old ticket(s), ${purged.schedules} ended schedule(s)`);
  } catch (err) { console.error(`[worca-ui] scheduler recovery failed: ${err && err.message ? err.message : err}`); }
  schedulerTick();
  _schedulerTimer = setInterval(() => { schedulerTick(); }, SCHEDULER_TICK_MS);
  _schedulerTimer.unref();
  return () => { clearInterval(_schedulerTimer); _schedulerTimer = null; };
}

/** A schedule item (ticket or series) by id, for the unified /api/schedules routes. */
function findScheduleItem(id) {
  if (typeof id !== 'string' || !id) return null;
  if (id.startsWith('sch_')) { const s = getSchedule(id); return s ? { kind: 'recurring', item: s } : null; }
  const t = getTicket(id);
  return t ? { kind: 'once', item: t } : null;
}

/** A ticket for the wire: its predecessor resolved for display (title, live status, pipeline). */
function withAfter(t) {
  if (!t || !t.after) return t;
  const p = predecessorState(t.after, { policy: t.after.policy, isLive: liveProbe });
  return { ...t, after: { ...t.after, title: p.title || null, status: p.status || null, pipelineId: p.pipelineId || null, ...(p.runningSince != null ? { runningSince: p.runningSince } : {}) } };
}

// One schedule change, for the REST routes AND an applied Ask Worca schedule card — so the
// card does exactly what the button on the Schedules page does. Resolves { status, body }.
//   verb 'patch'     a ticket: { scheduledFor?, ifMissed?, graceMin? }
//                    a series: { title?, rule?, overlap?, maxFailures?, ifMissed?, graceMin? }
//   verb 'delete'    cancel a one-off ticket, or delete a series
//   verb 'run-now'   start a ticket now, or one extra run of a series (not an occurrence)
//   verb 'pause' | 'resume' | 'skip-next'   a series only
async function scheduleVerb(verb, id, body = {}, { by = null, bySource = null } = {}) {
  const found = findScheduleItem(id);
  const out = (status, payload) => ({ status, body: payload });
  if (!found) return out(404, { error: 'schedule not found' });
  if (found.kind === 'once' && ctx.runSequences.sequenceTicketRefused(found.item.id)) return out(409, { error: SEQUENCE_TICKET_REFUSAL });
  if (verb === 'patch') {
    try {
      if (found.kind === 'once') {
        const patch = {};
        if (body.scheduledFor != null) {
          const at = checkRunAt(body.scheduledFor, 'scheduledFor');
          if (!at.ok) return out(400, { error: at.error });
          patch.runAtMs = at.ms;
        }
        if (body.ifMissed != null) {
          const v = checkIfMissed(body.ifMissed, 'ifMissed');
          if (!v.ok) return out(400, { error: v.error });
          patch.ifMissed = body.ifMissed;
        }
        if (body.graceMin != null) patch.graceMin = body.graceMin;
        if (body.after != null) {
          if (body.scheduledFor != null) return out(400, { error: 'provide scheduledFor OR after, not both' });
          if (body.ifMissed != null || body.graceMin != null) return out(400, { error: 'ifMissed and graceMin do not apply to a run after another run' });
          const policy = body.afterPolicy != null ? body.afterPolicy : (found.item.after ? found.item.after.policy : 'done');
          const v = checkAfterPolicy(policy, 'afterPolicy');
          if (!v.ok) return out(400, { error: v.error });
          const r = resolveAfterRef(body.after, { projectDir: found.item.projectDir, workspaceId: found.item.workspaceId, policy, selfId: found.item.id, isLive: liveProbe });
          if (!r.ok) return out(400, { error: r.error });
          const why = found.item.resumePipelineId ? resumeWaitError(r.after, found.item.resumePipelineId) : null;
          if (why) return out(400, { error: why });
          patch.after = { kind: r.after.kind, id: r.after.id };
          patch.afterPolicy = policy;
        } else if (body.afterPolicy != null) {
          const v = checkAfterPolicy(body.afterPolicy, 'afterPolicy');
          if (!v.ok) return out(400, { error: v.error });
          // A timed ticket has no policy (updateTicket drops one sent with runAtMs); say so rather than accept and
          // ignore — for a policy sent WITH a time, and for one sent ALONE to a ticket that has no predecessor
          // (that wrote after_policy onto a row with after_id NULL: harmless, but a lie in the row).
          if (patch.runAtMs != null || !found.item.after) return out(400, { error: 'afterPolicy does not apply to a run at a time' });
          patch.afterPolicy = body.afterPolicy;
        }
        if (body.sourceFromPrevious != null) {
          if (typeof body.sourceFromPrevious !== 'boolean') return out(400, { error: 'sourceFromPrevious must be true or false' });
          if (body.sourceFromPrevious && found.item.resumePipelineId) return out(400, { error: 'a resume continues on its own branch, never on the previous run’s' });
          // Needs a predecessor AFTER this patch: none on the row and none coming, or a move back to a time
          // (which clears after_* — `source_from_previous = 1` with `after_id = NULL` must never be written).
          if (body.sourceFromPrevious && (patch.runAtMs != null || (!patch.after && !found.item.after))) return out(400, { error: 'sourceFromPrevious needs after' });
          patch.sourceFromPrevious = body.sourceFromPrevious;
        }
        if (found.item.scheduleId && (patch.runAtMs != null || patch.after)) return out(400, { error: 'an occurrence of a repeating schedule cannot be moved. Edit the schedule, or skip this occurrence' });
        const t = updateTicket(found.item.id, patch, { by: by || undefined });
        if (!t) return out(409, { error: `this run is ${found.item.status} and can no longer be changed` });
        const item = withAfter(t);
        if (t.askThreadId && t.askCardId && (patch.runAtMs != null || patch.after)) {
          try { ctx.flipCard(t.askThreadId, t.askCardId, { scheduledFor: t.after ? null : t.runAt, after: t.after ? { kind: t.after.kind, id: t.after.id, title: item.after.title } : null }); } catch { /* display only */ }
        }
        ctx.emitChanged('schedules-changed', 'updated');
        ctx.emitChanged('notifications-changed');
        return out(200, { kind: 'once', item });
      }
      const patch = {};
      for (const k of ['title', 'rule', 'overlap', 'maxFailures', 'ifMissed', 'graceMin']) if (body[k] !== undefined) patch[k] = body[k];
      if (patch.rule && typeof patch.rule === 'object' && !isValidTimeZone(patch.rule.tz)) return out(400, { error: `rule.tz is not a known timezone: ${patch.rule.tz ?? '(missing)'}` });
      for (const [k, check] of [['maxFailures', checkMaxFailures], ['graceMin', checkGraceMin]]) {   // a null is refused here: a series holds a number
        const v = patch[k] !== undefined ? check(patch[k], k) : { ok: true };
        if (!v.ok) return out(400, { error: v.error });
      }
      const s = updateSchedule(found.item.id, patch, { by: by || undefined });
      if (s && s.askThreadId && s.askCardId && patch.rule) {
        try { ctx.flipCard(s.askThreadId, s.askCardId, { sentence: s.sentence, scheduledFor: s.nextRunAt }); } catch { /* display only */ }
      }
      ctx.emitChanged('schedules-changed', 'updated');
      return out(200, { kind: 'recurring', item: s });
    } catch (err) {
      return out(400, { error: errText(err) });
    }
  }
  if (verb === 'delete') {
    if (found.kind === 'recurring') {
      deleteSchedule(found.item.id);
      releaseAskCard(found.item);
    } else {
      if (found.item.scheduleId) return out(400, { error: 'this is an occurrence of a repeating schedule. Skip it instead' });
      const t = cancelTicket(found.item.id, { by: by || undefined });
      if (!t) return out(409, { error: `this run is ${found.item.status} and can no longer be canceled` });
      releaseAskCard(t);
    }
    ctx.emitChanged('schedules-changed', 'deleted');
    ctx.emitChanged('notifications-changed');
    return out(200, { ok: true });
  }
  if (verb === 'run-now') {
    if (found.kind === 'once' && found.item.after && found.item.sourceFromPrevious) {
      const p = predecessorState(found.item.after, { policy: found.item.after.policy, isLive: liveProbe });
      const prev = p.pipelineId ? previousBranchesOf(p.pipelineId) : null;
      if (!prev) return out(409, { error: `Start ‘${p.title || 'the run before it'}’ first, or change its source branch` });
      // A run on its source branch is still merging back: a forced ticket would skip the gate and hit fireTicket's
      // transient backstop, i.e. a retry_at of ≥ 1 min. Say so now instead.
      if (prev.pending) return out(409, { error: `‘${p.title || 'the run before it'}’ is still merging its work back. Try again in a moment` });
    }
    const ticket = found.kind === 'recurring' ? runScheduleNow(found.item.id, { by: by || undefined }) : requestRunNow(found.item.id, { by: by || undefined });
    if (!ticket) return out(409, { error: `this ${found.kind === 'recurring' ? 'schedule' : 'run'} is ${found.item.status} and cannot be started` });
    if (by) RUN_NOW_BY.set(ticket.id, { by, source: bySource });
    ctx.emitChanged('schedules-changed', 'run-now');
    ctx.emitChanged('notifications-changed');
    await schedulerTick();
    const after = getTicket(ticket.id);
    const isResume = !!resumeTargetOf(after);
    // A ticket held by a waiting `--wait` terminal is started by that terminal within seconds.
    return out(200, { runId: ticket.id, status: after ? after.status : 'scheduled', failReason: after ? after.failReason : null, pipelineId: after ? after.pipelineId : null, ...(isResume ? { resume: true } : {}) });
  }
  if (['pause', 'resume', 'skip-next'].includes(verb)) {
    if (found.kind !== 'recurring') return out(404, { error: 'repeating schedule not found' });
    const opt = { by: by || undefined };
    const s = verb === 'pause' ? pauseSchedule(found.item.id, opt) : verb === 'resume' ? resumeSchedule(found.item.id, opt) : skipNext(found.item.id, opt);
    if (!s) return out(409, { error: `this schedule is ${found.item.status}` });
    followSeriesCard({ scheduleId: s.id }, SERIES_CARD_DEPS);   // #1567: the series card's time follows the verb, with no tick to carry it
    ctx.emitChanged('schedules-changed', verb);
    ctx.emitChanged('notifications-changed');
    return out(200, { kind: 'recurring', item: s });
  }
  return out(400, { error: `unknown schedule action ${verb}` });
}

/** The reader whose read state applies: a person on a shared deployment, else null (the global column). */
function notifReader(req) {
  const who = resolveIdentity(req);
  return isSharedIdentity(who.source) ? who.name : null;
}

return {
  SCHEDULER_TICK_MS, parseScheduleRequest, resumeTargetOf, validateResumeTarget, scheduleRequest, releaseAskCard, cancelScheduledResumes,
  maybeScheduleLimitResume, fireResumeTicket, fireTicket, liveProbe, afterRunSettled, get _schedulerLastTickAt() { return _schedulerLastTickAt; },
  schedulerTick, sweepRunRetention, scheduleRunRetention, get _schedulerTimer() { return _schedulerTimer; }, startScheduler, findScheduleItem,
  withAfter, scheduleVerb, notifReader,
};
}
