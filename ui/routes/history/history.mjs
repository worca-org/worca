import { LOG_TAIL_ERROR, logTailParam, readRunLog } from '../../../src/core/runs/run-log-read.mjs';
import { enrichPipelinesPr, listAllPipelines, listAllPipelinesShared } from '../../../src/core/runs/run-history.mjs';
import { readPipelineByKey } from '../../../src/core/runs/run-lookup.mjs';
import { readRunArtifactText } from '../../../src/core/runs/artifact-index.mjs';
import { reconcileStaleRunning } from '../../../src/core/runs/run-ownership.mjs';
import { sendStream } from '../../../src/core/stream-handle.mjs';
import { unresolvedCounts } from '../../../src/core/diff-comments.mjs';
import { hasGh, prHostsAvailable } from '../../../src/core/git-info.mjs';
import { DIFF_PATCH_FILE } from '../../../src/core/results.mjs';
import { keyParam } from '../http.mjs';

const storeKey = keyParam('key');

export function register(app, ctx) {
app.get('/api/history', async (req, res) => {
  if (req.query.archived === '1' || req.query.archived === 'true') {
    return res.json({ pipelines: (await listAllPipelines({ archived: true, lite: true })) || [], ghAvailable: await hasGh(), prHosts: await prHostsAvailable() });
  }
  try { reconcileStaleRunning({ liveIds: ctx.liveRunIds() }); } catch {}
  res.json({ pipelines: (await listAllPipelinesShared()) || [], ghAvailable: await hasGh(), prHosts: await prHostsAvailable() });
});

app.post('/api/history/pr', async (req, res) => {
  const token = Number(req.body && req.body.token) || 0;
  res.json({ ok: true });
  try {
    await enrichPipelinesPr((items, done) =>
      ctx.broadcast({ type: 'history-pr', token, done, items }));
  } catch {
    ctx.broadcast({ type: 'history-pr', token, done: true, items: [] });
  }
});

app.get('/api/history/:key/:id', async (req, res) => {
  const key = storeKey(req, res); if (!key) return;
  const data = await readPipelineByKey(key, req.params.id);
  if (!data) return res.status(404).json({ error: 'pipeline not found' });
  res.json(data);
});

app.get('/api/history/:key/:id/log', async (req, res) => {
  const key = storeKey(req, res); if (!key) return;
  const tail = logTailParam(req.query.tail);
  if (tail === null) return res.status(400).json({ error: LOG_TAIL_ERROR, code: 'BAD_INPUT' });
  const log = await readRunLog(key, req.params.id, { tail });
  if (!log) return res.status(404).json({ error: 'no log' });
  res.type('application/x-ndjson; charset=utf-8').set('X-Log-Total-Bytes', String(log.size));
  if (log.stream) return sendStream(log.stream, res);
  res.set('X-Log-Truncated', log.truncated ? '1' : '0').send(log.text);
});

app.get('/api/history/:key/:id/comments', async (req, res) => {
  const key = storeKey(req, res); if (!key) return;
  await ctx.commentsList(res, key, req.params.id);
});
app.post('/api/history/:key/:id/comments', async (req, res) => {
  const key = storeKey(req, res); if (!key) return;
  await ctx.commentsCreate(req, res, key, req.params.id);
});
app.patch('/api/history/:key/:id/comments/:cid', (req, res) => {
  const key = storeKey(req, res); if (!key) return;
  const cid = ctx.commentIdParam(res, req.params.cid); if (!cid) return;
  ctx.commentsPatch(req, res, key, req.params.id, cid);
});
app.delete('/api/history/:key/:id/comments/:cid', (req, res) => {
  const key = storeKey(req, res); if (!key) return;
  const cid = ctx.commentIdParam(res, req.params.cid); if (!cid) return;
  ctx.commentsDelete(res, key, req.params.id, cid);
});
app.post('/api/history/:key/:id/comments/:cid/replies', (req, res) => {
  const key = storeKey(req, res); if (!key) return;
  const cid = ctx.commentIdParam(res, req.params.cid); if (!cid) return;
  ctx.commentsReply(req, res, key, req.params.id, cid);
});

app.get('/api/diff-comments/counts', (_req, res) => {
  try { res.json({ counts: unresolvedCounts() }); } catch (err) { ctx.commentsFail(res, err); }
});

app.get('/api/history/:key/:id/diff', async (req, res) => {
  const key = storeKey(req, res); if (!key) return;
  const text = await readRunArtifactText(key, req.params.id, DIFF_PATCH_FILE);
  if (text == null) return res.status(404).json({ error: 'no diff' });
  res.type('text/x-diff').send(text);
});
}
