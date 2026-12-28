import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';

import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let homeDir, srv, base, prevHome;
const dirs = [];
const JSONH = { 'Content-Type': 'application/json' };
const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });

before(async () => {
  homeDir = tmpDir('worca-cc-shareapi-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true });
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

test('POST /api/workflows/import-json with script commands: dryRun 200 lists them and writes nothing; 409 until acceptScripts:true (a string is not a confirmation); then 201 carrying scriptNodes', async () => {
  const exported = await (await fetch(`${base}/api/workflows/wf_default/json`)).json();
  const withShell = { ...exported, name: 'API Shell',
    nodes: [...exported.nodes, { id: 'n_sh', kind: 'script', key: 'shell', x: 900, y: 300, config: { params: { command: 'npm run lint' },
      ports: { inputs: [{ id: 'in', type: 'md', required: false }], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'shell-cycle{cycle}.md' }] } } }],
    wires: [...exported.wires, { id: 'w_sh', from: { node: 'n_task', port: 'task' }, to: { node: 'n_sh', port: 'in' } }] };
  const dry = await post('/api/workflows/import-json', { workflow: withShell, dryRun: true });
  const d = await dry.json();
  const refused = await post('/api/workflows/import-json', { workflow: withShell });
  const refusal = await refused.json();
  const stringAccept = await post('/api/workflows/import-json', { workflow: withShell, acceptScripts: 'true' });
  const list = await (await fetch(`${base}/api/workflows`)).json();
  const real = await post('/api/workflows/import-json', { workflow: withShell, acceptScripts: true });
  const r = await real.json();
  await checkRows([
    { name: 'POST /api/workflows/import-json refuses script commands with 409 + the commands until acceptScripts:true (P10)', run: () => {
      assert.equal(refused.status, 409);
      assert.equal(refusal.code, 'SCRIPTS_UNCONFIRMED');
      assert.deepEqual(refusal.scriptNodes.map((n) => [n.nodeId, n.params.command]), [['n_sh', 'npm run lint']]);
      assert.equal(stringAccept.status, 409, 'a string is not a confirmation');
      assert.equal(list.workflows.some((w) => w.name === 'API Shell'), false, 'a refused import writes nothing');
      assert.equal(real.status, 201);
      assert.equal(r.workflow.name, 'API Shell');
    } },
    { name: 'POST /api/workflows/import-json: dryRun answers 200 with scriptNodes and writes nothing; the real import carries them too', run: () => {
      assert.equal(dry.status, 200);
      assert.deepEqual(d.scriptNodes.map((n) => [n.nodeId, n.displayName, n.runtime, n.params.command]), [['n_sh', 'Shell', 'shell', 'npm run lint']]);
      assert.equal(d.requestedName, 'API Shell');
      assert.equal('workflow' in d, false);
      assert.equal(list.workflows.some((w) => w.name === 'API Shell'), false, 'a dry run writes nothing');
      assert.equal(real.status, 201);
      assert.equal(r.workflow.name, 'API Shell');
      assert.deepEqual(r.scriptNodes.map((n) => n.nodeId), ['n_sh']);
    } },
  ]);
});

test('models saved as the defaults of a workflow change the model fields of the steps they name, and nothing else of the workflow', async () => {
  const { writeGraphWorkflow, writeWorkflow } = await import('../src/core/workflows.mjs');
  const { getDb } = await import('../src/core/db.mjs');
  const saveDefaults = async (id, defaults) => {
    const res = await fetch(`${base}/api/workflows/${id}/defaults`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ defaults }) });
    assert.equal(res.status, 200, await res.text());
  };
  const stored = (id) => {
    const { updated_at: _at, ...row } = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(id);
    return { ...row, steps: JSON.parse(row.steps), feedbacks: JSON.parse(row.feedbacks), graph: JSON.parse(row.graph || 'null') };
  };
  const MODELS = { model: 'claude-opus-5-5', effort: 'high', fanOut: true, askQuestions: true, subagentModel: 'opus' };
  const RULES = { promptHints: 'Never touch the billing code', approval: true, awaitAll: true, roleReview: { security: { effort: 'high' } }, timeLimitMinutes: 30, idleLimitMinutes: 5,
    maxQuestions: 3, verdictOptional: true, extraInputs: [{ id: 'notes', type: 'md' }], session: 's_k3f9a2b1', fieldOfALaterVersion: { a: 1 } };
  const agent = (id, key, x) => ({ id, kind: 'agent', key, x, y: 7, label: `My ${key}`, config: { ...MODELS, ...RULES } });
  const graph = await writeGraphWorkflow({ name: 'With rules', domain: 'coding', canvas: { x: 3, y: 4, zoom: 0.5 }, codeGraph: false,
    sessions: [{ id: 's_k3f9a2b1', name: 'Shared' }],
    nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, agent('n_plan', 'planner', 200), agent('n_impl', 'implementer', 400),
      { id: 'n_sh', kind: 'script', key: 'shell', x: 500, y: 0, config: { params: { command: 'npm test' }, timeoutMs: 60000 } }, { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} }],
    wires: [{ id: 'w1', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_impl', port: 'plan' }, config: { maxCycles: 4, onExhausted: 'gate' } }] });
  const steps = await writeWorkflow({ name: 'Old with rules', domain: 'coding', feedbacks: [{ id: 'fb1', from: 'b', to: 'a', maxCycles: 2 }],
    steps: [[{ id: 'a', key: 'planner', defaults: MODELS, ...RULES }, { id: 'b', key: 'reviewer', defaults: MODELS, ...RULES }]] });

  const SAVES = [
    { model: 'claude-sonnet-5-5', effort: 'medium', fanOut: false, askQuestions: false, subagentModel: 'sonnet' },
    { model: 'claude-sonnet-5-5' },
    {},
  ];
  for (const next of SAVES) {
    const say = JSON.stringify(next);
    let was = stored(graph.id);
    await saveDefaults(graph.id, { n_plan: next });
    assert.deepEqual(stored(graph.id), { ...was, graph: { ...was.graph, nodes: was.graph.nodes.map((n) => (n.id === 'n_plan' ? { ...n, config: { ...RULES, ...next } } : n)) } }, say);
    assert.deepEqual(stored(graph.id).graph.nodes.find((n) => n.id === 'n_impl').config, { ...MODELS, ...RULES }, `${say}: the step it does not name`);

    was = stored(steps.id);
    await saveDefaults(steps.id, { a: next });
    const [[a, b]] = was.steps;
    const { defaults: _old, ...bare } = a;
    assert.deepEqual(stored(steps.id), { ...was, steps: [[Object.keys(next).length ? { ...bare, defaults: next } : bare, b]] }, `${say}, a workflow of the old kind`);
  }

  const onCodex = { model: 'gpt-5.5', engine: 'codex' };
  await saveDefaults(graph.id, { n_plan: onCodex });
  await saveDefaults(graph.id, { n_plan: { model: 'gpt-5.5', effort: 'high' } });
  assert.deepEqual(stored(graph.id).graph.nodes.find((n) => n.id === 'n_plan').config, { ...RULES, ...onCodex, effort: 'high' }, 'another effort for the same model leaves the harness it runs on');
});
