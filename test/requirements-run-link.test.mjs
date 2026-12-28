import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

let srv; let base; let prev; let projKey; let projDir; let mod;
let store;

function gitInit(dir) {
  const g = (args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  };
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  g(['commit', '-q', '--allow-empty', '-m', 'init']);
}

after(async () => {
  if (mod) await stopAndSettle(mod._testing.ctx.runs);
  srv?.closeAllConnections?.();
  if (srv) await Promise.race([new Promise((r) => srv.close(r)), new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); })]);
  for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
});
const home = useTempHome(after, 'worca-req-link-');
before(async () => {
  prev = {};
  for (const k of ['WORCA_FLAGS', 'WORCA_MOCK', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) prev[k] = process.env[k];
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_FLAGS = 'requirements';
  projDir = await mkdtemp(join(home, 'shop-'));
  gitInit(projDir);
  const { addProject } = await import('../src/core/projects.mjs');
  projKey = (await addProject({ name: 'shop', path: projDir })).find((p) => p.name === 'shop').key;
  store = await import('../src/core/requirements/store.mjs');
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

const call = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const waitFor = async (pred, ms = 60_000, what = 'condition') => {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

test('a Ready feature starts a mock run through the run handler; its pipeline id is linked', async () => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  const frames = [];
  ws.on('message', (d) => { try { const m = JSON.parse(String(d)); if (m.type === 'requirements-changed') frames.push(m); } catch {} });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  try {
    const c = await call('POST', '/api/requirements', { scopeType: 'project', scopeKey: projKey, title: 'Cancel order', description: 'Before it ships' });
    assert.equal(c.status, 201);
    const seq = c.json.feature.seq;
    await waitFor(async () => (await call('GET', `/api/requirements/${seq}`)).json.feature.status === 'your_turn', 5000, 'your_turn');
    let v = (await call('GET', `/api/requirements/${seq}`)).json;
    assert.equal((await call('POST', `/api/requirements/${seq}/answers`, { roundTurnId: v.feature.pending.turnId, useRecommended: true })).status, 202);
    await waitFor(async () => (await call('GET', `/api/requirements/${seq}`)).json.feature.status === 'done', 5000, 'interview done');
    assert.equal((await call('POST', `/api/requirements/${seq}/assumptions`, { confirmOpen: true })).status, 200);
    v = (await call('GET', `/api/requirements/${seq}`)).json;
    assert.equal(v.feature.readiness.ok, true, JSON.stringify(v.feature.readiness.checks.filter((k) => !k.ok)));

    const before = frames.filter((f) => f.seq === seq).length;
    const s = await call('POST', `/api/requirements/${seq}/start`, {});
    assert.equal(s.status, 201, JSON.stringify(s.json));
    const { runId } = s.json;
    assert.match(runId, /^[0-9a-f-]{36}$/);
    assert.ok(mod._testing.ctx.runs.has(runId), 'the run handler registered the reserved run id');
    v = (await call('GET', `/api/requirements/${seq}`)).json;
    assert.equal(v.feature.starts[0].runId, runId);

    const pipelineId = await waitFor(() => store.startByRunId(runId).pipelineId, 10000, 'pipeline id');
    assert.match(pipelineId, /^[0-9a-f]{8}$/);
    await waitFor(() => frames.filter((f) => f.seq === seq).length >= before + 2, 10000, 'a run-event frame');
    v = (await call('GET', `/api/requirements/${seq}`)).json;
    assert.equal(v.feature.starts[0].pipelineId, pipelineId);

    const heard = frames.filter((f) => f.seq === seq).length;
    mod._testing.ctx.runs.get(runId).orch.stop();
    const settled = new Set(['done', 'stopped', 'error', 'paused', 'interrupted']);
    await waitFor(() => settled.has(String(mod._testing.ctx.runs.get(runId)?.status || '')), 30000, 'the run to settle');
    await waitFor(() => frames.filter((f) => f.seq === seq).length > heard, 10000, 'the stop frame');
  } finally { ws.close(); }
});

async function stopRun(runId) {
  mod._testing.ctx.runs.get(runId)?.orch?.stop?.();
  const done = new Set(['done', 'stopped', 'error', 'paused', 'interrupted']);
  await waitFor(() => !mod._testing.ctx.runs.get(runId) || done.has(String(mod._testing.ctx.runs.get(runId).status || '')), 30000, 'the run to settle');
}

test('POST /api/run never takes _extrasPaths from its body', async () => {
  const secret = join(home, 'secret.txt');
  writeFileSync(secret, 'not for the run');
  const r = await call('POST', '/api/run', { projectDir: projDir, promptMarkdown: '# Hello\n\nA run.', title: 'Plain run', workflowId: 'wf_auto', _extrasPaths: [secret] });
  assert.ok(r.status >= 200 && r.status < 300, JSON.stringify(r.json));
  const runId = r.json.runId || r.json.id;
  try {
    const pdir = await waitFor(() => mod._testing.ctx.runs.get(runId)?.orch?.pipeline?.dir, 10000, 'the pipeline dir');
    assert.equal(existsSync(join(pdir, 'extras')), false);
    assert.equal(existsSync(join(tmpdir(), `orchestrator-extras-${runId}`)), false);
  } finally { await stopRun(runId); }
});

