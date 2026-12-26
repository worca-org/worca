import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { readWorkflow } from '../src/core/workflows.mjs';
import { RESERVED_WORKFLOW_IDS, AUTO_WORKFLOW_ID } from '../src/core/graph/builtin-workflows.mjs';
import { BUILD_PLAN_WORKFLOW_ID } from '../src/core/graph/build-plan-workflow.mjs';
import { SHAPER_WORKFLOW_ID } from '../src/core/graph/shaper-workflow.mjs';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';
import { GRAPH_PRESENTATION_WORKFLOW } from '../src/core/graph/presentation-workflow.mjs';
import { GRAPH_ARCHITECTURE_WORKFLOW } from '../src/core/graph/architecture-workflow.mjs';
import { GRAPH_PROMO_VIDEO_WORKFLOW } from '../src/core/graph/promo-video-workflow.mjs';
import { nodeTimeLimits } from '../src/core/graph/executor.mjs';

useTempHome(after);

const MODEL_RE = /claude-|\bsonnet\b|\bopus\b|\bhaiku\b/i;
const ALLOW = new Set(['wf_lean_build/n_plan/subagentModel']);

function* walk(value, path) {
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    yield [`${path}/${k}`, k, v];
    yield* walk(v, `${path}/${k}`);
  }
}

test('no built-in agent config names a model or an effort (Lean\'s planner sub-agent alias excepted)', async () => {
  const ids = [...RESERVED_WORKFLOW_IDS.filter((id) => id !== AUTO_WORKFLOW_ID), BUILD_PLAN_WORKFLOW_ID, SHAPER_WORKFLOW_ID];
  const hits = [];
  let agents = 0;
  for (const id of ids) {
    const wf = await readWorkflow(id);
    assert.ok(wf && Array.isArray(wf.nodes), id);
    for (const n of wf.nodes.filter((x) => x.kind === 'agent')) {
      agents += 1;
      for (const [path, key, v] of walk(n.config, `${id}/${n.id}`)) {
        const at = path.replace(/\/roleReview\/roles\/\d+/, '/roleReview/roles');
        if (ALLOW.has(at)) continue;
        if (key === 'model' || key === 'effort') hits.push(`${path}: a ${key} key`);
        else if (typeof v === 'string' && MODEL_RE.test(v)) hits.push(`${path}: "${v}"`);
      }
    }
  }
  assert.ok(agents > 20, `walked ${agents} agent nodes`);
  assert.deepEqual(hits, [], hits.join('\n'));
  const lean = (await readWorkflow('wf_lean_build')).nodes.find((n) => n.id === 'n_plan');
  assert.equal(lean.config.subagentModel, 'sonnet', 'the allow-entry is still the one pin');
});

test('no built-in workflow agent node carries a time or idle limit (#1646, R-qa-10)', async () => {
  const ids = [...RESERVED_WORKFLOW_IDS.filter((id) => id !== AUTO_WORKFLOW_ID), BUILD_PLAN_WORKFLOW_ID, SHAPER_WORKFLOW_ID];
  const graphs = [...await Promise.all(ids.map((id) => readWorkflow(id))), ...SEED_TEMPLATES, GRAPH_PRESENTATION_WORKFLOW,
    GRAPH_ARCHITECTURE_WORKFLOW, GRAPH_PROMO_VIDEO_WORKFLOW];
  let agents = 0;
  const hits = [];
  for (const wf of graphs) {
    for (const n of wf.nodes.filter((x) => x.kind === 'agent')) {
      agents += 1;
      for (const k of ['timeLimitMinutes', 'idleLimitMinutes']) if (n.config && k in n.config) hits.push(`${wf.id}/${n.id}: ${k}`);
    }
  }
  assert.ok(agents > 30, `walked ${agents} agent nodes`);
  assert.deepEqual(hits, [], hits.join('\n'));
});

test('R-po-4: a Default workflow run with untouched settings has no node limit anywhere', async () => {
  const wf = await readWorkflow('wf_default');
  const agents = wf.nodes.filter((n) => n.kind === 'agent');
  assert.ok(agents.length > 0);
  for (const node of agents) assert.deepEqual(nodeTimeLimits({ node, template: wf }), { wallMs: null, idleMs: null }, node.id);
});
