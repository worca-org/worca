import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { AUTO_KEEP } from '../src/core/workflow-revisions.mjs';

useTempHome(after);
let homeDir, srv, base, prevHome;
const JSONH = { 'Content-Type': 'application/json' };
const graphBody = (name) => ({
  version: 2, id: 'wf_api_v', name, domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 300, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_end', port: 'result' } }],
});
const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body || {}) });

before(async () => {
  homeDir = tmpDir('worca-cc-wfvapi-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_FLAGS = 'workflowTests';
  const { app } = await import('../ui/server.mjs');
  srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK; delete process.env.WORCA_FLAGS;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('a saved state that is restored comes back whole, and deleting a workflow keeps its last state', async () => {
  const { writeGraphWorkflow, readWorkflow } = await import('../src/core/workflows.mjs');
  const { listRevisions, readRevision } = await import('../src/core/workflow-revisions.mjs');
  const content = ({ name, domain, nodes, wires, canvas, codeGraph, sessions }) => ({ name, domain, nodes, wires, canvas, codeGraph, sessions });
  const body = graphBody('Whole');
  await writeGraphWorkflow({ ...body, id: 'wf_whole', domain: 'research', canvas: { x: 3, y: 4, zoom: 0.5 }, codeGraph: false, sessions: { s_k3f9a2b1: { mode: 'shared' } },
    nodes: body.nodes.map((n) => (n.id === 'n_plan' ? { ...n, label: 'Think first', config: { model: 'claude-opus-5-5', effort: 'high', promptHints: 'Never touch billing', session: 's_k3f9a2b1' } } : n)) });
  const first = content(await readWorkflow('wf_whole'));
  assert.equal(first.codeGraph, false);
  assert.equal((await post('/api/workflows', { ...graphBody('Emptied'), id: 'wf_whole' })).status, 201);
  const { revisions: [old] } = await (await fetch(`${base}/api/workflows/wf_whole/history`)).json();
  assert.equal((await post(`/api/workflows/wf_whole/history/${old.id}/restore`)).status, 200);
  assert.deepEqual(content(await readWorkflow('wf_whole')), first);

  assert.equal((await fetch(`${base}/api/workflows/wf_whole`, { method: 'DELETE' })).status, 200);
  const { domain, name, graph } = readRevision('wf_whole', listRevisions('wf_whole')[0].id);
  assert.deepEqual(content({ name, domain, ...graph }), first);
});

test('save version, edit, save again, use, restore — over HTTP; many later saves push out only the oldest drafts, never a version', async () => {
  assert.equal((await post('/api/workflows', graphBody('API versions'))).status, 201);
  let r = await post('/api/workflows/wf_api_v/versions', { note: 'First' });
  assert.equal(r.status, 201);
  let o = await r.json();
  assert.deepEqual([o.liveVersionNo, o.versions.length, o.versions[0].note], [1, 1, 'First']);
  assert.equal((await post('/api/workflows/wf_api_v/versions', {})).status, 409);

  assert.equal((await post('/api/workflows', graphBody('API versions 2'))).status, 201);
  o = await (await fetch(`${base}/api/workflows/wf_api_v/versions`)).json();
  assert.equal(o.draft.changed, true);
  r = await post('/api/workflows/wf_api_v/versions', { note: 'Renamed', use: true });
  o = await r.json();
  assert.deepEqual([o.liveVersionNo, o.versions.map((v) => v.versionNo)], [2, [2, 1]]);
  o = await (await post('/api/workflows/wf_api_v/versions/1/use')).json();
  assert.equal(o.liveVersionNo, 1);
  assert.equal((await post('/api/workflows/wf_api_v/versions/9/use')).status, 404);

  const h = await (await fetch(`${base}/api/workflows/wf_api_v/history`)).json();
  const auto = h.revisions.find((x) => x.versionNo === null);
  const one = await (await fetch(`${base}/api/workflows/wf_api_v/history/${auto.id}`)).json();
  assert.equal(one.revision.graph.nodes.length, 3);
  r = await post(`/api/workflows/wf_api_v/history/${auto.id}/restore`);
  assert.equal(r.status, 200);
  const back = await r.json();
  assert.equal(back.workflow.name, 'API versions');
  assert.equal(back.overview.liveVersionNo, 1);

  const saves = AUTO_KEEP + 5;
  for (let n = 1; n <= saves; n += 1) assert.equal((await post('/api/workflows', graphBody(`Draft ${n}`))).status, 201);
  const { revisions } = await (await fetch(`${base}/api/workflows/wf_api_v/history`)).json();
  assert.deepEqual(revisions.filter((x) => x.versionNo === null).map((x) => x.name), Array.from({ length: AUTO_KEEP }, (_, i) => `Draft ${saves - 1 - i}`));
  assert.deepEqual(revisions.filter((x) => x.versionNo !== null).map((x) => [x.versionNo, x.name]), [[2, 'API versions 2'], [1, 'API versions']]);
  assert.equal((await (await fetch(`${base}/api/workflows/wf_api_v?use=live`)).json()).name, 'API versions', 'the version in use still opens');
});

test('GET /api/workflows/:id is the draft; ?use=live is what new runs use (the version in use)', async () => {
  const body = { ...graphBody('Live read'), id: 'wf_api_live' };
  assert.equal((await post('/api/workflows', body)).status, 201);
  assert.equal((await post('/api/workflows/wf_api_live/versions', {})).status, 201);
  assert.equal((await post('/api/workflows', { ...body, name: 'Live read (draft)' })).status, 201);
  const draft = await (await fetch(`${base}/api/workflows/wf_api_live`)).json();
  assert.deepEqual([draft.name, draft.versionNo], ['Live read (draft)', null]);
  const live = await (await fetch(`${base}/api/workflows/wf_api_live?use=live`)).json();
  assert.deepEqual([live.name, live.versionNo], ['Live read', 1]);
  assert.equal((await fetch(`${base}/api/workflows/wf_api_live?use=draft`).then((r) => r.json())).name, 'Live read (draft)');
  assert.equal((await fetch(`${base}/api/workflows/wf_none?use=live`)).status, 404);
});

