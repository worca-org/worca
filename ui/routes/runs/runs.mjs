import { appendAuditById } from '../../../src/core/runs/run-record.mjs';
import { findPipelineRowById, runDirForRow } from '../../../src/core/runs/run-rows.mjs';
import { folderApplyRetainFor, folderFacts, unharvestedWorkFor } from '../../../src/core/runs/run-state.mjs';
import { listPipelines } from '../../../src/core/runs/run-history.mjs';
import { listWorkspacePipelines, readPipeline } from '../../../src/core/runs/run-lookup.mjs';
import { runLinkTarget } from '../../../src/core/ask/store.mjs';
import { cannotTellText, releaseCheckoutForArchive, uncommittedCheckoutsOf, withRunLock } from '../../../src/core/checkout.mjs';
import { getDb } from '../../../src/core/db.mjs';
import { hasGh, prHostsAvailable } from '../../../src/core/git-info.mjs';
import { actorOf, byActor } from '../../../src/core/identity.mjs';
import { applyRetainedWork, archiveKeepsWork, archivePipeline, discardRetainedWorktrees, purgePipeline, restorePipeline } from '../../../src/core/pipeline-delete.mjs';
import { workModeOfRow } from '../../../src/core/project-kind.mjs';
import { runOnboarded } from '../../../src/core/projects.mjs';
import { runBulk } from '../../../src/core/run-bulk.mjs';
import { groupMembers } from '../../../src/core/run-groups.mjs';
import { SEQUENCE_TICKET_REFUSAL, sequenceOfTicket } from '../../../src/core/run-sequences.mjs';
import { runModelFor } from '../../../src/core/run-status.mjs';
import { cancelTicket, getTicket, listTickets } from '../../../src/core/scheduler.mjs';
import { openTraceFile, sessionsReport } from '../../../src/core/session-trace.mjs';
import { streamHandle } from '../../../src/core/stream-handle.mjs';
import { WORKSPACE_KEY_RE, readWorkspace } from '../../../src/core/workspaces.mjs';
import { SESSION_ID_RE } from '../../../src/shared/graph/constants.mjs';
import { BULK_ACTIONS, BULK_MAX, LOST_KINDS } from '../../../src/shared/run-bulk.mjs';
import { capital } from '../../../src/shared/text.mjs';
import { runModel } from '../../../src/shared/run-model.mjs';
import { LIVE_SET } from '../../../src/shared/run-status.mjs';
import { isObj } from '../../../src/shared/is.mjs';
import { badRequest, parseRunScope, sendError } from '../http.mjs';

const liveInProcess = (ctx, id) => [...ctx.runs.values()].some((r) => (r.pipelineId === id || r.id === id) && LIVE_SET.has(String(r.status || '').toLowerCase()));
// Why: An ended run still writes into its run dir: an rm then fails, or the dir comes back after it.
async function untilRunSettled(ctx, id, ms = 60000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (liveInProcess(ctx, id)) return false;
    const pending = [ctx.STOPS_IN_FLIGHT.get(id), ...[...ctx.runs.values()].filter((r) => r.pipelineId === id && !r.settled).map((r) => r.launch)].filter(Boolean);
    if (!pending.length) return true;
    const left = deadline - Date.now();
    if (left <= 0) return false;
    let timer;
    await Promise.race([Promise.allSettled(pending), new Promise((r) => { timer = setTimeout(r, left); })]);
    clearTimeout(timer);
  }
}

export function register(app, ctx) {
app.get('/api/runs', async (req, res) => {
  const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
  if (workspaceId && !ctx.resolveProjectDir(req.query.projectDir)) {
    if (!WORKSPACE_KEY_RE.test(workspaceId)) return res.status(404).json({ error: 'workspace not found' });
    try {
      const ws = await readWorkspace(workspaceId);
      if (!ws) return res.status(404).json({ error: 'workspace not found' });
      const primaryDir = ws.projectPaths[0] || null;
      const pipelines = (await listWorkspacePipelines(ws.id, primaryDir, { withPr: true })) || [];
      const live = [...ctx.runs.values()]
        .filter((r) => r.workspaceId === ws.id)
        .map((r) => ({ id: r.pipelineId || r.id, runId: r.id, title: r.title, status: r.status, live: true }));
      return res.json({ pipelines, live, scheduled: listTickets({ workspaceId: ws.id }), ghAvailable: await hasGh(), prHosts: await prHostsAvailable() });
    } catch (err) {
      return sendError(res, err);
    }
  }

  const projectDir = ctx.resolveProjectDir(req.query.projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  const pipelines = (await Promise.resolve(listPipelines(projectDir, { withPr: true }))) || [];
  const live = [...ctx.runs.values()]
    .filter((r) => r.projectDir === projectDir && !r.isTest)
    .map((r) => ({
      id: r.pipelineId || r.id,
      runId: r.id,
      title: r.title,
      status: r.status,
      live: true,
    }));
  res.json({ pipelines, live, scheduled: listTickets({ projectDir }), ghAvailable: await hasGh(), prHosts: await prHostsAvailable() });
});

app.get('/api/runs/:id', async (req, res) => {
  const projectDir = ctx.resolveProjectDir(req.query.projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  const id = req.params.id;
  const data = await Promise.resolve(readPipeline(projectDir, id));
  if (!data) return res.status(404).json({ error: 'pipeline not found' });
  res.json(data);
});

app.get('/api/runs/:id/sessions', async (req, res) => {
  const row = findPipelineRowById(req.params.id);
  if (!row) return res.status(404).json({ error: 'pipeline not found' });
  res.json(await sessionsReport(await runDirForRow(row)));
});

app.get('/api/runs/:id/sessions/:sid/trace', async (req, res) => {
  if (!SESSION_ID_RE.test(String(req.params.sid || ''))) return badRequest(res, 'bad session id');
  const row = findPipelineRowById(req.params.id);
  if (!row) return res.status(404).json({ error: 'pipeline not found' });
  const fh = await openTraceFile(await runDirForRow(row), req.params.sid);
  if (!fh) return res.status(404).json({ error: 'no trace' });
  res.type('application/x-ndjson');
  streamHandle(fh, res);
});

function bulkResolve(t) {
  const entry = t.runId ? ctx.runs.get(t.runId) : t.pipelineId ? ctx.liveRunEntry(t.pipelineId) : null;
  const pid = t.pipelineId || entry?.pipelineId || null;
  if (entry && !ctx.SETTLED_RUN.has(entry.status)) {
    const m = runModel({ status: entry.status, pendingQuestion: entry.pendingQuestion ?? null, steps: [{ nodeId: 'x' }] });
    return { id: pid || entry.id, runId: entry.id, pipelineId: pid, title: entry.title || pid || entry.id, state: m.state, status: entry.status };
  }
  if (pid) {
    const row = getDb().prepare(`SELECT id, title, status, project_key, workspace_key, target, workspace_meta,
      resume_point IS NOT NULL AS resumable FROM pipelines WHERE id = ? AND deleted_at IS NULL`).get(pid);
    if (!row) return null;
    const m = runModelFor(pid);
    return { id: pid, pipelineId: pid, runId: entry?.id || null, title: row.title || pid, state: m ? m.state : 'stopped', status: row.status,
      prNeeds: !!(m && m.prNeeds), resumable: !!row.resumable && runOnboarded(row), key: row.project_key, workspaceKey: row.workspace_key };
  }
  const tk = t.ticketId ? getTicket(t.ticketId) : null;
  if (!tk) return null;
  if (tk.pipelineId) return bulkResolve({ pipelineId: tk.pipelineId });
  return { id: tk.id, ticketId: tk.id, title: tk.title || 'Scheduled run', state: runModel({ ticket: { status: tk.status, runAt: null } }).state, status: tk.status };
}
const rowScope = (t) => ({ key: t.workspaceKey ? null : t.key, workspaceKey: t.workspaceKey || null, id: t.pipelineId });
function dropParkedEntries(pipelineId) {
  const gone = [];
  for (const [id, e] of ctx.runs) if (e.pipelineId === pipelineId && (e.status === 'paused' || e.status === 'interrupted')) { ctx.runs.delete(id); gone.push(id); }
  return gone;
}

async function refuseUntold(id, told) {
  const row = findPipelineRowById(id);
  if (!row || LIVE_SET.has(String(row.status || '').toLowerCase())) return;
  const untold = new Set();
  const found = told.includes('uncommitted') ? [] : await uncommittedCheckoutsOf(row, { untold });
  const [dirty, unsure] = [found.filter((dir) => !untold.has(dir)), [...untold]].map((dirs) => dirs.join(', '));
  const copy = told.includes('unapplied') ? [] : [
    folderApplyRetainFor(row) && ['it holds changes that were not applied', 'The run holds changes that were not applied to your folder.'],
    unharvestedWorkFor(row) && ['its files are only in the run\'s own folder', 'The files of this run are only in its own folder.'],
  ].filter(Boolean);
  const sure = [...copy, ...(dirty ? [[`it has uncommitted changes in ${dirty}`, `Changes in ${dirty} were never committed.`]] : [])];
  const words = [...sure, ...(unsure ? [[cannotTellText(unsure), `${capital(cannotTellText(unsure))}. If not, Archive deletes them for good.`]] : [])];
  if (words.length) throw Object.assign(new Error(words.map(([why]) => why).join(' and ')), { code: 'UNAPPLIED_CHANGES', lost: [...(copy.length ? ['unapplied'] : []), ...(found.length ? ['uncommitted'] : [])],
    said: words.map(([, said], i) => (i === sure.length - 1 ? `${said} Archive deletes them for good.` : said)).join(' ') });
}

function aloneOnRun(id, { removes, told = [] }, fn) {
  return withRunLock(id, async () => {
    if (removes) await refuseUntold(id, told);
    const row = removes ? findPipelineRowById(id) : null;
    const closes = !!row && !row.archived_at && (workModeOfRow(row) === 'folder' || !!folderFacts(row).changes || !!folderApplyRetainFor(row))
      && !(await archiveKeepsWork(row)) && !LIVE_SET.has(String(row.status || '').toLowerCase());
    if (closes) await ctx.stopMemberServices(row.id);
    return fn(closes);
  });
}

app.post('/api/runs/bulk', async (req, res) => {
  const { action, targets = [], groups = [], ...rest } = req.body || {};
  if (!BULK_ACTIONS.includes(action)) return badRequest(res, 'action must be stop, archive, delete or restore');
  if (!Array.isArray(targets) || !Array.isArray(groups) || targets.length + groups.length > BULK_MAX) return badRequest(res, `targets and groups must be arrays (${BULK_MAX} at most)`);
  if (![...targets, ...groups].every((x) => isObj(x) && (x.members == null || (Array.isArray(x.members) && x.members.every(isObj)))))
    return badRequest(res, 'every target, group and member must be an object');
  const yes = LOST_KINDS.map((kind) => [kind, rest[kind] ?? []]);
  for (const [kind, ids] of yes) if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) return badRequest(res, `${kind} must be an array of run ids`);
  const by = actorOf(req);
  const AUDIT = { archive: 'Run archived', restore: 'Run restored', delete: 'Run deleted' };
  const removedRunIds = [];
  const removedPipelineIds = [];
  const waitUntil = Date.now() + 60000;
  const audited = (fn) => async (t) => {
    if (action !== 'restore' && t.pipelineId && !(await untilRunSettled(ctx, t.pipelineId, Math.max(0, waitUntil - Date.now())))) {
      throw new Error(liveInProcess(ctx, t.pipelineId) ? 'it is running' : 'it is still finishing. Try again in a moment');
    }
    // Why: A yes counts only for the run it was given for: another run's
    // uncommitted work would be deleted without a question.
    const told = yes.filter(([, ids]) => ids.includes(t.pipelineId)).map(([kind]) => kind);
    // Why: Ask before the checkout goes: an Archive refused later would have removed the person's folder.
    if (action !== 'restore') await withRunLock(t.pipelineId, async () => refuseUntold(t.pipelineId, told));
    if (action === 'archive' && t.pipelineId) await releaseCheckoutForArchive({ id: t.pipelineId, stopServices: ctx.stopCheckoutServices, by });
    let closedFirst = false;
    const r = await aloneOnRun(t.pipelineId, { removes: action !== 'restore', told }, (closed) => { closedFirst = closed; return fn({ ...rowScope(t), by }); });
    if (!r) throw new Error('run not found');
    if (action !== 'restore') { removedRunIds.push(...dropParkedEntries(t.pipelineId)); removedPipelineIds.push(t.pipelineId); }
    if (!r.alreadyArchived && !r.alreadyActive && !r.alreadyDeleted) appendAuditById(t.pipelineId, `${AUDIT[action]}${byActor(by)}.`, { actor: by });
    if (!closedFirst && (action === 'archive' || action === 'delete') && !r.alreadyArchived && !r.alreadyDeleted) {
      await ctx.terminals.closeWhere((s) => s.runId === t.pipelineId, 'system', action === 'delete' ? 'run deleted' : 'run archived').catch(() => {});
    }
    return r;
  };
  const out = await runBulk({ action, targets, groups }, {
    resolve: bulkResolve,
    expandGroup: (g) => groupMembers(g.id),
    stop: (t) => {
      const entry = t.runId ? ctx.runs.get(t.runId) : null;
      if (entry && !ctx.SETTLED_RUN.has(entry.status)) return ctx.stopRun(t.runId, by);
      if (!t.pipelineId) throw new Error('it is starting. Try again in a moment');
      return ctx.stopPausedPipeline(t.pipelineId, by);
    },
    archive: audited(archivePipeline),
    restore: audited(restorePipeline),
    delete: audited(purgePipeline),
    cancel: (t) => { if (sequenceOfTicket(t.ticketId)) throw new Error(SEQUENCE_TICKET_REFUSAL); return !!cancelTicket(t.ticketId, { by }); },
  });
  ctx.broadcast({ type: 'pipelines-changed', action: `bulk-${action}`, removedRunIds, removedPipelineIds });
  if (out.cancelled.length || action === 'stop') ctx.emitChanged('schedules-changed', 'bulk');
  ctx.emitChanged('run-groups-changed', 'bulk');
  res.json(out);
});
app.get('/api/run-links/:runId', (req, res) => {
  const t = runLinkTarget(String(req.params.runId || ''));
  if (t) return res.json(t);
  if (ctx.liveRunEntry(String(req.params.runId || ''))) return res.json({ pipelineId: null, historyKey: null });
  res.status(404).json({ error: 'No saved run for that link' });
});

app.delete('/api/runs/:id', async (req, res) => {
  const id = req.params.id;
  const { ok, status, error, scope } = parseRunScope(req.query);
  if (!ok) return res.status(status).json({ error });
  const { workspaceId, projectKey, projectDir } = scope;

  if (liveInProcess(ctx, id)) return res.status(409).json({ error: 'cannot delete a running pipeline' });
  // Why: A stopped run still writes into its folder for a moment: an rm beside it fails with ENOTEMPTY.
  if (!(await untilRunSettled(ctx, id))) {
    return res.status(409).json({ error: liveInProcess(ctx, id) ? 'cannot delete a running pipeline' : 'the run is still finishing; try again in a moment' });
  }

  try {
    const archBy = actorOf(req);
    const told = LOST_KINDS.filter((kind) => req.query[kind] === '1');
    await withRunLock(id, async () => refuseUntold(id, told));
    // Why: Not under the run lock: this takes that lock itself and would wait for it for ever.
    // Why: Never inside withRunLock: releaseCheckoutForArchive takes the same lock, and the request would hang.
    await releaseCheckoutForArchive({ id, stopServices: ctx.stopCheckoutServices, by: archBy });
    let closedFirst = false;
    const report = await aloneOnRun(id, { removes: true, told }, (closed) => {
      closedFirst = closed;
      return archivePipeline({
        workspaceKey: workspaceId || null,
        key: workspaceId ? null : (projectKey || null),
        projectDir: (workspaceId || projectKey) ? null : projectDir,
        id, by: archBy,
      });
    });
    if (!report) return res.status(404).json({ error: 'pipeline not found' });
    const removedRunIds = dropParkedEntries(id);
    if (report.archived) {
      appendAuditById(report.id, `Run archived${byActor(archBy)}.`, { actor: archBy });
      if (!closedFirst) await ctx.terminals.closeWhere((s) => s.runId === report.id, 'system', 'run archived').catch(() => {});
    }
    ctx.broadcast({ type: 'pipelines-changed', action: 'deleted', removedRunIds, removedPipelineIds: [report.id] });
    res.json({ ok: true, ...report });
  } catch (e) {
    if (e && e.code === 'RUNNING') return res.status(409).json({ error: e.message });
    if (e && e.code === 'RETAINED_WORKTREE') return res.status(409).json({ error: e.message });
    if (e && e.code === 'UNAPPLIED_CHANGES') return res.status(409).json({ error: e.said, code: e.code, lost: e.lost });
    if (e && e.code === 'BAD_REQUEST') return badRequest(res, e.message);
    sendError(res, e);
  }
});

app.post('/api/runs/:id/restore', async (req, res) => {
  const id = req.params.id;
  const { ok, status, error, scope } = parseRunScope(req.query);
  if (!ok) return res.status(status).json({ error });
  const { workspaceId, projectKey, projectDir } = scope;

  const liveActive = liveInProcess(ctx, id);
  if (liveActive) return res.status(409).json({ error: 'cannot restore a running pipeline' });

  try {
    const report = await aloneOnRun(id, { removes: false }, () => restorePipeline({
      workspaceKey: workspaceId || null,
      key: workspaceId ? null : (projectKey || null),
      projectDir: (workspaceId || projectKey) ? null : projectDir,
      id,
    }));
    if (!report) return res.status(404).json({ error: 'pipeline not found' });
    if (report.restored) {
      const restBy = actorOf(req);
      const note = report.wasPaused ? ' It was paused; archive removed its run directory, so it can no longer resume.' : '';
      appendAuditById(report.id, `Run restored${byActor(restBy)}.${note}`, { actor: restBy });
    }
    ctx.emitChanged('pipelines-changed', 'restored');
    res.json({ ok: true, ...report });
  } catch (e) {
    if (e && e.code === 'RUNNING') return res.status(409).json({ error: e.message });
    if (e && e.code === 'DELETED') return res.status(404).json({ error: e.message });
    if (e && e.code === 'BAD_REQUEST') return badRequest(res, e.message);
    sendError(res, e);
  }
});

app.post('/api/runs/:id/discard-worktree', async (req, res) => {
  const id = req.params.id;
  const scope = ctx.resolveRunScope(req, res);
  if (!scope) return;
  const liveActive = liveInProcess(ctx, id);
  if (liveActive) return res.status(409).json({ error: 'cannot discard a running pipeline worktree' });

  try {
    // Why: Without the run lock, an Apply or a Check out could use this worktree while it is being deleted.
    const report = await withRunLock(id, () => discardRetainedWorktrees({
      workspaceKey: scope.workspaceId || null,
      key: scope.workspaceId ? null : (scope.projectKey || null),
      projectDir: (scope.workspaceId || scope.projectKey) ? null : scope.projectDir,
      id,
      by: actorOf(req),
    }));
    if (!report) return res.status(404).json({ error: 'pipeline not found' });
    ctx.emitChanged('pipelines-changed', 'updated');
    res.json({ ok: true, ...report });
  } catch (e) {
    if (e && e.code === 'RUNNING') return res.status(409).json({ error: e.message });
    if (e && e.code === 'SNAPSHOT_FAILED') return res.status(409).json({ error: e.message });
    if (e && e.code === 'TEST_TRY') return res.status(409).json({ error: e.message, code: 'TEST_TRY' });
    if (e && e.code === 'BAD_REQUEST') return badRequest(res, e.message);
    sendError(res, e);
  }
});

app.post('/api/runs/:id/apply-retained', async (req, res) => {
  const id = req.params.id;
  const scope = ctx.resolveRunScope(req, res);
  if (!scope) return;
  const liveActive = liveInProcess(ctx, id);
  if (liveActive || ctx.isFinishingRun(id)) {
    return res.status(409).json({ error: 'cannot apply the work of a running pipeline', code: 'RUNNING' });
  }
  try {
    const report = await applyRetainedWork({
      workspaceKey: scope.workspaceId || null,
      key: scope.workspaceId ? null : (scope.projectKey || null),
      projectDir: (scope.workspaceId || scope.projectKey) ? null : scope.projectDir,
      id,
      by: actorOf(req),
    });
    if (!report) return res.status(404).json({ error: 'pipeline not found' });
    if (report.applied.length || report.failed.length) ctx.emitChanged('pipelines-changed', 'updated');
    if (report.failed.length && !report.applied.length) {
      return res.status(409).json({ ...report, ok: false, code: 'COMMIT_FAILED', error: report.failed.map((f) => f.message).join('\n') });
    }
    res.json(report);
  } catch (e) {
    if (e && e.code === 'RUNNING') return res.status(409).json({ error: e.message, code: 'RUNNING' });
    if (e && e.code === 'TEST_TRY') return res.status(409).json({ error: e.message, code: 'TEST_TRY' });
    if (e && e.code === 'BAD_REQUEST') return badRequest(res, e.message);
    sendError(res, e);
  }
});
}
