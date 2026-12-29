import { DEFAULT_WORKFLOW_ID, GONE_AGENT_KEY } from '../../shared/workflow-capabilities.mjs';
import { flagEnabled } from '../flags.mjs';
import { isReservedWorkflowId } from '../graph/builtin-workflows.mjs';

export { GONE_AGENT_KEY, GONE_STEP_ROW, GONE_STEP_TEXT } from '../../shared/workflow-capabilities.mjs';

function objectOf(value) {
  let v = value;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

function rowOf(db, sql, ...args) {
  try { return db.prepare(sql).get(...args) || null; } catch { return null; }
}

const workflowOf = (body) => (typeof body.workflowId === 'string' && body.workflowId.trim()) || DEFAULT_WORKFLOW_ID;

export function startedWorkflowId(db, { request, presetId } = {}) {
  const own = objectOf(request);
  if (!own) return null;
  if (!presetId) return workflowOf(own);
  const preset = rowOf(db, 'SELECT setup FROM run_presets WHERE id = ?', String(presetId));
  const setup = preset && objectOf(preset.setup);
  if (!setup) return null;
  const overrides = own.internal?.presetOverrides;
  return workflowOf(Array.isArray(overrides) && overrides.includes('workflowId') ? own : setup);
}

export function holdsGoneStep(db, workflowId) {
  if (typeof workflowId !== 'string' || !workflowId || isReservedWorkflowId(workflowId)) return false;
  const row = rowOf(db, 'SELECT graph, origin, live_version_no FROM workflows WHERE id = ? AND version = 2 AND archived_at IS NULL', workflowId);
  if (!row) return false;
  const runsLiveVersion = !!row.live_version_no && !String(row.origin || '').startsWith('plugin:') && flagEnabled('workflowTests');
  const runs = runsLiveVersion
    ? rowOf(db, 'SELECT graph FROM workflow_revisions WHERE workflow_id = ? AND version_no = ?', workflowId, row.live_version_no) : row;
  const nodes = objectOf(runs?.graph)?.nodes;
  return Array.isArray(nodes) && nodes.some((n) => n?.key === GONE_AGENT_KEY);
}
