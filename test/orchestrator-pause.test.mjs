import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { getDb } from '../src/core/db.mjs';
import { REASON } from '../src/core/failure-policy.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

function gitDir() {
  const dir = tmpDir('worca-cc-pause-');
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  return dir;
}

function pausingProducer(getOrch) {
  return async (ctx) => {
    ctx.onEvent({ type: 'session', sessionId: 'sess-hang' });
    ctx.onEvent({ raw: { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu_pause', name: 'Task', input: { description: 'hung child' } }] } } });
    queueMicrotask(() => getOrch().pause());
    return new Promise((_res, rej) => {
      const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
      if (ctx.signal.aborted) onAbort();
      else ctx.signal.addEventListener('abort', onAbort, { once: true });
    });
  };
}

const okVerifier = async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' });

const stopCases = [
  { name: 'before the pause is completed', step: null },
  { name: 'while the paused row is being written', step: '_persist' },
  { name: 'just after the paused row was written', step: '_persist', late: true },
  { name: 'while the diff of a forced pause is built', step: '_buildResults', forced: true },
  { name: 'while the task source hears of a forced pause', step: '_reportToSource', forced: true },
];

test('a stop that lands at any point of a pause wins: the run is stopped, never paused', async () => {
  for (const { name, step, late = false, forced = false } of stopCases) {
  const dir = gitDir();
  let orch;
  orch = ENGINES[0].create({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: pausingProducer(() => orch), verifier: okVerifier },
  });
  let landed = false;
  const complete = orch._completePaused.bind(orch);
  orch._completePaused = () => {
    if (forced) orch.pauseReason = REASON.ERROR;
    if (!step) { landed = true; const done = complete(); orch.stop(); return done; }
    const real = orch[step].bind(orch);
    orch[step] = async (...args) => {
      if (landed) return real(...args);
      landed = true;
      if (!late) orch.stop();
      const out = await real(...args);
      if (late) orch.stop();
      return out;
    };
    return complete();
  };
  const statuses = [];
  const ends = [];
  orch.on('state', (s) => statuses.push(s.status));
  orch.on('done', (d) => ends.push(d.status));
  const res = await orch.run();
  assert.equal(landed, true, 'the stop was placed');
  assert.equal(res.status, 'stopped');
  assert.equal(orch.state.status, 'stopped');
  assert.equal(statuses.slice(statuses.indexOf('stopped')).includes('paused'), false, 'no paused frame after the stop');
  assert.deepEqual(ends, ['stopped'], 'one done frame, and it says stopped');
  const row = getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(orch.state.id);
  assert.deepEqual({ ...row }, { status: 'stopped', resume_point: null });
}
});


test('a run says it is paused only after the fixes of its agents are collected, so Resume meets a saved run', async () => {
  let orch;
  orch = ENGINES[0].create({
    projectDir: gitDir(), prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: pausingProducer(() => orch), verifier: okVerifier },
  });
  const order = [];
  const collect = orch._collectFixes.bind(orch);
  orch._collectFixes = async (...args) => { await collect(...args); if (!args.length) order.push('collected'); };
  orch.on('state', (s) => { if (s.status === 'paused' && !order.includes('paused')) order.push('paused'); });
  assert.equal((await orch.run()).status, 'paused');
  assert.deepEqual(order, ['collected', 'paused']);
});
