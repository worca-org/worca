import { CloneError } from '../../../src/core/clone-project.mjs';
import { checkInside } from '../../../src/core/fs-scope.mjs';
import { gitState } from '../../../src/core/git-available.mjs';
import { detectTeamMemory, teamMemoryAvailability } from '../../../src/core/memory-team.mjs';
import { discoverProject } from '../../../src/core/metrics/sync.mjs';
import { discoverPolicy } from '../../../src/core/policy/sync.mjs';
import { PROJECT_ADD_STATUS, ProjectAddError, addProjectFolder, createProject, makeGitProject, probeFolder } from '../../../src/core/project-create.mjs';
import { effectiveWorkMode } from '../../../src/core/project-kind.mjs';
import { PROJECT_HOLD_STATUSES, projectHolder, removeProjectChecked, sameFolderAs } from '../../../src/core/project-remove.mjs';
import { addProject, addProjects, displayPath, listProjects, normalizeProjectPath, ownsProjectFolder, worcaHome, worcaNestedRepoHint, worcaNestedRepoOf } from '../../../src/core/projects.mjs';
import { readinessSummary } from '../../../src/core/repo-readiness/cache.mjs';
import { evaluateAddedProject } from '../../../src/core/repo-readiness/projects.mjs';
import { readinessEnabled } from '../../../src/core/repo-readiness/evaluate.mjs';
import { assertChatSourceBranchInput, getProjectsRoot } from '../../../src/core/settings.mjs';
import { applyCreationSourceBranch } from '../../../src/core/settings-cascade.mjs';
import { linkedFolderSide } from '../../../src/core/wsl-side.mjs';
import path from 'node:path';
import { HARDENED_CLONE_ONLY_TEXT, isHardenedBox } from '../../../src/core/security-posture.mjs';
import { readProjectActions, writeProjectActions } from '../../../src/core/config.mjs';
import { detectDevServer, devServerAction } from '../../../src/core/dev-server.mjs';
import { ActionConfigError } from '../../../src/core/actions/model.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { badRequest, sendError, sendMapped } from '../http.mjs';

function refuseFolderInHardenedBox(res) {
  if (!isHardenedBox()) return false;
  res.status(409).json({ error: HARDENED_CLONE_ONLY_TEXT, code: 'HARDENED_CLONE_ONLY' });
  return true;
}

function creationSourceBranch(res, body) {
  try {
    const mode = assertChatSourceBranchInput(body.chatSourceBranch ?? null, body.chatSourceBranchFixed);
    return { mode, fixedName: mode === 'fixed' ? body.chatSourceBranchFixed : null };
  }
  catch (err) { res.status(400).json({ error: err.message, code: 'INVALID_SETTING' }); return undefined; }
}

export function register(app, ctx) {
app.get('/api/projects/:key/dev-server', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  if (readProjectActions(p.key).actions.some((a) => a.kind === 'service')) return res.json({ suggestion: null, reason: 'HAS_SERVICE' });
  res.json({ suggestion: await detectDevServer(p.path) });
});
app.post('/api/projects/:key/dev-server', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return ctx.refuseAgentCaller(res);
  if (!ctx.noRawCommand(req, res)) return;
  const p = await ctx.tmProject(req, res); if (!p) return;
  try {
    const found = await detectDevServer(p.path);
    const config = readProjectActions(p.key);
    if (config.actions.some((a) => a.kind === 'service')) {
      return res.status(409).json({ error: 'This project already has a service Action: start it from a run\'s Actions tab.', code: 'HAS_SERVICE' });
    }
    if (!found) return res.status(404).json({ error: 'package.json has no dev or start script, or it pins a port below 1024.', code: 'NO_DEV_SCRIPT' });
    const action = devServerAction(found, config.actions.map((a) => a.id));
    const saved = writeProjectActions(p.key, { ...config, setup: config.setup || found.setup || null, actions: [...config.actions, action] });
    res.status(201).json({ action: saved.actions.find((a) => a.id === action.id), config: saved });
  } catch (e) {
    if (e instanceof ActionConfigError) return res.status(400).json({ error: e.message, code: 'BAD_REQUEST', field: e.field });
    sendError(res, e);
  }
});

async function sideOf() {
  try { return await ctx.sideContext(); } catch { return null; }
}

async function projectsForApi(list) {
  const { available } = await gitState();
  const side = await sideOf();
  return list.map((p) => {
    const made = p.exists ? worcaNestedRepoOf(p.path) : null;
    const otherSide = p.exists ? linkedFolderSide(p.path, side) : null;
    return { ...p, workMode: effectiveWorkMode(p.vcs, available), displayPath: displayPath(p.path), ownedFolder: ownsProjectFolder(p),
      ...(otherSide ? { otherSide } : {}),
      ...(made ? { nestedRepo: { repoRoot: made.repoRoot, hint: worcaNestedRepoHint(p.path, made) } } : {}),
      ...(teamMemoryAvailability(p.key).offer ? { teamMemoryOffer: true } : {}) };
  });
}

app.get('/api/projects', async (_req, res) => {
  const runsRoot = path.join(worcaHome(), 'runs');
  const on = readinessEnabled();
  const projects = (await projectsForApi(await listProjects())).map((p) => ({ ...p, readiness: on ? readinessSummary(p.key) : null }));
  res.json({ projects, runsRoot, runsRootDisplay: displayPath(runsRoot) });
});

app.post('/api/projects', async (req, res) => {
  if (refuseFolderInHardenedBox(res)) return;
  const body = req.body || {};
  if (!(await ctx.requireFsAllowed(req, res, [normalizeProjectPath(body.path)]))) return;
  const sourceBranch = creationSourceBranch(res, body);
  if (sourceBranch === undefined) return;
  if (body.useGit === true) {
    try {
      await ctx.pinUiLevel();
      const out = await addProjectFolder({ name: body.name, path: body.path, useGit: true });
      applyCreationSourceBranch(out.project.path, sourceBranch.mode, sourceBranch.fixedName);
      ctx.afterProjectRegistered(out.project);
      const projects = await projectsForApi(out.projects);
      return res.json({ projects, project: projects.find((p) => p.key === out.project.key) || null });
    } catch (err) { return projectAddFail(res, err); }
  }
  try {
    await ctx.pinUiLevel();
    const projects = await addProject({ name: body.name, path: body.path });
    applyCreationSourceBranch(normalizeProjectPath(body.path), sourceBranch.mode, sourceBranch.fixedName);
    ctx.emitChanged('projects-changed', 'created');
    discoverProject(normalizeProjectPath(body.path), { force: true })
      .then(() => ctx.emitChanged('team-metrics-changed', 'discovered'))
      // Why: An unhandled rejection would end the server, so every background discovery keeps its catch.
      .catch(() => {});
    // Why: Without a catch here a rejected check would end the server.
    discoverPolicy(normalizeProjectPath(body.path), { force: true }).catch(() => {});
    void evaluateAddedProject(normalizeProjectPath(body.path));
    ctx.detectTeamMemorySoon(normalizeProjectPath(body.path));
    res.json({ projects: await projectsForApi(projects) });
  } catch (err) {
    if (err?.code === 'NESTED_IN_REPO') return res.status(400).json({ error: err.message, code: err.code, partOf: err.partOf, repoRoot: err.repoRoot });
    return badRequest(res, errText(err));
  }
});

const MAX_BULK_PROJECTS = 100;
app.post('/api/projects/bulk', async (req, res) => {
  if (refuseFolderInHardenedBox(res)) return;
  const items = req.body && req.body.projects;
  if (!Array.isArray(items) || !items.length) return badRequest(res, 'projects must be a non-empty array of {name, path}');
  if (items.length > MAX_BULK_PROJECTS) return badRequest(res, `at most ${MAX_BULK_PROJECTS} projects per request`);
  if (!(await ctx.requireFsAllowed(req, res, items.map((i) => normalizeProjectPath(i && i.path))))) return;
  await ctx.pinUiLevel();
  const { results, projects } = await addProjects(items);
  const addedPaths = results.filter((r) => r.status === 'added').map((r) => r.path);
  if (addedPaths.length) {
    ctx.emitChanged('projects-changed', 'created');
    void (async () => {
      for (const p of addedPaths) {
        try {
          await discoverProject(p, { force: true });
          ctx.emitChanged('team-metrics-changed', 'discovered');
        } catch {}
        await discoverPolicy(p, { force: true }).catch(() => {});
        await evaluateAddedProject(p);
      }
    })();
    void (async () => { for (const p of addedPaths) await detectTeamMemory(p); })();
  }
  res.json({ projects: await projectsForApi(projects), results });
});

function projectAddFail(res, err, extra = {}) {
  const code = err instanceof ProjectAddError ? err.code : 'FAILED';
  const body = { code, ...extra };
  if (code === 'NESTED_IN_REPO') Object.assign(body, { partOf: err.partOf ?? null, repoRoot: err.repoRoot ?? null });
  return sendMapped(res, err, PROJECT_ADD_STATUS[code] || 500, body);
}

app.post('/api/projects/create', async (req, res) => {
  const body = req.body || {};
  const root = getProjectsRoot();
  const where = { root, rootDisplay: displayPath(root) };
  try {
    if (body.dryRun === true) {
      const d = await createProject({ name: body.name, useGit: body.useGit === true, dryRun: true });
      return res.json({ ok: true, ...where, path: d.path, name: d.name, displayPath: d.displayPath });
    }
    const sourceBranch = creationSourceBranch(res, body);
    if (sourceBranch === undefined) return;
    await ctx.pinUiLevel();
    const out = await createProject({ name: body.name, useGit: body.useGit === true });
    applyCreationSourceBranch(out.project.path, sourceBranch.mode, sourceBranch.fixedName);
    ctx.afterProjectRegistered(out.project);
    const projects = await projectsForApi(out.projects);
    return res.status(201).json({ project: projects.find((p) => p.key === out.project.key) || null, projects, ...where });
  } catch (err) { return projectAddFail(res, err, where); }
});

app.get('/api/projects/probe', async (req, res) => {
  const raw = typeof req.query.path === 'string' ? req.query.path : '';
  if (!(await ctx.requireFsAllowed(req, res, [normalizeProjectPath(raw)]))) return;
  try {
    const out = await probeFolder(raw);
    if (out.repoRoot && ctx.fsLimitedHere(req) && !(await checkInside(out.repoRoot, await ctx.fsAllowedRoots())).inside) {
      delete out.repoRoot; delete out.nestedHint;
    }
    const otherSide = linkedFolderSide(normalizeProjectPath(raw), await sideOf());
    if (otherSide) out.otherSide = otherSide;
    return res.json(out);
  } catch (err) { return projectAddFail(res, err); }
});
const CLONE_STATUS = { invalid: 400, 'not-allowed': 403, exists: 409, 'not-found': 404, 'auth-failed': 502, timeout: 504, failed: 500 };
app.post('/api/projects/clone', async (req, res) => {
  const body = req.body || {};
  const sourceBranch = creationSourceBranch(res, body);
  if (sourceBranch === undefined) return;
  try {
    const job = await ctx.startCloneJob({ url: body.url, branch: body.branch ?? null, name: body.name ?? null, chatSourceBranch: sourceBranch.mode, chatSourceBranchFixed: sourceBranch.fixedName });
    res.status(202).json({ jobId: job.id, job: ctx.publicCloneJob(job) });
  } catch (err) {
    const code = err instanceof CloneError ? err.code : 'failed';
    sendMapped(res, err, CLONE_STATUS[code] || 500, { code });
  }
});
app.get('/api/projects/clone/:id', (req, res) => {
  const job = ctx.CLONE_JOBS.get(String(req.params.id));
  if (!job) return res.status(404).json({ error: 'clone job not found' });
  res.json({ job: ctx.publicCloneJob(job) });
});

function liveRunHolding(project) {
  const same = sameFolderAs(project.path);
  for (const r of ctx.runs.values()) {
    if (r.kind === 'action' || r.kind === 'scriptbench' || r.kind === 'agentgen') continue;
    const status = String(r.status || '');
    const holds = (status !== 'paused' && PROJECT_HOLD_STATUSES.includes(status)) || (!!r.pipelineId && ctx.isFinishingRun(r.pipelineId));
    if (!holds) continue;
    const members = Array.isArray(r.orch?.members) ? r.orch.members : [];
    if (same(r.projectDir) || members.some((m) => same(m?.projectDir))) {
      return { id: r.pipelineId || r.id, title: r.title || null, status: String(r.status || 'running') };
    }
  }
  return null;
}

app.delete('/api/projects', async (req, res) => {
  const name = typeof req.query.name === 'string' ? req.query.name : '';
  if (!name.trim()) return badRequest(res, 'name is required');
  const wantFolder = req.query.deleteFolder === '1';
  let removed;
  try {
    removed = await removeProjectChecked(name, { liveHolder: liveRunHolding, liveIds: ctx.liveRunIds(), deleteFolder: wantFolder });
  } catch (err) {
    if (err?.code === 'PROJECT_BUSY') {
      const { row, busy } = err;
      const how = busy.status === 'paused' ? 'is paused' : 'is still running';
      return res.status(409).json({
        error: `"${row.name}" has a run that ${how}${busy.title ? ` (“${busy.title}”)` : ''}. Stop it first, then remove the project.`,
        code: 'PROJECT_BUSY', pipelineId: busy.id,
      });
    }
    if (err?.code === 'DELETE_FOLDER_REQUIRED') {
      const { row } = err;
      return res.status(409).json({
        error: `Removing "${row.name}" also deletes its folder ${displayPath(row.path)} and every file in it. Confirm the removal again to go ahead.`,
        code: 'DELETE_FOLDER_REQUIRED', displayPath: displayPath(row.path),
      });
    }
    throw err;
  }
  const { row, projects, folder, cancelled } = removed;
  if (cancelled) ctx.emitChanged('schedules-changed', 'target-removed');
  ctx.broadcast({ type: 'projects-changed', action: 'deleted', key: row ? row.key : null });
  const out = { projects: await projectsForApi(projects) };
  if (folder) out.folder = { ...folder, displayPath: displayPath(folder.path) };
  if (folder && !folder.deleted) {
    out.warning = `Removed "${row.name}", but its folder could not be deleted (${folder.error}). What is left of it is still at ${displayPath(folder.path)}.`;
  } else if (row && wantFolder && !folder) {
    out.notice = `Removed "${row.name}". Its folder was kept: ${displayPath(row.path)}.`;
  }
  res.json(out);
});

app.post('/api/projects/:key/git-init', async (req, res) => {
  try {
    const p = await ctx.tmProject(req, res); if (!p) return;
    if (!(await ctx.requireFsAllowed(req, res, [p.path]))) return;
    if (p.vcs === 'none') {
      const busy = projectHolder(p, { liveHolder: liveRunHolding, liveIds: ctx.liveRunIds() });
      if (busy) {
        const how = busy.status === 'paused' ? 'is paused' : 'is still running';
        return res.status(409).json({
          error: `“${p.name}” has a run that ${how}${busy.title ? ` (“${busy.title}”)` : ''}. Stop it first, then use git here.`,
          code: 'PROJECT_BUSY', pipelineId: busy.id,
        });
      }
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const out = await makeGitProject({ key: p.key, remoteUrl: body.remoteUrl });
    ctx.afterProjectRegistered(out.project, 'updated');
    res.json({ ...out, projects: await projectsForApi(await listProjects()) });
  } catch (err) {
    if (!res.headersSent) projectAddFail(res, err);
  }
});
}
