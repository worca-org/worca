import {
  GLOBAL_SCOPE, MEMORY_NAME_HELP, isValidMemoryName, memoryRoot, memoryScopeReport, projectScope, readMemory, writeMemory, removeMemory,
  listSnapshots, listMemory, restoreSnapshot,
} from '../../../src/core/memory-store.mjs';
import {
  deleteTeamNote, dismissSeedOffer, dismissTeamMemoryOffer, flushTeamMemory, isTeamMemoryOn, previewTeamSeed, refreshTeamLayer, resolveTeamClash,
  seedTeamMemory, teamMemoryStatus, undoTeamSeed, teamClientText, queueTeamChanges, changedNoteNames,
} from '../../../src/core/memory-team.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { memoryCaps, memoryDefragModel } from '../../../src/core/settings.mjs';
import { PROJECT_KEY_RE } from '../../../src/core/store.mjs';
import { listModels } from '../../../src/core/config.mjs';
import { resolveDefragModel } from '../../../src/core/memory-defrag-model.mjs';
import { withStoreLock } from '../../../src/core/memory-sync.mjs';
import { badRequest, sendMapped } from '../http.mjs';

function memoryHttpStatus(err) {
  const code = err && err.code;
  if (code === 'ENAME') return 400;
  if (code === 'ECASE' || code === 'EFULL') return 409;
  if (code === 'ETOOBIG') return 413;
  if (code === 'ENOSCOPE') return 404;
  return 500;
}
export function memoryError(res, err) {
  const status = memoryHttpStatus(err);
  const message = String(err && err.message ? err.message : err).replace(/^memory: /, '');
  if (status === 500) console.error(`[worca-ui] memory: ${err && err.stack ? err.stack : message}`);
  // Why: The text of a file system error holds the home path of the server: the page gets a fixed line.
  return res.status(status).json({ error: status === 500 ? 'memory store error' : message });
}

async function defragModelState(catalogDir) {
  const stored = memoryDefragModel();
  if (!stored.model) return null;
  const models = await listModels(catalogDir);
  const r = resolveDefragModel({ stored, models });
  if (!r.model) return { model: stored.model, effort: stored.effort, label: stored.model, stale: true };
  const hit = models.find((m) => m.id === r.model);
  return { model: r.model, effort: r.effort, label: (hit && hit.label) || r.model, stale: false };
}

export function register(app, ctx) {
app.get('/api/memory/health', async (_req, res) => {
  try {
    const g = await memoryScopeReport(memoryRoot(), GLOBAL_SCOPE, memoryCaps());
    const projects = [];
    for (const p of await listProjects()) {
      const r = await memoryScopeReport(memoryRoot(), projectScope(p.key), memoryCaps({ projectDir: p.path }));
      projects.push({ key: p.key, name: p.name, health: r.health, defragRunId: ctx.liveDefragRun(`projects/${p.key}`)?.id || null });
    }
    res.json({ global: { health: g.health, defragRunId: ctx.liveDefragRun('global')?.id || null }, projects });
  } catch (err) { return memoryError(res, err); }
});
async function teamProject(req, res) {
  const key = String(req.params.key || '');
  const p = PROJECT_KEY_RE.test(key) ? (await listProjects()).find((x) => x.key === key) : null;
  if (!p) res.status(404).json({ error: 'project not found' });
  return p || null;
}
const teamOff = (res) => res.status(409).json({ error: 'team memory is off for this project', code: 'DISABLED' });
app.get('/api/memory/team/:key', async (req, res) => {
  try { const p = await teamProject(req, res); if (!p) return; res.json(await teamMemoryStatus(p.key)); }
  catch (err) { return memoryError(res, err); }
});
app.post('/api/memory/team/:key/sync', async (req, res) => {
  try {
    if (!ctx.teamOriginOk(req, res)) return;
    const p = await teamProject(req, res); if (!p) return;
    if (!isTeamMemoryOn(p.key)) return teamOff(res);
    const flush = await flushTeamMemory(p.key, { projectDir: p.path });
    const refresh = await refreshTeamLayer(p.key, { projectDir: p.path, maxAgeMs: 0 });
    if (refresh?.followed?.length || refresh?.removed?.length) ctx.emitMemoryChanged(`projects/${p.key}`);
    res.json({ flush, status: await teamMemoryStatus(p.key) });
  } catch (err) { return memoryError(res, err); }
});
app.delete('/api/memory/team/:key/notes/:name', async (req, res) => {
  try {
    if (!ctx.teamOriginOk(req, res)) return;
    const p = await teamProject(req, res); if (!p) return;
    const name = String(req.params.name || '');
    if (!isValidMemoryName(name)) return badRequest(res, `invalid memory name: ${MEMORY_NAME_HELP}`);
    if (!isTeamMemoryOn(p.key)) return teamOff(res);
    // Why: A live defragment run ends by writing its own copy of the notes over this change.
    const live = ctx.liveDefragRun(`projects/${p.key}`);
    if (live) return res.status(409).json({ error: 'a defragment run is live on this memory scope; wait for it to finish', runId: live.id });
    await deleteTeamNote(p.key, name);
    res.json({ ok: true, status: await teamMemoryStatus(p.key) });
  } catch (err) { return err?.code === 'DISABLED' ? teamOff(res) : memoryError(res, err); }
});
function teamRouteError(res, err) {
  const code = err && err.code;
  if (code === 'DISABLED') return teamOff(res);
  if (code === 'EBADREQ') return badRequest(res, err.message);
  if (code === 'STALE') return res.status(409).json({ error: err.message, code, names: Array.isArray(err.names) ? err.names : [] });
  if (code === 'ENOSEED') return res.status(404).json({ error: err.message, code });
  if (code === 'FETCH_FAILED') return sendMapped(res, err, 502, { code });
  return memoryError(res, err);
}
function teamDefragLocked(res, key) {
  const live = ctx.liveDefragRun(`projects/${key}`);
  if (!live) return false;
  res.status(409).json({ error: 'a defragment run is live on this memory scope; wait for it to finish', runId: live.id });
  return true;
}
app.get('/api/memory/team/:key/seed', async (req, res) => {
  try {
    if (!ctx.teamOriginOk(req, res)) return;
    const p = await teamProject(req, res); if (!p) return;
    const name = typeof req.query.name === 'string' && req.query.name !== '' ? req.query.name : null;
    if (name !== null && !isValidMemoryName(name)) return badRequest(res, `invalid memory name: ${MEMORY_NAME_HELP}`);
    res.json(await previewTeamSeed(p.key, { projectDir: p.path, name }));
  } catch (err) { return teamRouteError(res, err); }
});
app.post('/api/memory/team/:key/seed', async (req, res) => {
  try {
    if (!ctx.teamOriginOk(req, res)) return;
    const p = await teamProject(req, res); if (!p) return;
    if (!isTeamMemoryOn(p.key)) return teamOff(res);
    if (teamDefragLocked(res, p.key)) return;
    const r = await seedTeamMemory(p.key, req.body?.decisions, { projectDir: p.path });
    if (r.tookTeam.length) ctx.emitMemoryChanged(`projects/${p.key}`);
    res.json({ ok: true, ...r, status: await teamMemoryStatus(p.key) });
  } catch (err) { return teamRouteError(res, err); }
});
app.post('/api/memory/team/:key/resolve', async (req, res) => {
  try {
    if (!ctx.teamOriginOk(req, res)) return;
    const p = await teamProject(req, res); if (!p) return;
    if (!isTeamMemoryOn(p.key)) return teamOff(res);
    if (teamDefragLocked(res, p.key)) return;
    const r = await resolveTeamClash(p.key, req.body || {}, { projectDir: p.path });
    if (r.tookTeam.length) ctx.emitMemoryChanged(`projects/${p.key}`);
    res.json({ ok: true, ...r, status: await teamMemoryStatus(p.key) });
  } catch (err) { return teamRouteError(res, err); }
});
app.post('/api/memory/team/:key/seed/undo', async (req, res) => {
  try {
    if (!ctx.teamOriginOk(req, res)) return;
    const p = await teamProject(req, res); if (!p) return;
    if (!isTeamMemoryOn(p.key)) return teamOff(res);
    if (teamDefragLocked(res, p.key)) return;
    const r = await undoTeamSeed(p.key);
    if (r.restored.length) ctx.emitMemoryChanged(`projects/${p.key}`);
    res.json({ ok: true, ...r, status: await teamMemoryStatus(p.key) });
  } catch (err) { return teamRouteError(res, err); }
});
app.post('/api/memory/team/:key/seed/dismiss', async (req, res) => {
  try {
    if (!ctx.teamOriginOk(req, res)) return;
    const p = await teamProject(req, res); if (!p) return;
    await dismissSeedOffer(p.key);
    res.json({ ok: true, status: await teamMemoryStatus(p.key) });
  } catch (err) { return teamRouteError(res, err); }
});
app.post('/api/memory/team/:key/available/dismiss', async (req, res) => {
  try {
    if (!ctx.teamOriginOk(req, res)) return;
    const p = await teamProject(req, res); if (!p) return;
    const available = dismissTeamMemoryOffer(p.key);
    res.json({ ok: true, available });
  } catch (err) { return teamRouteError(res, err); }
});

function registerMemoryRoutes(prefix, { family }) {
  const scoped = (handler) => async (req, res) => {
    try {
      const memScope = await ctx.resolveMemoryScope(req, family);
      if (!memScope) return res.status(404).json({ error: 'project not found' });
      return await handler(req, res, memScope);
    } catch (err) { return memoryError(res, err); }
  };
  const named = (req, res) => {
    const name = String(req.params.name || '');
    if (!isValidMemoryName(name)) { badRequest(res, `invalid memory name: ${MEMORY_NAME_HELP}`); return null; }
    return name;
  };
  const defragLocked = (res, key) => {
    const live = ctx.liveDefragRun(key);
    if (!live) return false;
    res.status(409).json({ error: 'a defragment run is live on this memory scope. Wait for it to finish', runId: live.id });
    return true;
  };
  const onError = (p, err) => console.warn(`[worca-ui] memory: ${p}: ${err && err.message ? err.message : err}`);

  app.get(prefix, scoped(async (_req, res, { scope, key, project }) => {
    const report = await memoryScopeReport(memoryRoot(), scope, memoryCaps(project ? { projectDir: project.path } : null), { onError });
    res.json({
      scope: key, project, files: report.entries, state: report.state, health: report.health, defragRunId: ctx.liveDefragRun(key)?.id || null,
      defragModel: await defragModelState(project ? project.path : ''),
    });
  }));
  app.get(`${prefix}/files/:name`, scoped(async (req, res, { scope }) => {
    const name = named(req, res); if (name === null) return;
    const f = await readMemory(memoryRoot(), scope, name);
    if (!f) return res.status(404).json({ error: 'memory file not found' });
    res.json({ name, text: f.text, meta: f.meta, body: f.body });
  }));
  app.put(`${prefix}/files/:name`, scoped(async (req, res, { scope, key, project }) => {
    const name = named(req, res); if (name === null) return;
    const text = req.body && typeof req.body.text === 'string' ? req.body.text : null;
    if (text === null) return badRequest(res, 'text (string) is required');
    if (defragLocked(res, key)) return;
    const r = await withStoreLock(memoryRoot(), async () => writeMemory(memoryRoot(), scope, name, await teamClientText(scope, name, text),
      { source: 'user', caps: memoryCaps(project ? { projectDir: project.path } : null) }));
    ctx.emitMemoryChanged(key);
    if (project) await queueTeamChanges(project.key, [name], { source: 'user' }).catch(ctx.teamWarn);
    res.json({ ok: true, name, created: r.created, bytes: r.bytes });
  }));
  app.delete(`${prefix}/files/:name`, scoped(async (req, res, { scope, key, project }) => {
    const name = named(req, res); if (name === null) return;
    if (defragLocked(res, key)) return;
    const removed = await withStoreLock(memoryRoot(), () => removeMemory(memoryRoot(), scope, name, { source: 'user' }));
    if (!removed) return res.status(404).json({ error: 'memory file not found' });
    ctx.emitMemoryChanged(key);
    if (project) await queueTeamChanges(project.key, [name], { source: 'user' }).catch(ctx.teamWarn);
    res.json({ ok: true });
  }));
  app.get(`${prefix}/history`, scoped(async (_req, res, { scope }) => {
    const snapshots = (await listSnapshots(memoryRoot(), scope)).map((s) => ({ id: s.id, files: s.files }));
    res.json({ snapshots });
  }));
  app.post(`${prefix}/history/:id/restore`, scoped(async (req, res, { scope, key, project }) => {
    // Why: With team memory on, a restore pushes notes to the team: a page from another site must not start it.
    if (project && isTeamMemoryOn(project.key) && !ctx.teamOriginOk(req, res)) return;
    if (defragLocked(res, key)) return;
    // Why: One lock for all three steps: a team sync in between would undo the
    // restore, and a write in between would be pushed as part of it.
    await withStoreLock(memoryRoot(), async () => {
      const team = project && isTeamMemoryOn(project.key);
      const before = team ? await listMemory(memoryRoot(), scope) : [];
      await restoreSnapshot(memoryRoot(), scope, String(req.params.id || ''), { source: 'user' });
      if (!team) return;
      const changed = changedNoteNames(before, await listMemory(memoryRoot(), scope));
      if (changed.length) await queueTeamChanges(project.key, changed, { restore: true, source: 'user' }).catch(ctx.teamWarn);
    });
    ctx.emitMemoryChanged(key);
    res.json({ ok: true });
  }));
  app.post(`${prefix}/defragment`, async (req, res) => {
    try {
      if (family === 'projects') return await ctx.defragRequest(req, res, { memoryScope: 'project', projectKey: String(req.params.key || '') });
      const key = req.body && typeof req.body.projectKey === 'string' ? req.body.projectKey.trim() : '';
      if (!key) return badRequest(res, 'projectKey is required: a global defragment run is hosted by a project');
      return await ctx.defragRequest(req, res, { memoryScope: 'global', projectKey: key });
    } catch (err) { return memoryError(res, err); }
  });
}
registerMemoryRoutes('/api/memory/global', { family: 'global' });
registerMemoryRoutes('/api/memory/projects/:key', { family: 'projects' });
}
