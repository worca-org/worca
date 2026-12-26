import { WORKSPACE_KEY_RE } from '../../../src/core/workspaces.mjs';

export function register(app, ctx) {
const commentsWorkspaceKey = (res, id) => {
  if (!WORKSPACE_KEY_RE.test(id)) { res.status(404).json({ error: 'pipeline not found' }); return null; }
  return `workspaces/${id}`;
};

app.get('/api/workspaces/:id/runs/:runId/comments', async (req, res) => {
  const key = commentsWorkspaceKey(res, req.params.id); if (!key) return;
  await ctx.commentsList(res, key, req.params.runId);
});
app.post('/api/workspaces/:id/runs/:runId/comments', async (req, res) => {
  const key = commentsWorkspaceKey(res, req.params.id); if (!key) return;
  await ctx.commentsCreate(req, res, key, req.params.runId);
});
app.patch('/api/workspaces/:id/runs/:runId/comments/:cid', (req, res) => {
  const key = commentsWorkspaceKey(res, req.params.id); if (!key) return;
  const cid = ctx.commentIdParam(res, req.params.cid); if (!cid) return;
  ctx.commentsPatch(req, res, key, req.params.runId, cid);
});
app.delete('/api/workspaces/:id/runs/:runId/comments/:cid', (req, res) => {
  const key = commentsWorkspaceKey(res, req.params.id); if (!key) return;
  const cid = ctx.commentIdParam(res, req.params.cid); if (!cid) return;
  ctx.commentsDelete(res, key, req.params.runId, cid);
});
app.post('/api/workspaces/:id/runs/:runId/comments/:cid/replies', (req, res) => {
  const key = commentsWorkspaceKey(res, req.params.id); if (!key) return;
  const cid = ctx.commentIdParam(res, req.params.cid); if (!cid) return;
  ctx.commentsReply(req, res, key, req.params.runId, cid);
});
}
