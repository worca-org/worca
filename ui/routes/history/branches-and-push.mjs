import { appendAuditById } from '../../../src/core/runs/run-record.mjs';
import { updateBranchRecords } from '../../../src/core/checkout.mjs';
import { getDb } from '../../../src/core/db.mjs';
import { gitState } from '../../../src/core/git-available.mjs';
import { branchTips, listRemoteBranches, pushBranch } from '../../../src/core/git-info.mjs';
import { INTERACTIVE_TIMEOUT_MS, INTERACTIVE_TTL_MS, fetchRemote, isSafeBranchName, scrubGitTail } from '../../../src/core/git-sync.mjs';
import { actorOf, byActor } from '../../../src/core/identity.mjs';
import { effectiveSyncSettings, projectSyncBlock, sourcePushRemote } from '../../../src/core/project-sync.mjs';
import { isNoProjectWorkDir, projectKey } from '../../../src/core/store.mjs';
import { currentBranch, listLocalBranches } from '../../../src/core/worktree.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
app.post('/api/push', async (req, res) => {
  const resolved = await ctx.resolvePrPipeline(req.body || {}, res);
  if (!resolved) return;
  const { id, state } = resolved;
  const b = state.branch || {};
  if (b.sameAsSource !== true) return res.status(409).json({ error: 'only a run on its source branch is pushed here. Create a PR instead' });
  if (state.target === 'workspace') return res.status(409).json({ error: 'a workspace run is pushed per project by hand (see its merge-back banner)' });
  // Why: The run record can be edited: an unchecked branch name would reach git push as an option.
  if (!state.projectDir || !b.source || !isSafeBranchName(b.source)) return badRequest(res, 'pipeline has no branch info to push');
  if (!(b.mergeBack && b.mergeBack.merged === true)) {
    return res.status(409).json({ error: `the run's work is not on ${b.source} (not merged back). Merge it by hand first` });
  }
  const remote = sourcePushRemote(b, projectKey(state.projectDir));
  const pushed = await pushBranch(state.projectDir, b.source, remote);
  if (!pushed.ok) return res.status(500).json({ error: `git push failed: ${scrubGitTail(pushed.stderr)}` });
  const by = actorOf(req);
  const runId = state.id || id;
  const tips = await branchTips(state.projectDir, b.source, null);
  try {
    updateBranchRecords(runId, ['project'], (br) => {
      br.pushed = { remote, sha: tips?.local || null, at: new Date().toISOString(), by };
    });
  } catch {}
  appendAuditById(runId, `Pushed \`${b.source}\` to \`${remote}\`${byActor(by)}.`, { actor: by });
  ctx.emitChanged('pipelines-changed', 'updated');
  res.json({ ok: true, remote, branch: b.source });
});

app.get('/api/branches', async (req, res) => {
  const projectDir = ctx.resolveProjectDir(req.query.projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  if (isNoProjectWorkDir(projectDir)) return res.json({ branches: [], current: null, runs: [] });
  const [branches, current] = await Promise.all([
    listLocalBranches(projectDir),
    currentBranch(projectDir),
  ]);
  const have = new Set(branches);
  const runsOut = [];
  try {
    const rows = getDb().prepare(`SELECT id, title, status, updated_at, branch FROM pipelines
        WHERE project_key = ? AND target = 'project' AND archived_at IS NULL AND is_test IS NULL ORDER BY started_at DESC LIMIT 50`).all(projectKey(projectDir));
    for (const r of rows) {
      let b = null; try { b = JSON.parse(r.branch || 'null'); } catch { b = null; }
      if (b && typeof b.feature === 'string' && have.has(b.feature)) runsOut.push({ branch: b.feature, pipelineId: r.id, title: r.title || null, status: r.status, endedAt: r.updated_at || null });
    }
  } catch (err) {
    console.error(`[worca-ui] run branches lookup failed: ${err && err.message ? err.message : err}`);
  }
  const out = { branches, current, runs: runsOut };
  if (req.query.fresh === '1' || req.query.fresh === 'true') {
    const reg = await ctx.registeredProjectForDir(projectDir).catch((err) => {
      console.error(`[worca-ui] branches: project registry read failed: ${err && err.message ? err.message : err}`);
      return null;
    });
    const key = reg ? reg.key : null;
    const settings = effectiveSyncSettings(key);
    const f = reg
      ? await fetchRemote(projectDir, { remote: settings.remote, maxAgeMs: INTERACTIVE_TTL_MS, timeoutMs: INTERACTIVE_TIMEOUT_MS })
      : { ok: false, kind: 'unregistered', error: 'not a registered project: showing local refs only' };
    if (reg && (f.ok || (f.kind !== 'no-remote' && f.kind !== 'bad-remote'))) {
      const rb = await listRemoteBranches(projectDir, [settings.remote]);
      const base = typeof req.query.base === 'string' && isSafeBranchName(req.query.base) ? req.query.base : current;
      const sync = await projectSyncBlock({ dir: projectDir, projectKey: key, base, mode: 'status', details: true });
      const fetchError = f.ok ? {} : { fetchError: { kind: f.kind, message: f.error } };
      Object.assign(out, {
        remote: { name: settings.remote, branches: rb.ok ? (rb.byRemote[settings.remote] || []) : [] },
        fetchedAt: f.fetchedAt || sync.fetchedAt || null, stale: !f.ok, ...fetchError,
        behind: sync.behind ?? null, sync: { ...sync, stale: !f.ok, ...fetchError },
      });
    } else {
      Object.assign(out, { remote: null, fetchedAt: null, stale: false });
    }
  }
  res.json(out);
});

app.get('/api/git', async (_req, res) => {
  const s = await gitState({ maxAgeMs: 60_000 });
  res.json({ available: s.available, version: s.version, reason: s.reason, checkedAt: s.checkedAt });
});
}
