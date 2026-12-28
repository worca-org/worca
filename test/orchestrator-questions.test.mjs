import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { readStepQuestions } from '../src/core/artifacts.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-questions-home-');
  for (const k of ['HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true });
});

const ASKS = { askQuestions: true };

const G_SINGLE = {
  id: 'wf_q_single', name: 'Questions single', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_ask', kind: 'agent', key: 'implementer', x: 200, y: 0, config: { ...ASKS } },
    { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_ask', port: 'plan' } },
    { id: 'w2', from: { node: 'n_ask', port: 'done' }, to: { node: 'n_end', port: 'result' } },
  ],
};

const G_PARALLEL = {
  id: 'wf_q_par', name: 'Questions parallel', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_pa', kind: 'agent', key: 'implementer', x: 200, y: 0, config: { ...ASKS } },
    { id: 'n_pb', kind: 'agent', key: 'planner', x: 200, y: 120, config: { ...ASKS } },
    { id: 'n_and', kind: 'and', x: 400, y: 60, config: { arity: 2 } },
    { id: 'n_end', kind: 'end', x: 600, y: 60, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_pa', port: 'plan' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_pb', port: 'task' } },
    { id: 'w3', from: { node: 'n_pa', port: 'done' }, to: { node: 'n_and', port: 'in1' } },
    { id: 'w4', from: { node: 'n_pb', port: 'plan' }, to: { node: 'n_and', port: 'in2' } },
    { id: 'w5', from: { node: 'n_and', port: 'out' }, to: { node: 'n_end', port: 'result' } },
  ],
};

const QUESTION = (id, text) => ({ id, question: text, options: ['Redis', 'Postgres'] });
const writeQuestions = (path, ...qs) => writeFile(path, JSON.stringify({ questions: qs }), 'utf8');

async function orchFor(graph, { producer, auto = false, tag = 'q' }) {
  await writeGraphWorkflow(graph);
  return createOrchestrator({
    projectDir: gitDir(tag), workflowId: graph.id, prompt: 'demo',
    claude: { mock: true }, auto, runners: { producer },
  });
}


test('enabled node: ask -> answer -> resume same session -> done; rounds persisted', { timeout: 60000 }, async () => {
  const calls = [];
  const orch = await orchFor(G_SINGLE, {
    tag: 'q1',
    producer: async (ctx) => {
      calls.push({
        resume: ctx.resumeSessionId || null,
        answered: ctx.questionsAnswered || [],
        saved: readStepQuestions(orch.getState().id).map((r) => r.answers?.[0]?.choice),
      });
      if (calls.length === 1) ctx.onEvent({ type: 'session', sessionId: 'sess-1' });
      if (calls.length < 3) await writeQuestions(ctx.questionsFile, QUESTION('q1', ['Which storage?', 'And for tests?'][calls.length - 1]));
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  const events = [];
  orch.on('question', (q) => {
    events.push(q);
    setImmediate(() => orch.answer(q.id, { answers: [{ id: 'q1', choice: ['Postgres', 'Redis'][events.length - 1] }] }, 'ada'));
  });

  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);

  assert.equal(events[0].kind, 'questions');
  assert.equal(events[0].nodeId, 'n_ask');
  assert.deepEqual(events.map((e) => e.questions), [
    [{ ...QUESTION('q1', 'Which storage?'), allowFreeText: true }], [{ ...QUESTION('q1', 'And for tests?'), allowFreeText: true }]]);

  const [storage, tests] = [{ id: 'q1', question: 'Which storage?', choice: 'Postgres' }, { id: 'q1', question: 'And for tests?', choice: 'Redis' }];
  assert.deepEqual(calls, [
    { resume: null, answered: [], saved: [] },
    { resume: 'sess-1', answered: [storage], saved: ['Postgres'] },
    { resume: 'sess-1', answered: [storage, tests], saved: ['Postgres', 'Redis'] },
  ], 'each round goes on in the same session with every answer so far, saved before: a crash does not ask again');

  const rows = readStepQuestions(orch.getState().id);
  assert.deepEqual(rows.map((r) => [r.nodeId, r.round, r.answers, r.answeredBy]), [['n_ask', 1, [storage], 'ada'], ['n_ask', 2, [tests], 'ada']]);
});

test('auto mode: the loop is suppressed — no gate, one run, no round file', { timeout: 60000 }, async () => {
  const seen = [];
  const orch = await orchFor(G_SINGLE, {
    tag: 'q3', auto: true,
    producer: async (ctx) => {
      seen.push({ enabled: !!ctx.questionsEnabled, file: ctx.questionsFile ?? null });
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  let asks = 0;
  orch.on('question', () => { asks += 1; });

  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(asks, 0, 'auto mode never gates the user mid-node');
  assert.deepEqual(seen, [{ enabled: false, file: null }], 'one run, questions disabled, no file allocated');
  assert.deepEqual(readStepQuestions(orch.getState().id), []);
});

test('parallel group: both enabled nodes gate once, and the asks serialize through one slot', { timeout: 60000 }, async () => {
  const asked = new Set();
  let bothArmed;
  const armed = new Promise((resolve) => { bothArmed = resolve; });
  let armedCount = 0;
  const orch = await orchFor(G_PARALLEL, {
    tag: 'q5',
    producer: async (ctx) => {
      if (ctx.questionsFile && !asked.has(ctx.nodeId)) {
        asked.add(ctx.nodeId);
        await writeQuestions(ctx.questionsFile, QUESTION('q1', `${ctx.nodeId}?`));
        if ((armedCount += 1) === 2) bothArmed();
      }
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  const trace = [];
  orch.on('question', (q) => {
    trace.push(`open:${q.nodeId}`);
    armed.then(() => setTimeout(() => {
      trace.push(`answer:${q.nodeId}`);
      orch.answer(q.id, { answers: [{ id: 'q1', choice: 'Redis' }] });
    }, 20));
  });

  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const opened = trace.filter((t) => t.startsWith('open:')).map((t) => t.slice(5));
  assert.deepEqual([...opened].sort(), ['n_pa', 'n_pb'], 'both nodes gated exactly once');
  for (let i = 0; i < trace.length; i += 2) {
    assert.ok(trace[i].startsWith('open:'), `trace[${i}] should be an open: ${JSON.stringify(trace)}`);
    assert.equal(trace[i + 1], `answer:${trace[i].slice(5)}`, `unserialized asks: ${JSON.stringify(trace)}`);
  }
  const st = orch.getState();
  for (const nodeId of ['n_pa', 'n_pb']) {
    assert.equal(st.steps.find((s) => s.nodeId === nodeId)?.status, 'done', `${nodeId} finished`);
  }
});

test('Clarify asks as many questions as the workflow allows, the first ones, and the answers a person typed go to the plan and to the record', { timeout: 60000 }, async () => {
  await writeGraphWorkflow({ id: 'wf_one-question', name: 'One question', domain: 'coding',
    nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_clarify', kind: 'agent', key: 'clarify', x: 200, y: 0, config: { maxQuestions: 1 } },
      { id: 'n_plan', kind: 'agent', key: 'planner', x: 400, y: 0, config: {} }, { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} }],
    wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_clarify', port: 'task' } }, { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
      { id: 'w3', from: { node: 'n_clarify', port: 'answers' }, to: { node: 'n_plan', port: 'answers' } }, { id: 'w4', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_end', port: 'result' } }] });
  let atPlan = null;
  const orch = createOrchestrator({ projectDir: gitDir('one-question'), workflowId: 'wf_one-question', prompt: 'demo', claude: { mock: true }, runners: {
    producer: async (ctx) => { atPlan = JSON.parse(await readFile(ctx.bindings.answers.path, 'utf8')); return { outputs: outsOf(ctx), verdict: null, summary: '' }; },
  } });
  const asked = [];
  orch.on('question', (q) => { asked.push(q.questions); setImmediate(() => orch.answer(q.id, { answers: [{ id: q.questions[0].id, choice: 'Tell the user what is wrong' }] }, 'ada')); });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(asked.map((qs) => qs.map((q) => q.id)), [['invalid-input']]);
  const answers = [{ id: 'invalid-input', question: asked[0][0].question, choice: 'Tell the user what is wrong' }];
  assert.deepEqual(atPlan, { questions: asked[0], answers });
  assert.deepEqual(readStepQuestions(orch.getState().id), [{ stepKey: 'x:n_clarify:1', round: 1, nodeId: 'n_clarify', agentKey: 'clarify', questions: asked[0], answers, answeredBy: 'ada' }]);
});
