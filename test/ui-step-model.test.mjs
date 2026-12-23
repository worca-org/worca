// test/ui-step-model.test.mjs — what a run's steps, times, costs and states read as (ui/public/runs/step-model.mjs), asked
// directly: no page and no app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import {
  agentsHeaderText, costByNode, createStepModel, durByNode, effectiveDefaultsOf, gateWireCopy, histCountsLine, isGraphRun, isLive, isPaused,
  isPipelineRun, isTerminalStatus, liveTotalMs, manifestSig, startedLabel, subAgentsForNode, subAgentsOf, subsByNode,
} from '../ui/public/runs/step-model.mjs';

const MODELS = {
  'claude-opus-5-5': { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  'gpt-6.1': { id: 'gpt-6.1', label: 'GPT 6.1', engine: 'codex' },
  bridged: { id: 'bridged', label: 'Local', bridged: true },
};
const NODES = [
  { id: 'plan', kind: 'agent', label: 'Planner', color: 'violet', model: 'claude-opus-5-5', effort: 'high' },
  { id: 'work', kind: 'agent', label: 'Implementer', color: 'blue' },
];
const graph = (nodes = NODES, over = {}) => ({ version: 2, steps: [], graph: { nodes, wires: [{ id: 'w1', from: { node: 'plan' }, to: { node: 'work' } }] }, ...over });
/** The model of one page, over what that page knows. */
function modelOf(state = {}, over = {}) {
  return createStepModel({ deps: {
    state: { models: Object.values(MODELS), engine: 'claude', ...state },
    modelById: (id) => MODELS[id] || null,
    buildGraphNodeRows: (...a) => ['graph rows', ...a], runSlotDefaults: () => ({}), scriptIndex: () => ({}), panelPortsFn: () => () => null,
    ...over,
  } });
}

test('times and costs are summed per step; a running step counts its tail only while the run is live', async () => {
  const steps = [
    { nodeId: 'plan', activeMs: 1000, costUsd: 0.5 },
    { nodeId: 'plan', activeMs: 500, runningSince: 9000, costUsd: '0.25' },
    { nodeId: 'work', activeMs: 'x', costUsd: -1 },
    { phase: 'plan', activeMs: 70, costUsd: 9 }, null,
  ];
  assert.deepEqual(durByNode(steps, 10_000), { plan: 2500 });
  assert.deepEqual(durByNode(steps, 10_000, false), { plan: 1500 });
  assert.equal(liveTotalMs(steps, 10_000), 2570, 'a step of no node counts for the run');
  assert.deepEqual(costByNode(steps), { plan: 0.75 });
  for (const fn of [durByNode, costByNode]) assert.deepEqual(fn(undefined), {});
});

test('sub-agents are placed on their step, by its phase before the real steps arrived', () => {
  const run = { stepper: { steps: [{ nodes: [{ id: 'n1', uiPhase: 'plan' }] }] }, subAgents: [
    { nodeId: 'a', status: 'running' }, { nodeId: 'a', status: 'done' }, { uiPhase: 'plan', status: 'done' }, null] };
  assert.equal(subAgentsOf(run, 'a').length, 2);
  assert.deepEqual(subAgentsForNode(run, 'n1'), [{ uiPhase: 'plan', status: 'done' }]);
  assert.deepEqual(subAgentsForNode(null, 'n1'), []);
  const by = subsByNode(run.subAgents);
  assert.deepEqual([...by.keys()], ['a']);
  assert.deepEqual([by.get('a').spawned, by.get('a').active], [2, 1]);
});

test('which runs are live, parked and over', async () => {
  const live = { starting: true, running: true, pausing: true, paused: false, done: false, stopped: false, error: false };
  await checkRows(Object.entries(live).map(([status, want]) => ({ name: status, run: () => {
    assert.equal(isLive({ status }), want);
    assert.equal(isPaused({ status }), status === 'paused');
    assert.equal(isTerminalStatus(status.toUpperCase()), ['done', 'stopped', 'error'].includes(status));
  } })));
  assert.equal(isLive({ status: 'paused', pendingQuestion: {} }), true, 'a question keeps a run on the page');
  assert.equal(isLive({ status: 'running', _finished: true }), false, 'a late frame does not bring a finished run back');
  assert.deepEqual(['run', 'workspace-run', undefined, 'scan'].map((kind) => isPipelineRun({ kind })), [true, true, true, false]);
});

test('the small texts of a run', () => {
  assert.equal(agentsHeaderText([]), '');
  assert.equal(agentsHeaderText([{}, {}]), 'all defaults');
  assert.equal(agentsHeaderText([{ modified: true }, {}]), '1 modified');
  assert.equal(startedLabel(''), '');
  assert.equal(startedLabel('noon'), 'noon');
  assert.equal(startedLabel('2026-01-02T03:04:05'), '03:04:05');
  assert.equal(manifestSig({ steps: [{ nodes: [{ id: 'a' }, { id: 'b' }] }, {}, { nodes: [{ id: 'c' }] }] }), 'a,b||c');
  assert.equal(histCountsLine({ stepper: graph() }), '0 executions · 0 loop deliveries');
  const run = { stepper: graph() };
  assert.equal(isGraphRun(run), true);
  assert.equal(gateWireCopy(run, 'w1'), ' on Planner → Implementer (w1)');
  assert.equal(gateWireCopy(run, 'w9'), '');
  assert.equal(gateWireCopy({}, 'w1'), '');
});

test('what a step row stores as its workflow default', () => {
  assert.deepEqual(effectiveDefaultsOf({ effort: 'high', engine: 'codex', askQuestions: null }), { fanOut: false }, 'an effort or a harness goes only with its model');
  assert.deepEqual(effectiveDefaultsOf({ model: 'm', effort: 'high', engine: 'codex', fanOut: true, askQuestions: true, subagentModel: 'haiku' }),
    { model: 'm', effort: 'high', engine: 'codex', fanOut: true, askQuestions: true, subagentModel: 'haiku' });
  assert.deepEqual(effectiveDefaultsOf({ askQuestions: true, questionsLocked: true }), { fanOut: false }, 'a locked switch is not the person\'s to store');
});

test('the pill, its glyph and the dot agree on why a run is parked', async () => {
  const m = modelOf();
  const q = { kind: 'clarify' };
  await checkRows([
    ['pausing beats a question', { status: 'pausing', pendingQuestion: q }, 'Pausing…', 'amber', 'pause', 'grey-pulse'],
    ['resuming', { status: 'paused', resumePending: true }, 'Resuming…', 'amber', 'pause', 'grey-pulse'],
    ['a cost limit', { status: 'paused', pauseReason: 'cost_pipeline' }, 'Paused · cost limit', 'amber', 'pause', 'paused'],
    ['a usage limit names its harness', { status: 'paused', pauseReason: 'usage_limit', limitEngine: 'codex' }, 'Paused · OpenAI Codex usage limit', 'amber', 'pause', 'paused'],
    ['an unknown pause', { status: 'paused', pauseReason: 'moon' }, 'Paused', 'amber', 'pause', 'paused'],
    ['a question', { status: 'running', pendingQuestion: q }, 'Paused · awaiting answers', 'amber', 'ask', 'peach'],
    ['a decision', { status: 'running', pendingQuestion: { kind: 'workflow' } }, 'Paused · your decision', 'amber', 'ask', 'peach'],
    ['starting', { status: 'starting' }, 'Starting', 'peach', 'spin', 'grey-pulse'],
    ['running, no steps known yet', { status: 'running' }, 'Running', 'peach', 'spin', 'peach'],
    ['done', { status: 'done' }, 'Done', 'green', 'check', 'green'],
    ['stopped', { status: 'stopped' }, 'Stopped', 'red', 'square', 'red'],
    ['error', { status: 'error' }, 'Error', 'red', 'bang', 'red'],
  ].map(([name, run, text, family, glyph, dot]) => ({ name, run: () => {
    assert.deepEqual(m.statusPill(run), { family, text });
    const meta = m.runStatusMeta(run);
    assert.deepEqual([meta.word, meta.glyph], [text, glyph]);
    assert.equal(m.runDotClass(run), dot);
  } })));
});

test('one reducer pass per change of the run, one bag per way of showing it', () => {
  const m = modelOf();
  const run = { runId: 'r1', status: 'running', stepper: graph(), active: [], steps: [] };
  const first = m.runDecorFor(run);
  assert.equal(m.runDecorFor(run), first, 'the same bag while nothing changed: no repaint');
  const view = m.runDecorFor(run, 'overview');
  assert.deepEqual([first.mode, view.mode, view.runId], ['monitor', 'overview', 'r1'], 'the other view writes nothing into the first bag');
  run._decorSeq = 1;
  assert.notEqual(m.runDecorFor(run), first);
  assert.equal(m.progressText({ status: 'running' }), '', 'a run without steps has no progress line');
});

test('the model a step ran on, and its pill', () => {
  const m = modelOf();
  const nodes = [
    { id: 'own', kind: 'agent', model: 'claude-opus-5-5', effort: 'high' },
    { id: 'other', kind: 'agent', model: 'gpt-6.1' },
    { id: 'pinned', kind: 'agent', model: 'gpt-6.1', engine: 'codex' },
    { id: 'empty', kind: 'agent', modelSource: 'tool' },
    { id: 'seen', kind: 'agent' },
    { id: 'old', kind: 'agent' },
    { id: 'script', kind: 'script', model: 'x' },
  ];
  const steps = [{ nodeId: 'seen', modelUsed: 'claude-haiku-4-5' }, { nodeId: 'own', modelUsed: 'anthropic/claude-opus-5.5-20260101' }];
  const by = m.stepModelByNode(graph(nodes, { runOverlay: { nodes: { own: { model: 'Claude-Opus-5-5' } } } }), 'claude', steps);
  assert.deepEqual(Object.keys(by), ['own', 'pinned', 'empty', 'seen'], 'a model of another harness was skipped at run time; an old empty step says nothing');
  assert.deepEqual(by.own, { model: 'claude-opus-5-5', effort: 'high', perRun: true }, 'the same model under its dated name is no other model');
  assert.equal(by.pinned.engine, 'codex');
  assert.match(m.stepModelPillHtml(by.own), />Opus 5\.5 · high · this run</);
  assert.match(m.stepModelPillHtml(by.empty), />Default · Claude Code decides</);
  assert.match(m.stepModelPillHtml(by.seen), />claude-haiku-4-5 · Claude Code&#39;s pick</);
  assert.match(m.stepModelPillHtml({ model: 'bridged', ranOn: 'claude-opus-5-5' }), /title="Asked for Local, ran on Opus 5\.5">Local · bridged</);
  assert.match(m.stepModelPillHtml({ model: '<b>' }), />&lt;b&gt;</);
  assert.equal(m.stepModelPillHtml(null), '');
  assert.deepEqual(m.stepModelByNode({ steps: [] }), {});
});

test('a step with no model of its own says what it runs on', () => {
  const roles = (source, model) => ({ runDefaults: { effectiveRoles: { claude: { everyday: { source, model }, deep: { source, model }, quick: { source, model } } } } });
  const row = { key: 'implement', label: 'Implementer' };
  assert.equal(modelOf().emptyStepText(row), null, 'nothing before the defaults are known');
  assert.match(modelOf(roles('worca-default', 'claude-opus-5-5')).emptyStepText(row), /^No model set: runs on Opus 5\.5 \(Worca’s default for /);
  assert.match(modelOf(roles('role', 'claude-opus-5-5')).emptyStepText(row), /^No model set: runs on your .* role \(Opus 5\.5\)$/);
  assert.match(modelOf(roles('cli-decides', '')).emptyStepText(row), /^No model set: Claude Code decides/);
  const m = modelOf(roles('role', 'claude-opus-5-5'));
  assert.equal(m.agentSummaryText(row), 'default: Opus 5.5');
  assert.equal(m.agentSummaryText({ ...row, fanOut: true, subagentModel: 'haiku' }).startsWith('default: Opus 5.5 · fan-out · subs: '), true);
  assert.equal(m.agentSummaryText({ ...row, model: 'claude-opus-5-5', engine: 'codex', askQuestions: true }), 'Opus 5.5 · default effort · on OpenAI Codex · questions');
});

test('two pages keep their own models: a step reads by the catalogue of its page', () => {
  const a = modelOf(); const b = modelOf({}, { modelById: () => null });
  assert.equal(a.graphModelLabel('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(b.graphModelLabel('claude-opus-5-5'), 'claude-opus-5-5');
  assert.equal(b.graphModelLabel(''), null);
  assert.deepEqual(a.buildNodeConfigRows({ version: 2 }, 'reg', 'cfg')[0], 'graph rows', 'a graph workflow has its own row builder');
});
