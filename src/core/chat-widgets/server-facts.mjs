import { findPipelineRowById } from '../runs/run-rows.mjs';
import { readPipelineStateById } from '../runs/run-lookup.mjs';
import { readPrState } from '../runs/run-record.mjs';
import { listTasks } from '../runs/run-parts.mjs';
import { listRunArtifacts } from '../runs/artifact-index.mjs';
import { runPrUnknown, runModelFor } from '../run-status.mjs';
import { readRunSequence } from '../run-sequences.mjs';
import { runFactsOf, stepFactsOf, fileFactsOf, taskEntryOf, groupFactsOf } from '../../shared/chat-widgets/facts.mjs';
import { bindTargets, widgetView, widgetTier } from '../../shared/chat-widgets/view.mjs';

const RUN_ID_RE = /^[0-9a-f]{8}$/;
const SEQ_ID_RE = /^seq_[0-9a-f]{12}$/;
const FILES_LIMIT = 200;

function runOf(id) {
  if (typeof id !== 'string' || !RUN_ID_RE.test(id)) return null;
  const row = findPipelineRowById(id);
  if (!row || row.deleted_at || row.is_test) return null;
  const state = readPipelineStateById(id);
  if (!state) return null;
  const pr = readPrState(id);
  return { row, run: { ...state, pr, prUnknown: !pr && runPrUnknown(id) } };
}

export function rawRunOf(id) {
  const hit = runOf(id);
  return hit ? hit.run : null;
}

export function serverFacts(kind, id) {
  if (kind === 'group') {
    const view = typeof id === 'string' && SEQ_ID_RE.test(id) ? readRunSequence(id) : null;
    return view ? groupFactsOf(view, { runState: (pid) => runModelFor(pid)?.state }) : null;
  }
  if (kind !== 'run' && kind !== 'steps' && kind !== 'files') return undefined;
  const hit = runOf(id);
  if (!hit) return null;
  if (kind === 'files') return undefined;
  if (kind === 'run') return runFactsOf({ id, title: hit.row.title, run: hit.run });
  return stepFactsOf(hit.run, { tasks: listTasks(id).map(taskEntryOf) });
}

export async function loadServerFacts(widgets) {
  const loaded = new Map();
  for (const widget of Array.isArray(widgets) ? widgets : []) {
    for (const { kind, id } of bindTargets(widget)) {
      const key = `${kind}:${id}`;
      if (loaded.has(key)) continue;
      if (kind !== 'files') { loaded.set(key, serverFacts(kind, id)); continue; }
      const hit = runOf(id);
      if (!hit) { loaded.set(key, null); continue; }
      const rows = await listRunArtifacts(id, { browsableOnly: true, limit: FILES_LIMIT });
      loaded.set(key, fileFactsOf(rows.filter((r) => r && typeof r.relPath === 'string')));
    }
  }
  return (kind, id) => {
    const key = `${kind}:${id}`;
    return loaded.has(key) ? loaded.get(key) : serverFacts(kind, id);
  };
}

export function tierOfFor(doc) {
  const holds = (doc && doc.holds) || {};
  return (widget) => widgetTier(widgetView(widget, serverFacts, { holds }));
}
