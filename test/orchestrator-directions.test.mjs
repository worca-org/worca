import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { appendConsumption, readDirections } from '../src/core/directions.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-dir-home-');
  for (const k of ['HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true });
});

const G = {
  id: 'wf_dir_line', name: 'Directions line', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_a', kind: 'agent', key: 'planner', x: 200, y: 0, config: {} },
    { id: 'n_b', kind: 'agent', key: 'implementer', x: 400, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'task' } },
    { id: 'w2', from: { node: 'n_a', port: 'plan' }, to: { node: 'n_b', port: 'plan' } },
    { id: 'w3', from: { node: 'n_b', port: 'done' }, to: { node: 'n_end', port: 'result' } },
  ],
};

test('a direction posted during step one is delivered to step two, once', { timeout: 60000 }, async () => {
  await writeGraphWorkflow(G);
  let orch, posted;
  const producer = async (ctx) => {
    for (const p of ctx.ports.outputs || []) {
      const path = ctx.outputs?.[p.id]?.path;
      if (path && p.type !== 'void') await writeFile(path, `# ${p.id}\n`, 'utf8');
    }
    if (ctx.nodeId === 'n_a') {
      posted = await orch.direct('cut the roadmap section', 'test');
    }
    if (ctx.nodeId === 'n_b') {
      ctx.onDirectionsDelivered();
      ctx.onDirectionsDelivered();
      await appendConsumption(orch.pipeline.dir, { id: posted.id, consumedBy: ctx.executionId });
    }
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  };
  orch = createOrchestrator({
    projectDir: gitDir('dir-deliver'), workflowId: G.id, prompt: 'deck', auto: true,
    claude: { mock: true }, runners: { producer },
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);

  const parsed = await readDirections(orch.pipeline.dir);
  assert.equal(parsed.malformed, 0);
  const dels = parsed.deliveries.get(posted.id);
  assert.equal(dels.length, 1);
  assert.match(dels[0].to, /^x:n_b:/);
  assert.deepEqual(orch.getState().directions, { posted: 1, applied: 1, pending: [] });
});
