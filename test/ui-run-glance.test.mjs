// test/ui-run-glance.test.mjs — what the run pages and the run rows read off a run (ui/public/run-glance.mjs):
// the glance state, the steps running now, the preflight, and a finished run's headline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nowRows, glanceState, dotState, preflightOpen, doneHeadline, nodeLabel } from '../ui/public/run-glance.mjs';
import { histRowState } from '../ui/public/runs-list.mjs';
import { headModel } from '../ui/public/run-head.mjs';

const stepper = {
  version: 2,
  graph: {
    nodes: [
      { id: 'n_clarify', kind: 'agent', key: 'clarify', label: 'Clarify' },
      { id: 'n_plan', kind: 'agent', key: 'planner', label: 'Plan' },
      { id: 'n_refine', kind: 'agent', key: 'refiner', label: 'Refine' },
      { id: 'n_impl', kind: 'agent', key: 'implementer', label: 'Implement', model: 'sonnet' },
      { id: 'n_docs', kind: 'agent', key: 'docs', label: 'Docs' },
      { id: 'n_or', kind: 'or', key: 'or', label: 'Or' },
      { id: 'n_end', kind: 'end', key: 'end', label: 'End' },
    ],
    wires: [],
  },
};
const at = (m) => new Date(Date.UTC(2026, 8, 29, 10, m)).toISOString();
const row = (nodeId, ord, start, end, status = 'done', extra = {}) => ({
  executionId: `x:${nodeId}:${ord}`, nodeId, ordinal: ord, cycle: ord, kind: 'cycle',
  status, startedAt: at(start), endedAt: end == null ? null : at(end), ...extra,
});

const loopedBranched = {
  status: 'running',
  stepper,
  steps: [
    { key: 'preflight', phase: 'preflight', cycle: 0 },          // bookend: dropped
    row('n_clarify', 1, 0, 1),
    row('n_plan', 1, 1, 3),
    row('n_refine', 1, 3, 4),
    row('n_refine', 2, 4, 5),                                   // loop re-fire
    row('n_or', 1, 5, null, 'start'),                           // flow node: never a Now row
    row('n_impl', 1, 5, null, 'start', { runningSince: at(5) }),
    row('n_docs', 1, 5, null, 'start'),                         // parallel with impl
  ],
  active: [{ nodeId: 'n_impl' }, { nodeId: 'n_docs' }],
};

test('now rows: what runs now, by name and model; a finished step and a flow node are left out', () => {
  assert.deepEqual(nowRows(loopedBranched).map((r) => [r.label, r.model]), [['Implement', 'sonnet'], ['Docs', '']]);
  assert.equal(nodeLabel(stepper, 'n_docs'), 'Docs');
  assert.equal(nodeLabel(stepper, 'n_missing'), 'n_missing');
});

test('glance state for every status: a question outranks a pause, the end outranks both', () => {
  const cases = [['done', 'done'], ['error', 'fail'], ['stopped', 'stop'], ['running', 'run'], ['paused', 'paused'], ['pausing', 'paused'],
    ['interrupted', 'paused'], ['starting', 'start'], [undefined, 'start']];
  for (const [status, want] of cases) assert.equal(glanceState({ status }), want, String(status));
  for (const status of ['running', 'paused', 'starting']) assert.equal(glanceState({ status, pendingQuestion: {} }), 'ask', status);
  for (const [status, want] of [['done', 'done'], ['error', 'fail'], ['stopped', 'stop']]) assert.equal(glanceState({ status, pendingQuestion: {} }), want, `${status} with a question left`);
});

test('dotState: a ledger row reads running, failed, stopped or done', () => {
  const cases = [['start', 'act'], ['error', 'fail'], ['stopped', 'stop'], ['paused', 'stop'], ['done', 'done'], [undefined, 'done']];
  for (const [status, want] of cases) assert.equal(dotState({ status }), want, String(status));
});

test('the preflight is open only while its bookend runs, and it is never a Now row', () => {
  const pre = (status) => ({ key: 'x:preflight:1', executionId: 'x:preflight:1', nodeId: 'preflight', status, startedAt: at(0) });
  const run = (steps) => ({ status: 'running', stepper, steps });
  assert.equal(preflightOpen(run([pre('start')])), true);
  assert.equal(preflightOpen(run([pre('done')])), false, 'a closed preflight is not setup');
  assert.equal(preflightOpen(run([row('n_plan', 1, 1, null, 'start')])), false, 'a running step is not the preflight');
  assert.equal(preflightOpen({}), false);
  assert.deepEqual(nowRows(run([pre('start')])), [], 'the preflight is not a workflow step');
});

test('doneHeadline: where a finished run stands now; the pull request outranks the review', () => {
  assert.equal(doneHeadline({ pr: 'MERGED' }), 'Merged');
  assert.equal(doneHeadline({ pr: 'merged' }), 'Merged', 'the state reads in any case');
  assert.equal(doneHeadline({ pr: 'IN_BASE' }), 'Merged', 'no pull request of its own, already in its base');
  assert.equal(doneHeadline({ pr: 'OPEN', checks: 3 }), 'In review');
  assert.equal(doneHeadline({ pr: 'CLOSED' }), 'PR closed');
  assert.equal(doneHeadline({ pr: 'NONE', checks: 0, files: 2 }), 'Ready to ship');
  assert.equal(doneHeadline({ pr: 'NONE', checks: 2, files: 2 }), 'Ready to review');
  assert.equal(doneHeadline({ files: 0, checks: 0 }), 'Finished', 'nothing changed: nothing to ship');
  assert.equal(doneHeadline({ pr: 'PENDING', checks: 0 }), 'Finished', 'never guesses while the lookup runs');
  assert.equal(doneHeadline({ pr: 'UNAVAILABLE', checks: 0, files: 2 }), 'Finished', 'no gh: never "Ready to ship"');
  assert.equal(doneHeadline({ pr: 'NONE', files: 2 }), 'Finished', 'the review is not read yet');
  assert.equal(doneHeadline(), 'Finished');
});

test('a finished row in the Runs list says what the glance headline says (D12): same inputs, same word', () => {
  // The inputs a History row carries into the list: the glance's PR input (glancePrInput), the
  // review's `checks` and the changed `files` (both from the server row).
  const cases = [
    { pr: 'MERGED' }, { pr: 'OPEN', checks: 3 }, { pr: 'CLOSED' },
    { pr: 'NONE', checks: 0, files: 2 }, { pr: 'NONE', checks: 2, files: 2 },
    { files: 0, checks: 0 }, { pr: 'PENDING', checks: 0 }, { pr: 'UNAVAILABLE', checks: 0, files: 2 },
    { pr: 'NONE' }, {},
  ];
  const leads = [];
  for (const o of cases) {
    const lead = doneHeadline(o);
    const st = histRowState({ status: 'done', ...o });
    assert.equal(st.word, lead, `row word vs glance lead for ${JSON.stringify(o)}`);
    assert.equal(st.icon, 'done');
    leads.push(lead);
  }
  // Every headline of the done branch is reached, so this is not one word compared ten times.
  assert.deepEqual([...new Set(leads)].sort(), ['Finished', 'In review', 'Merged', 'PR closed', 'Ready to review', 'Ready to ship']);
  // History's synonyms for done read the same headline.
  assert.equal(histRowState({ status: 'completed', pr: 'MERGED' }).word, 'Merged');
});

test('UNKNOWN reads PR status unknown and keeps Create PR', () => {
  assert.equal(doneHeadline({ pr: 'UNKNOWN', checks: 0, files: 2 }), 'PR status unknown', 'never "Ready to ship"');
  assert.equal(doneHeadline({ pr: 'UNKNOWN', files: 0 }), 'PR status unknown');
  assert.equal(histRowState({ status: 'done', pr: 'UNKNOWN', checks: 3 }).word, 'PR status unknown', 'the list says the same');
  const facts = (over = {}) => ({ m: { state: 'ready', word: 'Finished', line: 'PR status unknown', prUnknown: true, actions: ['ship'], pr: null },
    mode: 'git', gitChrome: true, level: 'expert', workspace: null, base: 'dev', source: 'main', pr: null, prInput: 'UNKNOWN',
    prStatus: null, watch: null, canCreatePr: true, push: false, notMergedBack: false, kept: null, folder: null, canTry: false, ...over });
  const head = headModel(facts());
  assert.deepEqual([head.key, head.status, head.cta], ['ready', null, { state: 'create' }], 'the model\'s line stays; Create PR is offered');
  assert.equal(headModel(facts({ push: true })).status, null, 'a push head claims nothing either');
});
