import process from 'node:process';
import { appendAuditById } from '../../src/core/runs/run-record.mjs';
import { ResumeError } from '../../src/core/run-resume.mjs';
import { byActor } from '../../src/core/identity.mjs';
import { getDb } from '../../src/core/db.mjs';
import { drainTimeoutMs, autoResumeMode, autoResumeCandidates, DRAIN_ACTIVE_STATUSES } from '../../src/core/drain.mjs';
import { resumeTicketsFor } from '../../src/core/scheduler.mjs';
import { PARKED, sqlStatuses } from '../../src/shared/run-status.mjs';

export function createDrain(ctx) {
const DRAIN = { on: false, startedAt: null, promise: null, result: null };
const DRAIN_REFUSAL = Object.freeze({ error: 'draining', message: 'worca is stopping: start this again once it is back' });
const DRAIN_POLL_MS = 200;

function drainActiveEntries() {
  return [...ctx.runs.values()].filter((e) => typeof e.orch?.pauseForDrain === 'function'
    && DRAIN_ACTIVE_STATUSES.has(String(e.orch.state?.status || e.status || '')));
}

function drainServer({ timeoutMs = drainTimeoutMs(), reason = 'stop' } = {}) {
  if (DRAIN.promise) return DRAIN.promise;
  DRAIN.on = true; ctx.app.emit('draining');
  DRAIN.startedAt = Date.now();
  DRAIN.promise = (async () => {
    const pausedIds = new Set();
    const pauseNow = () => {
      try { ctx.designBuilds.pauseAll(); } catch (err) { console.error(`[worca-ui] drain: could not pause design builds: ${err?.message || err}`); }
      for (const e of drainActiveEntries()) {
        if (pausedIds.has(e.id) || e.orch.state?.status !== 'running') continue;
        try {
          if (e.orch.pauseForDrain()) {
            pausedIds.add(e.id);
            e.status = 'pausing';
            ctx.resolvePending(e, { reason: 'paused' });
            ctx.syncKeepAwake();
          }
        } catch (err) { console.error(`[worca-ui] drain: could not pause ${e.pipelineId || e.id}: ${err?.message || err}`); }
      }
    };
    const active = drainActiveEntries().length;
    if (active) console.log(`[worca-ui] drain (${reason}): pausing ${active} active run(s), waiting up to ${Math.round(timeoutMs / 1000)} s`);
    pauseNow();
    const deadline = DRAIN.startedAt + timeoutMs;
    while ((drainActiveEntries().length || ctx.designBuilds.busy()) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, DRAIN_POLL_MS));
      pauseNow();
    }
    const remaining = drainActiveEntries().length;
    const result = { paused: pausedIds.size, remaining, waitedMs: Date.now() - DRAIN.startedAt };
    if (active || remaining) {
      console.log(`[worca-ui] drain: ${result.paused} run(s) paused${remaining ? `, ${remaining} still active after ${Math.round(timeoutMs / 1000)} s (they come back interrupted)` : ''}`);
    }
    if (pausedIds.size) ctx.emitChanged('pipelines-changed', 'updated');
    DRAIN.result = result;
    return result;
  })().catch((err) => {
    console.error(`[worca-ui] drain failed: ${err?.message || err}`);
    return { paused: 0, remaining: drainActiveEntries().length, waitedMs: Date.now() - DRAIN.startedAt };
  });
  return DRAIN.promise;
}

function bootResumePicks({ interruptedIds = [], env = process.env } = {}) {
  const mode = autoResumeMode(env); if (mode === 'off') return [];
  // Why: One unreadable resume point must not keep every other drained run from being resumed.
  const rows = getDb().prepare(`SELECT id, status, started_by, archived_at, resume_point FROM pipelines
    WHERE status IN (${sqlStatuses(PARKED)}) AND archived_at IS NULL AND is_test IS NULL ORDER BY started_at ASC`).all().map((r) => { let rp = null; try { rp = r.resume_point ? JSON.parse(r.resume_point) : null; } catch {} return { ...r, resumePoint: rp }; });
  return autoResumeCandidates(rows, { interruptedNow: new Set(interruptedIds), hasResumeTicket: (id) => resumeTicketsFor(id).length > 0, includeInterrupted: mode === 'all' });
}
async function autoResumeOnBoot({ interruptedIds = [], env = process.env, mock = ctx.serverMockMode(), resume = ctx.resumeRun } = {}) {
  if (autoResumeMode(env) === 'off') return { enabled: false, resumed: [], failed: [] };
  const picks = bootResumePicks({ interruptedIds, env }), resumed = [], failed = [];
  for (const p of picks) {
    try {
      const out = await resume(p.pipelineId, { by: p.by, mock });
      resumed.push({ ...p, runId: out?.runId || null });
      appendAuditById(p.pipelineId, `Pipeline resumed automatically after ${p.why === 'drain' ? 'a restart' : 'an interruption'}${byActor(p.by)}.`, { actor: p.by });
    } catch (err) {
      failed.push({ ...p, error: (err instanceof ResumeError && err.body?.error) || err?.message || String(err) });
    }
  }
  if (resumed.length) console.log(`[worca-ui] auto-resume: resumed ${resumed.length} run(s): ${resumed.map((r) => r.pipelineId).join(', ')}`);
  for (const f of failed) console.warn(`[worca-ui] auto-resume: ${f.pipelineId} stays ${f.why === 'drain' ? 'paused' : 'interrupted'}: ${f.error}`);
  if (resumed.length) ctx.emitChanged('pipelines-changed', 'updated');
  return { enabled: true, resumed, failed };
}

return { DRAIN, DRAIN_REFUSAL, drainActiveEntries, drainServer, bootResumePicks, autoResumeOnBoot };
}
