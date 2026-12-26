import { mockEnabled } from '../../../src/core/claude-runner.mjs';
import { readProjectDefaultTags, readSyncPrefs, writeProjectDefaultTags, writeSyncPrefs, writeTeamRepo } from '../../../src/core/config.mjs';
import { latestBuildJob, publicBuildJob, startEnvironmentBuild } from '../../../src/core/exec-env/build.mjs';
import { defaultBuildBackend } from '../../../src/core/exec-env/index.mjs';
import { clearProjectEnvSpec, projectExecEnvView, setProjectBackendConfig, setProjectEnvSpec } from '../../../src/core/exec-env/project-env.mjs';
import { setTypedTeamRepo, teamOverHttps, teamRepoState } from '../../../src/core/git-free/team-repo.mjs';
import { isSafeBranchName, scrubGitText } from '../../../src/core/git-sync.mjs';
import { ensureHouseBrief, writeHouseBriefPins } from '../../../src/core/house-brief.mjs';
import { actorOf, resolveIdentity } from '../../../src/core/identity.mjs';
import { createKeyedQueue } from '../../../src/core/keyed-queue.mjs';
import { enableTeamMetrics, projectMetricsStatus, setRecordMyRuns } from '../../../src/core/metrics/sync.mjs';
import { enableTeamPolicy, projectPolicyStatus } from '../../../src/core/policy/sync.mjs';
import { effectiveSyncSettings, projectSyncBlock, projectSyncEvents } from '../../../src/core/project-sync.mjs';
import { readinessEnabled } from '../../../src/core/repo-readiness/evaluate.mjs';
import { liveReadinessEntryFor, reserveReadinessStart } from '../../../src/core/repo-readiness/run-guard.mjs';
import { READINESS_CHECK_TITLE, READINESS_CHECK_WORKFLOW_ID, READINESS_SETUP_TITLE, READINESS_SETUP_WORKFLOW_ID, getReadiness, liveReadinessRunId, readinessRunInfo } from '../../../src/core/repo-readiness/projects.mjs';
import { DEFAULT_SYNC_SETTINGS, assertSyncSettingsInput, syncDefaults } from '../../../src/core/settings.mjs';
import { normaliseTags } from '../../../src/shared/run-tags.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { badRequest, sendError } from '../http.mjs';

export function register(app, ctx) {
const liveRunId = liveReadinessRunId((id) => ctx.liveRunEntry(id));
async function typedTeamRepoFor(p, raw) {
  if (raw == null || raw === '' || !teamOverHttps(p.path) || teamRepoState(p.path).kind !== 'none') return null;
  return setTypedTeamRepo(p.key, p.path, raw);
}
const teamSetups = createKeyedQueue();
const withTeamSetup = (p, fn) => (teamOverHttps(p.path) ? teamSetups.run(p.key, fn) : fn());

app.get('/api/projects/:key/team-metrics', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  try { res.json({ status: await projectMetricsStatus(p, { discover: req.query.discover === '1' }) }); }
  catch (err) { ctx.sendMetricsError(res, err); }
});

app.patch('/api/projects/:key/team-metrics', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  const body = req.body || {};
  if (typeof body.record !== 'boolean') return badRequest(res, 'record must be a boolean');
  try { setRecordMyRuns(p.path, body.record); res.json({ status: await projectMetricsStatus(p) }); }
  catch (err) { ctx.sendMetricsError(res, err); }
});

app.post('/api/projects/:key/team-metrics/enable', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  const body = req.body || {};
  const mode = body.mode === 'delegate' ? 'delegate' : body.mode === 'here' || body.mode == null ? 'here' : null;
  if (!mode) return badRequest(res, 'mode must be "here" or "delegate"');
  if (mode === 'here' && body.attribution != null && body.attribution !== 'git-user' && body.attribution !== 'none') {
    return badRequest(res, 'attribution must be "git-user" or "none"');
  }
  await withTeamSetup(p, async () => {
    let typed = null;
    try {
      typed = await typedTeamRepoFor(p, body.repo);
      const result = await enableTeamMetrics(p.path, { mode, attribution: body.attribution || 'git-user', delegateTo: body.delegateTo || null, change: body.change === true, by: actorOf(req) });
      res.json({ ...result, status: await projectMetricsStatus(p) });
    } catch (err) { if (typed) writeTeamRepo(p.key, null); ctx.sendMetricsError(res, err); }
  });
});
app.get('/api/projects/:key/sync', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  const base = typeof req.query.base === 'string' && req.query.base ? req.query.base : null;
  if (base && !isSafeBranchName(base)) return res.json({ sync: await ctx.unsyncableBlock(p.path, p.key, base) });
  res.json({ sync: await projectSyncBlock({ dir: p.path, projectKey: p.key, base, mode: 'status', details: req.query.details === '1' }) });
});
app.post('/api/projects/:key/sync', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  return ctx.syncProjectAction(res, p, req.body || {});
});
app.get('/api/projects/:key/readiness', async (req, res) => {
  if (!readinessEnabled()) return res.json({ disabled: true });
  const p = await ctx.tmProject(req, res); if (!p) return;
  if (!p.exists) return res.json({ readiness: null });
  res.json({ readiness: await getReadiness(p, { refresh: req.query.refresh === '1' }), run: await readinessRunInfo(p, { liveRunId }) });
});
app.post('/api/projects/:key/readiness-run', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  if (!p.exists) return badRequest(res, `project path is missing: ${p.path}`);
  const kind = req.body && req.body.kind;
  if (kind !== 'check' && kind !== 'setup') return badRequest(res, 'kind must be "check" or "setup"');
  const info = await readinessRunInfo(p, { liveRunId });
  if (!info.available[kind]) return res.status(404).json({ error: `AI readiness ${kind} is not available` });
  const busy = 'an AI readiness run is already live for this project';
  if (info.live) return res.status(409).json({ error: busy, runId: info.live.runId, pipelineId: info.live.pipelineId });
  const entry = liveReadinessEntryFor(ctx.runs, [p.path]);
  if (entry) return res.status(409).json({ error: busy, runId: entry.id, pipelineId: entry.pipelineId || null });
  const release = reserveReadinessStart([p.path]);
  if (!release) return res.status(409).json({ error: busy });
  try {
    const check = kind === 'check';
    const { status, body } = await ctx.startRun({
      projectDir: p.path, prompt: check ? 'check' : 'set up',
      title: check ? READINESS_CHECK_TITLE : READINESS_SETUP_TITLE,
      workflowId: check ? READINESS_CHECK_WORKFLOW_ID : READINESS_SETUP_WORKFLOW_ID,
      ...(req.body.mock === true ? { mock: true } : {}),
    }, { caller: resolveIdentity(req) });
    return res.status(status).json(body);
  } finally { release(); }
});
app.put('/api/projects/:key/sync/settings', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
  if (!body) return badRequest(res, 'body must be an object');
  try { assertSyncSettingsInput(Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null))); }
  catch (err) { return badRequest(res, err.message); }
  for (const k of Object.keys(body)) if (!Object.hasOwn(DEFAULT_SYNC_SETTINGS, k)) return badRequest(res, `unknown sync setting: ${k}`);
  writeSyncPrefs(p.key, body);
  res.json(syncPrefsView(p.key));
  projectSyncEvents.emit('changed', { projectKey: p.key });
});
app.get('/api/projects/:key/sync/settings', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  res.json(syncPrefsView(p.key));
});

app.get('/api/projects/:key/tags/defaults', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  res.json({ tags: readProjectDefaultTags(p.key) });
});
app.put('/api/projects/:key/tags/defaults', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  const t = normaliseTags(req.body?.tags, { strict: true, keep: readProjectDefaultTags(p.key) });
  if (!Array.isArray(req.body?.tags) || t.errors.length) return badRequest(res, t.errors[0] || 'tags must be a list of strings');
  res.json({ tags: writeProjectDefaultTags(p.key, t.tags) });
});

const houseBriefOf = (p, force = false) => ensureHouseBrief({ projectKey: p.key, projectDir: p.path, force });
app.get('/api/projects/:key/house-brief', async (req, res) => {
  try {
    const p = await ctx.tmProject(req, res); if (!p) return;
    res.json(await houseBriefOf(p));
  } catch (err) { res.status(500).json({ error: scrubGitText(err?.message || '') || 'house brief could not be built' }); }
});
app.put('/api/projects/:key/house-brief/pinned', async (req, res) => {
  try {
    const p = await ctx.tmProject(req, res); if (!p) return;
    try { writeHouseBriefPins(p.key, req.body?.pinned); }
    catch (err) { if (err?.code === 'EPINS') return badRequest(res, err.message); if (err?.code === 'JSON_UNREADABLE') return sendError(res, err); throw err; }
    res.json(await houseBriefOf(p));
  } catch (err) { res.status(500).json({ error: scrubGitText(err?.message || '') || 'house brief could not be built' }); }
});
app.post('/api/projects/:key/house-brief/refresh', async (req, res) => {
  try {
    const p = await ctx.tmProject(req, res); if (!p) return;
    res.json(await houseBriefOf(p, true));
  } catch (err) { res.status(500).json({ error: scrubGitText(err?.message || '') || 'house brief could not be built' }); }
});
function syncPrefsView(key) {
  return { own: readSyncPrefs(key) || {}, defaults: syncDefaults(), settings: effectiveSyncSettings(key) };
}
app.get('/api/projects/:key/settings', async (req, res) => {
  const project = await ctx.tmProject(req, res); if (!project) return;
  res.json(ctx.projectSettingsState(project.path));
});
app.patch('/api/projects/:key/settings', async (req, res) => {
  const project = await ctx.tmProject(req, res); if (!project) return;
  try { res.json(await ctx.applyProjectSettingsPatch(project, req.body)); } catch (error) { res.status(400).json({ error: errText(error), ...(error?.status === 400 && typeof error.code === 'string' ? { code: error.code } : {}) }); }
});

const execEnvView = (key) => projectExecEnvView(key, { jobFor: (backend) => publicBuildJob(latestBuildJob(key, backend)) });
const execEnvError = (res, err) => {
  if (err?.code === 'EXEC_ENV_SPEC_INVALID' || err?.code === 'EXEC_ENV_CONFIG_INVALID' || /unknown execution environment/.test(err?.message || '')) {
    return res.status(400).json({ error: err.message, code: err.code || 'EXEC_ENV_UNKNOWN' });
  }
  if (err?.status) return res.status(err.status).json({ error: err.message, code: err.code });
  return sendError(res, err);
};
app.get('/api/projects/:key/exec-env', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  try { res.json(execEnvView(p.key)); } catch (err) { execEnvError(res, err); }
});
function execEnvWriteAllowed(req, res) {
  if (ctx.agentMayBeCaller(req)) {
    res.status(403).json({ error: 'Sandbox environments cannot be changed or built from inside the container while agent isolation is on. Open Worca through its published address.', code: 'EXEC_ENV_AGENT_BLOCKED' });
    return false;
  }
  if (!ctx.terminalSameOrigin(req)) {
    res.status(403).json({ error: 'Sandbox environments can only be changed from pages served by this Worca.', code: 'EXEC_ENV_CROSS_ORIGIN' });
    return false;
  }
  return true;
}
app.put('/api/projects/:key/exec-env/spec', async (req, res) => {
  if (!execEnvWriteAllowed(req, res)) return;
  const p = await ctx.tmProject(req, res); if (!p) return;
  try { setProjectEnvSpec(p.key, req.body); res.json(execEnvView(p.key)); } catch (err) { execEnvError(res, err); }
});
app.delete('/api/projects/:key/exec-env/spec', async (req, res) => {
  if (!execEnvWriteAllowed(req, res)) return;
  const p = await ctx.tmProject(req, res); if (!p) return;
  try { clearProjectEnvSpec(p.key); res.json(execEnvView(p.key)); } catch (err) { execEnvError(res, err); }
});
app.patch('/api/projects/:key/exec-env/config', async (req, res) => {
  if (!execEnvWriteAllowed(req, res)) return;
  const p = await ctx.tmProject(req, res); if (!p) return;
  const { backend, values } = req.body || {};
  if (typeof backend !== 'string') return badRequest(res, 'backend must be a string');
  try { setProjectBackendConfig(p.key, backend, values); res.json(execEnvView(p.key)); } catch (err) { execEnvError(res, err); }
});
app.post('/api/projects/:key/exec-env/build', async (req, res) => {
  if (!execEnvWriteAllowed(req, res)) return;
  const p = await ctx.tmProject(req, res); if (!p) return;
  try {
    const backend = typeof req.body?.backend === 'string' ? req.body.backend : defaultBuildBackend()?.name;
    if (!backend) return badRequest(res, 'no execution backend can build environments');
    const job = startEnvironmentBuild({ projectKey: p.key, backend, mock: mockEnabled(),
      onState: (j) => ctx.broadcast({ type: 'exec-env-build-changed', job: publicBuildJob(j) }) });
    res.status(202).json({ job: publicBuildJob(job) });
  } catch (err) { execEnvError(res, err); }
});

app.get('/api/projects/:key/policy', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  try { res.json({ status: await projectPolicyStatus(p, { discover: req.query.discover === '1' }) }); }
  catch (err) { ctx.sendPolicyError(res, err); }
});

app.post('/api/projects/:key/policy/enable', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  const body = req.body || {};
  const mode = body.mode === 'follow' ? 'follow' : body.mode === 'here' || body.mode == null ? 'here' : null;
  if (!mode) return badRequest(res, 'mode must be "here" or "follow"');
  await withTeamSetup(p, async () => {
    let typed = null;
    try {
      typed = await typedTeamRepoFor(p, body.repo);
      const result = await enableTeamPolicy(p.path, { mode, delegateTo: body.delegateTo || null, change: body.change === true, title: typeof body.title === 'string' ? body.title : '', by: actorOf(req) });
      res.json({ ...result, status: await projectPolicyStatus(p) });
    } catch (err) { if (typed) writeTeamRepo(p.key, null); ctx.sendPolicyError(res, err); }
  });
});
}
