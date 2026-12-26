import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';

process.env.WORCA_FLAGS = 'workflowTests';
useTempHome(after);
const { createOrchestrator } = await import('../src/core/orchestrator.mjs');
const { normalizeShape, assembleShape } = await import('../src/shared/graph/assemble.mjs');
const { writeGraphWorkflow } = await import('../src/core/workflows.mjs');
const { createVersion, useVersion } = await import('../src/core/workflow-versions.mjs');
const { autoCandidates, findEquivalentWorkflow } = await import('../src/core/auto/match.mjs');
const { loadAgentRegistry } = await import('../src/core/agent-registry.mjs');

let sandboxHome;
const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-wfv-auto-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  delete process.env.WORCA_FLAGS;
  await rm(sandboxHome, { recursive: true, force: true });
});

const S = (agent, extra = {}) => ({ agent, ...extra });
const TWIN = { name: 'Versioned twin', taskKind: 'prompt', stages: [S('planner'), S('reviewer')] };
const REG = () => loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false });

async function versionedTwin() {
  const built = assembleShape(normalizeShape(TWIN), { registry: REG(), humanInLoop: false });
  await writeGraphWorkflow({ ...built.template, id: 'wf_twin', name: 'Twin', domain: 'coding' });
  await createVersion('wf_twin');
  const draft = structuredClone(built.template);
  draft.nodes.push({ id: 'n_extra', kind: 'agent', key: 'implementer', x: 900, y: 0, config: {} });
  await writeGraphWorkflow({ ...draft, id: 'wf_twin', name: 'Twin (draft)', domain: 'coding' });
  return built;
}

let built;
before(async () => { built = await versionedTwin(); });

test('autoCandidates offers a versioned row as its version in use, not its draft', async () => {
  const twin = (await autoCandidates()).find((c) => c.id === 'wf_twin');
  assert.deepEqual([twin.versionNo, twin.name, twin.nodes.length], [1, 'Twin', built.template.nodes.length]);
  assert.equal(findEquivalentWorkflow(built.template, await autoCandidates())?.candidate.id, 'wf_twin');
});

test('an Auto run reuses the twin the version in use is, runs that version and records it (D8)', { timeout: 120000 }, async () => {
  const classify = async () => ({ shape: normalizeShape(TWIN), warnings: [], costUsd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, attempts: 1, model: null });
  const orch = createOrchestrator({ projectDir: gitDir('wfv-auto'), workflowId: 'wf_auto', prompt: 'Build the thing, carefully.', claude: { mock: true }, humanInLoop: false, classify });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const st = orch.getState();
  assert.deepEqual([st.stepper.auto.via, st.stepper.auto.workflowId], ['reused', 'wf_twin']);
  assert.deepEqual(st.stepper.workflowVersion, { no: 1 });
  assert.equal(st.stepper.template.name, 'Twin');
  assert.equal(st.stepper.graph.nodes.some((n) => n.id === 'n_extra'), false, 'the draft-only step does not run');
});

test('a version put in use while the proposal is open does not change what the person accepted', { timeout: 120000 }, async () => {
  const classify = async () => ({ shape: normalizeShape(TWIN), warnings: [], costUsd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, attempts: 1, model: null });
  const orch = createOrchestrator({ projectDir: gitDir('wfv-auto-late'), workflowId: 'wf_auto', prompt: 'Build the thing, carefully.', claude: { mock: true }, humanInLoop: true, classify });
  orch.on('question', async (q) => {
    if (q.kind !== 'workflow') return setImmediate(() => orch.answer(q.id, { answers: [] }));
    useVersion('wf_twin', (await createVersion('wf_twin')).versionNo);
    orch.answer(q.id, { decision: 'accept', name: q.workflow.name, nodes: {} });
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const { stepper } = orch.getState();
  assert.deepEqual([stepper.auto.workflowId, stepper.workflowVersion], ['wf_twin', { no: 1 }]);
  assert.equal(stepper.graph.nodes.some((n) => n.id === 'n_extra'), false);
});
