import { appendAuditById } from '../../../src/core/runs/run-record.mjs';
import { readPipelineForResume } from '../../../src/core/runs/run-ownership.mjs';
import { afterOptions, finishedRunsFor } from '../../../src/core/after-options.mjs';
import { getDb } from '../../../src/core/db.mjs';
import { createOrchestratorFor } from '../../../src/core/engine-select.mjs';
import { actorOf, byActor, resolveIdentity } from '../../../src/core/identity.mjs';
import { listNotifications, unreadCount } from '../../../src/core/notifications.mjs';
import { fillPrBases, prBaseWanted } from '../../../src/core/pr-base.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { readPreset } from '../../../src/core/run-presets-store.mjs';
import { withLastRuns } from '../../../src/core/schedule-history.mjs';
import { afterRefOf, checkAfterPolicy, checkGraceMin, checkIfMissed, checkRunAt, createTicket, dependentsOfRun, dependentsOfWorkflow, getSchedule, getTicket, listSchedules, listTickets, previousBranchesOf, resolveAfterRef, resumeWaitError, runChains, scheduleCounts } from '../../../src/core/scheduler.mjs';
import { scheduleDefaults } from '../../../src/core/settings.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { readWorkspace } from '../../../src/core/workspaces.mjs';
import { isValidSourceRef } from '../../../src/core/worktree.mjs';
import { engineLabel, engineRefusalFor } from '../../../src/shared/engine-switch.mjs';
import { describeRule, isValidTimeZone, localDate, normalizeRule, previewOccurrences } from '../../../src/shared/schedule/recurrence.mjs';
import { LIVE, sqlStatuses } from '../../../src/shared/run-status.mjs';
import { resumeTargetDirs } from '../../../src/core/run-resume.mjs';
import { badRequest } from '../http.mjs';

const BRANCH_SETTLED = new Set(['done', 'stopped', 'error', 'interrupted']);

export function register(app, ctx) {
const presetNameOf = (x, reread) => {
  if (!x || !x.presetId) return x;
  const live = readPreset(x.presetId, { owner: null });
  if (live) return { ...x, presetName: live.name };
  const gone = reread(x.id)?.request?.internal?.presetName;
  return { ...x, presetName: null, ...(typeof gone === 'string' && gone ? { presetGoneName: gone } : {}) };
};
const ticketPresetName = (x) => presetNameOf(x, (id) => getTicket(id, { withRequest: true }));
const schedulePresetName = (x) => presetNameOf(x, (id) => getSchedule(id, { withRequest: true }));

app.get('/api/schedules', (req, res) => {
  const projectDir = ctx.resolveProjectDir(req.query.projectDir) || null;
  const workspaceId = typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim() ? req.query.workspaceId.trim() : null;
  const all = req.query.all === '1' || req.query.all === 'true';
  const chains = runChains({ isLive: ctx.liveProbe, keepDone: true });
  res.json({
    schedules: withLastRuns(listSchedules({ projectDir, workspaceId }).map(schedulePresetName)),
    tickets: listTickets({ projectDir, workspaceId, all }).map(ctx.withAfter).map(ticketPresetName),
    chains,
    stoppedChains: runChains({ isLive: ctx.liveProbe, stoppedOnly: true }),
    counts: { ...scheduleCounts(), unread: unreadCount('schedule', { reader: ctx.notifReader(req) }) },
    defaults: scheduleDefaults(),
  });
  void fillPrBases(prBaseWanted({ chains })).then((n) => { if (n) ctx.emitChanged('schedules-changed', 'pr-base'); });
});

app.post('/api/schedules/preview', (req, res) => {
  const body = req.body || {};
  const tz = body.rule && typeof body.rule === 'object' ? body.rule.tz : null;
  const norm = normalizeRule(body.rule, { todayLocal: isValidTimeZone(tz) ? localDate(Date.now(), tz) : null });
  if (!norm.ok) return badRequest(res, norm.error);
  const n = Number.isSafeInteger(body.count) ? Math.max(1, Math.min(10, body.count)) : 3;
  res.json({ rule: norm.rule, sentence: describeRule(norm.rule), next: previewOccurrences(norm.rule, Date.now(), n).map((t) => new Date(t).toISOString()) });
});

app.post('/api/schedules/resume', async (req, res) => {
  const body = req.body || {};
  const by = actorOf(req);
  const v = await ctx.validateResumeTarget(body.pipelineId);
  if (!v.ok) return res.status(v.status).json(v.body);
  let at = null, afterRef = null, afterPolicy = 'done';
  if (body.after != null) {
    if (body.scheduledFor != null) return badRequest(res, 'provide scheduledFor OR after, not both');
    if (body.afterPolicy != null) {
      const v = checkAfterPolicy(body.afterPolicy, 'afterPolicy');
      if (!v.ok) return badRequest(res, v.error);
      afterPolicy = body.afterPolicy;
    }
    const r = resolveAfterRef(body.after, { projectDir: v.projectDir, workspaceId: v.workspaceId, policy: afterPolicy, isLive: ctx.liveProbe });
    if (!r.ok) return badRequest(res, r.error);
    const why = resumeWaitError(r.after, v.row.id);
    if (why) return badRequest(res, why);
    afterRef = r.after;
  } else {
    if (body.afterPolicy != null) return badRequest(res, 'afterPolicy does not apply to a resume at a time');
    at = checkRunAt(body.scheduledFor, 'scheduledFor');
    if (!at.ok) return badRequest(res, at.error);
  }
  let ifMissed = 'skip';
  if (body.ifMissed != null) {
    const missed = checkIfMissed(body.ifMissed, 'ifMissed');
    if (!missed.ok) return badRequest(res, missed.error);
    ifMissed = body.ifMissed;
  }
  let graceMin = 360;
  if (body.graceMin != null) {
    const grace = checkGraceMin(body.graceMin, 'graceMin');
    if (!grace.ok) return badRequest(res, grace.error);
    graceMin = body.graceMin;
  }
  let engine = null;
  if (body.engine != null) {
    try { engine = ctx.resumeEngineOpts(body.engine).engine || null; } catch (err) { return res.status(err.status || 400).json(err.body || { error: err.message }); }
  }
  if (engine) {
    const saved = readPipelineForResume(v.row.id);
    let dirs;
    try { dirs = await resumeTargetDirs(saved); } catch (err) { return res.status(err.status || 400).json(err.body || { error: err.message }); }
    const probe = await createOrchestratorFor({
      projectDir: dirs.projectDir, ...(dirs.workspace ? { workspace: dirs.workspace } : {}), agentsDir: ctx.AGENTS_DIR,
      claude: { permissionMode: 'acceptEdits', mock: ctx.serverMockMode(), engine }, resume: saved,
    });
    const refusal = (probe.claude?.engine || 'claude') !== 'claude' ? await probe.engineResumeRefusal() : null;
    if (refusal) return res.status(409).json({ error: engineRefusalFor(refusal.error, 'ui'), code: 'engine-refused', overridable: refusal.overridable, engine });
  }
  const afterName = afterRef ? `‘${afterRef.title || afterRef.id.slice(0, 8)}’` : '';
  const title = `Resume ‘${v.row.title || v.row.id}’${engine ? ` on ${engineLabel(engine)}` : ''}${afterRef ? ` after ${afterName}` : ''}${body.afterUsageLimit === true ? ' (after usage limit)' : ''}`;
  const request = { prompt: '', title: v.row.title || null, internal: { resumePipelineId: v.row.id, startedBy: by, ...(engine ? { resumeEngine: engine } : {}) } };
  const ticket = createTicket({
    title, projectDir: v.projectDir, workspaceId: v.workspaceId,
    ...(afterRef ? { after: { kind: afterRef.kind, id: afterRef.id }, afterPolicy } : { runAtMs: at.ms }),
    request, ifMissed, graceMin,
    resumePipelineId: v.row.id, createdBy: by,
  });
  appendAuditById(v.row.id, afterRef
    ? `Resume scheduled after ${afterName}${byActor(by)}.`
    : `Resume scheduled for ${new Date(at.ms).toISOString().slice(0, 16).replace('T', ' ')} UTC${byActor(by)}.`, { actor: by });
  ctx.emitChanged('schedules-changed', 'created');
  res.status(202).json({
    runId: ticket.id, status: 'scheduled', scheduledFor: afterRef ? null : ticket.runAt, resumePipelineId: v.row.id,
    ...(afterRef ? { after: { kind: afterRef.kind, id: afterRef.id, title: afterRef.title } } : {}),
  });
});

app.get('/api/schedules/dependents', (req, res) => {
  const q = req.query;
  const label = (x) => ({ id: x.id, kind: x.kind, title: x.title });
  if (typeof q.workflowId === 'string' && q.workflowId) return res.json({ dependents: dependentsOfWorkflow(q.workflowId) });
  if (typeof q.pipelineId === 'string' && q.pipelineId) return res.json({ dependents: dependentsOfRun({ pipelineId: q.pipelineId }) });
  if (typeof q.ticketId === 'string' && q.ticketId) return res.json({ dependents: dependentsOfRun({ ticketId: q.ticketId }) });
  const projectDir = ctx.resolveProjectDir(q.projectDir) || null;
  const workspaceId = typeof q.workspaceId === 'string' && q.workspaceId.trim() ? q.workspaceId.trim() : null;
  if (!projectDir && !workspaceId) return badRequest(res, 'workflowId, projectDir or workspaceId is required');
  res.json({
    dependents: [
      ...listSchedules({ projectDir, workspaceId, includeEnded: false }).map(label),
      ...listTickets({ projectDir, workspaceId, oneShotOnly: true }).map(label),
    ],
  });
});

app.get('/api/schedules/after-candidates', async (req, res) => {
  const projectDir = ctx.resolveProjectDir(req.query.projectDir) || null;
  const workspaceId = typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim() ? req.query.workspaceId.trim() : null;
  if (!projectDir && !workspaceId) return badRequest(res, 'projectDir or workspaceId is required');
  const where = workspaceId ? 'workspace_key = ?' : "project_key = ? AND target = 'project'";
  const rows = getDb().prepare(`SELECT id, title, status FROM pipelines WHERE ${where}
      AND (status IN (${sqlStatuses([...LIVE, 'paused'])}) OR (status = 'interrupted' AND resume_point IS NOT NULL))
      AND archived_at IS NULL AND is_test IS NULL ORDER BY started_at DESC LIMIT 50`)
    .all(workspaceId || projectKey(projectDir));
  const byPipeline = new Map(rows.map((r) => [r.id, { pipelineId: r.id, runId: null, title: r.title || null, status: r.status }]));
  for (const r of ctx.runs.values()) {
    if (!r.pipelineId || (r.kind && r.kind !== 'run' && r.kind !== 'workspace-run')) continue;
    if (workspaceId ? r.workspaceId !== workspaceId : (r.projectDir !== projectDir || r.workspaceId)) continue;
    const stillGoing = !ctx.SETTLED_RUN.has(String(r.status || '')) || r.status === 'paused';
    if (!stillGoing) continue;
    const cur = byPipeline.get(r.pipelineId) || { pipelineId: r.pipelineId, title: r.title || null, status: r.status };
    byPipeline.set(r.pipelineId, { ...cur, runId: r.id, status: r.status });
  }
  const open = listTickets({ projectDir, workspaceId, oneShotOnly: true }).filter((t) => t.status !== 'missed');
  const tickets = open.map((t) => ({ id: t.id, title: t.title, status: t.status, after: t.after ? { kind: t.after.kind, id: t.after.id } : null }));
  const options = afterOptions({ runs: [...byPipeline.values()], tickets: open.map(ctx.withAfter), finished: finishedRunsFor({ projectDir, workspaceId, max: 20 }), chains: runChains({ isLive: ctx.liveProbe }) });
  for (const o of options) if (o.finishedAt) o.branchGone = await predecessorBranchGone({ kind: 'pipeline', id: o.id, status: 'done', workspaceId }, projectDir);
  res.json({ runs: [...byPipeline.values()], tickets, options });
});
async function predecessorBranchGone(ref, projectDir) {
  if (!ref || ref.kind !== 'pipeline' || !BRANCH_SETTLED.has(String(ref.status || ''))) return false;
  const prev = previousBranchesOf(ref.id);
  if (!prev) return false;
  try {
    if (prev.sourceBranch) return !!projectDir && !(await isValidSourceRef(projectDir, prev.sourceBranch));
    const ws = ref.workspaceId ? await readWorkspace(ref.workspaceId) : null;
    if (!ws) return false;
    for (const dir of ws.projectPaths) {
      const br = prev.sourceBranchByKey[projectKey(dir)];
      if (br && !(await isValidSourceRef(dir, br))) return true;
    }
  } catch {}
  return false;
}

app.get('/api/schedules/after/:id', async (req, res) => {
  const id = req.params.id;
  if (id.startsWith('sch_')) return badRequest(res, 'after a repeating schedule is not supported. Give the id of one of its runs');
  const ref = afterRefOf(id);
  if (!ref || ref.scheduleId) return res.status(404).json({ error: 'run not found' });
  let projectDir = null;
  if (ref.kind === 'ticket') projectDir = (getTicket(ref.id) || {}).projectDir || null;
  else if (!ref.workspaceId) {
    const projects = await listProjects();
    projectDir = (projects.find((p) => projectKey(p.path) === ref.projectKey) || {}).path || null;
  }
  res.json({ kind: ref.kind, id: ref.id, title: ref.title, status: ref.status, projectDir, workspaceId: ref.workspaceId || null,
    branchGone: await predecessorBranchGone(ref, projectDir),
    ...('resumable' in ref ? { resumable: ref.resumable } : {}) });
});

app.get('/api/schedules/:id', (req, res) => {
  const found = ctx.findScheduleItem(req.params.id);
  if (!found) return res.status(404).json({ error: 'schedule not found' });
  const history = found.kind === 'recurring' ? listTickets({ scheduleId: found.item.id, all: true, limit: 50, newestFirst: true }) : [];
  res.json({ ...found, item: found.kind === 'once' ? ticketPresetName(ctx.withAfter(found.item)) : schedulePresetName(found.item), history, notifications: listNotifications({ scheduleId: found.kind === 'recurring' ? found.item.id : null, limit: 50, reader: ctx.notifReader(req) }).filter((n) => found.kind === 'recurring' || n.ticketId === found.item.id) });
});

app.patch('/api/schedules/:id', async (req, res) => {
  const r = await ctx.scheduleVerb('patch', req.params.id, req.body || {}, { by: actorOf(req) });
  res.status(r.status).json(r.body);
});

app.delete('/api/schedules/:id', async (req, res) => {
  const r = await ctx.scheduleVerb('delete', req.params.id, {}, { by: actorOf(req) });
  res.status(r.status).json(r.body);
});

app.post('/api/schedules/:id/run-now', async (req, res) => {
  const r = await ctx.scheduleVerb('run-now', req.params.id, {}, { by: actorOf(req), bySource: resolveIdentity(req).source });
  res.status(r.status).json(r.body);
});

for (const verb of ['pause', 'resume', 'skip-next']) {
  app.post(`/api/schedules/:id/${verb}`, async (req, res) => {
    const r = await ctx.scheduleVerb(verb, req.params.id, {}, { by: actorOf(req) });
    res.status(r.status).json(r.body);
  });
}
}
