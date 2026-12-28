import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

useTempHome(after);

let homeDir, prevHome, srv, base, ctx, runs, schedulerTick, getDb, dir;
const JSONH = { 'Content-Type': 'application/json' };
const call = (method, p, b) => fetch(`${base}${p}`, { method, headers: JSONH, ...(b === undefined ? {} : { body: JSON.stringify(b) }) });
const post = (p, b) => call('POST', p, b ?? {});
const get = async (p) => (await fetch(`${base}${p}`)).json();
const settled = new Set(['done', 'stopped', 'error', 'paused', 'interrupted']);
const answered = new Set();
async function untilSettled(runId, ms = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const e = runs.get(runId);
    if (e && settled.has(String(e.status || ''))) return e;
    const pq = e && e.pendingQuestion;
    if (pq && !answered.has(`${runId}:${pq.id}`)) {
      answered.add(`${runId}:${pq.id}`);
      const payload = (pq.kind === 'clarify' || pq.kind === 'questions')
        ? { answers: (pq.questions || []).map((q) => ({ id: q.id, choice: (q.options || []).find((o) => o && o.trim()) || 'auto' })) }
        : { decision: 'continue' };
      await post('/api/answer', { runId, id: pq.id, payload });
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`run ${runId} never settled`);
}
async function rmWithRetry(d) {
  for (let i = 0; i < 12; i++) {
    try { await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); return; }
    catch { await new Promise((r) => setTimeout(r, 25)); }
  }
}
const until = (fn, ms = 60_000) => waitFor(fn, { timeout: ms, step: 25 });
const tickUntilStarted = (runId) => until(async () => { await schedulerTick(); return runs.get(runId); });
const inFuture = (ms) => new Date(Date.now() + ms).toISOString();

before(async () => {
  homeDir = tmpDir('worca-cc-sched-api-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const mod = await import('../ui/server.mjs');
  ({ _testing: { ctx } } = mod);
  ({ runs, schedulerTick } = ctx);
  ({ getDb } = await import('../src/core/db.mjs'));
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  dir = gitDir('sched-api');
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  delete process.env.WORCA_MOCK;
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rmWithRetry(homeDir);
});

test('one-shot: 202, listed, movable, started by the tick, provenance stamped, feed item posted', async () => {
  const at = inFuture(2 * 3600_000);
  const r = await post('/api/run', {
    projectDir: dir, prompt: 'Upgrade dependencies', title: 'Upgrade deps', mock: true, scheduledFor: at,
    extras: [{ name: 'notes.txt', dataBase64: Buffer.from('hello').toString('base64') }],
    internal: { permissionMode: 'bypassPermissions' },
  });
  assert.equal(r.status, 202);
  const made = await r.json();
  assert.equal(made.status, 'scheduled');
  assert.equal(made.scheduledFor, at);
  assert.match(made.runId, /^[0-9a-f-]{36}$/);
  assert.equal(runs.has(made.runId), false, 'nothing is running yet');

  let listed = await get(`/api/schedules?projectDir=${encodeURIComponent(dir)}`);
  assert.equal(listed.tickets.length, 1);
  assert.equal(listed.tickets[0].title, 'Upgrade deps');
  assert.equal(listed.tickets[0].summary.extras, 1);
  assert.equal(listed.counts.scheduled, 1);
  const stage = join(homeDir, '.worca-cc', 'scheduled', made.runId, 'extras');
  assert.deepEqual(readdirSync(stage), ['notes.txt'], 'extras are staged durably, not in the OS temp dir');
  const stored = JSON.parse(getDb().prepare('SELECT request FROM scheduled_runs WHERE id = ?').get(made.runId).request);
  assert.equal(stored.internal.permissionMode, undefined);
  assert.equal(stored.extras, undefined);

  const runsList = await get(`/api/runs?projectDir=${encodeURIComponent(dir)}`);
  assert.equal(runsList.scheduled.length, 1);
  assert.ok(Array.isArray(runsList.pipelines) && Array.isArray(runsList.live));

  assert.deepEqual((await schedulerTick()).fired, []);

  const moved = await call('PATCH', `/api/schedules/${made.runId}`, { scheduledFor: inFuture(5 * 3600_000), ifMissed: 'skip' });
  assert.equal(moved.status, 200);
  assert.equal((await moved.json()).item.ifMissed, 'skip');
  assert.equal((await call('PATCH', `/api/schedules/${made.runId}`, { scheduledFor: '2020-01-01T00:00:00Z' })).status, 400);

  const now = await post(`/api/schedules/${made.runId}/run-now`);
  assert.equal(now.status, 200);
  assert.equal((await now.json()).status, 'fired');
  const entry = await untilSettled(made.runId);
  assert.equal(entry.status, 'done');
  assert.ok(entry.pipelineId);

  const row = getDb().prepare('SELECT scheduled_for, schedule_id, status FROM pipelines WHERE id = ?').get(entry.pipelineId);
  assert.ok(row.scheduled_for, 'the pipeline row carries its schedule provenance');
  assert.equal(row.schedule_id, null);
  assert.equal(row.status, 'done');
  assert.ok(existsSync(join(entry.orch.pipeline.dir, 'extras', 'notes.txt')), 'the staged extra reached the pipeline');

  listed = await get('/api/schedules?all=1');
  assert.equal(listed.tickets.find((t) => t.id === made.runId).status, 'fired');
  const feed = await until(async () => { const f = await get('/api/notifications'); return f.notifications.length ? f : null; });
  assert.equal(feed.notifications[0].kind, 'completed');
  assert.equal(feed.unread, 0, 'a completed run is a quiet item');
  assert.equal(existsSync(join(homeDir, '.worca-cc', 'scheduled', made.runId)), false, 'a finished one-shot drops its staging dir');
});

test('a ticket that cannot start fails with the reason and raises an unread problem', async () => {
  const made = await (await post('/api/run', { projectDir: dir, prompt: 'x', mock: true, workflowId: 'wf_default', scheduledFor: inFuture(3600_000) })).json();
  const req = JSON.parse(getDb().prepare('SELECT request FROM scheduled_runs WHERE id = ?').get(made.runId).request);
  getDb().prepare('UPDATE scheduled_runs SET request = ? WHERE id = ?').run(JSON.stringify({ ...req, workflowId: 'wf_gone' }), made.runId);
  const now = await (await post(`/api/schedules/${made.runId}/run-now`)).json();
  assert.equal(now.status, 'failed');
  assert.ok(now.failReason);
  const feed = await get('/api/notifications?unread=1');
  assert.equal(feed.unread, 1);
  assert.equal(feed.notifications[0].kind, 'failed');
  assert.equal((await post(`/api/notifications/${feed.notifications[0].id}/read`)).status, 200);
  assert.equal((await get('/api/notifications')).unread, 0);
  assert.equal((await post(`/api/notifications/${feed.notifications[0].id}/read`, { read: false })).status, 200);
  assert.equal((await (await post('/api/notifications/read-all')).json()).unread, 0);
  assert.equal((await post('/api/notifications/999999/read')).status, 404);
});

test('recurring: repeat creates a series, previews, pauses, resumes, skips, runs now, deletes', async () => {
  const rule = { freq: 'weekly', weekdays: ['mo', 'tu', 'we', 'th', 'fr'], time: '02:00', tz: 'Europe/Berlin' };
  const pv = await (await post('/api/schedules/preview', { rule, count: 3 })).json();
  assert.equal(pv.next.length, 3);
  assert.equal((await post('/api/schedules/preview', { rule: { ...rule, weekdays: [] } })).status, 400);

  const r = await post('/api/run', { projectDir: dir, prompt: 'Nightly lint', title: 'Nightly lint', mock: true, featureBranch: 'nightly-lint', repeat: { rule, overlap: 'queue', maxFailures: 2 } });
  assert.equal(r.status, 202);
  const made = await r.json();
  assert.match(made.scheduleId, /^sch_[0-9a-f]{8}$/);
  assert.equal(made.scheduledFor, pv.next[0]);

  let one = await get(`/api/schedules/${made.scheduleId}`);
  assert.equal(one.kind, 'recurring');
  assert.equal(one.item.overlap, 'queue');
  assert.equal(one.item.maxFailures, 2);
  assert.equal(one.item.nextRunAt, pv.next[0]);

  assert.equal((await call('PATCH', `/api/schedules/${made.runId}`, { scheduledFor: inFuture(3600_000) })).status, 400);
  assert.equal((await call('DELETE', `/api/schedules/${made.runId}`)).status, 400);
  const skipped = await (await post(`/api/schedules/${made.scheduleId}/skip-next`)).json();
  assert.equal(skipped.item.nextRunAt, pv.next[1]);

  const edited = await (await call('PATCH', `/api/schedules/${made.scheduleId}`, { rule: { ...rule, weekdays: ['sa'], time: '06:30' }, overlap: 'skip' })).json();
  assert.deepEqual([new Date(edited.item.nextRunAt).getUTCDay(), edited.item.overlap], [6, 'skip']);
  assert.equal((await call('PATCH', `/api/schedules/${made.scheduleId}`, { overlap: 'x' })).status, 400);

  assert.equal((await (await post(`/api/schedules/${made.scheduleId}/pause`)).json()).item.status, 'paused');
  assert.equal((await post(`/api/schedules/${made.scheduleId}/pause`)).status, 409);
  assert.equal((await (await post(`/api/schedules/${made.scheduleId}/resume`)).json()).item.status, 'active');

  const now = await (await post(`/api/schedules/${made.scheduleId}/run-now`)).json();
  assert.equal(now.status, 'fired');
  const entry = await untilSettled(now.runId);
  assert.equal(entry.status, 'done');
  const row = getDb().prepare('SELECT schedule_id, branch FROM pipelines WHERE id = ?').get(entry.pipelineId);
  assert.equal(row.schedule_id, made.scheduleId);
  assert.match(JSON.parse(row.branch).feature, /^nightly-lint-\d{8}-\d{6}$/, 'an extra run never shares the day\'s dated branch');
  one = await until(async () => { const o = await get(`/api/schedules/${made.scheduleId}`); return o.item.lastResult ? o : null; });
  assert.equal(one.item.runsCount, 0, 'an extra run is not one of the series (#1485)');
  assert.equal(one.item.lastResult, 'completed');
  assert.equal(one.history.some((t) => t.id === now.runId && t.status === 'fired'), true);

  const deps = await get(`/api/schedules/dependents?projectDir=${encodeURIComponent(dir)}`);
  assert.ok(deps.dependents.some((d) => d.id === made.scheduleId));
  assert.ok((await get('/api/schedules/dependents?workflowId=wf_default')).dependents.length >= 1);
  assert.equal((await fetch(`${base}/api/schedules/dependents`)).status, 400);

  assert.equal((await call('DELETE', `/api/schedules/${made.scheduleId}`)).status, 200);
  assert.equal((await fetch(`${base}/api/schedules/${made.scheduleId}`)).status, 404);
});

test('a chain of two mock runs: B starts after A finishes, on A\'s feature branch', async () => {
  const a = await (await post('/api/run', { projectDir: dir, prompt: 'Refactor the README', title: 'Refactor', mock: true, scheduledFor: inFuture(1500) })).json();
  const b = await (await post('/api/run', { projectDir: dir, prompt: 'Add tests', title: 'Tests', mock: true, after: { kind: 'ticket', id: a.runId }, sourceFromPrevious: true })).json();
  await schedulerTick({ now: Date.now() + 2000 });
  const ea = await untilSettled(a.runId);
  assert.equal(ea.status, 'done');
  const aRow = getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(ea.pipelineId);
  const aFeature = JSON.parse(aRow.branch).feature;
  assert.ok(aFeature, 'A left a feature branch');
  await tickUntilStarted(b.runId);
  const eb = await untilSettled(b.runId);
  assert.equal(eb.status, 'done');
  const bRow = getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(eb.pipelineId);
  assert.equal(JSON.parse(bRow.branch).source, aFeature, 'B branched off A\'s feature branch');
  const tb = (await get(`/api/schedules/${b.runId}`)).item;
  assert.equal(tb.status, 'fired');
  assert.notEqual(tb.runAt, '9999-12-31T00:00:00.000Z', 'run_at became the gate time');

  const start = async (more) => (await (await post('/api/run', { projectDir: dir, prompt: 'Later', title: 'Later', mock: true, ...more })).json()).runId;
  const first = await start({ scheduledFor: inFuture(3_600_000) });
  const second = await start({ after: { kind: 'ticket', id: first }, sourceFromPrevious: true });
  const { id: chainId } = (await get('/api/schedules')).chains.find((c) => c.members.some((m) => m.ticketId === second));
  const cancel = async (expect) => {
    const r = await post('/api/schedules/chains/cancel-waiting', { chainId, expect });
    await r.text();
    return [r.status, ...await Promise.all([first, second].map(async (id) => (await get(`/api/schedules/${id}`)).item.status))];
  };
  assert.deepEqual([await cancel(1), await cancel(2)], [[409, 'scheduled', 'scheduled'], [200, 'canceled', 'canceled']], 'only the runs a person saw waiting are canceled');
});

test('a run that reads done counts as live until its work is committed, so nothing chained to it starts too early', () => {
  const entry = { id: 'committing', kind: 'run', orch: {}, pipelineId: 'a0000006', status: 'done', settled: false };
  runs.set(entry.id, entry);
  try {
    assert.equal(ctx.liveProbe({ id: 'a0000006', pipelineId: 'a0000006' }), true);
    entry.settled = true;
    assert.equal(ctx.liveProbe({ id: 'a0000006', pipelineId: 'a0000006' }), false);
  } finally { runs.delete(entry.id); }
});

