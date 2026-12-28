import { DIRECTION_MAX_CHARS } from '../../../src/core/directions.mjs';
import { engineLocks } from '../../../src/core/engines/readiness.mjs';
import { actorOf, resolveIdentity } from '../../../src/core/identity.mjs';
import { readPipelineForResume } from '../../../src/core/runs/run-ownership.mjs';
import { checkConfirmModel } from '../../../src/core/model-guard.mjs';
import { readNightDecisions } from '../../../src/core/night/store.mjs';
import { PLAN_ASK_KIND } from '../../../src/shared/ask-kinds.mjs';
import { PARKED_SET } from '../../../src/shared/run-status.mjs';
import { StopPausedError } from '../../../src/core/stop-paused.mjs';
import { engineRefusalFor } from '../../../src/shared/engine-switch.mjs';
import { rerunOfGuard } from './rerun.mjs';
import { ResumeError } from '../../../src/core/run-resume.mjs';
import { badRequest, sendError } from '../http.mjs';

const ANSWER_NOT_TAKEN = 'the answer was not taken: the question is no longer pending or the answer does not fit it';

export function register(app, ctx) {
app.post('/api/run', (req, res, next) => rerunOfGuard(ctx, req, res, next), async (req, res) => {
  const { status, body } = await ctx.startRun(req.body, { caller: resolveIdentity(req) });
  res.status(status).json(body);
});

app.post('/api/answer', async (req, res) => {
  const { runId, id, payload } = req.body || {};
  if (!runId || !ctx.runs.has(runId)) return badRequest(res, 'unknown runId');
  if (!id) return badRequest(res, 'question id is required');
  try {
    if (!ctx.answerRun(runId, id, payload, actorOf(req))) return res.status(409).json({ error: ANSWER_NOT_TAKEN });
    res.json({ ok: true });
  } catch (err) {
    if (err && err.code === 'INVALID_ANSWER') {
      return res.status(422).json({ error: err.status === 422 && err.message ? err.message : 'invalid answer', errors: Array.isArray(err.errors) ? err.errors : [] });
    }
    sendError(res, err);
  }
});

app.post('/api/runs/:id/answer', async (req, res) => {
  const runId = req.params.id;
  const entry = ctx.runs.get(runId);
  if (!entry) return res.status(404).json({ error: 'unknown run' });
  const { id, decision, feedback, perspectives, edits, approveEach, agreedSeqs, decisions, conflicts, source, openObjections } = req.body || {};
  const pq = entry.pendingQuestion;
  if (!pq || pq.kind !== PLAN_ASK_KIND || !id || pq.id !== id) {
    return res.status(409).json({ error: 'no plan approval with that id is waiting on this run' });
  }
  try {
    const taken = ctx.answerRun(runId, id, { decision, ...(feedback !== undefined ? { feedback } : {}),
      ...(perspectives !== undefined ? { perspectives } : {}),
      ...(edits !== undefined ? { edits } : {}),
      ...(approveEach !== undefined ? { approveEach } : {}),
      ...(openObjections !== undefined ? { openObjections } : {}),
      ...(agreedSeqs !== undefined ? { agreedSeqs } : {}),
      ...(decisions !== undefined ? { decisions } : {}),
      ...(conflicts !== undefined ? { conflicts } : {}),
      ...(source !== undefined ? { source } : {}) }, actorOf(req));
    if (!taken) return res.status(409).json({ error: ANSWER_NOT_TAKEN });
    res.json({ ok: true });
  } catch (err) {
    if (err && err.code === 'INVALID_ANSWER') {
      return res.status(422).json({ error: 'invalid answer', errors: Array.isArray(err.errors) ? err.errors : [] });
    }
    sendError(res, err);
  }
});

app.post('/api/stop', async (req, res) => {
  const { runId, pipelineId } = req.body || {};
  try {
    if (runId && ctx.runs.has(runId)) return res.json(await ctx.stopRun(runId, actorOf(req)));
    if (pipelineId && typeof pipelineId === 'string') {
      const live = ctx.liveRunEntry(pipelineId);
      if (live && !ctx.SETTLED_RUN.has(String(live.status || ''))) return res.json(await ctx.stopRun(live.id, actorOf(req)));
      return res.json(await ctx.stopPausedPipeline(pipelineId, actorOf(req)));
    }
    return badRequest(res, 'unknown runId');
  } catch (err) {
    if (err instanceof StopPausedError) return res.status(err.status).json({ error: err.message, code: err.code });
    sendError(res, err);
  }
});

function setRunNightMode(runId, mode, by = 'local') {
  const entry = ctx.runs.get(runId);
  if (!entry) throw new Error('unknown runId');
  if (typeof entry.orch?.setNightOverride !== 'function') throw Object.assign(new Error('run does not support Away mode'), { code: 'BAD_NIGHT_MODE' });
  entry.orch.setNightOverride(mode, by || 'local');
}
app.post('/api/run/night', (req, res) => {
  const { runId, mode } = req.body || {};
  if (!runId || !ctx.runs.has(runId)) return badRequest(res, 'unknown runId');
  try {
    setRunNightMode(runId, mode, actorOf(req));
    res.json({ ok: true });
  } catch (err) {
    if (err?.code === 'BAD_NIGHT_MODE' || err?.code === 'NIGHT_NOT_LIVE') return badRequest(res, err.message);
    sendError(res, err);
  }
});

app.get('/api/night-decisions', (req, res) => {
  const pipelineId = String(req.query.pipelineId || '') || ctx.runs.get(String(req.query.runId || ''))?.orch?.pipeline?.id;
  if (!pipelineId) return badRequest(res, 'pipelineId or runId required');
  res.json({ decisions: readNightDecisions(pipelineId) });
});

app.get('/api/engine-locks', (req, res) => res.json({ engines: engineLocks() }));

app.post('/api/pause', (req, res) => {
  const { runId } = req.body || {};
  if (!runId || !ctx.runs.has(runId)) return badRequest(res, 'unknown runId');
  try {
    ctx.pauseRun(runId, actorOf(req));
    res.json({ ok: true });
  } catch (err) {
    if (err?.code === 'CANNOT_PAUSE') return res.status(400).json({ error: err.message, code: 'CANNOT_PAUSE', status: ctx.runs.get(runId)?.status || null });
    if (err?.code === 'TEST_TRY') return res.status(409).json({ error: err.message });
    sendError(res, err);
  }
});

app.post('/api/resume', async (req, res) => {
  try {
    const saved = req.body?.confirmModel != null ? readPipelineForResume(String(req.body?.pipelineId || '')) : null;
    if (req.body?.confirmModel != null && (!saved || PARKED_SET.has(saved.row.status))) {
      const refusal = checkConfirmModel(saved?.resumePoint ?? null, req.body);
      if (refusal) return res.status(refusal.status).json(refusal.body);
    }
    const out = await ctx.resumeRun(req.body?.pipelineId, {
      ignoreCostCap: req.body?.ignoreCostCap === true,
      mock: !!(req.body && req.body.mock),
      pastTeamCap: req.body?.pastTeamCap === true,
      policyReason: typeof req.body?.policyReason === 'string' ? req.body.policyReason : null,
      by: actorOf(req),
      baseCheck: req.body?.baseCheck === true,
      baseAck: req.body?.baseAck === true,
      engine: req.body?.engine,
      allowUnguardedEngine: req.body?.allowUnguardedEngine,
      model: req.body?.model,
      effort: req.body?.effort,
      confirmModel: typeof req.body?.confirmModel === 'string' ? req.body.confirmModel : null,
    });
    res.json(out);
  } catch (err) {
    if (err instanceof ResumeError) return res.status(err.status).json(err.body.code === 'engine-refused' ? { ...err.body, error: engineRefusalFor(err.body.error, 'ui') } : err.body);
    sendError(res, err);
  }
});

app.post('/api/runs/:id/directions', async (req, res) => {
  const { text } = req.body || {};
  if (text === undefined || text === null || text === '') return badRequest(res, 'text is required');
  if (typeof text !== 'string') return badRequest(res, 'text must be a string');
  if (!text.trim()) return badRequest(res, 'text is required');
  if (text.length > DIRECTION_MAX_CHARS) return badRequest(res, `text must be at most ${DIRECTION_MAX_CHARS} characters`);
  try {
    const rec = await ctx.postDirection(req.params.id, text, 'ui');
    if (!rec) return res.status(404).json({ error: 'pipeline not found' });
    res.status(201).json({ id: rec.id });
  } catch (err) {
    if (err && err.code === 'RUN_FINISHED') return res.status(409).json({ error: err.message });
    sendError(res, err);
  }
});
}
