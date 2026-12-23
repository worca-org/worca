// test/node-pick.test.mjs: one agent step's model, effort and harness, picked from its layers. The first table asks
// resolveGraph, the way a run does; the rows below it ask resolveNodePick itself (src/core/node-pick.mjs) for the rules a
// graph fixture cannot show: which lookups run, and what a dropped factory default says.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { setNodeModel, setStep } from '../src/core/config.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { writeGraphWorkflow, resolveGraph } from '../src/core/workflows.mjs';

useTempHome(after);
const KEYS = ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK'];
const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const home = tmpDir('worca-node-pick-');
let reg;
before(() => {
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  reg = loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false });
});
after(() => { for (const k of KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } });
const writeUser = (obj) => { mkdirSync(join(home, '.worca-cc'), { recursive: true }); writeFileSync(join(home, '.worca-cc', 'settings.json'), JSON.stringify(obj)); };

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5';
const HAIKU = 'claude-haiku-4-5';
const GPT = 'gpt-5.5';

/** The planner between Task and End, with `config` as the template's own pick. */
const graph = (id, config) => ({ id, name: id, domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_plan', kind: 'agent', key: 'planner', x: 300, y: 0, config }, { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } }, { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_end', port: 'result' } }] });

let n = 0;
/** The planner's answer with the layers a row names: `run` (this run's pick), `project` (the step's saved pick), `legacy`
 *  (the Default workflow's pick per agent), `slot` (your step model), `tpl` (the workflow's own), `role` (your role). */
async function askGraph({ engine = 'claude', run, project, legacy, slot, tpl = {}, role, auth, ...opts }) {
  const dir = tmpDir('worca-node-pick-proj-');
  writeUser({ ...(slot ? { stepModels: { [engine]: { planner: slot } } } : {}), ...(role ? { modelRoles: { [engine]: { deep: role } } } : {}) });
  let wf = 'wf_default';
  if (legacy) await setStep(dir, 'planner', legacy);
  else { wf = `wf_np_${n += 1}`; await writeGraphWorkflow(graph(wf, tpl)); if (project) await setNodeModel(dir, wf, 'n_plan', project); }
  const r = await resolveGraph(dir, wf, reg, undefined, { engine, ...(run ? { overlay: { nodes: { n_plan: run } } } : {}),
    ...(auth ? { claudeAuth: async () => ({ state: auth }) } : {}), ...opts });
  const nc = Object.values(r.nodes).find((x) => x.key === 'planner');
  return { model: nc.model, effort: nc.effort, engine: nc.engine, source: nc.modelSource, ...(nc.pinned ? { pinned: true } : {}), ...(nc.wanted ? { wanted: nc.wanted } : {}) };
}

// [what the row shows, the layers, the answer]. `engine` is the answer's harness: 'claude' where a row leaves it out.
const TABLE = [
  ['nothing named: the default of the role the step belongs to', {}, { model: OPUS, effort: undefined, source: 'worca-default' }],
  ['the workflow\'s own pick', { tpl: { model: SONNET, effort: 'high' } }, { model: SONNET, effort: 'high', source: 'template' }],
  ['your step model over the workflow\'s, whose effort was the other model\'s', { tpl: { model: SONNET, effort: 'high' }, slot: { model: HAIKU } }, { model: HAIKU, effort: undefined, source: 'slot' }],
  ['the pick per agent over your step model', { legacy: { model: SONNET, effort: 'high' }, slot: { model: HAIKU } }, { model: SONNET, effort: 'high', source: 'legacy' }],
  ['the project\'s pick over your step model', { project: { model: OPUS, effort: 'max' }, slot: { model: HAIKU }, tpl: { model: SONNET } }, { model: OPUS, effort: 'max', source: 'project' }],
  ['this run\'s pick over the project\'s', { run: { model: SONNET }, project: { model: OPUS } }, { model: SONNET, effort: undefined, source: 'run' }],
  ['your role, only where no layer names a model', { role: { model: SONNET, effort: 'medium' } }, { model: SONNET, effort: 'medium', source: 'role' }],
  ['the workflow\'s pick over your role', { role: { model: SONNET, effort: 'medium' }, tpl: { model: HAIKU } }, { model: HAIKU, effort: undefined, source: 'template' }],
  ['a layer that names only an effort: the role\'s model at that effort', { role: { model: SONNET, effort: 'medium' }, run: { effort: 'high' } }, { model: SONNET, effort: 'high', source: 'role' }],
  ['a role that lets the tool decide: no model', { role: { cliDecides: true } }, { model: undefined, effort: undefined, source: 'cli-decides' }],
  ['the run\'s own model keeps the role out', { role: { model: SONNET }, runModel: HAIKU }, { model: undefined, effort: undefined, source: 'run-model' }],
  ['a pinned pair over every layer', { run: { model: SONNET, effort: 'low' }, agentPair: { model: HAIKU } }, { model: HAIKU, effort: undefined, source: 'pair' }],
  ['signed out: no default for the step, and nothing chosen', { auth: 'signed-out' }, { model: undefined, effort: undefined, source: null }],
  ['a model the harness does not run is dropped, and the step keeps what was wanted', { project: { model: GPT, effort: 'high' }, tpl: { model: SONNET } },
    { model: SONNET, effort: undefined, source: 'template', wanted: { model: GPT, effort: 'high', source: 'project' } }],
  ['this run\'s model the harness does not run says it was the run\'s', { run: { model: GPT }, tpl: { model: SONNET } },
    { model: SONNET, effort: undefined, source: 'template', wanted: { model: GPT, source: 'run' } }],
  ['a dropped layer under one that won never ran: nothing is wanted', { project: { model: OPUS }, tpl: { model: GPT } }, { model: OPUS, effort: undefined, source: 'project' }],
  ['a pick that names its harness runs there', { run: { model: GPT, engine: 'codex', effort: 'high' } }, { model: GPT, effort: 'high', engine: 'codex', pinned: true, source: 'run' }],
  ['a workflow pick with a harness counts as set: your step model is skipped', { tpl: { model: GPT, engine: 'codex' }, slot: { model: HAIKU } },
    { model: GPT, effort: undefined, engine: 'codex', pinned: true, source: 'template' }],
  ['an effort alone rides the pinned model in its harness\'s words', { tpl: { model: GPT, engine: 'codex' }, run: { effort: 'none' } },
    { model: GPT, effort: 'minimal', engine: 'codex', pinned: true, source: 'template' }],
  ['Codex: a Claude pick is dropped and the step takes the Codex default', { engine: 'codex', tpl: { model: SONNET } },
    { model: 'gpt-5.6-sol', effort: undefined, engine: 'codex', source: 'worca-default', wanted: { model: SONNET, source: 'template' } }],
  ['an Auto run reads only what was accepted', { ignoreProjectOverrides: true, run: { model: SONNET }, project: { model: OPUS }, slot: { model: HAIKU } }, { model: SONNET, effort: undefined, source: 'auto' }],
  ['an Auto run drops a pick for another harness', { ignoreProjectOverrides: true, run: { model: GPT, engine: 'codex' }, tpl: { model: SONNET } },
    { model: SONNET, effort: undefined, source: 'template', wanted: { model: GPT, engine: 'codex', source: 'run' } }],
];

for (const [what, layers, want] of TABLE) {
  test(`a step's pick: ${what}`, async () => { assert.deepEqual(await askGraph(layers), { engine: 'claude', ...want }); });
}

// ── resolveNodePick itself ───────────────────────────────────────────────────────────────────────────────────────────
const NO_ROLE = { pick: {}, dropped: null };
const roleHit = (pick) => ({ pick, dropped: null, raw: pick, kind: 'role' });
/** Asks the function with the lookups written down: `asked` holds every role read ('role' with, 'role-only' without
 *  Worca's default behind it) and every sign-in question, in order. */
async function pickOf({ signedOut = false, role = NO_ROLE, roleOnly = NO_ROLE, ...layers }) {
  const { resolveNodePick } = await import('../src/core/node-pick.mjs');
  const { pickOrDrop } = await import('../src/shared/graph/role-slots.mjs');
  const efforts = ['low', 'medium', 'high', 'max'];
  const env = { runs: (m) => m.startsWith('claude-'), efforts };
  const asked = [];
  const got = await resolveNodePick({
    nodeId: 'n_x', authored: 'planner', name: 'Plan', engine: 'claude', factorySource: 'default',
    owned: (sel) => pickOrDrop(sel, 'claude', { ...env, envOf: (h) => ({ runs: (m) => (h === 'codex') === m.startsWith('gpt-'), efforts }) }),
    roleFor: async ({ floor = true } = {}) => { asked.push(floor ? 'role' : 'role-only'); return floor ? role : roleOnly; },
    signedOutFor: async (id) => { asked.push(`signed out for ${id}?`); return signedOut; },
    ...layers,
  });
  return { ...got, asked };
}
const SCAN = { authored: 'workspaceScanner', name: 'Scan' };
const FACTORY = { model: SONNET, effort: 'medium', subagentModel: 'sonnet', subagentEffort: 'medium' };

test('the answer of a step nobody touched: every field is there, and the role is asked once', async () => {
  assert.deepEqual(await pickOf({ cfg: { model: SONNET, effort: 'high', maxQuestions: 2 } }), {
    model: SONNET, effort: 'high', engine: 'claude', pinned: false, wanted: null, source: 'template', modelRole: null, factoryNote: null,
    config: { model: SONNET, effort: 'high', maxQuestions: 2 }, asked: [],
  });
  const r = await pickOf({ role: roleHit({ model: HAIKU }) });
  assert.deepEqual([r.model, r.source, r.modelRole, r.asked], [HAIKU, 'role', 'deep', ['role']]);
  const floor = await pickOf({ role: { pick: { model: OPUS }, dropped: null, raw: { model: OPUS }, kind: 'worca-default' } });
  assert.deepEqual([floor.source, floor.modelRole], ['worca-default', null], 'Worca\'s default is nobody\'s role');
});

test('a pinned pair stands for every layer: a pick below it that could not run is not reported', async () => {
  const r = await pickOf({ pair: { model: OPUS }, sel: { model: GPT, effort: 'high' } });
  assert.deepEqual([r.model, r.source], [OPUS, 'pair']);
  assert.equal(r.wanted, null);
});

test('a factory default fills the step, and its sub-agent model comes back in the config', async () => {
  const cfg = { awaitAll: true };
  const r = await pickOf({ ...SCAN, cfg });
  assert.deepEqual([r.model, r.effort, r.source, r.config], [SONNET, 'medium', 'factory', { ...FACTORY, awaitAll: true }]);
  assert.deepEqual(cfg, { awaitAll: true }, 'the workflow\'s own config is not written to');
  assert.deepEqual(r.asked, ['role-only', `signed out for ${SONNET}?`]);
  assert.equal(r.factoryNote, null);
});

test('signed out: the factory default goes, and the note says what ran in its place', async () => {
  const none = await pickOf({ ...SCAN, signedOut: true, role: roleHit({ model: OPUS, effort: 'high' }) });
  assert.deepEqual([none.model, none.effort, none.config], [OPUS, 'high', {}], 'the investigators lose their default too');
  assert.deepEqual(none.factoryNote, { setting: 'workspaceScan', nodeId: 'n_x', wanted: { model: SONNET, effort: 'medium' }, used: { model: OPUS, effort: 'high' } });
  assert.deepEqual(none.wanted, { model: SONNET, effort: 'medium', source: 'default' });
  assert.deepEqual(none.asked, ['role-only', `signed out for ${SONNET}?`, 'role']);
  const onRunModel = await pickOf({ ...SCAN, signedOut: true, runModel: HAIKU });
  assert.deepEqual([onRunModel.model, onRunModel.source, onRunModel.factoryNote.used], [undefined, 'run-model', { model: HAIKU, effort: null }]);
});

test('a layer above the factory default: no role is read and no sign-in is asked, and the default still fills the config', async () => {
  for (const [layer, source] of [['sel', 'project'], ['legacy', 'legacy'], ['slot', 'slot']]) {
    const r = await pickOf({ ...SCAN, signedOut: true, [layer]: { model: OPUS } });
    assert.deepEqual([r.model, r.effort, r.source, r.asked, r.factoryNote], [OPUS, undefined, source, [], null], layer);
    assert.deepEqual(r.config, FACTORY, `${layer}: the investigators keep their default`);
  }
  const pair = await pickOf({ ...SCAN, signedOut: true, pair: { model: OPUS, effort: 'high' } });
  assert.deepEqual([pair.model, pair.effort, pair.source, pair.asked[0]], [OPUS, 'high', 'pair', undefined]);
});

test('your role beats the factory default; a role that lets the tool decide does too', async () => {
  const mine = await pickOf({ ...SCAN, roleOnly: roleHit({ model: OPUS }), role: roleHit({ model: OPUS }) });
  assert.deepEqual([mine.model, mine.source, mine.config, mine.asked], [OPUS, 'role', {}, ['role-only', 'role']]);
  const tool = { ...NO_ROLE, kind: 'cli-decides' };
  const decides = await pickOf({ ...SCAN, roleOnly: tool, role: tool });
  assert.deepEqual([decides.model, decides.source, decides.asked], [undefined, 'cli-decides', ['role-only', 'role']]);
});

test('a factory default the harness does not run is warned about on a built-in workflow only', async () => {
  const owned = () => ({ pick: {}, dropped: { model: SONNET, effort: 'medium' } });
  assert.equal((await pickOf({ ...SCAN, owned })).wanted.source, 'default');
  assert.equal((await pickOf({ ...SCAN, owned, factorySource: 'template' })).wanted.source, 'template');
});

test('the source of a merged step pick: the run where the run names the field, else the project; an Auto run says so', async () => {
  const sel = { model: OPUS };
  assert.equal((await pickOf({ sel, over: sel })).source, 'run');
  assert.equal((await pickOf({ sel })).source, 'project');
  assert.equal((await pickOf({ sel, over: sel, auto: true })).source, 'auto');
  const gone = { model: GPT, effort: 'high' };
  assert.equal((await pickOf({ sel: gone, over: { effort: 'high' } })).wanted.source, 'project', 'the model came from the project');
  assert.equal((await pickOf({ sel: gone, over: gone })).wanted.source, 'run');
});

test('an Auto run\'s workflow pick with a harness does not hide a step model', async () => {
  const cfg = { model: GPT, engine: 'codex' };
  assert.equal((await pickOf({ cfg, slot: { model: HAIKU } })).model, GPT);
  assert.equal((await pickOf({ cfg, slot: { model: HAIKU }, auto: true })).model, HAIKU);
});
