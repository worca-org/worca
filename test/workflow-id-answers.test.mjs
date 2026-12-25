// test/workflow-id-answers.test.mjs
// Places that behave differently for one of Worca's own workflows, asked with every id: each built-in, a saved
// workflow, an id nobody knows, and none. A row names the ids that get another answer than the rest, so a new built-in
// workflow, or a capability given to the wrong one, shows here. A place that needs more set up (a proposal card, a live
// scan, a page) is asked in its own feature's test.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { checkRows } from './helpers/rows.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { RESERVED_WORKFLOW_IDS } from '../src/core/graph/builtin-workflows.mjs';
import { readConfig, resetWorkflowConfig, setStep } from '../src/core/config.mjs';
import { validateMemoryScope } from '../src/core/memory-sync.mjs';
import { runOnboarded } from '../src/core/project-registry.mjs';
import { OVERLAY_ERRORS, overlayWorkflowRefusal } from '../src/core/run-overlay.mjs';
import { completeSnapshot } from '../src/core/run-presets-check.mjs';
import { firedWorkflowRefusal } from '../src/core/run-sequence-prepare.mjs';
import { summarizeRequest } from '../src/core/scheduler.mjs';
import { projectKey } from '../src/core/store.mjs';
import { resolveGraph, workflowNeedsRepo, writeGraphWorkflow } from '../src/core/workflows.mjs';
import { createScanStarter } from '../src/core/workspace-map/start.mjs';
import { runBodyFromCard } from '../src/shared/run-card-body.mjs';
import { presetWorkflowName } from '../ui/public/run-presets-names.mjs';
import { runSetupModel } from '../ui/public/run-setup-view.mjs';
import { defragRowWords } from '../ui/public/scheduled-runs/schedule-words.mjs';
import { canUseAsExample } from '../ui/public/workflows/test-dialogs.mjs';

useTempHome(after);
const project = tmpDir('worca-cc-workflow-ids-');
const registry = loadAgentRegistry();
const PICK = 'claude-haiku-4-5';
const SAVED = 'wf_mine';
// A list of one id is what a request body can hold in its place: it names no workflow.
const IDS = [...RESERVED_WORKFLOW_IDS, SAVED, 'wf_gone', '', undefined, null, ['wf_auto']];

before(async () => {
  await writeGraphWorkflow({ id: SAVED, name: 'Mine', version: 2,
    nodes: [{ id: 'n_task', kind: 'task' }, { id: 'n_plan', kind: 'agent', key: 'planner' }, { id: 'n_end', kind: 'end' }],
    wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
      { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_end', port: 'result' } }] });
});

/** One row: `ask(id)` answers `rest` for every id, but for the ones `by` names; `none` in it stands for no id at all. */
const row = (name, ask, rest, by) => ({ name, run: async () => {
  for (const id of Object.keys(by)) assert.ok(id === 'none' || IDS.includes(id), `${id} is asked`);
  const keyOf = (id) => (typeof id === 'string' || id == null ? id || 'none' : '');
  const got = [];
  for (const id of IDS) got.push([JSON.stringify(id), await ask(id)]);
  assert.deepEqual(got, IDS.map((id) => [JSON.stringify(id), Object.hasOwn(by, keyOf(id)) ? by[keyOf(id)] : rest]));
} });

const NEEDS_SCOPE = 'the Memory defragment workflow needs memoryScope ("global" or "project")';
const SCAN_REFUSED = 'the workspace scan starts from the Workspaces view';
const NO_SCOPE = 'memoryScope is only valid with the Memory defragment workflow (wf_memory_defrag)';

test('a start: what each workflow refuses, takes and asks for', async () => {
  await checkRows([
    row('a run of a sequence', firedWorkflowRefusal, null,
      { wf_workspace_scan: SCAN_REFUSED, wf_workspace_resynth: SCAN_REFUSED, wf_memory_defrag: NEEDS_SCOPE }),
    row('a run without a memory scope', (workflowId) => validateMemoryScope({ workflowId }), null, { wf_memory_defrag: NEEDS_SCOPE }),
    row('a run with a memory scope', (workflowId) => validateMemoryScope({ workflowId, memoryScope: 'global' }), NO_SCOPE, { wf_memory_defrag: null }),
    row('agent picks for one run', (id) => overlayWorkflowRefusal({ id }), null, { wf_auto: OVERLAY_ERRORS.auto }),
    row('the picks a preset keeps', (workflowId) => {
      const setup = { workflowId };
      return completeSnapshot(setup, { nodes: { n_plan: { kind: 'agent', model: PICK, effort: 'low' } } }) === setup;
    }, false, { wf_auto: true }),
    row('the memory scope a chat card sends', (workflowId) => runBodyFromCard({ workflowId, memoryScope: 'global', brief: 'x', projectDir: project }).memoryScope,
      undefined, { wf_memory_defrag: 'global' }),
    row('the title a scan is started with', async (workflowId) => {
      let title = null;
      const starter = createScanStarter({ runs: new Map(), listModels: async () => [], mockMode: () => true,
        startRun: async ({ body }) => { title = body.title; return { status: 200, body: { runId: 'r1' } }; } });
      await starter.start({ id: 'wks-ids-00000000', name: 'Shop', projectPaths: [project], rescan: true, workflowId });
      return title;
    }, 'Workspace scan: Shop', { wf_workspace_resynth: 'Workspace partial re-scan: Shop' }),
  ]);
});

test('the steps of a workflow: who has some before the run, and whose take the older settings per role', async () => {
  await setStep(project, 'planner', { model: PICK });
  const graph = async (id) => { try { return (await resolveGraph(project, id, registry)).nodes; } catch (e) { return e.message; } };
  await checkRows([
    row('the graph read before the run', async (id) => /decided per run/.test(await graph(id)), false, { wf_auto: true }),
    row('a code repository is needed', (id) => workflowNeedsRepo(id, { registry }), false, { wf_default: true, wf_lean_build: true, wf_pr_fix: true }),
    row('the planner runs on the model set for its role', async (id) => (await graph(id)).n_plan?.model === PICK, false, { wf_default: true }),
    row('a reset clears the settings per role', async (id) => {
      await setStep(project, 'planner', { model: PICK });
      await resetWorkflowConfig(project, id).catch(() => { /* no id: refused */ });
      return (await readConfig(project)).steps.planner?.model !== PICK;
    }, false, { wf_default: true }),
  ]);
});

test('a paused run whose workspace does not exist can only go on when it is the scan that creates it', async () => {
  const onboarded = async (workflowId) => {
    const { id } = await seedPipeline(project, { title: 'paused', status: 'interrupted', resumePoint: { version: 2, workflowId } });
    return runOnboarded({ id, project_key: projectKey(project), target: 'workspace', workspace_key: 'wks-new-00000000',
      workspace_meta: JSON.stringify({ projects: [{ projectKey: projectKey(project), projectDir: project }] }) });
  };
  await checkRows([row('it can be resumed', onboarded, false, { wf_workspace_scan: true })]);
});

test('on screen: what each workflow is called, and what is offered for its runs', async () => {
  const setupRow = (workflowId) => runSetupModel({ workflowId }, {}).rows.find((r) => r.label === 'Workflow')?.value ?? null;
  await checkRows([
    row('Run setup, before the run has a graph', setupRow, null, { wf_auto: 'Auto workflow' }),
    row('a preset, while the workflow list is not known', (id) => presetWorkflowName(id, null)?.text ?? null, null,
      { wf_auto: 'Auto workflow', wf_default: 'Default', none: 'Default' }),
    row('Use as test example', (templateId) => canUseAsExample({ flag: true, noProject: true, status: 'done', templateId }), true, { wf_auto: false, none: false }),
    row('a schedule row', (workflowId) => defragRowWords({ workflowId, memoryScope: 'global' }), '', { wf_memory_defrag: 'Defragments global memory' }),
  ]);
});

test('a start that names no workflow runs Default', async () => {
  for (const none of ['', undefined, null]) {
    assert.equal(summarizeRequest({ workflowId: none }).workflowId, 'wf_default');
    assert.equal(runBodyFromCard({ workflowId: none, brief: 'x', projectDir: project }).workflowId, 'wf_default');
  }
});
