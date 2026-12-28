import { JobModelRefusal } from '../../../src/core/model-roles.mjs';
import { findPipelineRowById, lookupPipelineRow, runDirForRow } from '../../../src/core/runs/run-rows.mjs';
import { listArtifacts, listRunArtifacts, readRunArtifactText, resolveIndexedArtifactForRow } from '../../../src/core/runs/artifact-index.mjs';
import { runEngineOfRow } from '../../../src/core/runs/run-state.mjs';
import { ASK_LIMITS } from '../../../src/core/ask/limits.mjs';
import { failedBecauseSignedOut } from '../../../src/core/claude-auth.mjs';
import { listModels, modelCostConfig } from '../../../src/core/config.mjs';
import { protectedSectionKeys } from '../../../src/core/diff-anchor.mjs';
import { requireFlag } from '../../../src/core/flags.mjs';
import { helperEngineFor } from '../../../src/core/model-env.mjs';
import { modelFacts } from '../../../src/core/model-tiers.mjs';
import { generateOverview } from '../../../src/core/overview-agent.mjs';
import { CLAUDE_SIGNED_OUT_CODE, CLAUDE_SIGNED_OUT_MESSAGE } from '../../../src/core/preflight.mjs';
import { readRegularText } from '../../../src/core/regular-file.mjs';
import { DIFF_PATCH_FILE } from '../../../src/core/results.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { TELEMETRY_FILE } from '../../../src/core/telemetry/recorder.mjs';
import { summarizeTelemetry } from '../../../src/core/telemetry/summary.mjs';
import path from 'node:path';
import { errText } from '../../../src/shared/error-text.mjs';
import { badRequest, sendMapped } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/runs/:id/artifact', async (req, res) => {
  const row = findPipelineRowById(req.params.id);
  if (!row) return res.status(404).json({ error: 'pipeline not found' });
  const hit = await resolveIndexedArtifactForRow(row, req.query.rel);
  if (!hit) return res.status(404).json({ error: 'artifact not found' });
  res.json(hit);
});

app.get('/api/runs/:id/telemetry', requireFlag('runTelemetry'), async (req, res) => {
  const row = findPipelineRowById(req.params.id);
  if (!row) return res.status(404).json({ error: 'pipeline not found' });
  let text;
  try { text = await readRegularText(path.join(await runDirForRow(row), TELEMETRY_FILE)); } catch { return res.status(404).json({ error: 'no telemetry' }); }
  let facts = [];
  try { facts = modelFacts(await listModels(''), { costOf: modelCostConfig }); } catch { facts = []; }
  const windowOf = (model) => {
    if (!model) return null;
    const f = facts.find((x) => x.id === model) || modelFacts([{ id: model }])[0];
    return f ? { tokens: f.context, from: f.contextFrom } : null;
  };
  res.json(summarizeTelemetry(text, { windowOf }));
});

app.get('/api/runs/:id/artifacts', async (req, res) => {
  const row = findPipelineRowById(req.params.id);
  if (!row) return res.status(404).json({ error: 'pipeline not found' });
  const limit = ASK_LIMITS.artifactsListMaxLimit;
  const asked = Number(req.query.offset);
  const offset = Number.isFinite(asked) && asked > 0
    ? Math.min(Math.floor(asked), Number.MAX_SAFE_INTEGER) : 0;
  const rows = await listRunArtifacts(row.id, { limit: limit + 1, offset, browsableOnly: true });
  const truncated = rows.length > limit;
  res.json({
    runId: row.id,
    artifacts: rows.slice(0, limit),
    truncated,
    ...(truncated ? { nextOffset: offset + limit } : {}),
  });
});

app.get('/api/runs/:id/ask-files/:askId/:index', async (req, res) => {
  await ctx.serveAskFile(res, await ctx.askFilesRunDir(req.params.id), req.params.askId, req.params.index);
});

app.get('/api/runs/:id/artifact-raw/*splat', async (req, res) => {
  const row = findPipelineRowById(req.params.id);
  if (!row) return res.status(404).json({ error: 'pipeline not found' });
  await ctx.sendArtifactRaw(res, row, req.params.splat.join('/'), ctx.rawOpts(req));
});
app.get('/api/runs/:id/live-diff', async (req, res) => {
  const entry = ctx.liveRunEntry(req.params.id);
  if (!entry || !entry.orch || typeof entry.orch.liveDiff !== 'function') {
    return res.status(404).json({ error: 'run not live' });
  }
  const out = await ctx.liveDiffOf(entry);
  if (!out) return res.status(404).json({ error: 'no worktree yet' });
  res.json({ ...out, protectedPaths: protectedSectionKeys(out.patch || '') });
});

app.get('/api/runs/:id/recovery-patch', async (req, res) => {
  const id = req.params.id;
  const scope = ctx.resolveRunScope(req, res);
  if (!scope) return;
  const key = scope.key;
  // Why: Ask the index, not the folder: a snapshot cut short on disk would hide the good diff.
  const arts = await listArtifacts(id).catch(() => []);
  const retainedRel = arts.find((a) => a && a.kind === 'retained-work-patch')?.relPath || null;
  let filename = null;
  let patch = retainedRel == null ? null : await readRunArtifactText(key, id, retainedRel);
  if (patch != null && patch.length) {
    filename = `retained-work-${String(id).replace(/[^a-zA-Z0-9._-]/g, '-')}.patch`;
  } else {
    patch = await readRunArtifactText(key, id, DIFF_PATCH_FILE);
    filename = `diff-patch-${String(id).replace(/[^a-zA-Z0-9._-]/g, '-')}.patch`;
  }
  if (patch == null) return res.status(404).json({ error: 'recovery patch not found' });
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.type('text/x-diff').send(patch);
});

app.post('/api/runs/:id/overview', async (req, res) => {
  const id = req.params.id;
  let key = typeof req.query.key === 'string' ? req.query.key : null;
  if (!key) {
    const projectDir = ctx.resolveProjectDir(req.query.projectDir);
    if (!projectDir) return badRequest(res, 'key or projectDir is required');
    key = projectKey(projectDir);
  }
  const force = req.query.force === '1' || req.query.force === 'true';
  const runEngine = runEngineOfRow(lookupPipelineRow(key, id));
  try {
    const overview = await generateOverview(key, id, { force });
    res.json({ overview });
  } catch (err) {
    if (err instanceof JobModelRefusal) return res.status(409).json({ code: err.code, error: err.message, role: err.role });
    const msg = errText(err);
    if (msg !== 'pipeline not found' && helperEngineFor(runEngine) === 'claude' && await failedBecauseSignedOut({ message: msg })) {
      return res.status(409).json({ code: CLAUDE_SIGNED_OUT_CODE, error: CLAUDE_SIGNED_OUT_MESSAGE });
    }
    sendMapped(res, err, msg === 'pipeline not found' ? 404 : 500);
  }
});
}
