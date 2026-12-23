// ui/public/run-glance.mjs — what the run pages and the run rows read off a run: its glance state, the steps
// running now, whether it is still setting up, and a finished run's headline. Pure: plain data in (the run model's
// own fields), words out, no DOM.
import { BOOKEND_EXECUTION_IDS } from '../../src/shared/graph/constants.mjs';
import { ledgerRows } from '../../src/shared/run-steps.mjs';
import { folderDoneWords } from './folder-changes.mjs';
import { doneStatusWord } from '../../src/shared/ship-words.mjs';

/** Node kinds that do work. Flow nodes (and/or/combine/end/task) are free and instant. */
const WORK_KINDS = new Set(['agent', 'script']);

function nodesById(stepper) {
  const map = new Map();
  const nodes = stepper && stepper.graph && Array.isArray(stepper.graph.nodes) ? stepper.graph.nodes : [];
  for (const n of nodes) if (n && n.id) map.set(n.id, n);
  return map;
}

/** The node's display label: its manifest label, else its key, else the id. */
export function nodeLabel(stepper, nodeId) {
  const n = nodesById(stepper).get(nodeId);
  return String((n && (n.label || n.key)) || nodeId || '');
}

/**
 * The state of one ledger row.
 * @returns {'act'|'done'|'fail'|'stop'}
 */
export function dotState(row) {
  const s = String(row && row.status || '');
  if (s === 'start') return 'act';
  if (s === 'error') return 'fail';
  if (s === 'stopped' || s === 'paused') return 'stop';
  return 'done';
}

/** The executions in flight right now, oldest first, with their labels. */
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

const PREFLIGHT_EXEC = BOOKEND_EXECUTION_IDS[0];   // 'x:preflight:1'

/** True while the preflight bookend is open: the run is setting itself up (checkpoint,
 *  worktree, knowledge graph, agent context) and no workflow step has started. The
 *  bookend is not a step (ledgerRows drops it), so it gets no Now row. */
export function preflightOpen(run) {
  const steps = Array.isArray(run && run.steps) ? run.steps : [];
  return steps.some((s) => s && s.executionId === PREFLIGHT_EXEC && s.status === 'start');
}

/** The glance state. One of: run | ask | paused | done | fail | stop | start. */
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

/**
 * A finished run's headline: where its work stands NOW. A run's row says it in search and in the Activity menu.
 *
 * `pr` is the pull request's state ('OPEN' | 'MERGED' | 'CLOSED') and outranks the review, or what is known about
 * it: 'IN_BASE' (none of its own, its work is in the base branch), 'PENDING' (the lookup has not answered),
 * 'UNAVAILABLE' (worca cannot tell or cannot open one: no gh, a workspace run, the branch is gone), 'UNKNOWN' (one
 * could exist and was never read), 'NONE' / null (none yet, one can be opened). `checks` is the number of things to
 * check once results are loaded, `files` how many files the run changed (both null while unknown). `changes` is a
 * folder run's: it has no pull request, so its changes are the headline.
 */
export function doneHeadline({ pr = null, checks = null, files = null, changes = null } = {}) {
  if (changes) return folderDoneWords(changes.state, files).lead;
  const p = String(pr || '').toUpperCase();
  if (p === 'MERGED' || p === 'IN_BASE') return 'Merged';
  if (p === 'OPEN') return 'In review';
  if (p === 'CLOSED') return 'PR closed';
  // A pull request could exist and its status was never read: never "Ready to ship", never "no PR".
  if (p === 'UNKNOWN') return 'PR status unknown';
  if (files === 0 || p === 'PENDING' || p === 'UNAVAILABLE' || checks == null) return 'Finished';
  return checks === 0 ? doneStatusWord('ready') : 'Ready to review';
}
