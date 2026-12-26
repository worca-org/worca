import { BOOKEND_EXECUTION_IDS } from '../../src/shared/graph/constants.mjs';
import { ledgerRows } from '../../src/shared/run-steps.mjs';
import { folderDoneWords } from './folder-changes.mjs';
import { doneStatusWord } from '../../src/shared/ship-words.mjs';

const WORK_KINDS = new Set(['agent', 'script']);

function nodesById(stepper) {
  const map = new Map();
  const nodes = stepper && stepper.graph && Array.isArray(stepper.graph.nodes) ? stepper.graph.nodes : [];
  for (const n of nodes) if (n && n.id) map.set(n.id, n);
  return map;
}

export function nodeLabel(stepper, nodeId) {
  const n = nodesById(stepper).get(nodeId);
  return String((n && (n.label || n.key)) || nodeId || '');
}

export function dotState(row) {
  const s = String(row && row.status || '');
  if (s === 'start') return 'act';
  if (s === 'error') return 'fail';
  if (s === 'stopped' || s === 'paused') return 'stop';
  return 'done';
}

export function nowRows(run) {
  const nodes = nodesById(run && run.stepper);
  return ledgerRows(run || {})
    .filter((r) => r.status === 'start')
    .filter((r) => { const n = nodes.get(r.nodeId); return !n || WORK_KINDS.has(n.kind || 'agent'); })
    .map((r) => {
      const n = nodes.get(r.nodeId);
      const base = n ? String(n.label || n.key || r.nodeId) : String(r.nodeId || '');
      const cycle = Number(r.ordinal || r.cycle) || 1;
      return {
        executionId: String(r.executionId),
        nodeId: String(r.nodeId || ''),
        label: base,
        detail: r.kind === 'task' && r.title ? String(r.title) : (cycle > 1 ? `cycle ${cycle}` : ''),
        runningSince: r.runningSince || r.startedAt || null,
        model: n && n.model ? String(n.model) : '',
      };
    });
}

const PREFLIGHT_EXEC = BOOKEND_EXECUTION_IDS[0];

export function preflightOpen(run) {
  const steps = Array.isArray(run && run.steps) ? run.steps : [];
  return steps.some((s) => s && s.executionId === PREFLIGHT_EXEC && s.status === 'start');
}

export function glanceState(run) {
  const s = String(run && run.status || '');
  if (s === 'done') return 'done';
  if (s === 'error') return 'fail';
  if (s === 'stopped') return 'stop';
  if (run && run.pendingQuestion) return 'ask';
  if (s === 'paused' || s === 'pausing' || s === 'interrupted') return 'paused';
  if (s === 'starting' || !s) return 'start';
  return 'run';
}

export function doneHeadline({ pr = null, checks = null, files = null, changes = null } = {}) {
  if (changes) return folderDoneWords(changes.state, files).lead;
  const p = String(pr || '').toUpperCase();
  if (p === 'MERGED' || p === 'IN_BASE') return 'Merged';
  if (p === 'OPEN') return 'In review';
  if (p === 'CLOSED') return 'PR closed';
  if (p === 'UNKNOWN') return 'PR status unknown';
  if (files === 0 || p === 'PENDING' || p === 'UNAVAILABLE' || checks == null) return 'Finished';
  return checks === 0 ? doneStatusWord('ready') : 'Ready to review';
}
