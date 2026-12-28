import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { createTicket, getTicket, listTickets, cancelTicket, requestRunNow, claimTicket, setTicketPipeline, createSchedule, getSchedule, updateSchedule, skipNext, runScheduleNow, resumeSchedule, dueTickets, runDueTickets, recordOutcome, recoverScheduler, purgeScheduler, RETRY_BACKOFF_MIN, AFTER_RUN_AT, predecessorState, previousBranchesOf, chainBaseBranchesOf, markTicketFired, stackedPrBaseOf } from '../src/core/scheduler.mjs';
import { projectKey } from '../src/core/store.mjs';
import { listNotifications, unreadCount } from '../src/core/notifications.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

const T0 = Date.parse('2026-09-18T16:00:00Z');
const MIN = 60_000;
const HOUR = 3600_000;
const DIR = '/tmp/worca-sched-proj';
const REQ = { projectDir: DIR, prompt: 'Upgrade dependencies', workflowId: 'wf_default' };
const nightly = { freq: 'daily', time: '02:00', tz: 'Europe/Berlin', anchor: '2026-09-18' };
const okStart = (extra = {}) => async () => ({ ok: true, ...extra });
const kinds = () => listNotifications().map((n) => n.kind).reverse();

const clearTables = () => {
  getDb().exec('DELETE FROM scheduled_runs; DELETE FROM schedules; DELETE FROM notifications; DELETE FROM pipelines;');
};
beforeEach(clearTables);

const withPoint = (id) => getDb().prepare('UPDATE pipelines SET resume_point = ? WHERE id = ?').run(JSON.stringify({ version: 2 }), id);

test('a one-shot ticket waits, fires once, and records its pipeline', async () => {
  const t = createTicket({ projectDir: DIR, title: 'Upgrade', runAtMs: T0 + HOUR, request: REQ, now: T0 });
  assert.equal(t.status, 'scheduled');
  assert.equal(t.scheduledFor, new Date(T0 + HOUR).toISOString());
  assert.equal(t.summary.prompt, 'Upgrade dependencies');
  assert.equal(dueTickets({ now: T0 + 59 * MIN }).length, 0);

  const started = [];
  const out = await runDueTickets({ now: T0 + HOUR + 5_000, start: async (tk) => { started.push(tk.id); return { ok: true }; } });
  assert.deepEqual(out.fired, [t.id]);
  assert.deepEqual(started, [t.id]);
  assert.equal(getTicket(t.id).status, 'fired');
  const again = await runDueTickets({ now: T0 + HOUR + 40_000, start: async () => { throw new Error('must not start twice'); } });
  assert.deepEqual(again.fired, []);

  seedPipelineRow({ id: 'abcd1234', status: 'running', startedAt: new Date(T0 + HOUR).toISOString() });
  setTicketPipeline(t.id, 'abcd1234');
  assert.equal(getTicket(t.id).pipelineId, 'abcd1234');
  const row = getDb().prepare('SELECT scheduled_for, schedule_id FROM pipelines WHERE id = ?').get('abcd1234');
  assert.equal(row.scheduled_for, t.runAt);
  assert.equal(row.schedule_id, null);
});

test('the claim is exclusive: only one process starts a ticket', () => {
  const t = createTicket({ projectDir: DIR, runAtMs: T0, request: REQ, now: T0 });
  assert.equal(claimTicket(t.id, { pid: 111, host: 'a' }), true);
  assert.equal(claimTicket(t.id, { pid: 222, host: 'b' }), false);
  assert.equal(getTicket(t.id).status, 'firing');
});

test('missed slots: late inside the grace window starts late, beyond it is missed', async () => {
  const late = createTicket({ projectDir: DIR, title: 'Late', runAtMs: T0, request: REQ, graceMin: 360, now: T0 - HOUR });
  const gone = createTicket({ projectDir: DIR, title: 'Gone', runAtMs: T0 - 8 * HOUR, request: REQ, graceMin: 360, now: T0 - 9 * HOUR });
  const skip = createTicket({ projectDir: DIR, title: 'Skip', runAtMs: T0, request: REQ, ifMissed: 'skip', now: T0 - HOUR });
  const out = await runDueTickets({ now: T0 + 2 * HOUR, start: okStart() });
  assert.deepEqual(out.fired, [late.id]);
  assert.deepEqual(out.missed.sort(), [gone.id, skip.id].sort());
  assert.equal(getTicket(gone.id).status, 'missed');
  assert.deepEqual(kinds().sort(), ['late', 'missed', 'missed']);
  assert.equal(unreadCount(), 2);

  assert.ok(requestRunNow(gone.id, { now: T0 + 3 * HOUR }));
  const again = await runDueTickets({ now: T0 + 3 * HOUR, start: okStart() });
  assert.deepEqual(again.fired, [gone.id]);
  assert.equal(listNotifications({ unread: true }).filter((n) => n.ticketId === gone.id).length, 0);
});

test('start errors: a transient one retries with backoff then fails past grace; a permanent or throwing one fails at once', async () => {
  await checkRows([
    { name: 'a transient start error retries with backoff, then fails past the grace window', run: async () => {
      clearTables();
      const t = createTicket({ projectDir: DIR, title: 'Issue 12', runAtMs: T0, request: REQ, graceMin: 10, now: T0 - HOUR });
      const flaky = async () => ({ ok: false, transient: true, error: 'network unreachable' });
      let out = await runDueTickets({ now: T0 + 1_000, start: flaky });
      assert.deepEqual(out.retried, [t.id]);
      let cur = getTicket(t.id);
      assert.equal(cur.status, 'scheduled');
      assert.equal(cur.attempts, 1);
      assert.equal(cur.retryAt, new Date(T0 + 1_000 + RETRY_BACKOFF_MIN[0] * MIN).toISOString());
      assert.equal(dueTickets({ now: T0 + 30_000 }).length, 0);
      out = await runDueTickets({ now: T0 + 2 * MIN, start: flaky });
      assert.deepEqual(out.retried, [t.id]);
      out = await runDueTickets({ now: T0 + 8 * MIN, start: flaky });
      assert.deepEqual(out.failed, [t.id]);
      cur = getTicket(t.id);
      assert.equal(cur.status, 'failed');
      assert.match(cur.failReason, /network/);
      assert.deepEqual(kinds(), ['retrying', 'failed']);
    } },
    { name: 'a permanent start error fails at once', run: async () => {
      clearTables();
      const t = createTicket({ projectDir: DIR, runAtMs: T0, request: REQ, now: T0 - HOUR });
      const out = await runDueTickets({ now: T0, start: async () => ({ ok: false, error: 'total cost limit reached' }) });
      assert.deepEqual(out.failed, [t.id]);
      assert.equal(listNotifications()[0].kind, 'failed');
      const t2 = createTicket({ projectDir: DIR, runAtMs: T0, request: REQ, now: T0 - HOUR });
      const out2 = await runDueTickets({ now: T0, start: async () => { throw new Error('boom'); } });
      assert.deepEqual(out2.failed, [t2.id]);
    } },
  ]);
});

test('a recurring schedule materialises only its next occurrence, and the next after a start', async () => {
  const { schedule, ticket } = createSchedule({ title: 'Nightly', projectDir: DIR, request: REQ, rule: nightly, now: T0 });
  assert.equal(ticket.runAt, '2026-09-19T00:00:00.000Z');
  assert.equal(schedule.nextRunAt, ticket.runAt);
  assert.equal(listTickets({ scheduleId: schedule.id }).length, 1);

  const at = Date.parse(ticket.runAt) + 10_000;
  const out = await runDueTickets({ now: at, start: okStart() });
  assert.deepEqual(out.fired, [ticket.id]);
  const s = getSchedule(schedule.id);
  assert.equal(s.runsCount, 1);
  assert.equal(s.nextRunAt, '2026-09-20T00:00:00.000Z');
  const open = listTickets({ scheduleId: schedule.id });
  assert.equal(open.length, 1);
  assert.notEqual(open[0].id, ticket.id);

  recordOutcome(ticket.id, { status: 'done', pipelineId: null, now: at + HOUR });
  assert.equal(getSchedule(schedule.id).lastResult, 'completed');
  assert.equal(listNotifications()[0].kind, 'completed');
  assert.equal(unreadCount(), 0);
});

test('a repeating schedule keeps what the person set through edits, skips and extra runs, and stops after the number of runs they asked for', async () => {
  const set = { title: 'Every two weeks', projectDir: DIR, presetId: 'pst_deps', createdBy: 'ann', ifMissed: 'skip', graceMin: 45 };
  const request = { ...REQ, guardrailsId: 'gr_strict', sourceBranch: 'release', internal: { extrasPaths: ['/tmp/a.png'] } };
  const rule = { freq: 'weekly', interval: 2, weekdays: ['mo'], time: '02:00', tz: 'Europe/Berlin', anchor: '2026-09-18', end: { type: 'count', count: 2 } };
  const { schedule: { id }, ticket: first } = createSchedule({ ...set, rule, request, overlap: 'queue', maxFailures: 7, now: T0 });
  const kept = (t) => Object.fromEntries([...Object.keys(set), 'request'].map((k) => [k, t[k]]));
  const next = () => {
    const open = listTickets({ scheduleId: id });
    assert.equal(open.length, 1, 'one run is planned at a time');
    assert.deepEqual(kept(getTicket(open[0].id, { withRequest: true })), { ...set, request });
    assert.equal(getSchedule(id).nextRunAt, open[0].runAt);
    return open[0].runAt;
  };
  assert.equal(first.runAt, '2026-09-28T00:00:00.000Z');
  assert.equal(next(), first.runAt);

  updateSchedule(id, { rule: { freq: 'weekly', interval: 2, weekdays: ['mo'], time: '04:00', tz: 'Europe/Berlin', end: rule.end } }, { now: Date.parse('2026-09-23T09:00:00Z') });
  assert.equal(next(), '2026-09-28T02:00:00.000Z', 'a new time does not move the run to the other week');
  const s = getSchedule(id, { withRequest: true });
  assert.deepEqual({ ...kept(s), rule: s.rule, overlap: s.overlap, maxFailures: s.maxFailures }, { ...set, request, rule: { ...rule, time: '04:00' }, overlap: 'queue', maxFailures: 7 });

  skipNext(id, { now: Date.parse('2026-09-24T09:00:00Z') });
  assert.equal(next(), '2026-10-12T02:00:00.000Z');

  const extraAt = Date.parse('2026-10-01T09:00:00Z');
  const extra = runScheduleNow(id, { now: extraAt });
  assert.deepEqual(kept(getTicket(extra.id, { withRequest: true })), { ...set, ifMissed: 'run', request: { ...request, internal: { ...request.internal, extraRun: true } } });
  assert.deepEqual((await runDueTickets({ now: extraAt, start: okStart() })).fired, [extra.id]);
  assert.equal(next(), '2026-10-12T02:00:00.000Z');

  for (const at of ['2026-10-12T02:00:05Z', '2026-10-26T03:00:05Z']) {
    assert.equal(getSchedule(id).status, 'active');
    next();
    assert.equal((await runDueTickets({ now: Date.parse(at), start: okStart() })).fired.length, 1);
  }
  const ended = getSchedule(id);
  assert.deepEqual([ended.status, ended.runsCount, ended.nextRunAt, listTickets({ scheduleId: id })], ['ended', 2, null, []]);
});

test('overlap policies skip/queue/start, reading the pipelines table when the host has no live view', async () => {
  await checkRows([
    { name: 'overlap policies: skip, queue, start', run: async () => {
      clearTables();
      const mk = (overlap) => createSchedule({ title: overlap, projectDir: DIR, request: REQ, rule: nightly, overlap, now: T0 });
      const live = new Set();
      const isLive = ({ id }) => live.has(id);
      const day1 = Date.parse('2026-09-19T00:00:05Z');
      const day2 = Date.parse('2026-09-20T00:00:05Z');

      const a = mk('skip'); const b = mk('queue'); const c = mk('start');
      await runDueTickets({ now: day1, start: okStart(), isLive });
      for (const s of [a, b, c]) live.add(s.ticket.id);

      const out = await runDueTickets({ now: day2, start: okStart(), isLive });
      const next = (s) => listTickets({ scheduleId: s.schedule.id, all: true }).find((t) => t.runAt === '2026-09-20T00:00:00.000Z');
      assert.equal(next(a).status, 'skipped');
      assert.equal(next(b).status, 'scheduled');
      assert.equal(next(b).queued, true);
      assert.equal(next(c).status, 'fired');
      assert.deepEqual(out.skipped, [next(a).id]);
      assert.ok(listNotifications().some((n) => n.kind === 'skipped' && n.severity === 'info'));
      assert.ok(listTickets({ scheduleId: a.schedule.id }).some((t) => t.runAt === '2026-09-21T00:00:00.000Z'));

      live.clear();
      const out2 = await runDueTickets({ now: day2 + 45 * MIN, start: okStart(), isLive });
      assert.deepEqual(out2.fired, [next(b).id]);
    } },
    { name: 'overlap reads the pipelines table when the host has no live view', run: async () => {
      clearTables();
      const { schedule, ticket } = createSchedule({ title: 'db', projectDir: DIR, request: REQ, rule: nightly, now: T0 });
      await runDueTickets({ now: Date.parse(ticket.runAt) + 1000, start: okStart({ pipelineId: 'feed0001' }) });
      seedPipelineRow({ id: 'feed0001', status: 'running', startedAt: ticket.runAt });
      const out = await runDueTickets({ now: Date.parse('2026-09-20T00:00:05Z'), start: okStart() });
      assert.equal(out.skipped.length, 1);
      getDb().prepare("UPDATE pipelines SET status = 'paused' WHERE id = 'feed0001'").run();
      const out2 = await runDueTickets({ now: Date.parse('2026-09-21T00:00:05Z'), start: okStart() });
      assert.equal(out2.fired.length, 1, 'a paused previous run does not block the next occurrence');
      assert.equal(getSchedule(schedule.id).runsCount, 2);
    } },
  ]);
});

test('failure streak: three failures pause the series and resume resets it; error counts, done resets, stopped/paused do not', async () => {
  await checkRows([
    { name: 'failure streak: three failures in a row pause the series; resume resets it', run: async () => {
      clearTables();
      const { schedule } = createSchedule({ title: 'Weekly deps', projectDir: DIR, request: REQ, rule: nightly, maxFailures: 3, now: T0 });
      const fail = async () => ({ ok: false, error: 'GitHub token rejected' });
      for (const day of ['19', '20', '21']) await runDueTickets({ now: Date.parse(`2026-09-${day}T00:00:05Z`), start: fail });
      const s = getSchedule(schedule.id);
      assert.equal(s.status, 'paused');
      assert.equal(s.pauseReason, 'failure_streak');
      assert.equal(s.failureStreak, 3);
      assert.equal(s.nextRunAt, null);
      assert.equal(listTickets({ scheduleId: schedule.id }).length, 0, 'a paused series has no pending occurrence');
      assert.deepEqual(kinds(), ['failed', 'failed', 'failed', 'paused']);

      const resumed = resumeSchedule(schedule.id, { now: Date.parse('2026-09-21T09:00:00Z') });
      assert.equal(resumed.status, 'active');
      assert.equal(resumed.failureStreak, 0);
      assert.equal(resumed.nextRunAt, '2026-09-22T00:00:00.000Z');
      assert.equal(listNotifications({ unread: true }).filter((n) => n.kind === 'paused').length, 0);
    } },
    { name: 'a run that ends in error counts towards the streak; done resets it; stopped and paused do not count', run: async () => {
      clearTables();
      const { schedule } = createSchedule({ title: 'S', projectDir: DIR, request: REQ, rule: nightly, maxFailures: 2, now: T0 });
      const night = async (day) => {
        const out = await runDueTickets({ now: Date.parse(`2026-09-${day}T00:00:05Z`), start: okStart() });
        return out.fired[0];
      };
      recordOutcome(await night('19'), { status: 'error', detail: 'tests failed' });
      assert.equal(getSchedule(schedule.id).failureStreak, 1);
      recordOutcome(await night('20'), { status: 'stopped' });
      recordOutcome(await night('21'), { status: 'paused', reason: 'usage_limit' });
      assert.equal(getSchedule(schedule.id).failureStreak, 1);
      assert.equal(getSchedule(schedule.id).status, 'active');
      recordOutcome(await night('22'), { status: 'done' });
      assert.equal(getSchedule(schedule.id).failureStreak, 0);
      assert.ok(kinds().includes('run_paused'));
      const never = createSchedule({ title: 'N', projectDir: DIR, request: REQ, rule: nightly, maxFailures: 0, now: T0 });
      for (const day of ['19', '20', '21', '22']) await runDueTickets({ now: Date.parse(`2026-09-${day}T00:00:05Z`), start: async () => ({ ok: false, error: 'x' }), });
      assert.equal(getSchedule(never.schedule.id).status, 'active');
    } },
  ]);
});

test('series catch-up: at most one late occurrence after downtime, and grace is capped at the time to the next occurrence', async () => {
  await checkRows([
    { name: 'catch-up after downtime starts at most one late occurrence', run: async () => {
      clearTables();
      const { schedule } = createSchedule({ title: 'C', projectDir: DIR, request: REQ, rule: nightly, graceMin: 360, now: T0 });
      const back = Date.parse('2026-09-23T01:00:00Z');
      const started = [];
      let out = await runDueTickets({ now: back, start: async (t) => { started.push(t.runAt); return { ok: true }; } });
      assert.equal(out.missed.length, 1);
      assert.deepEqual(started, []);
      assert.equal(getSchedule(schedule.id).nextRunAt, '2026-09-24T00:00:00.000Z');
      out = await runDueTickets({ now: back + MIN, start: okStart() });
      assert.deepEqual(out.fired, []);
    } },
    { name: 'the grace window of a series is capped at the time to its next occurrence', run: async () => {
      clearTables();
      const hourlyish = { freq: 'daily', time: '02:00', tz: 'Europe/Berlin', anchor: '2026-09-18' };
      const { ticket } = createSchedule({ title: 'G', projectDir: DIR, request: REQ, rule: hourlyish, graceMin: 10080, now: T0 });
      const out = await runDueTickets({ now: Date.parse(ticket.runAt) + 25 * HOUR, start: okStart() });
      assert.equal(out.missed.length, 1);
    } },
  ]);
});

test('a ticket stuck in firing comes back once its owner is gone, never from an owner that may still start it; purge drops old ended rows and keeps the missed ones', async () => {
  const t = createTicket({ projectDir: DIR, runAtMs: T0, request: REQ, now: T0 });
  assert.equal(claimTicket(t.id, { pid: 777, host: hostname() }), true);
  assert.equal(recoverScheduler({ now: T0 + MIN, pidAlive: () => true }), 0);
  assert.equal(recoverScheduler({ now: T0 + MIN, pidAlive: () => false }), 1);
  assert.equal(getTicket(t.id).status, 'scheduled');

  cancelTicket(t.id, { now: T0 });
  assert.deepEqual(purgeScheduler({ now: T0 + 10 * 86400000 }), { tickets: 0, schedules: 0 });
  const missed = createTicket({ projectDir: DIR, runAtMs: T0, request: REQ, ifMissed: 'skip', now: T0 });
  assert.deepEqual((await runDueTickets({ now: T0 + HOUR, start: okStart() })).missed, [missed.id]);
  assert.equal(purgeScheduler({ now: T0 + 40 * 86400000 }).tickets, 1);
  assert.equal(getTicket(missed.id).status, 'missed');

  const elsewhere = { pidAlive: () => false, host: 'this-machine' };
  const owned = createTicket({ projectDir: DIR, runAtMs: T0, request: REQ, ownerPid: 5, ownerHost: 'other-machine', now: T0 });
  const early = await runDueTickets({ now: T0 + MIN, start: okStart(), ...elsewhere });
  assert.deepEqual([early.waiting, early.fired], [[owned.id], []]);
  assert.deepEqual((await runDueTickets({ now: T0 + 3 * MIN, start: okStart(), ...elsewhere })).fired, [owned.id]);
  const claimed = createTicket({ projectDir: DIR, runAtMs: T0, request: REQ, now: T0 });
  assert.equal(claimTicket(claimed.id, { pid: 5, host: 'other-machine', now: T0 }), true);
  assert.equal(recoverScheduler({ now: T0 + 5 * MIN, ...elsewhere }), 0);
  assert.equal(recoverScheduler({ now: T0 + 11 * MIN, ...elsewhere }), 1);
});

test('an interrupted predecessor with a resume point keeps its dependents waiting under either policy, then fires them on its branch once it finishes', async () => {
  seedPipelineRow({ id: 'p0000091', title: 'Slice 1', status: 'interrupted', startedAt: new Date(T0).toISOString(), branch: { source: 'main', feature: 'worca-cc/slice-1' } });
  withPoint('p0000091');
  const on = { kind: 'pipeline', id: 'p0000091' };
  const slice2 = createTicket({ projectDir: DIR, title: 'Slice 2', request: REQ, after: on, sourceFromPrevious: true, now: T0 });
  const any = createTicket({ projectDir: DIR, title: 'Any', request: REQ, after: on, afterPolicy: 'any', now: T0 });
  const forced = createTicket({ projectDir: DIR, title: 'Forced', request: REQ, after: on, now: T0 });
  const gate = (policy) => predecessorState(on, { policy, now: T0 });
  assert.deepEqual([gate('done').state, gate('any').state], ['waiting', 'waiting'], 'clarify: wait under any too, like a paused run');
  assert.equal(gate('done').status, 'interrupted', 'the waiting answer carries the status the UI words as "waits for a Resume"');

  const started = [];
  const start = async (t) => {
    const p = predecessorState(t.after, { policy: t.after.policy });
    started.push({ id: t.id, from: t.sourceFromPrevious ? previousBranchesOf(p.pipelineId) : null });
    return { ok: true };
  };
  requestRunNow(forced.id, { now: T0 });
  let out = await runDueTickets({ now: T0 + MIN, start });
  assert.deepEqual(out.fired, [forced.id], 'Run now still bypasses the gate');
  assert.deepEqual(out.waiting.sort(), [slice2.id, any.id].sort());
  assert.deepEqual(out.missed, [], 'the bug: interrupted no longer misses its dependents');
  assert.equal(getTicket(slice2.id).status, 'scheduled');
  assert.equal(getTicket(slice2.id).failReason, null);

  getDb().prepare("UPDATE pipelines SET status = 'running' WHERE id = 'p0000091'").run();
  out = await runDueTickets({ now: T0 + 2 * MIN, start });
  assert.deepEqual(out.waiting.sort(), [slice2.id, any.id].sort(), 'still waiting while the resumed run runs');
  getDb().prepare("UPDATE pipelines SET status = 'done', resume_point = NULL WHERE id = 'p0000091'").run();
  out = await runDueTickets({ now: T0 + 3 * MIN, start });
  assert.deepEqual(out.fired.sort(), [slice2.id, any.id].sort());
  assert.deepEqual(started.find((s) => s.id === slice2.id).from, { sourceBranch: 'worca-cc/slice-1' }, 'sourceFromPrevious: the predecessor\'s branch');
  assert.equal(getTicket(slice2.id).status, 'fired');
});

test('a predecessor that ends badly, is canceled, removed or archived strands its dependent as missed (any-policy and Run now go through)', async () => {
  await checkRows([
    { name: 'a predecessor that ends badly makes the dependent missed; any-policy and Run now go through', run: async () => {
      clearTables();
      seedPipelineRow({ id: 'g0000003', title: 'Refactor', status: 'error', startedAt: new Date(T0).toISOString() });
      const strict = createTicket({ projectDir: DIR, title: 'Tests', request: REQ, after: { kind: 'pipeline', id: 'g0000003' }, now: T0 });
      const loose = createTicket({ projectDir: DIR, title: 'Docs', request: REQ, after: { kind: 'pipeline', id: 'g0000003' }, afterPolicy: 'any', now: T0 });
      const out = await runDueTickets({ now: T0 + MIN, start: okStart() });
      assert.deepEqual(out.missed, [strict.id]); assert.deepEqual(out.fired, [loose.id]);
      assert.equal(getTicket(strict.id).status, 'missed');
      const n = listNotifications().find((x) => x.ticketId === strict.id);
      assert.equal(n.kind, 'missed');
      requestRunNow(strict.id, { now: T0 + 2 * MIN });
      const again = await runDueTickets({ now: T0 + 2 * MIN, start: okStart() });
      assert.deepEqual(again.fired, [strict.id]);
    } },
    { name: 'a ticket predecessor that is canceled or removed strands its dependent as missed', run: async () => {
      clearTables();
      const a = createTicket({ projectDir: DIR, title: 'A', runAtMs: T0 + HOUR, request: REQ, now: T0 });
      const b = createTicket({ projectDir: DIR, title: 'B', request: REQ, after: { kind: 'ticket', id: a.id }, now: T0 });
      assert.deepEqual((await runDueTickets({ now: T0 + MIN, start: okStart() })).waiting, [b.id]);
      cancelTicket(a.id, { now: T0 + 2 * MIN });
      const out = await runDueTickets({ now: T0 + 3 * MIN, start: okStart() });
      assert.deepEqual(out.missed, [b.id]);
      seedPipelineRow({ id: 'g0000004', title: 'Gone', status: 'running', startedAt: new Date(T0).toISOString() });
      const c = createTicket({ projectDir: DIR, title: 'C', request: REQ, after: { kind: 'pipeline', id: 'g0000004' }, now: T0 });
      getDb().prepare("DELETE FROM pipelines WHERE id = 'g0000004'").run();
      const out2 = await runDueTickets({ now: T0 + 4 * MIN, start: okStart() });
      assert.deepEqual(out2.missed, [c.id]);
    } },
    { name: 'archiving the predecessor (History delete keeps the row, removes its branch) strands the dependent as missed', run: async () => {
      clearTables();
      seedPipelineRow({ id: 'g0000006', title: 'Old', status: 'running', startedAt: new Date(T0).toISOString(), branch: { source: 'main', feature: 'worca/old-g0000006' } });
      const t = createTicket({ projectDir: DIR, title: 'Next', request: REQ, after: { kind: 'pipeline', id: 'g0000006' }, sourceFromPrevious: true, now: T0 });
      assert.deepEqual((await runDueTickets({ now: T0 + MIN, start: okStart() })).waiting, [t.id]);
      getDb().prepare("UPDATE pipelines SET status = 'done', archived_at = ? WHERE id = 'g0000006'").run(new Date(T0 + 2 * MIN).toISOString());
      const out = await runDueTickets({ now: T0 + 3 * MIN, start: okStart() });
      assert.deepEqual(out.missed, [t.id]); assert.deepEqual(out.fired, []);
    } },
  ]);
});

test('a same-branch predecessor: the gate waits while its merge back is pending (bounded); previousBranchesOf → source once merged, hidden branch otherwise; the pull request of a stacked run leaves a branch that is merged already', () => {
  const pk = projectKey(DIR);
  const fresh = new Date().toISOString();
  const seed = (id, branch, updatedAt = fresh, status = 'done') => { seedPipelineRow({ id, projectKey: pk, status, updatedAt, branch }); return id; };
  const merged = seed('sab-merged', { source: 'main', feature: 'worca-cc/h-1', worktreeDir: '/w/1', sameAsSource: true, mergeBack: { merged: true, sha: 'a'.repeat(40) } });
  const failed = seed('sab-failed', { source: 'main', feature: 'worca-cc/h-2', worktreeDir: '/w/2', sameAsSource: true, mergeBack: { merged: false, kind: 'dirty' } });
  const tearing = seed('sab-tearing', { source: 'main', feature: 'worca-cc/h-3', worktreeDir: '/w/3', sameAsSource: true });
  const crashed = seed('sab-crashed', { source: 'main', feature: 'worca-cc/h-4', worktreeDir: '/w/4', sameAsSource: true },
    new Date(Date.now() - 11 * 60_000).toISOString());
  const setupFailed = seed('sab-setup', { source: 'main', sync: { result: 'remote-start' }, sameAsSource: true });
  const plain = seed('sab-plain', { source: 'main', feature: 'worca-cc/p-5' });
  const interrupted = seed('sab-interrupted', { source: 'main', feature: 'worca-cc/h-6', worktreeDir: '/w/6', sameAsSource: true }, fresh, 'interrupted');
  const parked = seed('sab-parked', { source: 'main', feature: 'worca-cc/h-7', worktreeDir: '/w/7', sameAsSource: true }, fresh, 'interrupted');
  withPoint(parked);
  assert.deepEqual(previousBranchesOf(merged), { sourceBranch: 'main' });
  assert.deepEqual(previousBranchesOf(failed), { sourceBranch: 'worca-cc/h-2' });
  assert.deepEqual(previousBranchesOf(tearing), { pending: true });
  assert.deepEqual(previousBranchesOf(crashed), { sourceBranch: 'worca-cc/h-4' }, 'bounded: past MERGE_BACK_WAIT_MS the hidden branch is the answer');
  assert.equal(previousBranchesOf(setupFailed), null, 'no worktree → nothing to wait for: "left no branch", never a wait forever');
  assert.deepEqual(previousBranchesOf(plain), { sourceBranch: 'worca-cc/p-5' }, 'unchanged for every other run');
  assert.deepEqual(previousBranchesOf(interrupted), { sourceBranch: 'worca-cc/h-6' }, 'never pending: an interrupted run merges nothing back');
  assert.deepEqual(previousBranchesOf(parked), { sourceBranch: 'worca-cc/h-7' }, 'a resumable interrupted run is never pending either');
  const gate = (id) => predecessorState({ kind: 'pipeline', id }).state;
  assert.equal(gate(tearing), 'waiting', 'a done same-branch run still merging back holds EVERY dependent (no attempt, no retry_at)');
  assert.equal(gate(merged), 'ok');
  assert.equal(gate(failed), 'ok');
  assert.equal(gate(crashed), 'ok');
  assert.equal(gate(setupFailed), 'ok');
  assert.equal(gate(plain), 'ok', 'unchanged for every other run');
  assert.equal(gate(interrupted), 'bad', 'no resume point: it can never resume, so it ended — the answer it always had');
  assert.equal(gate(parked), 'waiting', 'resumable: it waits for its Resume like a paused run (was `bad` before this fix)');

  const onPlain = seed('sab-on-plain', { source: 'worca-cc/p-5', feature: 'worca-cc/p-8' });
  const t = createTicket({ projectDir: DIR, request: REQ, after: { kind: 'pipeline', id: plain }, sourceFromPrevious: true });
  markTicketFired(t.id, { pipelineId: onPlain });
  const chain = chainBaseBranchesOf(onPlain);
  assert.deepEqual(chain, ['main', 'worca-cc/p-5']);
  for (const [state, url, base] of [[null, null, 'worca-cc/p-5'], ['OPEN', 'https://github.com/o/r/pull/5', 'worca-cc/p-5'], ['MERGED', 'https://github.com/o/r/pull/5', null]]) {
    getDb().prepare('UPDATE pipelines SET pr_url = ?, pr_state = ? WHERE id = ?').run(url, state, plain);
    assert.equal(stackedPrBaseOf(onPlain, chain), base, `the run before: ${state}`);
  }
});

test('hold: a run before that ends with an error keeps the after-ticket scheduled, adds no notification, and names it in out.blocked', async () => {
  seedPipelineRow({ id: 'h0000001', title: 'Roles', status: 'error', startedAt: new Date(T0).toISOString() });
  const t = createTicket({ projectDir: DIR, title: 'Invites', request: REQ, after: { kind: 'pipeline', id: 'h0000001' }, afterPolicy: 'hold', sourceFromPrevious: true, now: T0 });
  const started = [];
  const out = await runDueTickets({ now: T0 + MIN, start: async (tk) => { started.push(tk.id); return { ok: true }; } });
  assert.deepEqual(out.blocked, [t.id]);
  assert.deepEqual(out.missed, []); assert.deepEqual(out.fired, []); assert.deepEqual(started, []);
  const held = getTicket(t.id);
  assert.equal(held.status, 'scheduled');
  assert.equal(held.runAt, AFTER_RUN_AT, 'its row is not written');
  assert.equal(held.failReason, null);
  assert.deepEqual(listNotifications(), [], 'no notification');
  assert.deepEqual((await runDueTickets({ now: T0 + 2 * MIN, start: okStart() })).blocked, [t.id]);
  requestRunNow(t.id, { now: T0 + 3 * MIN });
  assert.deepEqual((await runDueTickets({ now: T0 + 3 * MIN, start: okStart() })).fired, [t.id]);
});

