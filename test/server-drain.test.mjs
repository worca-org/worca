import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { addProject } from '../src/core/projects.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const PUBLIC = 'worca-01.example.com';
const HB = 'hb-token-0123456789abcdef0123456789abcdef';
let homeDir, prevHome, srv, port, runs, _testing, schedulerTick;
const tmp = [];
const seeded = {};

const ENV = {
  WORCA_ALLOWED_HOSTS: PUBLIC,
  WORCA_INSECURE_NO_IDENTITY_CHECK: '1',
  WORCA_HEARTBEAT_TOKEN: HB,
  WORCA_MOCK: '1',
};

async function dir(prefix) {
  const d = tmpDir(`worca-cc-drain-${prefix}-`);
  tmp.push(d);
  return d;
}

async function resumable(name, { status = 'paused', pauseReason = null, resumeAs = null, startedBy = null } = {}) {
  const proj = await dir(`proj-${name}`);
  const wt = await dir(`wt-${name}`);
  await addProject({ name: `drain-${name}`, path: proj });
  const rp = graphResumePoint({ pipelineDir: proj, ...(pauseReason ? { pauseReason } : {}), ...(resumeAs ? { resumeAs } : {}) });
  const { id } = await seedPipeline(proj, {
    title: `run ${name}`, status,
    branch: { source: 'main', feature: 'f', worktreeDir: wt, reusedExisting: false },
    resumePoint: rp,
  });
  if (startedBy) getDb().prepare('UPDATE pipelines SET started_by = ? WHERE id = ?').run(startedBy, id);
  return id;
}

const status = (id) => getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id).status;

before(async () => {
  homeDir = tmpDir('worca-cc-drain-home-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  Object.assign(process.env, ENV);
  _resetForTests();

  seeded.drained = await resumable('drained', { pauseReason: 'drain', resumeAs: 'ada@example.com', startedBy: 'bob@example.com' });
  seeded.userPaused = await resumable('user', { startedBy: 'bob@example.com' });
  seeded.costPaused = await resumable('cost', { pauseReason: 'cost_pipeline' });
  seeded.crashedNow = await resumable('crashed', { status: 'interrupted', startedBy: 'cy@example.com' });
  seeded.crashedLongAgo = await resumable('old', { status: 'interrupted' });

  const mod = await import('../ui/server.mjs');
  ({ _testing, _testing: { ctx: { runs, schedulerTick } } } = mod);
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  _resetForTests();
  for (const k of Object.keys(ENV)) delete process.env[k];
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  for (const d of [homeDir, ...tmp]) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function request(method, path, { host = PUBLIC, headers = {}, body } = {}) {
  return new Promise((res, rej) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: '127.0.0.1', port, path, method,
      headers: { host, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers },
    }, (resp) => {
      let text = '';
      resp.setEncoding('utf8');
      resp.on('data', (c) => { text += c; });
      resp.on('end', () => { let json = null; try { json = text ? JSON.parse(text) : null; } catch {} res({ status: resp.statusCode, body: json }); });
    });
    r.on('error', rej);
    if (data) r.write(data);
    r.end();
  });
}

test('WORCA_AUTO_RESUME=1 resumes the drained run and the run this start found interrupted, nothing else', async () => {
  const out = await _testing.autoResumeOnBoot({ interruptedIds: [seeded.crashedNow], env: { WORCA_AUTO_RESUME: '1' }, mock: true });
  assert.equal(out.enabled, true);
  assert.deepEqual(out.failed, []);
  const byId = Object.fromEntries(out.resumed.map((r) => [r.pipelineId, r]));
  assert.deepEqual(Object.keys(byId).sort(), [seeded.drained, seeded.crashedNow].sort());
  assert.equal(byId[seeded.drained].by, 'ada@example.com');
  assert.equal(byId[seeded.crashedNow].by, 'cy@example.com');
  assert.equal(runs.get(byId[seeded.drained].runId).lastAction.by, 'ada@example.com');
  assert.equal(runs.get(byId[seeded.crashedNow].runId).lastAction.by, 'cy@example.com');
  assert.equal(status(seeded.userPaused), 'paused');
  assert.equal(status(seeded.costPaused), 'paused');
  assert.equal(status(seeded.crashedLongAgo), 'interrupted');
});

test('with no WORCA_AUTO_RESUME a start resumes the drained run only, never the interrupted one', async () => {
  const drained2 = await resumable('drained2', { pauseReason: 'drain' });
  const crashed2 = await resumable('crashed2', { status: 'interrupted' });
  const out = await _testing.autoResumeOnBoot({ interruptedIds: [crashed2], env: {}, mock: true });
  assert.deepEqual(out.resumed.map((r) => [r.pipelineId, r.why]), [[drained2, 'drain']]);
  assert.equal(status(crashed2), 'interrupted');
  assert.equal(status(seeded.userPaused), 'paused');
  assert.equal(status(seeded.costPaused), 'paused');
});

function fakeRun(id, status = 'running') {
  const calls = [];
  const orch = {
    state: { status },
    pause() { calls.push('pause'); return false; },
    pauseForDrain() {
      if (orch.state.status !== 'running') return false;
      calls.push('drain');
      orch.state.status = 'pausing';
      setTimeout(() => { orch.state.status = 'paused'; }, 50);
      return true;
    },
  };
  runs.set(id, { id, pipelineId: `p-${id}`, orch, status, events: [], pendingQuestion: null });
  return { orch, calls };
}

test('POST /api/drain with the heartbeat token pauses every active run for a drain and waits for it', async () => {
  const a = fakeRun('drain-a');
  const b = fakeRun('drain-b');
  const starting = fakeRun('drain-c', 'starting');
  setTimeout(() => { starting.orch.state.status = 'running'; }, 100);
  const done = fakeRun('drain-d', 'done');
  const res = await request('POST', '/api/drain', { headers: { authorization: `Bearer ${HB}` } });
  assert.equal(res.status, 200);
  assert.equal(res.body.draining, true);
  assert.equal(res.body.remaining, 0);
  assert.ok(res.body.paused >= 3, `paused ${res.body.paused}`);
  for (const r of [a, b, starting]) {
    assert.deepEqual(r.calls, ['drain']);
    assert.equal(r.orch.state.status, 'paused');
  }
  assert.deepEqual(done.calls, []);
  assert.equal(runs.get('drain-a').status, 'pausing');
  const again = await request('POST', '/api/drain', { host: 'localhost' });
  assert.equal(again.status, 200);
  assert.deepEqual(a.calls, ['drain']);
});

test('while draining, new runs, resumes and scheduled starts are refused with 503 draining', async () => {
  assert.equal((await request('POST', '/api/drain', { host: 'localhost' })).status, 200);
  const run = await request('POST', '/api/run', { host: 'localhost', body: { projectDir: '/nope', prompt: 'x' } });
  assert.equal(run.status, 503);
  assert.equal(run.body.error, 'draining');
  const resume = await request('POST', '/api/resume', { host: 'localhost', body: { pipelineId: seeded.userPaused } });
  assert.equal(resume.status, 503);
  assert.equal(resume.body.error, 'draining');
  assert.equal(await schedulerTick(), null);
  const auto = await _testing.autoResumeOnBoot({ env: { WORCA_AUTO_RESUME: '1' }, mock: true });
  assert.equal(auto.resumed.length, 0, 'a draining server resumes nothing either');
});
