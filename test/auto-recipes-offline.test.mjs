import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { RECIPE_SHAPES, finishShape, mockShapeFor } from '../src/core/auto/recipes.mjs';
import { assembleShape } from '../src/shared/graph/assemble.mjs';
import { runGraphOffline } from './helpers/graph-run.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { registryPortsFn } from '../src/core/graph/registry-ports.mjs';
import { QUIESCENCE_WARNING } from '../src/core/graph/dataflow.mjs';
import * as builtin from '../src/core/graph/builtin-workflows.mjs';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';
import { SHIPPED_SEEDS } from '../src/core/graph/shipped-seeds.mjs';
import { _testing as executorSeam } from '../src/core/graph/executor.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { realPortsFn, realRegistryIndex, realScriptIndex } from './helpers/graph-ports.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const REG = loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false });
const SCRIPTS = realScriptIndex();
const PORTS = registryPortsFn(REG, SCRIPTS);
const tmp = (p) => tmpDir(p);
const S2 = (agent, extra = {}) => ({ agent, ...extra });

test('every recipe shape assembles and runs offline to the End card, with and without a human in the loop', { timeout: 300000 }, async () => {
  const shapes = [...RECIPE_SHAPES.map((r) => ({ id: r.id, shape: r.shape })),
    { id: 'mock:trivial', shape: mockShapeFor('demo task') },
    { id: 'mock:web', shape: mockShapeFor('Add a settings page with a toggle button in the React UI so users can switch themes in the browser.') },
    { id: 'group-member-loop', shape: { stages: [S2('planner'), { parallel: [S2('implementer'), S2('manualTestsChecklist')] }, S2('manualWebUiTesting')] } }];
  for (const { id, shape } of shapes) {
    for (const humanInLoop of [true, false]) {
      const { template, warnings } = assembleShape(finishShape(shape, REG), { registry: REG, scripts: SCRIPTS, humanInLoop });
      const last = template.wires.find((w) => w.to.port === 'result').from.node;
      assert.equal(template.nodes.find((n) => n.id === last).key, 'discardTests', `${id}: the last step`);
      assert.deepEqual(warnings.filter((w) => w.code === 'LOOP_UNWIRED'), [], `${id}: every verifier loops somewhere`);
      const r = await runGraphOffline({
        template: { ...withStandIns(template, SCRIPTS), id: `wf_${id.replace(/[^a-z0-9]/gi, '')}` }, portsFn: PORTS, registry: REG, scripts: SCRIPTS,
        projectDir: tmp('worca-auto-recipe-proj-'), pipelineDir: tmp('worca-auto-recipe-pipe-'),
        taskText: '# Task\n\nBUILD IT\n',
      });
      assert.equal(r.result, 'done', `${id} hitl=${humanInLoop}: the run resolves done`);
      assert.equal(r.state.endReached, true, `${id} hitl=${humanInLoop}: a token reached End`);
      assert.ok(!(r.state.warnings || []).includes(QUIESCENCE_WARNING), `${id} hitl=${humanInLoop}: no quiescence`);
      if (!humanInLoop) assert.ok(!template.nodes.some((n) => n.key === 'clarify'), `${id}: no clarifier when the human is out of the loop`);
    }
  }
});

const BUILT_IN = Object.values(builtin).filter((v) => Array.isArray(v?.nodes));
const SHIPPED = [...BUILT_IN, ...SEED_TEMPLATES, ...SHIPPED_SEEDS.map((s) => s.graph)];
const ISSUE = { severity: 'major', title: 'Wrong total', detail: 'The total is wrong.', location: 'src/cart.js:1' };
// Why: "No Clarify" has no wire for a web test that finds a problem, so that run dries up.
const DRIES_UP = ['wf_no-clarify'];

function reviewsThat(blockOnce) {
  executorSeam.runClaude = async (opts) => {
    const res = await runClaude(opts);
    const said = (name) => new RegExp(`^${name}: (.+)$`, 'm').exec(opts.prompt)?.[1];
    if (!said('MOCK_JSON')) return res;
    writeFileSync(said('MOCK_JSON'), JSON.stringify({ summary: 'read', issues: blockOnce && said('MOCK_CYCLE') === '1' ? [ISSUE] : [] }));
    for (const [file] of opts.prompt.matchAll(/\/[\w./-]+\.md\b/g)) if (dirname(file) === dirname(said('MOCK_JSON')) && !existsSync(file)) writeFileSync(file, '# Findings');
    return res;
  };
}

const withStandIns = (graph, scripts) => ({ ...graph, nodes: graph.nodes.map((n) => (n.kind === 'script' ? { ...n, config: { ...n.config, ...standIn(scripts[n.key]) } } : n)) });
const standIn = (script) => (script.mock ? {} : { mock: { verdict: { issues: [] },
  outputs: Object.fromEntries((script.outputs || []).filter((o) => o.type !== 'void').map((o) => [o.id, { text: '{}' }])) } });

test('every shipped workflow runs to its End card with the real agent files, also when each review blocks once', { timeout: 300000 }, async (t) => {
  t.after(() => { executorSeam.runClaude = null; });
  const [registry, scripts, portsFn] = [realRegistryIndex(), realScriptIndex(), realPortsFn()];
  registry.architect = { ...registry.architect, mockRole: undefined };
  await checkRows(SHIPPED.flatMap((shipped) => [false, true].map((blockOnce) => ({ name: `${shipped.id}, ${blockOnce ? 'each review blocks once' : 'clean reviews'}`, run: async () => {
    assert.deepEqual(validateGraph(shipped, portsFn, { allowUnplaceable: BUILT_IN.includes(shipped) }).errors, []);
    if (blockOnce && DRIES_UP.includes(shipped.id)) return;
    const template = withStandIns(shipped, scripts);
    reviewsThat(blockOnce);
    const r = await runGraphOffline({ template, portsFn, registry, scripts, projectDir: tmp('worca-shipped-proj-'), pipelineDir: tmp('worca-shipped-pipe-') });
    assert.equal(r.result, 'done', JSON.stringify(r.events.filter((e) => e.status === 'error')));
    assert.equal(r.state.endReached, true);
    assert.ok(r.state.result);
    assert.ok(!r.state.warnings.includes(QUIESCENCE_WARNING));
    const reviews = r.calls.filter((c) => c.kind === 'agent' && registry[c.key].verdict);
    if (reviews.length) assert.equal(reviews.some((c) => c.ordinal > 1), blockOnce, 'a review that blocks is asked again');
  } }))));
});
