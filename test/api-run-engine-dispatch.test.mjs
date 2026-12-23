// test/api-run-engine-dispatch.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestratorFor, EngineRetiredError } from '../src/core/engine-select.mjs';
import { GraphOrchestrator } from '../src/core/orchestrator.mjs';

useTempHome(after);

test('a v2 resume point and a fresh run both get the graph engine', async () => {
  const o = await createOrchestratorFor({
    projectDir: process.cwd(), claude: { mock: true },
    resume: { row: { id: 'p', status: 'paused' }, resumePoint: { version: 2 }, steps: [] },
  });
  assert.ok(o instanceof GraphOrchestrator);
  const fresh = await createOrchestratorFor({ projectDir: process.cwd(), workflowId: 'wf_whatever', claude: { mock: true } });
  assert.ok(fresh instanceof GraphOrchestrator, 'building it does not ask that the workflow exists');
  assert.deepEqual([o.engine, fresh.engine], ['graph', 'graph']);
});

test('a v1 resume point is refused with a 409, not silently re-run on the graph engine', async () => {
  await assert.rejects(
    () => createOrchestratorFor({
      projectDir: process.cwd(), claude: { mock: true },
      resume: { row: { id: 'p', status: 'paused' }, resumePoint: { version: 1, kind: 'node' }, steps: [] },
    }),
    EngineRetiredError,
  );
});
