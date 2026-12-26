import { LOG_TAIL_ERROR, logTailParam, readRunLog } from '../../../src/core/runs/run-log-read.mjs';
import { readRunArtifactText } from '../../../src/core/runs/artifact-index.mjs';
import { readWorkspacePipeline } from '../../../src/core/runs/run-lookup.mjs';
import { sendStream } from '../../../src/core/stream-handle.mjs';
import { DIFF_PATCH_FILE } from '../../../src/core/results.mjs';
import { WORKSPACE_KEY_RE } from '../../../src/core/workspaces.mjs';

export function register(app, ctx) {
app.get('/api/workspaces/:id/runs/:runId', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'pipeline not found' });
  const data = await readWorkspacePipeline(id, req.params.runId);
  if (!data) return res.status(404).json({ error: 'pipeline not found' });
  res.json(data);
});

app.get('/api/workspaces/:id/runs/:runId/log', async (req, res) => {
  if (!WORKSPACE_KEY_RE.test(req.params.id)) {
    return res.status(404).json({ error: 'pipeline not found' });
  }
  const tail = logTailParam(req.query.tail);
  if (tail === null) return res.status(400).json({ error: LOG_TAIL_ERROR, code: 'BAD_INPUT' });
  const log = await readRunLog(`workspaces/${req.params.id}`, req.params.runId, { tail });
  if (!log) return res.status(404).json({ error: 'no log' });
  res.type('application/x-ndjson; charset=utf-8').set('X-Log-Total-Bytes', String(log.size));
  if (log.stream) return sendStream(log.stream, res);
  res.set('X-Log-Truncated', log.truncated ? '1' : '0').send(log.text);
});

app.get('/api/workspaces/:id/runs/:runId/diff', async (req, res) => {
  if (!WORKSPACE_KEY_RE.test(req.params.id)) {
    return res.status(404).json({ error: 'pipeline not found' });
  }
  const text = await readRunArtifactText(`workspaces/${req.params.id}`, req.params.runId, DIFF_PATCH_FILE);
  if (text == null) return res.status(404).json({ error: 'no diff' });
  res.type('text/x-diff').send(text);
});
}
