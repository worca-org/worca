import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

test('_log, _artifact and _ask echo executionId/wireId attribution only when given', async () => {
  await checkRows([
    { name: '_log carries executionId and _artifact carries the node attribution', run: () => {
      const orch = createOrchestrator({ projectDir: process.cwd() });
      const logs = [];
      const arts = [];
      orch.on('log', (e) => logs.push(e));
      orch.on('artifact', (e) => arts.push(e));

      orch._log('planner', 'info', 'hello', { nodeId: 'n_plan', executionId: 'x:n_plan:2', cycle: 2 });
      assert.equal(logs[0].nodeId, 'n_plan');
      assert.equal(logs[0].executionId, 'x:n_plan:2');
      assert.equal(logs[0].cycle, 2);

      orch._log('planner', 'info', 'plain', null);
      assert.equal(logs[1].executionId, undefined, 'no attr => no executionId key');

      orch._artifact('plan', '/tmp/p.md', { nodeId: 'n_plan', executionId: 'x:n_plan:2', port: 'plan' });
      assert.deepEqual(arts[0], { kind: 'plan', path: '/tmp/p.md', nodeId: 'n_plan', executionId: 'x:n_plan:2', port: 'plan' });

      orch._artifact('plan', '/tmp/q.md');
      assert.deepEqual(arts[1], { kind: 'plan', path: '/tmp/q.md' }, '2-arg call stays byte-identical');
    } },
    { name: '_ask echoes wireId/executionId on the question event, and only when given', run: async () => {
      const orch = createOrchestrator({ projectDir: process.cwd(), auto: true });
      const qs = [];
      orch.on('question', (q) => qs.push(q));
      const a = await orch._ask({ id: 'gate-w9-3', kind: 'gate', wireId: 'w9', executionId: 'x:n_rev:3', issues: [] });
      assert.deepEqual(a, { decision: 'continue' }, 'auto mode answers a gate with continue');
      assert.equal(qs[0].wireId, 'w9');
      assert.equal(qs[0].executionId, 'x:n_rev:3');
      await orch._ask({ id: 'q1', kind: 'gate', issues: [] });
      assert.ok(!('wireId' in qs[1]) && !('executionId' in qs[1]), 'v1 payload is byte-identical');
    } },
  ]);
});

test('_ask freezes EVERY running execution, and never resurrects one that ended mid-prompt', async () => {
  const orch = createOrchestrator({ projectDir: process.cwd() });
  const t0 = Date.now() - 50;
  orch.state.steps.push(
    { key: 'x:n_a:1', phase: 'a', cycle: 1, status: 'start', activeMs: 0, runningSince: t0 },
    { key: 'x:n_b:1', phase: 'b', cycle: 1, status: 'start', activeMs: 0, runningSince: t0 },
  );
  const [a, b] = orch.state.steps;
  const pending = orch._ask({ id: 'q-both', kind: 'gate', issues: [] });
  assert.equal(a.runningSince, null, 'A frozen');
  assert.equal(b.runningSince, null, 'B frozen too — not just the first row found');
  assert.ok(a.activeMs > 0 && b.activeMs > 0, 'both clocks folded their elapsed run');

  b.status = 'done';
  assert.equal(orch.answer('q-both', { decision: 'continue' }), true);
  await pending;

  assert.notEqual(a.runningSince, null, 'A resumed: it is still running');
  assert.equal(b.runningSince, null, 'a step that ended mid-prompt is NOT resurrected');
});
