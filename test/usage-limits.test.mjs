import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { _resetUsageLimitsForTests, recordClaudeLimit, recordUsageReading, usageLimits, usageLimitsAnswer } from '../src/core/usage-limits.mjs';

useTempHome(after, 'worca-usage-limits-');

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-10T10:00:00Z');

test('the usage limits a person sees are the newest reading of each window, kept over a restart, and gone once the window ended', () => {
  const [session, week] = [T0 + 3 * HOUR, T0 + 72 * HOUR];
  const claude = (fiveHour, sevenDay) => ({ type: 'limit', windows: [
    { window: 'five_hour', utilization: fiveHour, resetsAt: session }, { window: 'seven_day', utilization: sevenDay, resetsAt: week }, { window: 'overage', utilization: 1, resetsAt: week }] });
  const codex = (pct, observedAt) => ({ observedAt, windows: [{ kind: 'session', pct, resetsAt: session }] });
  const seen = (now) => usageLimits({ now }).harnesses.map((h) => [h.engine, h.observedAt, Object.fromEntries(h.windows.map((w) => [w.kind, [w.pct, w.resetsAt]]))]);

  assert.equal(recordClaudeLimit(claude(0.42, 0.1), { now: T0 }), true);
  assert.equal(recordUsageReading('codex', codex(80, T0 + 2 * HOUR), { now: T0 + 2 * HOUR }), true);
  assert.equal(recordClaudeLimit(claude(0.555, 0.11), { now: T0 + HOUR }), true);
  const newest = [['claude', T0 + HOUR, { session: [56, session], week: [11, week] }], ['codex', T0 + 2 * HOUR, { session: [80, session] }]];
  assert.deepEqual(seen(T0 + 2 * HOUR), newest);

  assert.equal(recordUsageReading('codex', codex(20, T0), { now: T0 + 2 * HOUR }), false, 'an old session file read again');
  assert.deepEqual(seen(T0 + 2 * HOUR), newest);
  _resetUsageLimitsForTests();
  assert.deepEqual(seen(T0 + 2 * HOUR), newest);

  assert.deepEqual(seen(session), [['claude', T0 + HOUR, { week: [11, week] }]]);
  const paused = usageLimitsAnswer({ now: T0 + 2 * HOUR, pauses: [{ engine: 'claude', resetsAt: session + HOUR, pausedAt: T0 + 2 * HOUR }] });
  assert.deepEqual(paused.harnesses.find((h) => h.engine === 'claude').windows, [{ kind: 'session', pct: 100, resetsAt: session + HOUR }, { kind: 'week', pct: 11, resetsAt: week }]);
  assert.deepEqual(seen(T0 + 2 * HOUR), newest, 'a paused run does not change the stored reading');
  assert.deepEqual(seen(week), []);
});
