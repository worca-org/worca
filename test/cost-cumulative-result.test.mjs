import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { writeKeyGraph } from './helpers/export-fixtures.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { prepare } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const home = tmpDir('worca-cumulative-home-');
const prevEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
process.env.HOME = home; process.env.USERPROFILE = home; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
after(() => {
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

const resultFrame = (sessionId, total, usage = { input_tokens: 2, output_tokens: 4 }) =>
  ({ type: 'result', costUsd: total, raw: { type: 'result', subtype: 'success', session_id: sessionId, total_cost_usd: total, usage } });

test('a session reports its total so far: re-woken, paused and resumed, the step, the total and the ledger hold each dollar once', { timeout: 60_000 }, async () => {
  const bill = [];
  const outputsOf = (ctx) => Object.fromEntries((ctx.ports?.outputs || []).map((p) => [p.id, { path: ctx.outputs?.[p.id]?.path ?? null, type: p.type }]));
  let orch;
  const producer = async (ctx) => {
    const sid = `sess-${ctx.executionId}`;
    ctx.onEvent({ type: 'session', sessionId: sid });
    for (const [session, total] of bill.shift()) {
      ctx.onEvent({ type: 'system', raw: { type: 'system', subtype: 'init', session_id: session ?? sid, model: 'claude-sonnet-5-5' } });
      ctx.onEvent(resultFrame(session ?? sid, total));
    }
    if (!bill.length) return { outputs: outputsOf(ctx), verdict: ctx.verdict ? { issues: [], summary: '' } : null, summary: 'x' };
    queueMicrotask(() => orch.pause());
    return new Promise((_ok, reject) => {
      const stop = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (ctx.signal.aborted) stop(); else ctx.signal.addEventListener('abort', stop, { once: true });
    });
  };
  const { id: workflowId } = await writeKeyGraph({ name: 'One step', keys: ['planner'] });
  const base = { projectDir: gitDir('cumulative-cost'), workflowId, auto: true, claude: { mock: true, model: 'claude-sonnet-5-5' }, runners: { producer } };
  const booked = (usd, when) => {
    const st = orch.getState();
    const step = st.steps.find((s) => s.sessionCosts);
    assert.ok(step, 'the step that ran the session keeps its last figure');
    const ledger = prepare('SELECT SUM(amount_usd) AS s FROM cost_ledger WHERE pipeline_id = ? AND step_key = ?').get(st.id, step.key).s;
    const back = readPipelineForResume(st.id);
    const stored = back.steps.find((s) => s.key === step.key);
    for (const [name, figure] of Object.entries({ step: step.costUsd, total: st.totalCostUsd, ledger, 'stored step': stored.costUsd, 'stored total': back.row.total_cost_usd })) {
      assert.ok(Math.abs(figure - usd) < 1e-9, `${when}, ${name}: ${figure} instead of ${usd}`);
    }
    return { key: step.key, sessionCosts: stored.sessionCosts, back };
  };

  bill.push([[null, 1.6936], [null, 1.9886]], [[null, 2.5]], [[null, 3], ['another', 0.25]]);
  orch = createOrchestrator({ ...base, prompt: 'demo' });
  assert.equal((await orch.run()).status, 'paused');
  let { key, sessionCosts, back } = booked(1.9886, 'paused');
  assert.deepEqual(sessionCosts, { [`sess-${key}`]: 1.9886 }, 'the last figure rides exec_meta, for a resumed run');

  for (const [status, usd, when] of [['paused', 2.5, 'resumed and paused again'], ['done', 3.25, 'resumed twice, with a new session at the end']]) {
    orch = createOrchestrator({ ...base, resume: back });
    const res = await orch.resume();
    assert.equal(res.status, status, res.error);
    ({ back } = booked(usd, when));
  }
});
