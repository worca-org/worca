import { prTargetsOfRun } from '../../src/core/runs/run-history.mjs';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { onDiffCommentsChanged } from '../../src/core/diff-comments.mjs';
import { redactAskText } from '../../src/core/ask/redact.mjs';
import { reevaluateReadiness } from '../../src/core/repo-readiness/projects.mjs';
import { onRunEnded } from '../../src/core/pr-status-read.mjs';
import { noteActivity } from '../../src/core/run-activity.mjs';
import { attachRoleReviews } from '../../src/shared/review/role-review.mjs';
import { readRunLabels } from '../../src/core/run-labels-store.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { scopeKey } from '../../src/core/memory-store.mjs';
import { setTicketPipeline, recordOutcome, dependentsOfRun } from '../../src/core/scheduler.mjs';
import { ENDED_SET } from '../../src/shared/run-status.mjs';

export function createLiveRuns(ctx) {
function settleRunEntry(entry) {
  entry.events = entry.events.filter((ev) => ev.type !== 'state');
  entry.endedAt = Date.now();
  const finished = [...ctx.runs.values()].filter((r) => r.orch && (r.kind == null || r.kind === 'run' || r.kind === 'workspace-run')
    && ENDED_SET.has(r.status) && r.settled).sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
  for (const r of finished.slice(0, Math.max(0, finished.length - ctx.FINISHED_RUN_CAP))) ctx.runs.delete(r.id);
}

onDiffCommentsChanged(({ storeKey, pipelineId }) => {
  ctx.broadcast({ type: 'diff-comments-changed', storeKey, pipelineId });
});

function emitDiffCommentsChanged(runId) {
  try {
    const row = findPipelineRowById(runId);
    if (!row) return false;
    const storeKey = (row.target === 'workspace' || row.workspace_key)
      ? `workspaces/${row.workspace_key}` : row.project_key;
    ctx.broadcast({ type: 'diff-comments-changed', storeKey, pipelineId: row.id });
    return true;
  } catch { return false; }
}

function bufferEvent(entry, event) {
  entry.seq = (entry.seq || 0) + 1;
  const tagged = { ...event, runId: entry.id, seq: entry.seq };
  entry.events.push(tagged);
  if (entry.events.length > ctx.MAX_BUFFER) entry.events.splice(0, entry.events.length - ctx.MAX_BUFFER);
  return tagged;
}
const broadcastFor = (entry, frame) => { if (!entry.isTest) ctx.broadcast(frame); };

function resolvePending(entry, { id = null, reason = 'resolved', by = null, payload = null } = {}) {
  const pq = entry && entry.pendingQuestion;
  // Why: An answer to an older question must not clear the one that waits now: the run would wait with no card.
  if (!pq || (id && pq.id !== id)) return false;
  entry.pendingQuestion = null;
  broadcastFor(entry, bufferEvent(entry, { type: 'question-resolved', id: pq.id, reason }));
  ctx.runEvents.runQuestionResolved(entry, pq, { reason, by, payload });
  ctx.syncKeepAwake();
  return true;
}

const SETTLED_RUN = new Set(['done', 'stopped', 'error', 'paused', 'interrupted']);
function liveRunEntry(id) {
  if (typeof id !== 'string' || !id) return null;
  const isRun = (r) => r && r.orch && (r.kind === 'run' || r.kind === 'workspace-run' || r.kind == null);
  const direct = ctx.runs.get(id);
  if (isRun(direct)) return direct;
  // Why: An ended entry of the same pipeline can stand first: a stop or a direction would go to the dead one.
  let best = null;
  for (const r of ctx.runs.values()) {
    if (!isRun(r) || r.pipelineId !== id) continue;
    if (!best || !SETTLED_RUN.has(String(r.status || '')) || SETTLED_RUN.has(String(best.status || ''))) best = r;
  }
  return best;
}

function memoryScopeKey(memoryScope, projectDir) {
  return memoryScope === 'global' ? 'global' : `projects/${projectKey(projectDir)}`;
}
function liveDefragRun(scopeKeyStr) {
  for (const e of ctx.runs.values()) {
    if ((e.kind || 'run') !== 'run' || !e.orch?.memoryScope) continue;
    if (SETTLED_RUN.has(String(e.status || ''))) continue;
    if (memoryScopeKey(e.orch.memoryScope, e.projectDir) === scopeKeyStr) return e;
  }
  return null;
}

const startingDefrags = new Map();
function holdDefragScope(scopeKeyStr, runId) {
  const liveId = liveDefragRun(scopeKeyStr)?.id ?? startingDefrags.get(scopeKeyStr);
  if (liveId) return { liveId };
  startingDefrags.set(scopeKeyStr, runId);
  return { release: () => startingDefrags.delete(scopeKeyStr) };
}

function summarizeRuns() {
  return [...ctx.runs.values()].filter((r) => r.kind !== 'scriptbench' && r.kind !== 'action' && !r.isTest && !(r.kind === 'agentgen' && r.settled)).map((r) => ({
    runId: r.id,
    stepper: r.orch?.state?.stepper ?? null,
    pipelineId: r.pipelineId || null,
    projectDir: r.projectDir,
    title: r.title,
    status: r.status, settled: !!r.settled,
    pauseReason: r.pauseReason || null,
    pauseDetail: r.pauseDetail || null,
    limitEngine: r.limitEngine || null,
    limitResetAt: r.limitResetAt || null, modelConfirm: r.orch?.state?.modelConfirm || null, limitScope: r.orch?.state?.limitScope || null, limitModel: r.orch?.state?.limitModel || null,
    runEngine: r.orch?.state?.runEngine || null,
    ...(Array.isArray(r.orch?.state?.runEngines) ? { runEngines: r.orch.state.runEngines } : {}),
    ...(r.orch?.state?.execEnv ? { execEnv: r.orch.state.execEnv, execEnvWaiting: !!r.orch.state.execEnvWaiting, ...(r.orch.state.execEnvPreparing ? { execEnvPreparing: r.orch.state.execEnvPreparing } : {}),
      ...(r.orch.state.execEnvWaitUntil ? { execEnvWaitUntil: r.orch.state.execEnvWaitUntil } : {}),
      ...(Array.isArray(r.orch.state.execEnvReview) ? { execEnvReview: r.orch.state.execEnvReview } : {}) } : {}),
    startedAt: r.startedAt,
    startedBy: r.startedBy || null,
    lastAction: r.lastAction || r.orch?.state?.lastAction || null,
    pendingQuestion: r.pendingQuestion || null,
    night: r.orch?.state?.night || null,
    networkWait: r.orch?.state?.networkWait || null,
    kind: r.kind || 'run',
    genId: r.genId || null,
    workspaceId: r.workspaceId || null,
    projectNames: r.projectNames || null,
    tags: r.tags || [],
    ...(r.orch?.workMode && r.orch.workMode !== 'git' ? { workMode: r.orch.workMode } : {}),
    labels: liveLabels(r),
  }));
}

function liveLabels(r) {
  if (!r.pipelineId) return r.labels || [];
  if (!Array.isArray(r.labels)) r.labels = readRunLabels(r.pipelineId);
  return r.labels;
}

function announceRun(entry) {
  ctx.broadcast({
    type: 'run-created',
    runId: entry.id,
    title: entry.title,
    projectDir: entry.projectDir,
    kind: entry.kind || 'run',
    workspaceId: entry.workspaceId || null,
    projectNames: entry.projectNames || null,
    status: entry.status,
    startedAt: entry.startedAt,
    startedBy: entry.startedBy || null,
    lastAction: entry.lastAction || null,
    tags: entry.tags || [],
    ...(entry.orch?.workMode && entry.orch.workMode !== 'git' ? { workMode: entry.orch.workMode } : {}),
    labels: entry.labels || [],
  });
}

function subscribe(orch, name, handler) {
  if (typeof orch.on === 'function') {
    orch.on(name, handler);
  } else if (typeof orch.addListener === 'function') {
    orch.addListener(name, handler);
  } else if (typeof orch.addEventListener === 'function') {
    orch.addEventListener(name, (ev) => handler(ev && ev.detail !== undefined ? ev.detail : ev));
  }
}

function wireRun(entry) {
  const { id, orch } = entry;

  if (((entry.kind || 'run') === 'run' || entry.kind === 'workspace-run') && !entry.isTest) {
    try { ctx.chatNotifier.attach(orch, { runId: id, entry }); }
    catch (err) { console.error(`[worca-ui] chat notifier attach failed: ${err && err.message ? err.message : err}`); }
  }

  const record = (event) => {
    const tagged = bufferEvent(entry, event);
    if (!entry.isTest) ctx.broadcast(tagged);
    return tagged;
  };

  for (const name of ctx.EVENT_NAMES) {
    subscribe(orch, name, (payload) => {
      const event = { type: name, ...(payload && typeof payload === 'object' ? payload : { value: payload }) };

      if (name === 'question') {
        attachRoleReviews(event, orch.state?.roleReviews);
        entry.pendingQuestion = event;
      }
      if (name === 'night-decision') {
        (entry.nightDecisions ||= []).push(payload.record);
        if (!payload.record?.guardrail) resolvePending(entry, { id: payload.id, reason: 'night-mode' });
      }
      if (name === 'recovery-auto') {
        resolvePending(entry, { id: payload.id, reason: 'network-back' });
      }
      if (name === 'done') {
        entry.status = (payload && payload.status) || 'done';
        if (entry.projectDir && !entry.workspaceId) void reevaluateReadiness(projectKey(entry.projectDir));
        entry.pauseReason = (payload && payload.reason) || null;
        entry.pauseDetail = (payload && payload.detail) || null;
        entry.limitEngine = (payload && payload.limitEngine) || null;
        entry.limitResetAt = (payload && payload.limitResetAt) || null;
        resolvePending(entry, { reason: entry.status });
        if (orch.memory?.dirs?.length) {
          for (const d of orch.memory.dirs) ctx.emitMemoryChanged(scopeKey(d.scope));
        }
        if (payload?.reason === 'cost_pipeline' || payload?.reason === 'cost_total') {
          ctx.emitChanged('budget-changed');
        }
        const scanOutcome = orch.state?.workspaceScan?.outcome;
        if (scanOutcome === 'created' || scanOutcome === 'updated') ctx.emitChanged('workspaces-changed', `scan-${scanOutcome}`);
        if (entry.autoRescan && !entry.superseded) {
          const how = entry.status === 'done' ? (scanOutcome === 'updated' ? 'description' : 'rescan-failed')
            : entry.status === 'stopped' ? 'rescan-stopped' : entry.status === 'paused' ? 'rescan-paused' : 'rescan-failed';
          ctx.broadcast({ type: 'workspaces-changed', action: how, workspaceId: entry.workspaceId, runId: entry.id });
        }
      }
      if (name === 'error') {
        if (entry.status !== 'paused' && entry.status !== 'pausing') {
          entry.status = 'error';
          entry.error = redactAskText((payload && payload.message) || '').split('\n')[0].slice(0, 200) || null;
          resolvePending(entry, { reason: 'error' });
        }
      }
      if (name === 'exec' && entry.status !== 'pausing' && !SETTLED_RUN.has(String(entry.status || ''))) {
        entry.status = 'running';
      }
      if (name === 'log' && payload && payload.level === 'debug' && payload.executionId && String(payload.text || '').startsWith('→ ')) noteActivity(entry, payload);
      if (name === 'state' && payload && typeof payload === 'object') {
        if (payload.status) entry.status = payload.status;
        if (typeof payload.id === 'string' && payload.id) {
          const first = !entry.pipelineId;
          entry.pipelineId = payload.id;
          if (first && entry.ticketId) {
            try { setTicketPipeline(entry.ticketId, payload.id); } catch (err) { console.error(`[worca-ui] ticket link failed: ${err && err.message ? err.message : err}`); }
            ctx.runSequences.sequenceRunKnown(entry, payload.id);
          }
        }
      }
      ctx.requirementsRunEvent(id, name, payload, entry.pipelineId || null);
      if (entry.ticketId && (name === 'done' || name === 'error') && !entry._outcomeRecorded) {
        entry._outcomeRecorded = true;
        try {
          recordOutcome(entry.ticketId, {
            status: name === 'error' ? 'error' : ((payload && payload.status) || 'done'),
            pipelineId: entry.pipelineId || null,
            reason: (payload && payload.reason) || null,
            detail: (payload && (payload.detail || payload.message)) || null,
            limitEngine: (payload && payload.limitEngine) || null,
          });
          ctx.emitChanged('schedules-changed', 'outcome');
        } catch (err) { console.error(`[worca-ui] schedule outcome failed: ${err && err.message ? err.message : err}`); }
      }
      if ((name === 'done' || name === 'error') && !entry._chainNudged) {
        entry._chainNudged = true;
        try {
          const waiting = [...(entry.ticketId ? dependentsOfRun({ ticketId: entry.ticketId }) : []), ...(entry.pipelineId ? dependentsOfRun({ pipelineId: entry.pipelineId }) : [])];
          if (waiting.length) setTimeout(() => { void ctx.schedulerTick(); }, 0);
        } catch (err) { console.error(`[worca-ui] chain nudge failed: ${err && err.message ? err.message : err}`); }
      }
      // Why: A pause ends with done too: cancelling then would drop the resume a person has just scheduled.
      if (name === 'done' && entry.pipelineId && entry.status !== 'paused') {
        try { for (const t of prTargetsOfRun(entry.pipelineId)) void onRunEnded(t); } catch (err) { console.error(`[worca-ui] PR status after run end: ${err?.message || err}`); }
        ctx.cancelScheduledResumes(entry.pipelineId, {
          by: entry.lastAction && entry.lastAction.by,
          reason: 'the run was resumed or stopped by hand',
        });
      }
      if (name === 'done' && entry.status === 'paused' && payload && payload.limitResetAt && !entry.isTest) {
        entry._limitResumeP = ctx.maybeScheduleLimitResume(entry, payload);
      }
      if (name === 'title' && payload && typeof payload.title === 'string') {
        entry.title = payload.title;
      }

      if (name === 'question' || name === 'state' || name === 'done') {
        try {
          const roundOf = orch.state?.branch?.roundOf;
          if (roundOf && roundOf.pipelineId) {
            const key = `${entry.status}|${entry.pendingQuestion?.kind || ''}`;
            if (key !== entry._roundKey) {
              entry._roundKey = key;
              ctx.broadcast({ type: 'round-changed', origin: roundOf.pipelineId });
            }
          }
        } catch (err) { console.error(`[worca-ui] round frame failed: ${err && err.message ? err.message : err}`); }
      }

      record(event);
      if (name === 'done') settleRunEntry(entry);
      if (ctx.KEEP_AWAKE_EVENTS.has(name)) ctx.syncKeepAwake();
    });
  }
  ctx.syncKeepAwake();
}

return {
  emitDiffCommentsChanged, bufferEvent, broadcastFor, resolvePending, SETTLED_RUN, liveRunEntry, memoryScopeKey, liveDefragRun, holdDefragScope, summarizeRuns,
  announceRun, subscribe, wireRun,
};
}
