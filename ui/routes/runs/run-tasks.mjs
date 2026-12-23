// ui/routes/runs/run-tasks.mjs — feature "runs" (docs/runs.md). GET /api/runs/:id/tasks (plan 02 C4, README S8): the
// items of a step that runs once per item, started or not, for a chat widget's step rows. `pipeline_tasks` holds every
// item the step was split into, while the run's ledger names only the ones that started. Each row goes out through
// `taskEntryOf` (src/shared/chat-widgets/facts.mjs): `node` taken out of the item's execution id, `status` the engine's
// `pending | running | done | error`. No flag: a run's own fact, as `/artifacts` is. A deleted row (kept anonymised for
// Statistics) and a workflow test try answer 404, as every by-id run read does.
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
