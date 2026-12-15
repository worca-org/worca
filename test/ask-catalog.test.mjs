// test/ask-catalog.test.mjs
// P1/T9: the static catalog behind the system prompt and list_projects /
// list_workflows (ask-worca-design.md §6.1 catalog.mjs, D9).
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { createAskModels, defaultAskPrefs } from '../src/core/ask/models.mjs';
import { settingsFile } from '../src/core/settings.mjs';
import { suggestionModel } from '../src/core/ask/suggest.mjs';
import { defaultWorkflowDeps } from '../src/core/ask/workflow-deps.mjs';
import { createCatalog, shapeWorkflow, buildCatalog, shapeAgents, planningPair, catalogPlanning } from '../src/core/ask/catalog.mjs';
import { GRAPH_DEFAULT_WORKFLOW } from '../src/core/workflows.mjs';
import { addProject } from '../src/core/projects.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);
// settings.json lives under $HOME/.worca-cc: askEngine / runEngine / enginesOff are user keys, so HOME is a scratch dir too.
const prevHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK, BROKER: process.env.WORCA_BROKER_URL };
const scratchHome = tmpDir('worca-ask-catalog-home-');
process.env.HOME = scratchHome; process.env.USERPROFILE = scratchHome; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
delete process.env.WORCA_BROKER_URL;
after(() => {
  for (const [k, v] of [['HOME', prevHome.HOME], ['USERPROFILE', prevHome.USERPROFILE], ['WORCA_TEST_ALLOW_HOME_FALLBACK', prevHome.ALLOW], ['WORCA_BROKER_URL', prevHome.BROKER]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmSync(scratchHome, { recursive: true, force: true });
});
const writeUser = (settings) => { mkdirSync(dirname(settingsFile()), { recursive: true }); writeFileSync(settingsFile(), JSON.stringify(settings)); };
beforeEach(() => writeUser({}));

const REGISTRY = {
  planner: { key: 'planner', displayName: 'Planner', description: 'Writes the plan' },
  reviewer: { key: 'reviewer', displayName: 'Reviewer', description: '' },
};
const TPL = {
  id: 'wf_review', name: 'Review only', version: 1, domain: 'coding', origin: 'plugin:qa',
  steps: [[{ id: 'n1', key: 'planner', defaults: { model: 'x' } }], [{ id: 'n2', key: 'reviewer' }, { id: 'n3', key: 'ghost' }]],
  feedbacks: [{ id: 'fb1', from: 'n2', to: 'n1', maxCycles: 3 }],
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};

test('buildCatalog/shapeWorkflow: contract shape, wf_default first once, names fall back to keys (incl. a throwing registry)', async () => {
  await checkRows([
    { name: 'shapeWorkflow: groups preserved, registry names, unknown key falls back to the key, extras dropped', run: async () => {
      assert.deepEqual(shapeWorkflow(TPL, REGISTRY), {
        id: 'wf_review', name: 'Review only', domain: 'coding', origin: 'plugin:qa',
        steps: [
          [{ nodeId: 'n1', key: 'planner', displayName: 'Planner', description: 'Writes the plan' }],
          [{ nodeId: 'n2', key: 'reviewer', displayName: 'Reviewer', description: '' },
           { nodeId: 'n3', key: 'ghost', displayName: 'ghost', description: '' }],
        ],
        feedbacks: [{ id: 'fb1', from: 'n2', to: 'n1' }],
      });
      assert.equal(shapeWorkflow(GRAPH_DEFAULT_WORKFLOW, {}).origin, null, 'wf_default has no origin key');
      assert.equal(shapeWorkflow({ id: 'x', name: 'x', steps: null, feedbacks: undefined }, {}).steps.length, 0);
      assert.equal(shapeWorkflow({ id: 'x', name: 'x' }, {}).domain, 'general');
      assert.equal(shapeWorkflow({ id: 'x', name: 'x', origin: '' }, {}).origin, '', 'only null/undefined become null');
    } },
    { name: 'buildCatalog: injected readers, wf_default first and never duplicated, shapes exactly as the contract', run: async () => {
      const srcKeys = ['a-00000001', 'b-00000002'];
      const { buildCatalog: build } = createCatalog({
        listProjects: async () => [{ key: 'demo-00000001', name: 'Demo', path: '/p/demo', exists: true }, { key: 'gone-00000002', name: 'Gone', path: '/p/gone', exists: false }],
        listWorkspaces: async () => [{ id: 'wks-team-0000abcd', name: 'Team', description: '', projectPaths: ['/p/a', '/p/b'], projectKeys: srcKeys, exists: [true, true] }],
        listWorkflows: async () => [TPL, { ...GRAPH_DEFAULT_WORKFLOW, name: 'Shadow' }],
        loadAgentRegistry: () => REGISTRY,
      });
      const cat = await build();
      assert.deepEqual(cat.projects, [{ key: 'demo-00000001', name: 'Demo', path: '/p/demo' }, { key: 'gone-00000002', name: 'Gone', path: '/p/gone' }]);
      assert.deepEqual(cat.workspaces, [{ id: 'wks-team-0000abcd', name: 'Team', projectKeys: ['a-00000001', 'b-00000002'] }]);
      assert.notEqual(cat.workspaces[0].projectKeys, srcKeys, 'projectKeys is copied, never aliased to the reader\'s array');
      assert.deepEqual(cat.workflows.map((w) => w.id), ['wf_default', 'wf_lean_build', 'wf_memory_defrag', 'wf_review'], 'built-ins first, a stored twin of a built-in id is dropped');
      assert.equal(cat.workflows[0].name, 'Default');
      assert.equal(cat.workflows[0].steps.length, 5);
      assert.equal(cat.workflows[0].steps[1][0].key, 'planner');
      assert.equal(cat.workflows[0].steps[1][0].displayName, 'Planner');
      assert.equal(cat.workflows[1].id, 'wf_lean_build');
      assert.equal(cat.workflows[2].id, 'wf_memory_defrag');
    } },
    // 07-4 reach (p8): the chat's list of workflows, from the seeded rows, holds exactly one "Shaper": the new one.
    { name: 'buildCatalog (real readers): exactly one workflow named Shaper, id wf_plans; no old Shaper id', run: async () => {
      const cat = await buildCatalog();
      assert.deepEqual(cat.workflows.filter((w) => w.name === 'Shaper').map((w) => w.id), ['wf_plans']);
      assert.ok(!cat.workflows.some((w) => /^wf_shape(_|$)/.test(w.id)), cat.workflows.map((w) => w.id).join(', '));
    } },
    { name: 'buildCatalog survives a throwing registry loader (names fall back to keys)', run: async () => {
      const { buildCatalog: build } = createCatalog({
        listProjects: async () => [], listWorkspaces: async () => [], listWorkflows: async () => [],
        loadAgentRegistry: () => { throw new Error('boom'); },
      });
      const cat = await build();
      assert.equal(cat.workflows[0].steps[0][0].displayName, 'clarify');
    } },
  ]);
});

test('bound buildCatalog on a temp home: empty registry lists, wf_default with real agent names', async () => {
  const cat = await buildCatalog();
  assert.deepEqual(cat.projects, []);
  assert.deepEqual(cat.workspaces, []);
  assert.equal(cat.workflows[0].id, 'wf_default');
  for (const group of cat.workflows[0].steps) {
    for (const n of group) assert.ok(typeof n.displayName === 'string' && n.displayName.length > 0, `${n.key} has a display name`);
  }
});

test('placeable agents: sorted, flags, selfLoop rule; non-placeable/port-less skipped', async () => {
  await checkRows([
    { name: 'buildCatalog exposes the placeable coding agents as `agents` (key, name, purpose, ports, flags), sorted by key; selfLoop follows the assembler', run: async () => {
      const cat = await createCatalog({ listProjects: async () => [], listWorkspaces: async () => [], listWorkflows: async () => [] }).buildCatalog();
      assert.ok(Array.isArray(cat.agents) && cat.agents.length >= 5);
      assert.deepEqual(cat.agents.map((a) => a.key), [...cat.agents.map((a) => a.key)].sort(), 'sorted by key');
      for (const a of cat.agents) {
        assert.deepEqual(Object.keys(a).sort(), ['asksQuestions', 'clarifier', 'displayName', 'fanOut', 'inputs', 'key', 'outputs', 'purpose', 'selfLoop', 'verifier']);
        assert.equal(typeof a.inputs, 'string'); assert.equal(typeof a.outputs, 'string');
      }
      assert.ok(cat.agents.some((a) => a.verifier), 'a verdict-bearing agent is flagged');
      // Measured at af39f7bd over the real registry: the refiner (revise:md loop input, revise:md/blocking output) is the ONLY
      // self-looper. The planner has a revise:md loop input too, but its plan:md output is when:always — the assembler
      // (BAD_SELF_LOOP) refuses a planner self-loop, so the prompt must not advertise one (PD27, v4).
      assert.deepEqual(cat.agents.filter((a) => a.selfLoop).map((a) => a.key), ['refiner'], 'selfLoop = a when:blocking output whose type a loop input accepts');
    } },
    { name: 'shapeAgents: selfLoop needs a BLOCKING output whose type a loop input accepts (any matches everything); non-placeable / port-less entries are skipped', run: async () => {
      // v5: every entry carries `domain: 'coding'` — shapeAgents asks agentVocabulary for the coding domain, and its
      // domainOk filter (classify.mjs:64) drops entries whose domain is not coding/shared/general. Measured: without the
      // field the whole fixture is filtered out and shapeAgents(reg) is [] (v4's fixture was red).
      const reg = {
        a: { key: 'a', displayName: 'A', description: 'd', domain: 'coding', inputs: [{ id: 'in', type: 'md', required: true }, { id: 'again', type: 'md', loop: true }], outputs: [{ id: 'out', type: 'md', when: 'always' }] },
        b: { key: 'b', displayName: 'B', description: 'd', domain: 'coding', inputs: [{ id: 'again', type: 'md', loop: true }], outputs: [{ id: 'fix', type: 'md', when: 'blocking' }, { id: 'ok', type: 'void', when: 'clean' }], verdict: {} },
        c: { key: 'c', displayName: 'C', description: 'd', domain: 'coding', inputs: [{ id: 'again', type: 'any', loop: true }], outputs: [{ id: 'fix', type: 'json', when: 'blocking' }], verdict: {} },
        d: { key: 'd', displayName: 'D', description: 'd', domain: 'coding', inputs: [{ id: 'again', type: 'md', loop: true }], outputs: [{ id: 'fix', type: 'json', when: 'blocking' }], verdict: {} },
        e: { key: 'e', displayName: 'E', description: 'd', domain: 'coding', placeable: false, inputs: [], outputs: [] },
        f: { key: 'f', displayName: 'F', description: 'd', domain: 'coding' },
      };
      assert.deepEqual(shapeAgents(reg).map((a) => [a.key, a.selfLoop, a.verifier]), [['a', false, false], ['b', true, true], ['c', true, true], ['d', false, true]]);
    } },
  ]);
});

test('shapeAgents({ all: true }): every placeable agent of every domain, uncapped; workspace-only, non-placeable and port-less skipped', () => {
  const reg = Object.fromEntries(Array.from({ length: 40 }, (_, i) => {
    const key = `a${String(i).padStart(2, '0')}`;
    return [key, { key, displayName: key.toUpperCase(), description: 'd', domain: i % 2 ? 'presentation' : 'research',
      inputs: [{ id: 'in', type: 'md' }], outputs: [{ id: 'out', type: 'md' }] }];
  }));
  reg.ws = { key: 'ws', displayName: 'WS', domain: 'coding', scope: 'workspace-only', inputs: [], outputs: [] };
  reg.np = { key: 'np', displayName: 'NP', domain: 'coding', placeable: false, inputs: [], outputs: [] };
  reg.nil = { key: 'nil', displayName: 'Nil', domain: 'coding' };
  const all = shapeAgents(reg, { all: true });
  assert.equal(all.length, 40, 'no domain filter, no 32 cap');
  assert.deepEqual(all.map((a) => a.key), Object.keys(reg).filter((k) => /^a\d\d$/.test(k)).sort());
  assert.deepEqual(shapeAgents(reg), [], 'the default (Auto\'s vocabulary) still keeps to coding / shared / general');
});

test('buildCatalog carries allAgents beside agents: the Workflows chat\'s placeable set (presentation agents included)', async () => {
  const cat = await createCatalog({ listProjects: async () => [], listWorkspaces: async () => [], listWorkflows: async () => [] }).buildCatalog();
  const keys = cat.allAgents.map((a) => a.key);
  assert.ok(keys.includes('deckBuilder') && keys.includes('planner'));
  assert.ok(cat.agents.every((a) => keys.includes(a.key)), 'agents is a subset');
  assert.equal(cat.agents.some((a) => a.key === 'deckBuilder'), false, 'agents stays Auto\'s coding vocabulary');
});

// Moved from test/ask-catalog-shape.test.mjs (deleted with the old Shaper): the only pin of catalog.mjs's takesPlan.
test('takesPlan rides only a workflow whose Task step seeds the plan store', async () => {
  const graph = (seed) => ({
    id: seed ? 'wf_takes' : 'wf_plain', name: seed ? 'Takes' : 'Plain', version: 2, domain: 'coding',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: seed ? { planStoreSeed: true } : {} },
      { id: 'n_end', kind: 'end', x: 100, y: 0, config: {} },
    ],
    wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_end', port: 'result' } }],
  });
  assert.equal(shapeWorkflow(graph(true)).takesPlan, true);
  assert.equal('takesPlan' in shapeWorkflow(graph(false)), false, 'absent, never false, when it does not take a plan');
  // planStoreSeed on a non-task node, or a string flag, does not count (workflowTakesPlan reads the graph only).
  const off = graph(false);
  assert.equal('takesPlan' in shapeWorkflow({ ...off, nodes: [...off.nodes, { id: 'n_x', kind: 'end', x: 0, y: 0, config: { planStoreSeed: true } }] }), false);
  assert.equal('takesPlan' in shapeWorkflow({ ...off, nodes: [{ ...off.nodes[0], config: { planStoreSeed: 'true' } }, off.nodes[1]] }), false);
  // A v1 row (steps, no graph) never carries it.
  assert.equal('takesPlan' in shapeWorkflow({ id: 'wf_v1', name: 'Old', steps: [], feedbacks: [] }), false);

  const cat = await createCatalog({ listProjects: async () => [], listWorkspaces: async () => [],
    listWorkflows: async () => [graph(true), graph(false)], loadAgentRegistry: () => ({}) }).buildCatalog();
  const by = Object.fromEntries(cat.workflows.map((w) => [w.id, w]));
  assert.equal(by.wf_takes.takesPlan, true);
  for (const id of ['wf_default', 'wf_lean_build', 'wf_memory_defrag', 'wf_plain']) {
    assert.equal('takesPlan' in by[id], false, id);
  }
});

// Chat flow C16: the chat finds a workflow that writes plans by its mark (a node whose port writes the plan index), never
// by its id or name; and "plans first" needs one that writes plans and one that takes a plan.
const SWEEPER = { key: 'sweeper', displayName: 'Sweeper', description: '', inputs: [{ id: 'task', type: 'md' }],
  outputs: [{ id: 'index', type: 'json', filename: 'plans.json' }] };
const WRITER = { key: 'writer', displayName: 'Writer', description: '', inputs: [{ id: 'task', type: 'md' }],
  outputs: [{ id: 'plan', type: 'md', filename: 'plan.md' }] };
const planGraph = (id, key, { seed = false } = {}) => ({
  id, name: id, version: 2, domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: seed ? { planStoreSeed: true } : {} },
    { id: 'n_a', kind: 'agent', key, x: 100, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 200, y: 0, config: {} },
  ],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'task' } }],
});

test('leavesPlans rides only a workflow with a step that writes the plan index (absent, never false)', async () => {
  const registry = { sweeper: SWEEPER, writer: WRITER };
  assert.equal(shapeWorkflow(planGraph('wf_sweep', 'sweeper'), registry).leavesPlans, true);
  assert.equal('leavesPlans' in shapeWorkflow(planGraph('wf_write', 'writer'), registry), false, 'another file name');
  assert.equal('leavesPlans' in shapeWorkflow(planGraph('wf_sweep', 'sweeper'), {}), false, 'an agent the registry does not know');
  assert.equal('leavesPlans' in shapeWorkflow({ id: 'wf_v1', name: 'Old', steps: [], feedbacks: [] }, registry), false, 'a v1 row');
  // The real registry: the shipped planning workflow carries the mark, the build workflow takes a plan instead.
  const { loadAgentRegistry } = await import('../src/core/agent-registry.mjs');
  const { GRAPH_SHAPER_WORKFLOW } = await import('../src/core/graph/shaper-workflow.mjs');
  const { GRAPH_BUILD_PLAN_WORKFLOW } = await import('../src/core/graph/build-plan-workflow.mjs');
  const real = loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false });
  assert.equal(shapeWorkflow(GRAPH_SHAPER_WORKFLOW, real).leavesPlans, true);
  const build = shapeWorkflow(GRAPH_BUILD_PLAN_WORKFLOW, real);
  assert.deepEqual([build.takesPlan, 'leavesPlans' in build], [true, false]);
});

test('planningPair: the first workflow that writes plans and the first that takes a plan, or null', () => {
  const wf = (id, mark = {}) => ({ id, name: `Name ${id}`, ...mark });
  assert.deepEqual(planningPair({ workflows: [wf('wf_a'), wf('wf_b', { takesPlan: true }), wf('wf_c', { leavesPlans: true }),
    wf('wf_d', { leavesPlans: true }), wf('wf_e', { takesPlan: true })] }),
  { planning: { id: 'wf_c', name: 'Name wf_c' }, build: { id: 'wf_b', name: 'Name wf_b' } });
  assert.equal(planningPair({ workflows: [wf('wf_c', { leavesPlans: true })] }), null, 'nothing takes a plan');
  assert.equal(planningPair({ workflows: [wf('wf_b', { takesPlan: true })] }), null, 'nothing writes plans');
  assert.equal(planningPair({ workflows: [wf('wf_c', { leavesPlans: 'yes' }), wf('wf_b', { takesPlan: true })] }), null, 'only a true mark');
  for (const bad of [null, {}, { workflows: 'x' }]) assert.equal(planningPair(bad), null);
});

test('catalogPlanning: leaves reads the registry\'s ports; possible asks the catalog for both marks', async () => {
  const p = catalogPlanning({ loadAgentRegistry: () => ({ sweeper: SWEEPER, writer: WRITER }),
    buildCatalog: async () => ({ workflows: [{ id: 'wf_x', name: 'X', leavesPlans: true }, { id: 'wf_y', name: 'Y', takesPlan: true }] }) });
  assert.equal(p.leaves(planGraph('wf_sweep', 'sweeper')), true);
  assert.equal(p.leaves(planGraph('wf_write', 'writer')), false);
  assert.equal(p.leaves(null), false);
  assert.equal(await p.possible(), true);
  const none = catalogPlanning({ loadAgentRegistry: () => { throw new Error('no registry'); },
    buildCatalog: async () => ({ workflows: [{ id: 'wf_y', name: 'Y', takesPlan: true }] }) });
  assert.equal(none.leaves(planGraph('wf_sweep', 'sweeper')), false, 'a registry that cannot be read leaves nothing');
  assert.equal(await none.possible(), false);
  assert.equal(await catalogPlanning({ buildCatalog: async () => { throw new Error('db gone'); } }).possible(), false, 'never throws');
  // On a temp home the seeded workflows hold both: plans first is possible.
  assert.equal(await catalogPlanning().possible(), true);
});

// ---- the Ask model catalog follows the default harness and never falls back past an off one ------------------------------
const ROWS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium', 'high'], custom: false, hasEnv: false },
  { id: 'gpt-5.5', label: 'GPT-5.5', efforts: ['low', 'high'], custom: false, hasEnv: false, engine: 'codex' },
];
// The real defaultAskPrefs (it reads the settings above); every engine "installed" and lockable.
const mkModels = (extra = {}) => createAskModels({ listModels: async () => ROWS, pluginModels: () => [], secretStatus: () => [], effortless: () => new Set(),
  askPrefs: defaultAskPrefs, warmAuth: async () => 'ok', codexAvailable: () => true, notInstalled: () => null, ...extra });

test('askCatalog: askEngine unset follows the default harness (I5: Claude when nothing is set)', async () => {
  let cat = await mkModels().askCatalog();
  assert.equal(cat.askEngine, 'claude');
  assert.equal('askEngineRefusal' in cat, false);
  writeUser({ runEngine: 'codex' });
  cat = await mkModels().askCatalog();
  assert.equal(cat.askEngine, 'codex', 'unset askEngine = the default harness');
  assert.deepEqual(cat.default, cat.defaults.codex);
  writeUser({ runEngine: 'codex', askEngine: 'claude' });
  assert.equal((await mkModels().askCatalog()).askEngine, 'claude', 'a set askEngine wins');
  assert.equal(defaultAskPrefs([]).engine, 'claude');
  writeUser({ runEngine: 'codex' });
  assert.equal(defaultAskPrefs([]).engine, 'codex');
});

test('askCatalog: a harness that is off is not runnable, Claude included — no rows, no default', async () => {
  writeUser({ runEngine: 'codex', enginesOff: ['claude'], askEngine: 'codex' });
  const cat = await mkModels().askCatalog();
  assert.ok(!cat.models.some((m) => !m.engine), 'no Claude rows while Claude is off');
  assert.ok(cat.models.some((m) => m.engine === 'codex'));
  assert.equal(cat.defaults.claude, null);
  assert.equal(cat.askEngine, 'codex');
  writeUser({ enginesOff: ['codex'] });
  const off = await mkModels().askCatalog();
  assert.ok(!off.models.some((m) => m.engine === 'codex'), 'no Codex rows while Codex is off');
  assert.ok(off.models.some((m) => !m.engine));
});

test('askCatalog: an Ask engine that is not installed or has no model is refused "not ready", never moved to another engine (I1)', async () => {
  writeUser({ runEngine: 'codex' });
  const cat = await mkModels({ notInstalled: (e) => (e === 'codex' ? 'Codex CLI not found' : null) }).askCatalog();
  assert.equal(cat.askEngine, 'codex', 'the default harness stays named');
  assert.equal(cat.askEngineRefusal.code, 'engine-cannot');
  assert.equal(cat.askEngineRefusal.engine, 'codex');
  assert.equal(cat.askEngineRefusal.message, 'Codex CLI not found', 'the engine\'s own not-installed reason');
  assert.equal(cat.default, null);
  writeUser({ askEngine: 'codex' });
  const picked = await mkModels({ notInstalled: (e) => (e === 'codex' ? 'Codex CLI not found' : null) }).askCatalog();
  assert.equal(picked.askEngine, 'codex', 'a hand-picked engine is not swapped either');
  assert.equal(picked.askEngineRefusal.code, 'engine-cannot');
  writeUser({});
  assert.equal('askEngineRefusal' in await mkModels({ notInstalled: (e) => (e === 'codex' ? 'x' : null) }).askCatalog(), false, 'an unused engine that is not installed says nothing');
});

test('askCatalog: a refusal says why: the engine is not installed, or it has no model for Chat yet', async () => {
  writeUser({ runEngine: 'opencode' });
  const none = await mkModels({ notInstalled: () => null }).askCatalog();
  assert.equal(none.askEngine, 'opencode');
  assert.equal(none.askEngineRefusal.engine, 'opencode');
  assert.match(none.askEngineRefusal.message, /OpenCode has no model for Chat yet\. Add one/);
  const missing = await mkModels({ notInstalled: (e) => (e === 'opencode' ? 'OpenCode is not installed: opencode was not found.' : null) }).askCatalog();
  assert.equal(missing.askEngineRefusal.message, 'OpenCode is not installed: opencode was not found.');
});

test('askCatalog: an Ask engine that is off gives askEngineRefusal and no fallback (I1, I2)', async () => {
  writeUser({ askEngine: 'codex', enginesOff: ['codex'] });
  const cat = await mkModels().askCatalog();
  assert.equal(cat.askEngineRefusal.code, 'engine-off');
  assert.equal(cat.askEngineRefusal.engine, 'codex');
  assert.match(cat.askEngineRefusal.message, /OpenAI Codex is off\. Turn it on in Models/);
  assert.equal(cat.askEngine, 'codex', 'the engine asked for stays named; nothing else is picked');
  assert.equal(cat.default, null);
  // a resolved default that is off (mixed layers) is refused, never moved to another harness (I3)
  writeUser({ runEngine: 'codex', enginesOff: ['codex'] });
  const mixed = await mkModels().askCatalog();
  assert.equal(mixed.askEngineRefusal.engine, 'codex');
  assert.equal(mixed.default, null);
});

// ---- the suggestion and classifier calls drop their `|| 'claude'` default ---------------------------------------------------
const OWNERS = (id) => (/^claude-/.test(id) ? ['claude'] : /^gpt-/.test(id) ? ['codex'] : null);
const SUG = { owners: OWNERS, claudeAuth: 'signed-in', roles: {}, ready: () => true };

test('suggestionModel: no engine follows the default harness; an off engine gives no suggestion (I2)', () => {
  assert.equal(suggestionModel(undefined, SUG), 'claude-haiku-5-5', 'unset = Claude');
  writeUser({ runEngine: 'codex' });
  assert.match(suggestionModel(undefined, SUG), /^gpt-/, 'the default harness, not Claude');
  assert.match(suggestionModel('codex', SUG), /^gpt-/);
  writeUser({ runEngine: 'codex', enginesOff: ['claude'] });
  assert.equal(suggestionModel('claude', SUG), null, 'Claude is off: no call');
  writeUser({ enginesOff: ['codex'] });
  assert.equal(suggestionModel(undefined, SUG), 'claude-haiku-5-5');
  assert.equal(suggestionModel('codex', SUG), null, 'a thread already on an off engine gets none');
  writeUser({ runEngine: 'codex', enginesOff: ['codex'] });
  assert.equal(suggestionModel(undefined, SUG), null, 'an off default is refused, never moved to Claude (I3)');
});

test('workflow propose (task mode): an off chat engine is refused with its reason before any classifier call', async () => {
  const seen = [];
  const pk = (await addProject({ name: 'offchat', path: tmpDir('worca-offchat-') })).find((p) => p.name === 'offchat').key;
  const classify = async (input) => { seen.push(input); throw new Error('stop'); };
  writeUser({ runEngine: 'codex', enginesOff: ['claude'] });
  // env {} is a Claude chat (only a locked-down chat names its engine)
  await assert.rejects(defaultWorkflowDeps({ classify, env: {} }).workflow.propose({ mode: 'task', task: 'Fix a typo', projectKey: pk }), /Claude Code is off\. Turn it on in Models/);
  writeUser({ enginesOff: ['codex'] });
  await assert.rejects(defaultWorkflowDeps({ classify, env: { WORCA_ASK_ENGINE: 'codex' } }).workflow.propose({ mode: 'task', task: 'Fix a typo', projectKey: pk }), /OpenAI Codex is off/);
  assert.equal(seen.length, 0, 'no classifier ran');
  writeUser({});
  await assert.rejects(defaultWorkflowDeps({ classify, env: {} }).workflow.propose({ mode: 'task', task: 'x', projectKey: 'nope' }), /unknown projectKey/, 'engines on: the usual path');
});
