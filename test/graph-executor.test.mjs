import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { allocateOutputs, allocateVerdict, readDecomposition, runAgentExecution, _testing } from '../src/core/graph/executor.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const scratch = [];
const tmp = (p) => { const d = tmpDir(p); scratch.push(d); return d; };
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

const pipelineDir = tmp('worca-exec-pipe-');
const projectDir = tmp('worca-exec-proj-');

function runCtx(over = {}) {
  let v = 0;
  return {
    pipelineDir, projectDir, baseName: 'feature', datePrefix: '01-01-26',
    workspaceKey: null, duplicateKey: false, slice: null,
    planVersion: () => { v += 1; return v; },
    ...over,
  };
}

test('8b E1: a verifier that never wrote its verdict PAUSES the node (VERDICT_MISSING), never the clean path', async () => {
  const nodeObj = { id: 'n_c', kind: 'agent', key: 'custom', config: {}, agentPrompt: 'You are custom.', tools: [] };
  const meta = { ...CUSTOM, mockRole: 'generic-producer' };
  await assert.rejects(() => runAgentExecution(ctx8({ node: nodeObj, meta, ports: meta })), (e) => {
    assert.equal(e.code, 'VERDICT_MISSING');
    assert.equal(e.errorClass, null, 'never sniffed into a retry class');
    return true;
  });
  const optional = { ...nodeObj, config: { verdictOptional: true } };
  const r = await runAgentExecution(ctx8({ node: optional, meta, ports: meta }));
  assert.deepEqual(r.verdict.issues, []);
  assert.equal(r.warnings.length, 1);
  const ok = await runAgentExecution(ctx8());
  assert.deepEqual(ok.warnings, []);
});

test('8c a verdict file that EXISTS but is garbage fails the execution', async () => {
  const c = ctx8();
  _testing.runClaude = async () => { writeFileSync(c.verdict.path, '{"issues": [ truncated', 'utf8'); return { text: 'done' }; };
  try {
    await assert.rejects(() => runAgentExecution(c), (e) => {
      assert.equal(e.code, 'BAD_VERDICT');
      return true;
    });
  } finally { _testing.runClaude = null; }
});

test('8d E8: an output the verdict fires that the agent never wrote does not publish', async () => {
  const PRODUCER = {
    displayName: 'Maker', runnerType: 'producer', mockRole: 'generic-producer',
    inputs: [{ id: 'task', type: 'md', required: true }],
    outputs: [{ id: 'plan', type: 'md', when: 'always', filename: 'maker-plan.md', store: 'run' },
      { id: 'extra', type: 'md', when: 'blocking', filename: 'maker-extra.md', store: 'run' }],
  };
  const nodeObj = { id: 'n_m', kind: 'agent', key: 'maker', config: {}, agentPrompt: 'You make.', tools: [] };
  const rc = runCtx();
  const c = ctx8({ node: nodeObj, nodeId: 'n_m', meta: PRODUCER, ports: PRODUCER, bindings: { task: { type: 'md', path: '/abs/task.md' } },
    outputs: allocateOutputs({ node: nodeObj, ports: PRODUCER, ordinal: 1, runCtx: rc }), verdict: null });
  let write = '';
  _testing.runClaude = async () => { if (write !== null) writeFileSync(c.outputs.plan.path, write, 'utf8'); return { text: 'done' }; };
  try {
    write = null;
    await assert.rejects(() => runAgentExecution(c), (e) => {
      assert.equal(e.code, 'OUTPUT_MISSING');
      assert.equal(e.errorClass, null);
      return true;
    });
    write = '';
    await assert.rejects(() => runAgentExecution(c), (e) => e.code === 'OUTPUT_MISSING');
    write = '# plan\n';
    const ok = await runAgentExecution(c);
    assert.equal(ok.outputs.plan.path, c.outputs.plan.path);
  } finally { _testing.runClaude = null; }
});

test('8e E6: a retry never reads the previous attempt\'s output or verdict; a bound input is never cleared, not even as an output of the same step', async () => {
  const c = ctx8();
  writeFileSync(c.verdict.path, JSON.stringify({ issues: [], summary: 'stale clean' }), 'utf8');
  writeFileSync(c.outputs.review.path, 'stale', 'utf8');
  const input = join(pipelineDir, 'in-place.md');
  writeFileSync(input, 'input', 'utf8');
  let sawVerdict = null;
  _testing.runClaude = async () => {
    let v = true; try { readFileSync(c.verdict.path); } catch { v = false; }
    sawVerdict = v;
    return { text: 'hit its turn cap' };
  };
  try {
    await assert.rejects(() => runAgentExecution({ ...c, bindings: { ...c.bindings, inPlace: { type: 'md', path: input } }, outputs: { ...c.outputs, inPlace: { path: input } } }),
      (e) => e.code === 'VERDICT_MISSING');
    assert.equal(sawVerdict, false, 'the stale verdict was removed before the spawn');
    assert.equal(readFileSync(input, 'utf8'), 'input');
    writeFileSync(c.verdict.path, JSON.stringify({ issues: [], summary: 'own write' }), 'utf8');
    const r = await runAgentExecution({ ...c, resumeSessionId: 'sess-1' });
    assert.equal(r.verdict.summary, 'own write');
  } finally { _testing.runClaude = null; }
});

const CUSTOM = {
  displayName: 'Custom Agent',
  runnerType: 'verifier',
  promptHints: 'Read {pipelineDir}/notes.md at cycle {cycle}. Changes are {diffInstruction}.',
  workspaceStrategy: null,
  verdict: { filename: 'custom-review-cycle{cycle}.json' },
  mockRole: 'generic-verifier',
  inputs: [
    { id: 'fix', type: 'md', loop: true, as: 'fix-review', directive: 'FIX ARM' },
    { id: 'plan', type: 'md', required: true, directive: 'PLAN ARM' },
    { id: 'await', type: 'any', synthetic: true },
  ],
  outputs: [
    { id: 'review', type: 'md', when: 'blocking', filename: 'custom-review-cycle{cycle}.md', store: 'run' },
    { id: 'pass', type: 'void', when: 'clean' },
  ],
};

const TPL8 = {
  id: 'wf_8', name: 'T', version: 2, domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task' }, { id: 'n_c', kind: 'agent', key: 'custom' }],
  wires: [],
};

function ctx8(over = {}) {
  const nodeObj = { id: 'n_c', kind: 'agent', key: 'custom', config: {}, fanOut: false, agentPrompt: 'You are custom.', tools: [] };
  const rc = runCtx();
  const bindings = { plan: { type: 'md', path: '/abs/plan.md' } };
  return {
    node: nodeObj, nodeId: 'n_c', executionId: 'x:n_c:2', ordinal: 2, cycle: 2,
    template: TPL8, ports: CUSTOM, meta: CUSTOM, bindings,
    trigger: { wireIds: [], freshPorts: ['plan'] },
    outputs: allocateOutputs({ node: nodeObj, ports: CUSTOM, ordinal: 2, runCtx: rc }),
    verdict: allocateVerdict({ node: nodeObj, ports: CUSTOM, ordinal: 2, runCtx: rc }),
    expandsPort: null, runCtx: rc, priorAnswers: [],
    projectDir, pipelineDir, taskPrompt: 'BUILD IT', toolInstruction: 'TOOLS', extras: [],
    checkpointRef: 'abc1234', workspace: null, agentPrompts: {}, claudeOpts: { mock: true },
    ...over,
  };
}

test('19 decompositionProblems: unique safe ids, positive integer ordinals, files inside the pipeline dir, a task cap', async () => {
  const { decompositionProblems } = await import('../src/core/graph/executor.mjs');
  const ok = { phases: [{ ordinal: 1, tasks: [{ id: 'p1t1', file: 'tasks/a.md' }, { id: 'p1t2', file: 'tasks/b.md' }] },
    { ordinal: 2, tasks: [{ id: 'p2t1', file: 'tasks/c.md' }] }] };
  assert.deepEqual(decompositionProblems(ok, pipelineDir), []);
  const task = (id, file = `tasks/${id}.md`) => ({ id, file });
  const phase = (ordinal, ...tasks) => ({ ordinal, tasks });
  const refused = {
    'one id twice': [phase(1, task('t1', 'tasks/a.md'), task('t1', 'tasks/b.md'))],
    'an id with a path in it': [phase(1, task('../../x', 'tasks/a.md'))],
    'a phase number that is text': [phase(1, task('a')), phase('1', task('b'))],
    'one phase number twice': [phase(1, task('a')), phase(1, task('b'))],
    'a file above the run folder': [phase(1, task('a', '../../../../etc/passwd'))],
    'an absolute file': [phase(1, task('a', '/etc/passwd'))],
    'too many tasks': [phase(1, ...Array.from({ length: 51 }, (_, i) => task(`t${i}`)))],
  };
  assert.deepEqual(Object.keys(refused).filter((why) => decompositionProblems({ phases: refused[why] }, pipelineDir).length !== 1), []);
  const fenced = join(pipelineDir, 'fenced-decomp.json');
  writeFileSync(fenced, 'Manifest:\n```json\n' + JSON.stringify(ok) + '\n```\n', 'utf8');
  assert.equal((await readDecomposition(fenced)).phases.length, 2);
});

const limitCtx = (config, { id = 'n_c', ...over } = {}) => ctx8({
  node: { id, kind: 'agent', key: 'custom', config, agentPrompt: 'x', tools: [] }, nodeId: id, signal: new AbortController().signal, ...over,
});

const MIN = 60_000;
const HOUR = 60 * MIN;

async function fakedSpawn(t, config, { pid = null, busy = false, ...ctxOver } = {}) {
  const { noteSpawned } = await import('../src/core/agent-tree.mjs');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let opts = null;
  let resolve = null;
  const probed = [];
  _testing.treeBusy = async (p) => { probed.push(p); return busy; };
  _testing.runClaude = (o) => new Promise((res, rej) => {
    opts = o;
    resolve = res;
    if (pid != null) noteSpawned(pid);
    const aborted = () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (o.signal.aborted) aborted(); else o.signal.addEventListener('abort', aborted, { once: true });
  });
  const stop = new AbortController();
  let ended = false;
  const done = runAgentExecution(limitCtx(config, { signal: stop.signal, ...ctxOver })).then(() => null, (e) => e)
    .finally(() => { ended = true; });
  t.after(async () => { stop.abort(); await done; _testing.runClaude = null; _testing.treeBusy = null; });
  const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
  while (!opts) {
    if (ended) assert.fail(`the spawn ended before the agent ran: ${(await done)?.message}`);
    await new Promise((r) => setImmediate(r));
  }
  return {
    probed,
    stop: () => stop.abort(),
    stopped: () => opts.signal.aborted,
    pass: async (ms) => { t.mock.timers.tick(ms); await settle(); },
    say: () => opts.onEvent({ type: 'text', text: 'still here' }),
    done,
    finish: () => { resolve({ text: 'ok' }); return done; },
  };
}

test('R-po-1: with no limit set, a node quiet for 45 min and running for 12 hours is never stopped by time (faked timers)', async (t) => {
  const s = await fakedSpawn(t, {}, { pid: 4242 });
  await s.pass(45 * MIN);
  assert.equal(s.stopped(), false, 'quiet for 45 min');
  s.say();
  await s.pass(12 * HOUR - 45 * MIN);
  assert.equal(s.stopped(), false, 'running for 12 hours');
  await s.pass(24 * HOUR);
  assert.equal(s.stopped(), false);
  assert.equal(s.probed.length, 0, 'no busy probe without an idle limit');
  const err = await s.finish();
  assert.notEqual(err?.errorClass, 'time_limit');
});

test('R-po-5: n_impl past its 10 min time limit pauses with a message naming the node, the limit and where to change it', async (t) => {
  const s = await fakedSpawn(t, { timeLimitMinutes: 10 }, { id: 'n_impl' });
  await s.pass(10 * MIN - 1);
  assert.equal(s.stopped(), false);
  await s.pass(1);
  const err = await s.done;
  assert.equal(err?.code, 'NODE_TIME_LIMIT');
  assert.equal(err.errorClass, 'time_limit');
});

test('#1450 init guard: a premium [init] model nobody chose stops the spawn with model_confirm; no modelGuard → no guard', async () => {
  const seenEvents = [];
  const initThenHang = (model) => async (opts) => new Promise((resolve, reject) => {
    opts.onEvent({ type: 'session', sessionId: 's-1', model, init: true });
    if (opts.signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
    const t = setTimeout(() => resolve({ text: 'done' }), 50);
    opts.signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
  });
  const guard = (over = {}) => ({ requested: undefined, source: null, step: 'Plan', nodeId: 'n_c', stepKey: 'custom', confirmed: [],
    premium: (id) => id === 'claude-fable-5-2', routed: () => false, ...over });
  const run = async (claudeOpts, model) => {
    const c = ctx8({ node: { id: 'n_c', kind: 'agent', key: 'custom', config: {}, agentPrompt: 'x', tools: [] }, signal: new AbortController().signal,
      claudeOpts: { mock: true, ...claudeOpts }, onEvent: (e) => seenEvents.push(e) });
    _testing.runClaude = initThenHang(model);
    try { return await runAgentExecution(c).then(() => null, (e) => e); } finally { _testing.runClaude = null; }
  };
  const err = await run({ modelGuard: guard() }, 'claude-fable-5-2');
  assert.equal(err?.errorClass, 'model_confirm');
  assert.deepEqual(err.modelConfirm, { nodeId: 'n_c', stepKey: 'custom', model: 'claude-fable-5-2', requested: null, at: 'init' });
  const none = await run({}, 'claude-fable-5-2');
  assert.notEqual(none?.errorClass, 'model_confirm');
  const ok = await run({ modelGuard: guard({ confirmed: ['claude-fable-5-2'] }) }, 'claude-fable-5-2');
  assert.notEqual(ok?.errorClass, 'model_confirm');
  seenEvents.length = 0;
  await run({ modelGuard: guard({ source: 'cli-decides' }) }, 'claude-fable-5-2');
  assert.ok(seenEvents.find((e) => e.type === 'session')?.modelNote);
});
