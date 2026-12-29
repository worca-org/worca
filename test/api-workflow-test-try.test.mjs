import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { addLine } from '../src/core/memory/list.mjs';

useTempHome(after);
let homeDir, prevHome, prevEnv, srv, base, runs, _testing, artifacts;
const frames = [];
const JSONH = { 'Content-Type': 'application/json' };
const post = (p, b) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(b || {}) });
const graph = (name) => ({
  version: 2, id: 'wf_try', name, domain: 'product',
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 300, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_end', port: 'result' } }],
});
async function settled(runId, ms = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const e = runs.get(runId);
    if (e && e.settled) return e;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`try ${runId} never settled`);
}

before(async () => {
  homeDir = tmpDir('worca-cc-wfttry-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  prevEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
  process.env.HOME = homeDir; process.env.USERPROFILE = homeDir; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_FLAGS = 'workflowTests';
  const mod = await import('../ui/server.mjs');
  ({ _testing, _testing: { ctx: { runs } } } = mod);
  artifacts = await import('../src/core/artifacts.mjs');
  _testing.sockets.add({ readyState: 1, OPEN: 1, send: (t) => frames.push(JSON.parse(t)) });
  srv = http.createServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  for (const [k, v] of Object.entries(prevEnv || {})) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  delete process.env.WORCA_MOCK; delete process.env.WORCA_FLAGS;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('a try of v1 runs v1, is hidden everywhere, sends nothing to tabs or chat, and gets no line of the memory', { timeout: 180000 }, async () => {
  assert.equal((await post('/api/workflows', graph('Try me'))).status, 201);
  assert.equal((await post('/api/workflows/wf_try/versions', { note: 'First' })).status, 201);
  assert.equal((await post('/api/workflows', graph('Try me (draft)'))).status, 201);
  assert.equal((await addLine('everywhere', { text: 'Never use npm.' })).refused, undefined);
  const attach = _testing.chatNotifier.attach;
  const attached = [];
  _testing.chatNotifier.attach = (orch, o) => { attached.push(o && o.runId); return attach.call(_testing.chatNotifier, orch, o); };
  try {
    let seen = null;
    const out = await _testing.invokeStartRun({ noProject: true, workflowId: 'wf_try', prompt: 'Plan a bulk invoice export', title: 'Test: Bulk · try 1' }, null,
      { workflowTest: { use: 1, onOrch: (orch, o) => { seen = { orch, ...o }; } } });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    const { runId, pipelineId } = out.body;
    assert.equal(seen.runKey, runId, 'onOrch gets the orchestrator before it runs');
    const entry = runs.get(runId);
    assert.equal(entry.isTest, true);
    await settled(runId);
    const row = artifacts.findPipelineRowById(pipelineId);
    assert.equal(row.is_test, 1);
    const stepper = JSON.parse(row.stepper);
    assert.deepEqual(stepper.workflowVersion, { no: 1 });
    assert.equal(stepper.template.name, 'Try me');
    assert.equal(existsSync(join(entry.orch.pipeline.dir, 'memory-lines.md')), false);
    assert.deepEqual(readFileSync(join(entry.orch.pipeline.dir, 'executions.ndjson'), 'utf8').trim().split('\n').map((step) => JSON.parse(step).memory), [{ off: true }]);
    assert.ok(!_testing.summarizeRuns().some((r) => r.runId === runId), 'not in the hello');
    assert.ok(!frames.some((f) => f.runId === runId), 'no frame of the try reached a tab');
    assert.ok(!attached.includes(runId), 'no chat notifier');
    const h = await (await fetch(`${base}/api/history`)).json();
    assert.ok(!h.pipelines.some((p) => p.id === pipelineId));
    const c = await (await fetch(`${base}/api/counts`)).json();
    assert.equal(c.pipelines, 0);
    const own = await (await fetch(`${base}/api/runs?projectDir=${encodeURIComponent(entry.projectDir)}`)).json();
    assert.ok(!(own.live || []).some((r) => r.runId === runId), 'no live try in the run list of its work folder');
  } finally { _testing.chatNotifier.attach = attach; }
});

