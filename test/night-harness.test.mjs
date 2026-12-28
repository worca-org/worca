import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { isPause } from '../src/core/run-harness.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { setNightMode, setNightModeToggle } from '../src/core/settings.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { recordCostDelta } from '../src/core/cost-budget.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let home; const prev = {};
before(async () => {
  home = tmpDir('worca-night-h-');
  for (const k of ['HOME', 'USERPROFILE']) { prev[k] = process.env[k]; process.env[k] = home; }
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  await rm(home, { recursive: true, force: true, maxRetries: 3 });
});
beforeEach(async () => { await setNightMode(null); await setNightModeToggle('auto'); });

function fakeClock(start = Date.parse('2026-09-27T12:00:00Z')) {
  let t = start; let seq = 0; const timers = new Map();
  return {
    now: () => t,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    async tick(ms) {
      t += ms;
      for (const [id, tm] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (tm.at <= t) { timers.delete(id); tm.fn(); }
      await new Promise((r) => setImmediate(r));
    },
    pending: () => timers.size,
  };
}
const Q = [{ id: 'a', question: 'A?', options: ['x', 'y'], confidence: [90, 10], recommended: 'x' }];

test('not eligible → never decided; per-run opt-in makes it eligible', async () => {
  await setNightMode({ enabled: false, graceMinutes: 1 });
  const clock = fakeClock();
  const off = createOrchestrator({ projectDir: '/tmp/night-h3', nightClock: clock });
  off._ask({ id: 'c3', kind: 'clarify', questions: Q }).catch(() => {});
  await clock.tick(10 * 60_000);
  assert.ok(off.pendingQuestion);
  const on = createOrchestrator({ projectDir: '/tmp/night-h4', nightClock: clock, nightMode: true });
  const p = on._ask({ id: 'c4', kind: 'clarify', questions: Q });
  await clock.tick(61_000);
  await p;
  assert.equal(on.answeredBy('c4'), 'night-mode');
});

test('global toggle on decides immediately; neverDecide waits', async () => {
  await setNightMode({ enabled: true, neverDecide: ['gate'], graceMinutes: 1 });
  await setNightModeToggle('on');
  const clock = fakeClock();
  const orch = createOrchestrator({ projectDir: '/tmp/night-h5', nightClock: clock });
  const p5 = orch._ask({ id: 'c5', kind: 'clarify', questions: Q });
  await clock.tick(0);
  await p5;
  orch._ask({ id: 'g5', kind: 'gate', issues: [] }).catch(() => {});
  await clock.tick(10 * 60_000);
  assert.equal(orch.pendingQuestion?.id, 'g5');

  await setNightMode({ enabled: true, neverDecide: ['questions'], graceMinutes: 1 });
  const other = createOrchestrator({ projectDir: '/tmp/night-h5', nightClock: clock });
  other._ask({ id: 'f5', kind: 'form', origin: 'questions', form: 'pick', version: 1, autoValues: { a: 'x' } }).catch(() => {});
  await clock.tick(10 * 60_000);
  assert.equal(other.pendingQuestion?.id, 'f5', 'questions kept for the person wait, asked as a form too');
});

test('max decisions reached → the run pauses with night_guardrail', async () => {
  await setNightMode({ enabled: true, maxDecisions: 1, graceMinutes: 1 });
  await setNightModeToggle('on');
  const clock = fakeClock();
  const orch = createOrchestrator({ projectDir: '/tmp/night-h6', nightClock: clock });
  orch._nightCount = () => 1;
  orch.state.status = 'running';
  const p6 = orch._ask({ id: 'c6', kind: 'clarify', questions: Q });
  const rejectsDuringTheTick = assert.rejects(p6, (e) => isPause(e));
  await clock.tick(0);
  await rejectsDuringTheTick;
  assert.equal(orch.pauseReason, 'night_guardrail');
});

test('the night spend cap ignores attended daytime spend and counts the unattended stretch', async () => {
  const dir = tmpDir('worca-night-h20-');
  try {
    const { id: pid } = await seedPipeline(dir);
    const at = (iso) => Date.parse(iso);
    recordCostDelta({ pipelineId: pid, amountUsd: 5000, tsMs: at('2026-09-27T10:00:00Z') });
    await setNightMode({ enabled: true, graceMinutes: 1, strategy: 'weights', window: '22:00-08:00', timeZone: 'UTC', spendCapUsd: 1000 });
    const clock = fakeClock(at('2026-09-27T15:00:00Z'));
    const orch = createOrchestrator({ projectDir: '/tmp/night-h20', nightClock: clock, nightMode: true });
    orch.state.status = 'running';
    const p1 = orch._ask({ id: 'c20a', kind: 'clarify', questions: Q });
    await clock.tick(61_000);
    assert.deepEqual(await p1, { answers: [{ id: 'a', choice: 'x' }] }, 'a grace decision at 15:00 is not charged the morning');

    recordCostDelta({ pipelineId: pid, amountUsd: 2000, tsMs: clock.now() });
    const p2 = orch._ask({ id: 'c20b', kind: 'clarify', questions: Q });
    const rejectsDuringTheTick = assert.rejects(p2, (e) => isPause(e));
    await clock.tick(61_000);
    await rejectsDuringTheTick;
    assert.equal(orch.pauseReason, 'night_guardrail');
    assert.ok(Math.abs(orch._nightSpentUsd({ window: '22:00-08:00', timeZone: 'UTC', graceMinutes: 1 }) - 2000) < 1e-9, 'only the unattended $2,000 counts');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
