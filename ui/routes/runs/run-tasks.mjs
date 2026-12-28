import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { listTasks } from '../../../src/core/runs/run-parts.mjs';
import { taskEntryOf } from '../../../src/shared/chat-widgets/facts.mjs';

export function register(app, ctx) {

app.get('/api/runs/:id/tasks', (req, res) => {
  const row = findPipelineRowById(req.params.id);
  if (!row || row.deleted_at || row.is_test) return res.status(404).json({ error: 'pipeline not found' });
  res.json({ tasks: listTasks(row.id).map(taskEntryOf) });
});
}
