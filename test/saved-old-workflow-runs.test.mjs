import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { _testing } from '../src/core/graph/executor.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { DEFAULT_PERSPECTIVES } from '../src/shared/review/perspectives.mjs';

useTempHome(after);

const COPY = JSON.parse(readFileSync(new URL('./fixtures/old-shaper/saved-copy.json', import.meta.url), 'utf8'));

let sandboxHome;
const prevEnv = {};
const ENV = ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK'];
before(async () => {
  sandboxHome = tmpDir('worca-saved-old-wf-home-');
  for (const k of ENV) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
afterEach(() => { _testing.runClaude = null; });
after(async () => {
  for (const k of ENV) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test('a workflow saved by an old version runs to done, asks for no plan approval, and its role reviews run', async () => {
  const { id } = await writeGraphWorkflow({ ...COPY });
  assert.equal(id, 'wf_mine_1');
  const orch = createOrchestrator({ projectDir: gitDir('saved-old-wf'), workflowId: id, prompt: 'demo', claude: { mock: true } });
  const asked = [];
  orch.on('question', (q) => {
    asked.push(q.kind);
    setImmediate(() => orch.answer(q.id, q.kind === 'plan' ? { decision: 'stop' } : q.kind === 'gate' ? { decision: 'continue' } : { answers: [] }));
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.ok(!asked.includes('plan'), `no plan ask (asked: ${asked.join(', ')})`);
  const snap = orch._graphSnapshot;

  const rounds = orch.state.roleReviews?.rounds || [];
  const plan = rounds.filter((r) => r.node === 'n_roles');
  assert.equal(plan.length, 1, 'one plan review round');
  const keys = plan[0].roles.map((r) => r.key);
  for (const k of ['product', 'qa']) assert.ok(keys.includes(k), `${k} reviewed`);
  assert.deepEqual([...keys].sort(), [...DEFAULT_PERSPECTIVES].sort());
  assert.ok(snap.execs.some((e) => e.nodeId === 'n_impl' && e.status === 'done'), 'the implementer ran past the old approval');
});
