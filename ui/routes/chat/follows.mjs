import { getThread as askGetThread, listRunLinks } from '../../../src/core/ask/store.mjs';
import { followsOf } from '../../../src/core/ask/follows.mjs';
import { sequencesOfThread } from '../../../src/core/run-sequences.mjs';
import { findPipelineRowById, readStoreMeta } from '../../../src/core/runs/run-rows.mjs';
import { isNoProjectKey } from '../../../src/core/store.mjs';

const PIPELINE_ID_RE = /^[0-9a-f]{8}$/;

const metaName = (key) => {
  if (typeof key !== 'string' || !key) return null;
  try {
    const meta = readStoreMeta(key);
    return meta && typeof meta.name === 'string' && meta.name ? meta.name : null;
  } catch { return null; }
};

function projectOfRow(row) {
  if (row.target === 'workspace' || row.workspace_key) {
    let ws = null;
    try { ws = JSON.parse(row.workspace_meta || 'null'); } catch { ws = null; }
    return (ws && typeof ws.workspaceName === 'string' && ws.workspaceName) || metaName(row.workspace_key);
  }
  return isNoProjectKey(row.project_key) ? null : metaName(row.project_key);
}

function runOf(link) {
  const id = link && typeof link.pipelineId === 'string' ? link.pipelineId : '';
  if (!PIPELINE_ID_RE.test(id)) return null;
  const row = findPipelineRowById(id);
  if (!row) return null;
  if (row.deleted_at || row.archived_at) return { gone: true };
  return { title: row.title || '', status: row.status || '', project: projectOfRow(row) };
}

const isLive = (ctx, { id, pipelineId }) => ctx.liveProbe({ id: id || pipelineId, pipelineId });
const isLiveId = (ctx, id) => ctx.liveProbe({ id, pipelineId: id });

export function register(app, ctx) {
app.get('/api/ask/threads/:id/follows', (req, res) => {
  const threadId = ctx.askIdParam(res, req.params.id, 'thread');
  if (!threadId) return;
  if (!askGetThread(threadId)) return res.status(404).json({ error: 'thread not found' });
  const sequences = sequencesOfThread(threadId, { live: ctx.liveAskOf, isLive: (id) => isLiveId(ctx, id) })
    .map((view) => ({ ...view, project: metaName(view.projectKey) }));
  res.json({ follows: followsOf({ links: listRunLinks(threadId), sequences, runOf, isLive: (...args) => isLive(ctx, ...args) }) });
});
}
