import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let homeDir, prevHome, srv, base, runs, getDb, _testing, dir;
const req = async (method, p, body) => {
  const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};
async function until(fn, ms = 60_000, what = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error(`timed out waiting for ${what}`);
}

before(async () => {
  homeDir = tmpDir('worca-cc-stop-paused-api-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const mod = await import('../ui/server.mjs');
  ({ _testing, _testing: { ctx: { runs } } } = mod);
  ({ getDb } = await import('../src/core/db.mjs'));
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  dir = gitDir('stop-paused-api');
  const { addProject } = await import('../src/core/projects.mjs');
  await addProject({ name: `stop-paused-api-${Date.now()}`, path: dir });
});
after(async () => {
  for (const e of runs.values()) { try { e.orch?.stop?.(); } catch {} }
  if (srv) await new Promise((r) => srv.close(r));
  delete process.env.WORCA_MOCK;
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function pausedViaApi() {
  const start = await req('POST', '/api/run', { projectDir: dir, prompt: 'x', mock: true });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const runId = start.body.runId;
  const e = await until(() => { const x = runs.get(runId); return x?.orch?.state?.id && x.status === 'running' ? x : null; }, 30000, 'a running run');
  assert.equal((await req('POST', '/api/pause', { runId })).status, 200);
  await until(() => runs.get(runId)?.status === 'paused', 30000, 'paused');
  const pipelineId = e.orch.state.id;
  const row = getDb().prepare('SELECT status, branch FROM pipelines WHERE id = ?').get(pipelineId);
  assert.equal(row.status, 'paused');
  return { runId, pipelineId, worktreeDir: JSON.parse(row.branch || '{}').worktreeDir || null };
}
const rowOf = (id) => getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(id);

test('a run this server paused: Stop by runId settles it for real and its tabs get done(stopped)', async () => {
  const { runId, pipelineId, worktreeDir } = await pausedViaApi();
  const r = await req('POST', '/api/stop', { runId });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true, pipelineId, runId, status: 'stopped' });
  assert.equal(rowOf(pipelineId).status, 'stopped', 'stopped in the DB, not only in memory');
  assert.equal(rowOf(pipelineId).resume_point, null);
  assert.equal(runs.get(runId).status, 'stopped');
  assert.ok(runs.get(runId).events.some((ev) => ev.type === 'done' && ev.status === 'stopped'), 'the entry carried done(stopped)');
  if (worktreeDir) assert.equal(existsSync(worktreeDir), false, 'the worktree is removed');
  const again = await req('POST', '/api/resume', { pipelineId });
  assert.equal(again.status, 400, 'a stopped run is not resumable');
});

test('a Stop that arrives after the run ended changes nothing: finished and errored are refused, stopped answers ok', async () => {
  const { id: pipelineId } = await seedPipeline(dir, { title: 'Ended', status: 'done' });
  const runId = 'ended-run';
  let stops = 0;
  const entry = { id: runId, pipelineId, projectDir: dir, title: 'Ended', events: [], pendingQuestion: null, settled: true, orch: { state: { id: pipelineId }, stop() { stops += 1; } } };
  runs.set(runId, entry);
  for (const status of ['done', 'error']) {
    entry.status = status;
    const r = await req('POST', '/api/stop', { runId });
    assert.deepEqual([r.status, r.body.code], [409, 'ENDED'], status);
    assert.equal(entry.status, status);
  }
  entry.status = 'stopped';
  const before = entry.lastAction;
  const again = await req('POST', '/api/stop', { runId });
  assert.deepEqual([again.status, again.body.ok], [200, true], 'stopping a stopped run is no error');
  assert.equal(entry.lastAction, before, 'and writes nothing');
  assert.deepEqual([rowOf(pipelineId).status, stops], ['done', 0]);
});

test('a resume and a stop racing on one paused run never both succeed', async () => {
  const { runId, pipelineId } = await pausedViaApi();
  runs.delete(runId);
  const [resume, stop] = await Promise.allSettled([
    _testing.resumeRun(pipelineId, { mock: true }),
    _testing.stopPausedPipeline(pipelineId, 'ada'),
  ]);
  const won = [resume, stop].filter((x) => x.status === 'fulfilled');
  assert.equal(won.length, 1, `exactly one wins: ${JSON.stringify([resume, stop].map((x) => x.reason?.message || 'ok'))}`);
  if (stop.status === 'fulfilled') {
    assert.equal(rowOf(pipelineId).status, 'stopped');
    assert.ok(![...runs.values()].some((e) => e.pipelineId === pipelineId && e.status === 'starting'), 'no resumed run went live');
  } else {
    assert.ok(['LIVE', 'NOT_PAUSED'].includes(stop.reason.code), stop.reason.message);
  }
});

