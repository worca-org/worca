import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { listSubAgents, upsertSubAgent, writeState, createPipeline, readPipeline, readPipelineForResume } from '../src/core/artifacts.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

test('the execution ledger round-trips through pipeline_steps + pipelines.outcome, and the last word on a sub-agent wipes nothing known about it', async () => {
  const dir = tmpDir('worca-cc-ledger-');
  const p = await createPipeline(dir, { promptText: 'x', sourceType: 'prompt' });
  const live = {
    id: p.id, projectDir: dir, status: 'done', phase: 'implement', cycle: 2,
    engine: 2, endReached: true, result: { type: 'md', path: '/tmp/plan.md' },
    warnings: ['w1'], wireDeliveries: { w9: 2 },
    tokens: { 'n_impl.done': { seq: 7, type: 'void', path: null, firedAt: 't' } },
    progressFacts: { tasks: { n_impl: 8 }, reviews: { n_review: { pass: 2, blocking: 1 } } },
    steps: [{
      key: 'x:n_impl:2', executionId: 'x:n_impl:2', nodeId: 'n_impl', kind: 'cycle',
      ordinal: 2, cycle: 2, agentKey: 'implementer', phase: 'implementer', stepIndex: null,
      status: 'done', startedAt: 'a', updatedAt: 'b', endedAt: 'c', activeMs: 10,
      runningSince: null, costUsd: 0.5, trigger: { wireIds: ['w9'], freshPorts: ['fix'] },
      result: null,
    }, {
      key: 'x:n_impl:2:p1t1', executionId: 'x:n_impl:2:p1t1', nodeId: 'n_impl', kind: 'task',
      ordinal: 2, cycle: 2, agentKey: 'implementer', phase: 'implementer', stepIndex: null,
      status: 'done', activeMs: 3, runningSince: null, costUsd: 0.1,
      trigger: { wireIds: [], freshPorts: [] },
      taskId: 't1', parentExecutionId: 'x:n_impl:2', title: 'Add schema', phaseOrdinal: 1, taskIndex: 1, taskTotal: 2,
    }],
    subAgents: [],
  };
  await writeState(p.dir, live);

  const { state } = await readPipeline(dir, p.id);
  const row = state.steps.find((r) => r.key === 'x:n_impl:2');
  assert.equal(row.executionId, 'x:n_impl:2');
  assert.equal(row.kind, 'cycle');
  assert.equal(row.ordinal, 2);
  assert.equal(row.agentKey, 'implementer');
  assert.equal(row.endedAt, 'c');
  assert.deepEqual(row.trigger, { wireIds: ['w9'], freshPorts: ['fix'] });
  assert.equal(row.stepIndex, undefined, 'v2 rows carry no stepIndex');
  const slice = state.steps.find((r) => r.key === 'x:n_impl:2:p1t1');
  assert.equal(slice.kind, 'task');
  assert.equal(slice.taskId, 't1');
  assert.equal(slice.parentExecutionId, 'x:n_impl:2');
  assert.equal(slice.title, 'Add schema');
  assert.equal(slice.phaseOrdinal, 1);
  assert.equal(slice.taskIndex, 1);
  assert.equal(slice.taskTotal, 2);
  assert.equal(state.engine, 2);
  assert.equal(state.endReached, true);
  assert.deepEqual(state.result, { type: 'md', path: '/tmp/plan.md' });
  assert.deepEqual(state.warnings, ['w1']);
  assert.deepEqual(state.wireDeliveries, { w9: 2 });
  assert.deepEqual(state.tokens, { 'n_impl.done': { seq: 7, type: 'void', path: null, firedAt: 't' } });
  assert.deepEqual(state.progressFacts, live.progressFacts);
  assert.deepEqual(state.active, []);
  assert.equal(state.gate, null);
  const saved = readPipelineForResume(p.id);
  assert.equal(saved.steps.find((r) => r.key === 'x:n_impl:2').executionId, 'x:n_impl:2');

  const helper = {
    id: 'toolu_1', label: 'Read the docs', nodeId: 'n_impl', stepIndex: 1, cycle: 2, stepKey: 'x:n_impl:2', status: 'running', startedAt: 'a', finishedAt: 'c', durationMs: 9, tokens: 1200,
    costUsd: 0.25, uiPhase: 'implement', skills: ['tdd'], subagentType: 'Explore', graphifyCount: 3, runModel: 'claude-sonnet-5',
  };
  upsertSubAgent(p.id, helper);
  assert.deepEqual(listSubAgents(p.id), [helper]);
  upsertSubAgent(p.id, { id: helper.id, status: 'finished' });
  assert.deepEqual(listSubAgents(p.id), [{ ...helper, status: 'finished' }]);
});

