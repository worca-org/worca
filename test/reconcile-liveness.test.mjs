import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { reconcileStaleRunning, INTERRUPTED_STATUS, HEARTBEAT_INTERVAL_MS } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);
const NOW = Date.parse('2026-06-09T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const FRESH = iso(NOW - 10 * 1000);
const HB_STALE = iso(NOW - 5 * 60 * 1000);
const statusOf = (id) => getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id)?.status;
const HOST = 'thisbox';
const pidAlive = (pid) => pid !== 9999;

test('dead pid on THIS host is reaped immediately even with a fresh row (Arm 1)', () => {
  seedPipelineRow({ id: 'live0001', status: 'running', startedAt: FRESH, updatedAt: FRESH,
    ownerPid: 9999, ownerHost: HOST, heartbeatAt: FRESH });
  const r = reconcileStaleRunning({ host: HOST, now: NOW, pidAlive });
  assert.ok(r.ids.includes('live0001'));
  assert.equal(statusOf('live0001'), INTERRUPTED_STATUS);
});

test('a fresh heartbeat is kept on this host (live pid) and on another host (never PID-probed)', async () => {
  await checkRows([
    { name: 'live pid on THIS host with a fresh heartbeat is kept (Arm 1 miss + Arm 2 miss)', run: () => {
      seedPipelineRow({ id: 'live0002', status: 'running', startedAt: FRESH, updatedAt: FRESH,
        ownerPid: 12345, ownerHost: HOST, heartbeatAt: FRESH });
      const r = reconcileStaleRunning({ host: HOST, now: NOW, pidAlive });
      assert.ok(!r.ids.includes('live0002'));
      assert.equal(statusOf('live0002'), 'running');
    } },
    { name: 'fresh heartbeat on ANOTHER host is kept (never PID-probed, Arm 2 miss)', run: () => {
      seedPipelineRow({ id: 'live0003', status: 'running', startedAt: FRESH, updatedAt: FRESH,
        ownerPid: 9999, ownerHost: 'otherbox', heartbeatAt: FRESH });
      assert.ok(!reconcileStaleRunning({ host: HOST, now: NOW, pidAlive }).ids.includes('live0003'));
    } },
  ]);
});

test('a run whose process belongs to another system user is alive: it is never taken over', (t) => {
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM', syscall: 'kill' }); });
  seedPipelineRow({ id: 'live0008', status: 'running', startedAt: FRESH, updatedAt: FRESH,
    ownerPid: 12345, ownerHost: HOST, heartbeatAt: FRESH });
  assert.ok(!reconcileStaleRunning({ host: HOST, now: NOW }).ids.includes('live0008'));
  assert.equal(statusOf('live0008'), 'running');
});

test('a run that missed two heartbeats is only busy: it is never taken over', () => {
  seedPipelineRow({ id: 'live0009', status: 'running', startedAt: FRESH, updatedAt: FRESH,
    ownerPid: 12345, ownerHost: HOST, heartbeatAt: iso(NOW - 2 * HEARTBEAT_INTERVAL_MS - 1000) });
  assert.ok(!reconcileStaleRunning({ host: HOST, now: NOW, pidAlive }).ids.includes('live0009'));
  assert.equal(statusOf('live0009'), 'running');
});

test('live pid on THIS host with STALE heartbeat is reaped (Arm 2 — PID reuse scenario)', () => {
  seedPipelineRow({ id: 'live0007', status: 'running', startedAt: FRESH, updatedAt: FRESH,
    ownerPid: 12345, ownerHost: HOST, heartbeatAt: HB_STALE });
  const r = reconcileStaleRunning({ host: HOST, now: NOW, pidAlive });
  assert.ok(r.ids.includes('live0007'), 'stale heartbeat reaps even with live pid (PID reuse)');
  assert.equal(statusOf('live0007'), INTERRUPTED_STATUS);
});

test('stale heartbeat on ANOTHER host is reaped (Arm 2)', () => {
  seedPipelineRow({ id: 'live0004', status: 'running', startedAt: FRESH, updatedAt: FRESH,
    ownerPid: 12345, ownerHost: 'otherbox', heartbeatAt: HB_STALE });
  assert.ok(reconcileStaleRunning({ host: HOST, now: NOW, pidAlive }).ids.includes('live0004'));
});

test('reaped row has its owner columns NULLed; the last heartbeat stays as the resume anchor', () => {
  seedPipelineRow({ id: 'live0005', status: 'running', startedAt: FRESH, updatedAt: FRESH,
    ownerPid: 9999, ownerHost: HOST, heartbeatAt: HB_STALE });
  reconcileStaleRunning({ host: HOST, now: NOW, pidAlive });
  const r = getDb().prepare('SELECT owner_pid, owner_host, heartbeat_at FROM pipelines WHERE id = ?').get('live0005');
  assert.equal(r.owner_pid, null);
  assert.equal(r.owner_host, null);
  assert.equal(r.heartbeat_at, HB_STALE);
});

test('legacy ownerless old row still swept by the 30-min time arm (Arm 3)', () => {
  seedPipelineRow({ id: 'live0006', status: 'running',
    startedAt: iso(NOW - 60 * 60 * 1000), updatedAt: iso(NOW - 60 * 60 * 1000) });
  assert.ok(reconcileStaleRunning({ host: HOST, now: NOW, pidAlive }).ids.includes('live0006'));
});
