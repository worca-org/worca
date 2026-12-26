import { fanoutCap, mapWithCap } from '../../../src/core/fanout.mjs';
import { RUN_TIMEOUT_MS, isSafeBranchName } from '../../../src/core/git-sync.mjs';
import { effectiveSyncSettings, projectSyncBlock, projectSyncEvents } from '../../../src/core/project-sync.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { isNoProjectWorkDir } from '../../../src/core/store.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/sync', async (req, res) => {
  const dir = ctx.resolveProjectDir(req.query.projectDir);
  if (!dir) return badRequest(res, 'projectDir is required');
  if (isNoProjectWorkDir(dir)) {
    const s = effectiveSyncSettings(null);
    return res.json({ sync: { base: null, remote: null, state: 'unknown', settings: { beforeRun: s.beforeRun, onDiverged: s.onDiverged } } });
  }
  const p = await ctx.registeredProjectForDir(dir);
  const base = typeof req.query.base === 'string' && req.query.base ? req.query.base : null;
  if (base && !isSafeBranchName(base)) return res.json({ sync: await ctx.unsyncableBlock(dir, p ? p.key : null, base) });
  res.json({ sync: await projectSyncBlock({ dir, projectKey: p ? p.key : null, base, mode: 'status', details: req.query.details === '1' }) });
});
app.post('/api/sync', async (req, res) => {
  const body = req.body || {};
  const dir = ctx.resolveProjectDir(body.projectDir);
  if (!dir) return badRequest(res, 'projectDir is required');
  const p = await ctx.registeredProjectForDir(dir);
  if (!p) return res.status(404).json({ error: 'project not found', code: 'NOT_FOUND' });
  return ctx.syncProjectAction(res, p, body);
});

app.get('/api/sync/projects', async (_req, res) => {
  const ps = (await listProjects()).filter((p) => p.exists);
  const blocks = await mapWithCap(ps, fanoutCap(), (p) => projectSyncBlock({ dir: p.path, projectKey: p.key, mode: 'status', opened: false }));
  res.json({ projects: Object.fromEntries(ps.map((p, i) => [p.key, blocks[i]])) });
});
app.post('/api/sync/all', async (req, res) => {
  const mode = ctx.syncMode((req.body || {}).mode || 'ff');
  if (!mode) return badRequest(res, 'mode must be "fetch" or "ff"');
  const ps = (await listProjects()).filter((p) => p.exists);
  const blocks = await mapWithCap(ps, fanoutCap(), (p) => projectSyncBlock({ dir: p.path, projectKey: p.key, mode, maxAgeMs: 0, timeoutMs: RUN_TIMEOUT_MS }));
  res.json({ projects: Object.fromEntries(ps.map((p, i) => [p.key, blocks[i]])) });
  ps.forEach((p) => projectSyncEvents.emit('changed', { projectKey: p.key }));
});
}
