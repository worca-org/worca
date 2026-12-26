import { READINESS_CHECK_TITLE, READINESS_CHECK_WORKFLOW_ID, READINESS_SETUP_TITLE, READINESS_SETUP_WORKFLOW_ID, liveReadinessRunId, workspaceReadinessInfo } from '../../../src/core/repo-readiness/projects.mjs';
import { readWorkspace } from '../../../src/core/workspaces.mjs';
import { liveReadinessEntryFor, reserveReadinessStart } from '../../../src/core/repo-readiness/run-guard.mjs';
import { resolveIdentity } from '../../../src/core/identity.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
const liveRunId = liveReadinessRunId((id) => ctx.liveRunEntry(id));
app.get('/api/workspaces/:id/readiness', async (req, res) => {
  if (!(await readWorkspace(req.params.id))) return res.status(404).json({ error: 'workspace not found' });
  res.json(await workspaceReadinessInfo(req.params.id, { liveRunId }));
});

app.post('/api/workspaces/:id/readiness-run', async (req, res) => {
  const id = req.params.id;
  const ws = await readWorkspace(id);
  if (!ws) return res.status(404).json({ error: 'workspace not found' });
  const kind = req.body && req.body.kind;
  if (kind !== 'check' && kind !== 'setup') return badRequest(res, 'kind must be "check" or "setup"');
  const info = await workspaceReadinessInfo(id, { liveRunId });
  if (!info.available[kind]) return res.status(404).json({ error: `AI readiness ${kind} is not available` });
  const entry = info.live ? null : liveReadinessEntryFor(ctx.runs, ws.projectPaths);
  const live = info.live || (entry && { runId: entry.id, pipelineId: entry.pipelineId || null });
  const release = ctx.scanStarter.liveOverSet(id, ws.projectPaths) || live ? null : reserveReadinessStart(ws.projectPaths);
  if (!release) {
    return res.status(409).json({ error: 'a run is already live for this workspace', ...(live ? { runId: live.runId, pipelineId: live.pipelineId } : {}) });
  }
  try {
    const check = kind === 'check';
    const { status, body } = await ctx.startRun({
      workspaceId: id, prompt: check ? 'check' : 'set up',
      title: check ? READINESS_CHECK_TITLE : READINESS_SETUP_TITLE,
      workflowId: check ? READINESS_CHECK_WORKFLOW_ID : READINESS_SETUP_WORKFLOW_ID,
      guardrailsId: 'normal',
      ...(req.body.mock === true ? { mock: true } : {}),
    }, { caller: resolveIdentity(req) });
    return res.status(status).json(body);
  } finally { release(); }
});
}
