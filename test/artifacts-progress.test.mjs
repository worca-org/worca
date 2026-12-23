// test/artifacts-progress.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { readRunProgress } from '../src/core/artifacts.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

test('readRunProgress aggregates a run and returns null for an unknown one', async () => {
  await checkRows([
    { name: 'readRunProgress aggregates phase/status/phases/tasks/extras', run: async () => {
      const { id } = await seedPipeline(process.cwd(), { title: 'A', status: 'done', phase: 'review' });
      const p = await readRunProgress(id);
      assert.equal(p.runId, id);
      assert.equal(p.status, 'done');
      assert.ok(Array.isArray(p.phases));
      assert.ok(Array.isArray(p.tasks));
      assert.ok(p.clarify && Array.isArray(p.reviews) && Array.isArray(p.stepQuestions));
    } },
    { name: 'readRunProgress returns null for an unknown run', run: async () => {
      assert.equal(await readRunProgress('deadbeef'), null);
    } },
  ]);
});

test('listRunSteps returns the steps readPipelineStateById carries', async () => {
  const { id } = await seedPipeline(process.cwd(), {
    title: 'S', status: 'done',
    steps: [{ key: 'x:n_a:1', nodeId: 'n_a', executionId: 'x:n_a:1', status: 'done', cycle: 1, startedAt: '2026-01-01T00:00:00.000Z', agentKey: 'planner', kind: 'agent' }],
  });
  const { readPipelineStateById } = await import('../src/core/artifacts.mjs');
  const { listRunSteps } = await import('../src/core/artifacts.mjs');
  const steps = listRunSteps(id);
  assert.ok(steps.length >= 1);
  assert.deepEqual(steps, (await readPipelineStateById(id)).steps);
  assert.deepEqual(listRunSteps('deadbeef'), []);
});
