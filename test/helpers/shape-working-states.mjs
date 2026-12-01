// test/helpers/shape-working-states.mjs — the working states of a marked Shaper run, over the real slice graph
// (wf_shape_ux_slice_req with its Test writer): each agent node carries the progressStage its agent meta declares, so
// runProgress draws the real stage bar. WALK lists each working step with the line the run is described with.
// `workingGroup` puts one state in a marked feature's Runs list group, as app.js runsGroupItem builds it.
import { readFileSync } from 'node:fs';
import { GRAPH_SHAPE_UX_SLICE_REQ_WORKFLOW, withTestWriter } from '../../src/core/graph/builtin-workflows.mjs';
import { careRunPlan } from '../../src/shared/shape/feature-record.mjs';
import { snapshotFromState } from '../../ui/public/ask-run-card.mjs';

export const NOW = Date.parse('2026-11-21T12:00:00Z');

const GRAPH = withTestWriter(GRAPH_SHAPE_UX_SLICE_REQ_WORKFLOW);
const metaOf = (key) => JSON.parse(readFileSync(new URL(`../../agents/${key}.meta.json`, import.meta.url), 'utf8'));

/** `[{ id, key, progressStage }]`: every agent node of the slice graph. */
export const AGENT_NODES = Object.freeze(GRAPH.nodes.filter((n) => n.kind === 'agent')
  .map((n) => ({ id: n.id, key: n.key, progressStage: metaOf(n.key).progressStage })));

export const MANIFEST = {
  version: 2, template: { id: GRAPH.id }, careRun: careRunPlan('balanced', { runRoles: ['product', 'architect'] }),
  graph: { nodes: AGENT_NODES.map((n) => ({ id: n.id, kind: 'agent', key: n.key, label: n.key, x: 0, y: 0,
    progressStage: n.progressStage, ports: { inputs: [], outputs: [] } })), wires: [] },
};

/** One ledger row, as the scheduler writes it (`status` 'start' while in flight). */
export const row = (nodeId, status = 'done', n = 1) => ({ key: `x:${nodeId}:${n}`, executionId: `x:${nodeId}:${n}`, nodeId,
  ordinal: n, cycle: n, status, startedAt: `2026-11-21T10:0${n}:00Z` });

/** A raw running state: `done` node ids (or ready rows), then `active` entries (`'n_x'` or `['n_x', ordinal]`). */
export function runState({ done = [], active = [], facts = null, rounds = null, status = 'running' } = {}) {
  const live = active.map((a) => (Array.isArray(a) ? a : [a, 1]));
  return {
    id: 'p9', status, stepper: MANIFEST, startedAt: '2026-11-21T10:00:00Z', endReached: false, tokens: {},
    steps: [...done.map((d) => (typeof d === 'string' ? row(d) : d)), ...live.map(([id, n]) => row(id, 'start', n))],
    active: live.map(([id, n]) => ({ nodeId: id, executionId: `x:${id}:${n}` })),
    ...(facts ? { progressFacts: facts } : {}),
    ...(rounds ? { roleReviews: { rounds } } : {}),
  };
}

const finding = (id, severity = 'major', status = 'open') => ({ id, severity, title: id, section: 'Plan', fix: id, status });
const role = (key, label, findings = []) => ({ key, label, skipped: false, checklist: [], findings });
const planRound = (n, roles) => ({ pass: 1, round: n, node: 'n_roles', target: 'plan', plan: 'p', roles });
const codeRound = (roles) => ({ pass: 1, round: 1, node: 'n_review', target: 'diff', plan: 'p', roles });

const PLANNED = ['n_clarify', 'n_plan', 'n_roles', 'n_refine'];
const BUILT = [...PLANNED, 'n_tests', 'n_impl'];

/** The review fix: code review sent one finding back, so the Implementer runs again while the bar is on Review. */
export const reviewFix = () => runState({
  done: [...BUILT, 'n_review'], active: [['n_impl', 2]],
  facts: { roleReview: { nodeId: 'n_review', round: 1 }, reviews: { n_review: { pass: 1, blocking: 1 } } },
  rounds: [codeRound([role('correctness', 'Correctness', [finding('correctness-1-1')]), role('security', 'Security')])],
});

const refineWith = (roles) => runState({ done: ['n_clarify', 'n_plan', 'n_roles'], active: ['n_refine'],
  facts: { roleReview: { nodeId: 'n_roles', round: 1 } }, rounds: [planRound(1, roles)] });

/**
 * Every working step, in flow order: `{ name, state, line }` (`line` is stage then detail). `refine` is the role
 * review's own sentence on a fix step.
 */
export const WALK = Object.freeze([
  { name: 'clarify', state: runState({ active: ['n_clarify'] }), line: 'Plan' },
  { name: 'plan', state: runState({ done: ['n_clarify'], active: ['n_plan'] }), line: 'Plan · writing the plan' },
  { name: 'plan review, round 1', line: 'Plan · reviewing the plan',
    state: runState({ done: ['n_clarify', 'n_plan'], active: ['n_roles'], facts: { roleReview: { nodeId: 'n_roles', round: 1 } } }) },
  { name: 'plan review, round 2', line: 'Plan · reviewing the plan, round 2',
    state: runState({ done: PLANNED, active: [['n_roles', 2]], facts: { roleReview: { nodeId: 'n_roles', round: 2 } },
      rounds: [planRound(1, [role('ux', 'UX', [finding('ux-1-1')])])] }) },
  { name: 'refine with open findings', line: 'Plan · fixing 3 findings', refine: 'Fixing 3 findings from UX and Architect',
    state: refineWith([role('ux', 'UX', [finding('ux-1-1'), finding('ux-1-2', 'critical')]),
      role('architect', 'Architect', [finding('architect-1-1'), finding('architect-1-2', 'minor')])]) },
  { name: 'refine without open findings', line: 'Plan · writing the plan', state: refineWith([role('ux', 'UX')]) },
  { name: 'tests', state: runState({ done: PLANNED, active: ['n_tests'] }), line: 'Build · writing tests' },
  { name: 'build', state: runState({ done: [...PLANNED, 'n_tests'], active: ['n_impl'] }), line: 'Build' },
  { name: 'code review', state: runState({ done: BUILT, active: ['n_review'] }), line: 'Review' },
  { name: 'checklist', state: runState({ done: [...BUILT, 'n_review'], active: ['n_check'] }), line: 'Review' },
  { name: 'web UI test', state: runState({ done: [...BUILT, 'n_review', 'n_check'], active: ['n_webui'] }), line: 'Review' },
  { name: 'review fix', state: reviewFix(), line: 'Review · fixing 1 finding', refine: 'Fixing 1 finding from Correctness' },
  // Handoff frames: nothing is active, the ledger names the stage and there is no detail.
  ...[['n_clarify', 'Plan'], ['n_plan', 'Plan'], ['n_roles', 'Plan'], ['n_refine', 'Plan'], ['n_tests', 'Build'],
    ['n_impl', 'Build'], ['n_review', 'Review'], ['n_check', 'Review']].map(([last, line]) => {
    const flow = [...BUILT, 'n_review', 'n_check'];
    return { name: `handoff after ${last}`, line, state: runState({ done: flow.slice(0, flow.indexOf(last) + 1) }) };
  }),
  { name: 'two parallel nodes', line: 'Review',
    state: runState({ done: [...BUILT, 'n_review'], active: ['n_check', 'n_webui'] }) },
  // Resumed on the fix step: the ledger is at Review and no role-review fact carries a count.
  { name: 'resumed fix', line: 'Review · fixing', refine: null,
    state: runState({ done: [...BUILT, 'n_review', row('n_impl', 'paused', 2)], active: [['n_impl', 3]] }) },
]);

/** The snapshot every surface reads. */
export const snapOf = (state) => ({ ...snapshotFromState(state), source: 'live', runId: 'r9', pendingQuestion: null });

const slice = (index, state, pipelineId) => ({ index, title: `Slice ${index}`, state, pipelineId, ticketId: `t${index}`, kind: 'build',
  waitsFor: [], buildsOn: [], nextTurn: false, cannotStart: false, stop: null });

/**
 * A marked feature of `total` runs whose run `position` is the live one in `state` (the runs before it are done, the
 * ones after it planned), shaped as app.js runsGroupItem hands it to the Runs list. `working` and `plain` are the
 * group item's two flag-on fields; `smallRuns: false` is an unmarked feature.
 */
export function workingGroup(state, { position = 9, total = 10, title = 'Retry logic', working = true, plain = false,
  memo = null, smallRuns = true, groupKey = '', groupName = '', round = null } = {}) {
  const members = Array.from({ length: total }, (_, i) => {
    const n = i + 1;
    if (n < position) {
      return { position: n, title: `Slice ${n}`, pipelineId: `p${n}`, ticketId: `t${n}`, kind: 'hist', href: `#history/k/p${n}`,
        run: { status: 'done', endReached: true }, ...(smallRuns ? { slice: slice(n, 'done', `p${n}`) } : {}) };
    }
    if (n === position) {
      const run = { ...state, id: `p${n}`, ...(round ? { round } : {}) };
      return { position: n, title, pipelineId: `p${n}`, runId: `r${n}`, ticketId: `t${n}`, kind: 'live', href: `#running/r${n}`,
        run, memo, ...(smallRuns ? { snap: snapOf(run), slice: slice(n, 'running', `p${n}`) } : {}) };
    }
    return { position: n, title: `Slice ${n}`, pipelineId: null, ticketId: `t${n}`, kind: 'sched', href: '#feature/feat_1',
      run: { ticket: { status: 'scheduled' } }, ...(smallRuns ? { slice: slice(n, 'planned', null) } : {}) };
  });
  return { id: 'feat_1', groupKind: 'feature', title: 'Charts', members, groupKey, groupName,
    ...(smallRuns ? { smallRuns: true } : {}), working, plain };
}

/** The History rows of a workingGroup's runs: the Runs list lists a group once one of its runs is a row. */
export const historyOf = (group) => group.members.filter((m) => m.pipelineId)
  .map((m) => ({ id: m.pipelineId, projectKey: 'k', title: m.pipelineId, status: m.run.status, run: { status: m.run.status } }));
