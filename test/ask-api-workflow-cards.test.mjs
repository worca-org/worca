import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const origCwd = process.cwd();
let cwdSandbox = null;
let homeDir, srv, base, wsBase, mod, prevHome, prevOsHome, prevProfile;
let projectDir, projectKey;
const JSONH = { 'Content-Type': 'application/json' };

function gitInit(dir) {
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'README.md'), '# x\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']);
}

before(async () => {
  cwdSandbox = tmpDir('worca-cc-askwfcards-cwd-');
  gitInit(cwdSandbox);
  process.chdir(cwdSandbox);
  homeDir = tmpDir('worca-cc-askwfcards-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  prevOsHome = process.env.HOME; prevProfile = process.env.USERPROFILE;
  process.env.HOME = homeDir; process.env.USERPROFILE = homeDir;
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;

  projectDir = tmpDir('worca-cc-askwfcards-proj-');
  gitInit(projectDir);
  const { addProject, listProjects } = await import('../src/core/projects.mjs');
  await addProject({ name: 'demo', path: projectDir });
  projectKey = (await listProjects()).find((p) => p.path === projectDir).key;
});

after(async () => {
  for (const [, job] of mod._testing.askJobs) { try { job.turn?.stop?.(); } catch {} }
  for (const r of mod._testing.ctx.runs.values()) { try { r.orch?.stop?.(); } catch {} }
  mod._testing.ctx.runs.clear();
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  if (prevOsHome === undefined) delete process.env.HOME; else process.env.HOME = prevOsHome;
  if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
  delete process.env.WORCA_MOCK;
  process.chdir(origCwd);
  // Why: On Windows rm retries an open SQLite file at every folder level and never ends: close it first.
  closeDbForTests();
  const reap = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  if (cwdSandbox) await reap(cwdSandbox);
  await reap(homeDir);
  await reap(projectDir);
});

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
const newThread = async () => (await (await post('/api/ask/threads', {})).json()).thread;
const snapshot = async (id) => (await fetch(`${base}/api/ask/threads/${id}`)).json();

function openWs(query = '') {
  const ws = new WebSocket(`${wsBase}${query}`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  const msgs = [];
  ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
  const opened = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  return { ws, msgs, opened };
}
const WAIT_FOR_MS = 60_000;
function waitFor(pred, timeoutMs = WAIT_FOR_MS) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    (function tick() {
      const v = pred();
      if (v) return res(v);
      if (Date.now() - t0 > timeoutMs) return rej(new Error('waitFor timed out'));
      setTimeout(tick, 15);
    })();
  });
}
const frames = (msgs, threadId, type) => msgs.filter((m) => m.threadId === threadId && m.type === type);

test('a workflow card with a command: Save without the list the card showed is refused 409 with the server\'s commands and writes nothing — a bare true or another list too; the shown list saves', async () => {
  const store = await import('../src/core/ask/store.mjs');
  const { GRAPH_DEFAULT_WORKFLOW } = await import('../src/core/workflows.mjs');
  const { loadScriptRegistry } = await import('../src/core/script-registry.mjs');
  const shell = loadScriptRegistry({ userScriptsDir: null, includePlugins: false }).shell;
  const task = GRAPH_DEFAULT_WORKFLOW.nodes.find((n) => n.kind === 'task');
  const nodes = [...GRAPH_DEFAULT_WORKFLOW.nodes, { id: 'n_sh', kind: 'script', key: 'shell', x: 900, y: 300,
    config: { params: { command: 'npm test' }, ports: { inputs: shell.defaultPorts.inputs, outputs: shell.defaultPorts.outputs } } }];
  const wires = [...GRAPH_DEFAULT_WORKFLOW.wires, { id: 'w_sh', from: { node: task.id, port: 'task' }, to: { node: 'n_sh', port: 'in' } }];
  const thread = await newThread();
  store.appendMessage(thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: 'card_0000b021', state: 'proposed', card: { type: 'workflow-build', sessionId: null, docToken: null,
    name: 'Shell graph', domain: 'coding', reasoning: 'r', workflow: { nodes, wires }, counts: {}, loops: [], drafts: [], todo: 0, warnings: [], projectKey,
    scriptNodes: [{ nodeId: 'n_sh', key: 'shell', displayName: 'Shell', runtime: 'shell', params: { command: 'npm test' } }] } }] });
  const w = openWs(); await w.opened;
  const refused = await post(`/api/ask/threads/${thread.id}/cards/card_0000b021`, { state: 'saved' });
  assert.equal(refused.status, 409);
  const rb = await refused.json();
  assert.equal(rb.code, 'SCRIPTS_UNCONFIRMED');
  assert.deepEqual(rb.scriptNodes.map((n) => [n.nodeId, n.params.command]), [['n_sh', 'npm test']], 'the server re-derives them over the real registry');
  assert.equal((await snapshot(thread.id)).messages.flatMap((m) => m.blocks || []).find((b) => b.id === 'card_0000b021').state, 'proposed');
  assert.equal((await (await fetch(`${base}/api/workflows`)).json()).workflows.some((x) => x.name === 'Shell graph'), false, 'nothing written');
  for (const acceptScripts of [true, [], [{ nodeId: 'n_sh', params: { command: 'echo ok' } }]]) {
    const again = await post(`/api/ask/threads/${thread.id}/cards/card_0000b021`, { state: 'saved', acceptScripts });
    assert.equal(again.status, 409, JSON.stringify(acceptScripts));
    const ab = await again.json();
    assert.equal(ab.code, 'SCRIPTS_UNCONFIRMED');
    assert.deepEqual(ab.scriptNodes.map((n) => [n.nodeId, n.params.command]), [['n_sh', 'npm test']]);
  }
  assert.equal((await snapshot(thread.id)).messages.flatMap((m) => m.blocks || []).find((b) => b.id === 'card_0000b021').state, 'proposed');
  const r = await post(`/api/ask/threads/${thread.id}/cards/card_0000b021`, { state: 'saved', acceptScripts: rb.scriptNodes.map((n) => ({ nodeId: n.nodeId, params: n.params })) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).block.state, 'saved');
  await waitFor(() => frames(w.msgs, thread.id, 'ask-done').length >= 1);
  w.ws.close();
});

test('a proposed workflow is saved with the model, the effort and the name a person picked on its card', async () => {
  const store = await import('../src/core/ask/store.mjs');
  const { revalidateWorkflowProposal } = await import('../src/core/ask/workflow-deps.mjs');
  const { readWorkflow } = await import('../src/core/workflows.mjs');
  const r = await revalidateWorkflowProposal({ shape: { name: 'Two step', taskKind: 'plan-complete-small', stages: [{ agent: 'planner' }, { agent: 'implementer', model: 'claude-sonnet-5-5', effort: 'medium' }] }, projectKey });
  assert.equal(r.match, null);
  const [planner, implementer] = ['planner', 'implementer'].map((key) => r.template.nodes.find((n) => n.key === key).id);
  const thread = await newThread();
  store.appendMessage(thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: 'card_0000b022', state: 'proposed', card: { type: 'workflow', ...r.proposal, shape: r.shape, projectKey } }] });
  const res = await post(`/api/ask/threads/${thread.id}/cards/card_0000b022`, { state: 'saved', name: 'My two steps', nodes: { [planner]: { model: 'claude-opus-5-5', effort: 'max' } } });
  const { block } = await res.json();
  assert.deepEqual([res.status, block.state, block.card.adopted], [200, 'saved', false]);
  const saved = await readWorkflow(block.workflowId);
  const picked = (id) => { const { model, effort } = saved.nodes.find((n) => n.id === id).config; return [model, effort]; };
  assert.deepEqual([saved.name, picked(planner), picked(implementer)], ['My two steps', ['claude-opus-5-5', 'max'], ['claude-sonnet-5-5', 'medium']]);
});
