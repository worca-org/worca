import { teamOverHttps } from '../../../src/core/git-free/team-repo.mjs';
import { isSafeBranchName } from '../../../src/core/git-sync.mjs';
import { routeWorkspaceMembers, scanMembers } from '../../../src/core/metrics/sync.mjs';
import { routeWorkspaceMembersPolicy } from '../../../src/core/policy/sync.mjs';
import { projectSyncEvents, workspaceSyncBlocks } from '../../../src/core/project-sync.mjs';
import { isNoProjectWorkDir, projectKey } from '../../../src/core/store.mjs';
import { WORKSPACE_KEY_RE, isGitRepo, memberHasTeamRepo, memberWorkMode } from '../../../src/core/workspaces.mjs';
import { NO_PROJECT_ERRORS } from '../../../src/shared/no-project.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
app.post('/api/workspaces/metrics-scan', async (req, res) => {
  const paths = req.body && Array.isArray(req.body.projectPaths) ? req.body.projectPaths.filter((p) => typeof p === 'string' && p) : null;
  if (!paths || !paths.length) return badRequest(res, 'projectPaths must be a non-empty array of paths');
  if (paths.length > 50) return badRequest(res, 'at most 50 projectPaths');
  const normalized = paths.map((p) => ctx.resolveProjectDir(p)).filter(Boolean);
  for (const p of normalized) {
    if (!fs.existsSync(p)) return badRequest(res, `member path is missing: ${p}`);
    if (isNoProjectWorkDir(p)) return badRequest(res, NO_PROJECT_ERRORS.register);
    if (memberWorkMode(p) === 'git' && !teamOverHttps(p) && !isGitRepo(p)) return badRequest(res, `member is not a git repository: ${p}`);
  }
  try {
    const git = normalized.filter((p) => memberHasTeamRepo(p));
    const { members: found } = git.length ? await scanMembers(git) : { members: [] };
    const byPath = new Map(found.map((m) => [m.path, m]));
    res.json({ members: normalized.map((p) => byPath.get(p) || { path: p, key: projectKey(p), slug: path.basename(p), hasOrigin: false, enabled: false,
      delegateTo: null, recordsLocally: false, enabledAt: null, workspaceRuns: null, error: null }) });
  }
  catch (err) { ctx.sendMetricsError(res, err); }
});

app.post('/api/workspaces/:id/metrics-route', async (req, res) => {
  if (!WORKSPACE_KEY_RE.test(req.params.id)) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  try { res.json(await routeWorkspaceMembers(req.params.id)); }
  catch (err) { ctx.sendMetricsError(res, err); }
});
app.get('/api/workspaces/:id/sync', async (req, res) => {
  if (!WORKSPACE_KEY_RE.test(req.params.id)) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  const members = await workspaceSyncBlocks(req.params.id, { mode: 'status' });
  if (!members) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  res.json({ members });
});
app.post('/api/workspaces/:id/sync', async (req, res) => {
  if (!WORKSPACE_KEY_RE.test(req.params.id)) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  const body = req.body || {};
  const mode = ctx.syncMode(body.mode || 'ff');
  if (!mode) return badRequest(res, 'mode must be "fetch" or "ff"');
  const bases = body.bases && typeof body.bases === 'object' && !Array.isArray(body.bases) ? body.bases : {};
  for (const v of Object.values(bases)) if (!isSafeBranchName(v)) return badRequest(res, 'bases must name branches');
  const members = await workspaceSyncBlocks(req.params.id, { mode, bases });
  if (!members) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  res.json({ members });
  members.forEach((m) => projectSyncEvents.emit('changed', { projectKey: m.projectKey }));
});

app.post('/api/workspaces/:id/policy-route', async (req, res) => {
  if (!WORKSPACE_KEY_RE.test(req.params.id)) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  try { res.json(await routeWorkspaceMembersPolicy(req.params.id)); }
  catch (err) { ctx.sendPolicyError(res, err); }
});
}
