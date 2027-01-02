import { listModels } from '../../../src/core/config.mjs';
import { cachedPolicyHomes } from '../../../src/core/policy/cache.mjs';
import { probeClaudeAuth } from '../../../src/core/preflight.mjs';
import { upstreamEnv } from '../../../src/core/proxy-credentials.mjs';
import { cleanDisplayName, readSettings } from '../../../src/core/settings.mjs';
import { gitGlobalUserName } from '../../../src/core/metrics/sync.mjs';
import { defaultProbes, detectSetup } from '../../../src/core/setup/detect.mjs';
import { SHARE_SETTING_KEYS, buildTeamSetup, teamSetupState } from '../../../src/core/setup/team-file.mjs';
import { checkAskModelsPatch } from '../../../src/core/setup/slot-checks.mjs';
import { testModel } from '../../../src/core/model-test.mjs';
import { randomBytes } from 'node:crypto';
import { planSetupApply, commitSetupPlan, SetupFieldError, SetupConflictError, runSetupSteps } from '../../../src/core/setup/apply.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { sendError } from '../http.mjs';
import process from 'node:process';

const SETUP_JOB_TTL_MS = 60 * 60_000;
const WORCA_COMMIT_NAMES = ['orchestrator', 'worca', 'worca agent', 'your name'];
const SETUP_AGENT_TEXT = 'Setup cannot run from inside the container while agent isolation is on. Open Worca through its published address.';

export function register(app, ctx) {
const publicSetupJob = (j) => ({ id: j.id, done: j.state !== 'running', ok: j.ok, retry: j.retry, results: j.results, startedAt: j.startedAt, endedAt: j.endedAt });

app.get('/api/setup/git-name', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: SETUP_AGENT_TEXT, code: 'SETUP_AGENT_BLOCKED' });
  try {
    const full = await gitGlobalUserName();
    if (!full || WORCA_COMMIT_NAMES.includes(full.toLowerCase())) return res.json({ name: null });
    const first = cleanDisplayName(full.split(/\s+/)[0]);
    res.json({ name: first || null });
  } catch { res.json({ name: null }); }
});

app.get('/api/setup/detect', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: SETUP_AGENT_TEXT, code: 'SETUP_AGENT_BLOCKED' });
  try {
    const probes = ctx.setupProbesOverride || defaultProbes({ recheck: ctx.isTruthy(req.query.recheck),
      sourceEnv: () => upstreamEnv(ctx.egressNow()?.sourceEnv ?? process.env) });
    res.json(await detectSetup({ probes }));
  } catch (err) { console.error('[setup] detect failed:', err); res.status(500).json({ error: 'Worca could not check this machine. Try again.' }); }
});

app.get('/api/setup/team', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: SETUP_AGENT_TEXT, code: 'SETUP_AGENT_BLOCKED' });
  try {
    if (req.query.homes === '1') return res.json(teamSetupState({ homes: cachedPolicyHomes, homesOnly: true }));
    const [catalog, auth] = await Promise.all([listModels(null), probeClaudeAuth().catch(() => ({ state: 'unknown' }))]);
    const all = readSettings();
    res.json({ ...teamSetupState({ catalog, claudeAuth: auth.state, homes: cachedPolicyHomes }), savedKeys: SHARE_SETTING_KEYS.filter((k) => Object.hasOwn(all, k)) });
  } catch (err) { console.error('[setup] team setup failed:', err); res.status(500).json({ error: 'Worca could not read the team setup. Try again.' }); }
});
app.post('/api/setup/team/draft', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: SETUP_AGENT_TEXT, code: 'SETUP_AGENT_BLOCKED' });
  try {
    const all = readSettings();
    const settings = Object.fromEntries(SHARE_SETTING_KEYS.filter((k) => Object.hasOwn(all, k)).map((k) => [k, all[k]]));
    const { doc, text, warnings } = buildTeamSetup({ settings, catalog: await listModels(null) });
    res.json({ doc, text, warnings });
  } catch (err) { console.error('[setup] team draft failed:', err); res.status(500).json({ error: 'Worca could not prepare the team setup. Try again.' }); }
});

function setupDeps() {
  return {
    checkProxy: (patch, login) => ctx.proxyHost.checkSave(patch, { login }),
    fixedPortNow: () => ctx.proxyHost.fixedPortNow(),
    applyProxy: (np, beforeFixed) => ctx.proxyHost.applyWritten(np, beforeFixed),
    reloadLogin: () => ctx.egressNow()?.reloadLogin?.(),
    saveLogin: async (l) => { const r = await ctx.proxyHost.login(l); if (r.status !== 200) throw new Error(r.body?.error || `the proxy login answered ${r.status}`); return r.body.login; },
    checkModelRoles: (patch, o) => ctx.checkModelRolesPatch(patch, o),
    checkAskModels: (patch, o) => checkAskModelsPatch(patch, o),
    testModel: async (id) => {
      const key = String(id).toLowerCase();
      if (ctx.modelTestsInFlight.has(key)) return { ok: false, message: 'test already running for this model' };
      ctx.modelTestsInFlight.add(key);
      try { return await testModel(id); } finally { ctx.modelTestsInFlight.delete(key); }
    },
    ...ctx.setupDepsOverride,
  };
}

app.post('/api/setup/apply', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: SETUP_AGENT_TEXT, code: 'SETUP_AGENT_BLOCKED' });
  if (!req.is('application/json')) return res.status(415).json({ error: 'Setup needs its answers sent as JSON.', code: 'JSON_REQUIRED' });
  if (ctx.setupRunning) return res.status(409).json({ error: 'Setup is already applying. Wait for it to finish, then try again.', code: 'SETUP_RUNNING', id: ctx.setupRunning });
  const id = `stp_${randomBytes(6).toString('hex')}`;
  ctx.setupRunning = id;
  const deps = setupDeps();
  let plan;
  try {
    plan = await planSetupApply(req.body, deps);
    await commitSetupPlan(plan, deps);
  } catch (err) {
    ctx.setupRunning = null;
    if (err instanceof SetupFieldError) return res.status(400).json({ error: err.message, field: err.field, ...(err.code ? { code: err.code } : {}) });
    if (err instanceof SetupConflictError) return res.status(409).json({ error: err.message, code: err.code });
    if (err?.code === 'JSON_UNREADABLE') return sendError(res, err);
    console.error('[setup] apply failed before its steps:', err);
    return res.status(500).json({ error: plan ? 'Settings were not saved. Try Apply again.' : 'Worca could not check this setup. Try Apply again.' });
  }
  if (plan.written.some((k) => ['pipelineCostLimitUsd', 'totalCostLimitUsd', 'costLimitResetPeriod'].includes(k))) ctx.emitChanged('budget-changed');
  if (plan.written.length) ctx.emitChanged('settings-changed');
  const job = { id, state: 'running', results: [], ok: null, retry: null, startedAt: Date.now(), endedAt: null };
  ctx.SETUP_JOBS.set(job.id, job);
  res.status(202).json({ id: job.id, written: plan.written, steps: [...plan.refused, ...plan.steps].map((s) => ({ id: s.id, label: s.label })) });
  runSetupSteps(plan, { deps, onResult: (r) => { job.results.push(r); ctx.broadcast({ type: 'setup-apply', id: job.id, result: r }); } })
    .then((out) => Object.assign(job, { ok: out.ok, retry: out.retry }))
    .catch((err) => Object.assign(job, { ok: false, retry: null, error: errText(err) }))
    .finally(() => {
      Object.assign(job, { state: 'done', endedAt: Date.now() });
      ctx.setupRunning = null;
      ctx.broadcast({ type: 'setup-apply', id: job.id, done: true, ok: job.ok, retry: job.retry });
      if (job.results.some((r) => r.state === 'ok' && /-import$|^copilot-signin$/.test(r.id))) ctx.emitChanged('settings-changed');
      setTimeout(() => ctx.SETUP_JOBS.delete(job.id), SETUP_JOB_TTL_MS).unref?.();
    });
});

app.get('/api/setup/apply/:id', (req, res) => {
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: SETUP_AGENT_TEXT, code: 'SETUP_AGENT_BLOCKED' });
  const job = ctx.SETUP_JOBS.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'No such setup apply. It may have finished more than an hour ago.' });
  res.json(publicSetupJob(job));
});
}
