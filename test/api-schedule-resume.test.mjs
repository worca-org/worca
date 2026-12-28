import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';

import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let homeDir, srv, base, dir, mod, getDb, getTicket, schedulerTick, runs;
let prevHome, prevMock;
const JSONH = { 'Content-Type': 'application/json' };
const call = (method, p, b) => fetch(`${base}${p}`, { method, headers: JSONH, ...(b === undefined ? {} : { body: JSON.stringify(b) }) });
const post = (p, b) => call('POST', p, b ?? {});
const inFuture = (ms) => new Date(Date.now() + ms).toISOString();
async function until(fn, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('condition never became true');
    await new Promise((r) => setTimeout(r, 25));
  }
}

before(async () => {
  homeDir = tmpDir('worca-cc-sched-resume-');
  prevHome = process.env.WORCA_HOME; prevMock = process.env.WORCA_MOCK;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  ({ _testing: { ctx: { runs, schedulerTick } } } = mod);
  ({ getDb } = await import('../src/core/db.mjs'));
  ({ getTicket } = await import('../src/core/scheduler.mjs'));
  const { addProject } = await import('../src/core/projects.mjs');
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  dir = gitDir('sched-resume');
  await addProject({ name: 'sched-resume', path: dir });
});

after(async () => {
  await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock;
});

async function pausedFixture({ pauseReason = null, pauseDetail = null, title = 'Paused feat', guardrailsId = null, runAuto = false } = {}) {
  const wt = tmpDir('sched-resume-wt-');
  const branch = { source: 'main', feature: 'feat/x', worktreeDir: wt, reusedExisting: false };
  const resumePoint = graphResumePoint({ pipelineDir: dir, ...(pauseReason ? { pauseReason } : {}), ...(pauseDetail ? { pauseDetail } : {}), ...(guardrailsId ? { guardrailsId } : {}), ...(runAuto ? { runAuto } : {}) });
  const { id } = await seedPipeline(dir, { title, status: 'paused', branch, resumePoint });
  return { id, wt };
}

const dueNow = (ticketId) => getDb().prepare('UPDATE scheduled_runs SET run_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), ticketId);

async function cleanupRun(pipelineId) {
  const found = [...runs.entries()].find(([, e]) => e.pipelineId === pipelineId);
  if (found && !['done', 'stopped', 'error'].includes(found[1].status)) {
    await post('/api/stop', { runId: found[0] });
  }
}

test('create refuses every cap pause (clarify: team and personal caps always need a live decision)', async () => {
  for (const reason of ['cost_pipeline', 'cost_total', 'cost_pipeline_policy', 'cost_total_policy']) {
    const { id } = await pausedFixture({ pauseReason: reason, pauseDetail: 'cap hit' });
    const r = await post('/api/schedules/resume', { pipelineId: id, scheduledFor: inFuture(3600_000) });
    assert.equal(r.status, 409, reason);
    assert.equal((await r.json()).code, 'CAP_PAUSE', reason);

    const later = await pausedFixture();
    const { runId: ticketId } = await (await post('/api/schedules/resume', { pipelineId: later.id, scheduledFor: inFuture(60_000) })).json();
    getDb().prepare('UPDATE pipelines SET resume_point = ? WHERE id = ?').run(JSON.stringify(graphResumePoint({ pipelineDir: dir, pauseReason: reason })), later.id);
    dueNow(ticketId);
    assert.deepEqual((await schedulerTick()).failed, [ticketId], `${reason} reached after the resume was scheduled`);
    assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(later.id).status, 'paused');
    assert.equal([...runs.values()].some((e) => e.pipelineId === later.id), false);
  }
});

test('fire: the tick resumes the paused run on the tool the person picked, audits via the orchestrator, and links the ticket', async () => {
  const { id } = await pausedFixture();
  const scheduledFor = inFuture(60_000);
  const r = await post('/api/schedules/resume', { pipelineId: id, scheduledFor, ifMissed: 'run', graceMin: 90, engine: 'codex' });
  assert.equal(r.status, 202);
  const { runId: ticketId } = await r.json();
  const { runAt, ifMissed, graceMin, resumePipelineId, request } = getTicket(ticketId, { withRequest: true });
  assert.deepEqual({ runAt, ifMissed, graceMin, resumePipelineId, engine: request.internal.resumeEngine },
    { runAt: scheduledFor, ifMissed: 'run', graceMin: 90, resumePipelineId: id, engine: 'codex' });
  dueNow(ticketId);
  const out = await schedulerTick();
  assert.ok(out.fired.includes(ticketId));
  const row = getDb().prepare('SELECT status, pipeline_id FROM scheduled_runs WHERE id = ?').get(ticketId);
  assert.equal(row.status, 'fired');
  assert.equal(row.pipeline_id, id);
  const entry = [...runs.values()].find((e) => e.pipelineId === id);
  assert.ok(entry, 'a live entry drives the pipeline again');
  assert.equal(entry.ticketId, ticketId);
  assert.equal(entry.lastAction.kind, 'resume');
  assert.equal(entry.orch.claude.engine, 'codex');
  const ev = await until(() => getDb().prepare("SELECT text, actor FROM pipeline_events WHERE pipeline_id = ? AND text LIKE 'Pipeline **resumed**%'").get(id));
  assert.ok(ev, 'the orchestrator audit line names the scheduler as actor');
  await cleanupRun(id);
});

test('manual resume auto-cancels the pending scheduled resume (with a feed entry)', async () => {
  const { id } = await pausedFixture();
  const r = await post('/api/schedules/resume', { pipelineId: id, scheduledFor: inFuture(3600_000) });
  const { runId: ticketId } = await r.json();
  const rr = await post('/api/resume', { pipelineId: id, mock: true });
  assert.equal(rr.status, 200);
  assert.equal(getDb().prepare('SELECT status FROM scheduled_runs WHERE id = ?').get(ticketId).status, 'canceled');
  const n = getDb().prepare("SELECT kind FROM notifications WHERE ticket_id = ? AND kind = 'canceled'").get(ticketId);
  assert.ok(n);
  await cleanupRun(id);
});

