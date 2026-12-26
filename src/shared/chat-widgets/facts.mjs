import { runModel } from '../run-model.mjs';
import { rankNodes } from '../graph/layout.mjs';
import { classifyLoops } from '../graph/loops.mjs';
import { manifestPortsFn } from '../graph/manifest.mjs';
import { KEYED_KINDS } from '../graph/constants.mjs';
import { ledgerRows, statusOf, TERMINAL_RUN, TERMINAL_ROW } from '../run-steps.mjs';

const STEP_STATE = Object.freeze({
  starting: 'working', working: 'working', running: 'working', active: 'working',
  'needs-you': 'needs-you',
  ready: 'done', 'in-review': 'done', merged: 'done', done: 'done',
  failed: 'failed', error: 'failed',
  pending: 'waiting', waiting: 'waiting',
  paused: 'paused', stopped: 'stopped', skipped: 'skipped', canceled: 'canceled',
});

const isGraph = (stepper) => !!(stepper && stepper.version === 2 && stepper.graph && Array.isArray(stepper.graph.nodes));
const graphNodes = (stepper) => (isGraph(stepper) ? stepper.graph.nodes.filter((n) => n && typeof n === 'object') : []);
const isStep = (n) => !!n && KEYED_KINDS.includes(n.kind);
const nameOf = (n) => String(n.label || n.key || n.id);

export function toStepState(state) {
  return typeof state === 'string' && Object.hasOwn(STEP_STATE, state) ? STEP_STATE[state] : null;
}

export function stepOrderOf(stepper) {
  if (!isGraph(stepper)) return [];
  const g = stepper.graph;
  const rank = rankNodes(g, classifyLoops(g, manifestPortsFn(stepper)));
  return g.nodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => isStep(n) && typeof n.id === 'string')
    .sort((a, b) => (rank[a.n.id] ?? 0) - (rank[b.n.id] ?? 0) || a.i - b.i)
    .map(({ n }) => n.id);
}

export function stepStatesOf(run) {
  const r = run || {};
  const rows = ledgerRows(r);
  const byNode = new Map();
  for (const row of rows) {
    if (row.nodeId == null) continue;
    if (!byNode.has(row.nodeId)) byNode.set(row.nodeId, []);
    byNode.get(row.nodeId).push(row);
  }
  const byExec = new Map(rows.map((row) => [row.executionId, row]));
  const active = new Set((Array.isArray(r.active) ? r.active : [])
    .filter((a) => a && !(byExec.has(a.executionId) && TERMINAL_ROW.has(byExec.get(a.executionId).status)))
    .map((a) => a.nodeId));
  const runStatus = String(r.status || '').toLowerCase();
  const ctx = { active, runStatus, resolved: TERMINAL_RUN.has(runStatus) };
  const states = new Map();
  for (const id of stepOrderOf(r.stepper)) states.set(id, toStepState(statusOf({ id }, byNode.get(id) || [], ctx)));
  const pq = r.pendingQuestion;
  if (pq != null && !ctx.resolved) {
    for (const [id, state] of states) {
      if (state === 'working' && (!pq.nodeId || pq.nodeId === id)) states.set(id, 'needs-you');
    }
  }
  return states;
}

export function runFactsOf({ id, title, run }) {
  const r = run || {};
  const state = runModel(r).state;
  let step = null;
  if (state === 'working') {
    const nodes = new Map(graphNodes(r.stepper).map((n) => [n.id, n]));
    const hit = (Array.isArray(r.active) ? r.active : []).map((a) => a && nodes.get(a.nodeId)).find(isStep);
    if (hit) step = nameOf(hit);
  }
  return { id, title, state, step };
}

function runsPerItem(stepper, n) {
  const inputs = (n.ports && Array.isArray(n.ports.inputs)) ? n.ports.inputs : [];
  const wires = Array.isArray(stepper.graph.wires) ? stepper.graph.wires : [];
  return inputs.some((p) => p && p.expands === true
    && wires.some((w) => w && w.to && w.to.node === n.id && w.to.port === p.id));
}

export function stepFactsOf(run, { tasks = null } = {}) {
  const r = run || {};
  const stepper = r.stepper;
  const states = stepStatesOf(r);
  const nodes = new Map(graphNodes(stepper).map((n) => [n.id, n]));
  const sizes = (r.progressFacts && r.progressFacts.tasks && typeof r.progressFacts.tasks === 'object') ? r.progressFacts.tasks : {};
  const rows = ledgerRows(r);
  return stepOrderOf(stepper).map((id) => {
    const n = nodes.get(id);
    const out = { name: nameOf(n), state: states.get(id), count: null, items: null };
    if (!runsPerItem(stepper, n)) return out;
    const lastRow = new Map();
    for (const row of rows) if (row.nodeId === id && row.kind === 'task' && row.taskId != null) lastRow.set(row.taskId, row);
    const entries = Array.isArray(tasks) ? tasks.filter((e) => e && e.node === id) : [];
    const size = Number(sizes[id]) || 0;
    if (!size && !entries.length) return out;
    if (Array.isArray(tasks)) {
      out.items = entries.map((e) => {
        const row = lastRow.get(e.id);
        const state = row ? (row.status === 'start' ? 'working' : toStepState(row.status)) : toStepState(e.status);
        return { title: e.title, state };
      });
      out.count = { done: out.items.filter((i) => i.state === 'done').length, total: Math.max(size, entries.length) };
    } else {
      const done = [...lastRow.values()].filter((row) => row.status === 'done').length;
      out.count = { done, total: size };
    }
    return out;
  });
}

export function fileFactsOf(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    const path = String(row.relPath);
    return { path, name: path.split('/').pop() };
  });
}

export function groupFactsOf(view, { runState = () => undefined } = {}) {
  const v = view || {};
  const members = (Array.isArray(v.members) ? v.members : []).map((m) => {
    const run = m.run || null;
    const live = run ? toStepState(runState(run)) : null;
    return { title: m.title, state: live || toStepState(m.state), run, ...(m.plans ? { plans: true } : {}) };
  });
  const builds = members.filter((m) => !m.plans);
  const planning = !!(v.grow && typeof v.grow === 'object' && v.grow.state !== 'done');
  return {
    id: v.id, title: v.title, state: v.state,
    done: builds.filter((m) => m.state === 'done').length, total: builds.length, ...(planning ? { planning: true } : {}), members,
  };
}

const EXEC_ID = /^x:(.+):\d+:[^:]+$/;
const TASK_KEY = /^x:(.+):\d+:([^:]+)$/;

export function taskOfStepKey(stepKey) {
  const m = typeof stepKey === 'string' ? TASK_KEY.exec(stepKey) : null;
  return m ? { node: m[1], task: m[2] } : null;
}

export function taskEntryOf(row) {
  const raw = row.nodeId == null ? '' : String(row.nodeId);
  const m = EXEC_ID.exec(raw);
  return { node: m ? m[1] : raw, id: row.id, title: row.title || row.id, phase: row.phaseOrdinal, status: row.status };
}
