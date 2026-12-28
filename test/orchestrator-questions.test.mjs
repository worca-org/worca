import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { readStepQuestions, writeStepQuestions } from '../src/core/artifacts.mjs';
import { runAnswersPromptBlock } from '../src/core/run-answers.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { getDb } from '../src/core/db.mjs';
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

const G_MIXED = {
  id: 'wf_q_mixed', name: 'Questions mixed', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_on', kind: 'agent', key: 'implementer', x: 200, y: 0, config: { ...ASKS } },
    { id: 'n_off', kind: 'agent', key: 'planner', x: 200, y: 120, config: {} },
    { id: 'n_and', kind: 'and', x: 400, y: 60, config: { arity: 2 } },
    { id: 'n_end', kind: 'end', x: 600, y: 60, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_on', port: 'plan' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_off', port: 'task' } },
    { id: 'w3', from: { node: 'n_on', port: 'done' }, to: { node: 'n_and', port: 'in1' } },
    { id: 'w4', from: { node: 'n_off', port: 'plan' }, to: { node: 'n_and', port: 'in2' } },
    { id: 'w5', from: { node: 'n_and', port: 'out' }, to: { node: 'n_end', port: 'result' } },
  ],
};

const G_COMPOSITE = {
  id: 'wf_q_slices', name: 'Questions slices', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_dec', kind: 'agent', key: 'decomposer', x: 200, y: 0, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 400, y: 0, config: { ...ASKS } },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_dec', port: 'plan' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w3', from: { node: 'n_dec', port: 'tasks' }, to: { node: 'n_impl', port: 'task' } },
    { id: 'w4', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_end', port: 'result' } },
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

const auditLines = (pipelineId) => getDb()
  .prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(pipelineId)
  .map((r) => r.text);

test('enabled node: ask -> answer -> resume same session -> done; rounds persisted', { timeout: 60000 }, async () => {
  const calls = [];
  let qPath1 = null;
  const orch = await orchFor(G_SINGLE, {
    tag: 'q1',
    producer: async (ctx) => {
      calls.push({
        enabled: !!ctx.questionsEnabled,
        file: ctx.questionsFile || null,
        resume: ctx.resumeSessionId || null,
        answered: (ctx.questionsAnswered || []).length,
        saved: readStepQuestions(orch.getState().id).map((r) => r.answers?.[0]?.choice),
      });
      if (calls.length === 1) {
        qPath1 = ctx.questionsFile;
        ctx.onEvent({ type: 'session', sessionId: 'sess-1' });
        await writeQuestions(ctx.questionsFile, QUESTION('q1', 'Which storage?'));
      }
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  const events = [];
  orch.on('question', (q) => {
    events.push(q);
    setImmediate(() => orch.answer(q.id, { answers: [{ id: 'q1', choice: 'Postgres' }] }));
  });

  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);

  assert.equal(events.length, 1, 'exactly one question round opened');
  assert.equal(events[0].kind, 'questions');
  assert.equal(events[0].agent, 'Implementation', 'the prompt names the node display name');
  assert.equal(events[0].nodeId, 'n_ask');
  assert.equal(events[0].executionId, 'x:n_ask:1');
  assert.equal(events[0].id, 'questions-x:n_ask:1-r1', 'ask id is questions-<executionId>-r<round>');
  assert.deepEqual(events[0].questions,
    [{ ...QUESTION('q1', 'Which storage?'), allowFreeText: true }]);

  assert.equal(calls.length, 2, 'initial run + one resume');
  assert.equal(calls[0].enabled, true, '_primeQuestions enabled the node');
  assert.equal(basename(calls[0].file), 'questions-x-n_ask-c1-r1.json', 'round 1 path');
  assert.equal(calls[1].resume, 'sess-1', 'the resume re-attaches the captured session');
  assert.equal(calls[1].answered, 1, 'answers injected into the resume ctx');
  assert.deepEqual(calls[1].saved, ['Postgres'], 'saved before the agent goes on: a crash does not ask again');

  const rows = readStepQuestions(orch.getState().id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].round, 1);
  assert.equal(rows[0].agentKey, 'implementer');
  assert.equal(rows[0].nodeId, 'n_ask');
  assert.deepEqual(rows[0].answers, [{ id: 'q1', question: 'Which storage?', choice: 'Postgres' }]);
  assert.equal(existsSync(qPath1), false, 'answered round file is consumed');
  assert.ok(auditLines(orch.getState().id).includes('Implementation asked 1 question(s) (round 1).'));
  assert.ok(auditLines(orch.getState().id).includes('Implementation: 1 answer(s) received (round 1).'));
});

test('round cap: asks at most MAX_QUESTION_ROUNDS times; the final resume carries no file', { timeout: 60000 }, async () => {
  const files = [];
  const orch = await orchFor(G_SINGLE, {
    tag: 'q2',
    producer: async (ctx) => {
      files.push(ctx.questionsFile || null);
      if (ctx.questionsFile) await writeQuestions(ctx.questionsFile, QUESTION('q1', 'Round?'));
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  let asks = 0;
  orch.on('question', (q) => { asks += 1; setImmediate(() => orch.answer(q.id, { answers: [] })); });

  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(asks, 3, 'capped at MAX_QUESTION_ROUNDS');
  assert.equal(files.length, 4, 'initial run + 3 resumes');
  assert.deepEqual(files.slice(0, 3).map((f) => basename(f)), [
    'questions-x-n_ask-c1-r1.json', 'questions-x-n_ask-c1-r2.json', 'questions-x-n_ask-c1-r3.json',
  ], 'one file per round, numbered by _questionsPath');
  assert.equal(files[3], null, 'the final resume carries no next-round file');
  const rows = readStepQuestions(orch.getState().id);
  assert.deepEqual(rows.map((r) => r.round), [1, 2, 3]);
  assert.ok(rows.every((r) => r.stepKey === 'x:n_ask:1'), 'every round is keyed by the ONE execution');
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

test('the per-node askQuestions toggle decides: a node that never opted in is not primed', { timeout: 60000 }, async () => {
  const seen = {};
  const asked = new Set();
  const orch = await orchFor(G_MIXED, {
    tag: 'q3b',
    producer: async (ctx) => {
      seen[ctx.nodeId] ??= { enabled: !!ctx.questionsEnabled, file: ctx.questionsFile ?? null };
      if (ctx.questionsFile && !asked.has(ctx.nodeId)) {
        asked.add(ctx.nodeId);
        await writeQuestions(ctx.questionsFile, QUESTION('q1', `${ctx.nodeId}?`));
      }
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  const gated = [];
  orch.on('question', (q) => {
    gated.push(q.nodeId);
    setImmediate(() => orch.answer(q.id, { answers: [{ id: 'q1', choice: 'Redis' }] }));
  });

  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(gated, ['n_on'], 'only the opted-in node gates the user');
  assert.equal(seen.n_on.enabled, true);
  assert.equal(basename(seen.n_on.file), 'questions-x-n_on-c1-r1.json');
  assert.deepEqual(seen.n_off, { enabled: false, file: null }, 'the other node is never primed');
  assert.deepEqual(readStepQuestions(orch.getState().id).map((r) => r.nodeId), ['n_on']);
});

test('composite slices never gate: several run at once, so no slice is primed', { timeout: 60000 }, async () => {
  const slices = [];
  const orch = await orchFor(G_COMPOSITE, {
    tag: 'q3c',
    producer: async (ctx) => {
      if (!ctx.slice) return runAgentExecution(ctx);
      slices.push({ id: ctx.slice.id, enabled: !!ctx.questionsEnabled, file: ctx.questionsFile ?? null });
      if (ctx.questionsFile) await writeQuestions(ctx.questionsFile, QUESTION('q1', `${ctx.slice.id}?`));
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  const gated = [];
  orch.on('question', (q) => {
    gated.push(q.id);
    setImmediate(() => orch.answer(q.id, { answers: [{ id: 'q1', choice: 'Redis' }] }));
  });

  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(gated, [], 'no slice ever gates the user');
  for (const s of slices) assert.deepEqual(s, { id: s.id, enabled: false, file: null }, `${s.id} not primed`);
  assert.deepEqual(slices.map((s) => s.id).sort(), ['p1t1', 'p1t2', 'p2t1'], 'one pass per slice, no resume rounds');
  assert.deepEqual(readStepQuestions(orch.getState().id), []);
});

test('malformed questions file: audited, no gate, single run', { timeout: 60000 }, async () => {
  let runs = 0;
  const orch = await orchFor(G_SINGLE, {
    tag: 'q4',
    producer: async (ctx) => {
      runs += 1;
      if (runs === 1) await writeFile(ctx.questionsFile, 'not json at all', 'utf8');
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  let asks = 0;
  orch.on('question', () => { asks += 1; });

  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(asks, 0, 'a malformed file must not gate the user');
  assert.equal(runs, 1, 'and must not resume');
  assert.deepEqual(readStepQuestions(orch.getState().id), []);
  assert.ok(auditLines(orch.getState().id).includes(
    'Implementation: questions file was malformed; proceeding without asking (round 1).'),
  `audit line missing: ${JSON.stringify(auditLines(orch.getState().id))}`);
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

test('pause during a parallel question gate: the queued sibling ask never opens', { timeout: 60000 }, async () => {
  const asked = new Set();
  const orch = await orchFor(G_PARALLEL, {
    tag: 'q6',
    producer: async (ctx) => {
      if (ctx.questionsFile && !asked.has(ctx.nodeId)) {
        asked.add(ctx.nodeId);
        await writeQuestions(ctx.questionsFile, QUESTION('q1', `${ctx.nodeId}?`));
      }
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  let bothQueued;
  const bothQueuedP = new Promise((resolve) => { bothQueued = resolve; });
  const origEnqueue = orch._enqueueAsk.bind(orch);
  let enqueues = 0;
  orch._enqueueAsk = (run) => { if ((enqueues += 1) === 2) bothQueued(); return origEnqueue(run); };

  const events = [];
  orch.on('question', (q) => {
    events.push(q);
    bothQueuedP.then(() => setImmediate(() => orch.pause()));
  });

  const res = await orch.run();
  assert.equal(res.status, 'paused', `run unwound as a pause: ${JSON.stringify(res)}`);
  assert.equal(events.length, 1, 'exactly one question event: the queued gate never fired on a pausing run');
  const st = orch.getState();
  for (const nodeId of ['n_pa', 'n_pb']) {
    assert.equal(st.steps.find((s) => s.nodeId === nodeId)?.status, 'paused', `${nodeId} ended paused`);
  }
});

const SHARE_SEQ = (id, secondAsks) => ({
  id, name: id, domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_a', kind: 'agent', key: 'planner', x: 200, y: 0, config: { ...ASKS } },
    { id: 'n_b', kind: 'agent', key: 'implementer', x: 400, y: 0, config: secondAsks ? { ...ASKS } : {} },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'task' } },
    { id: 'w2', from: { node: 'n_a', port: 'plan' }, to: { node: 'n_b', port: 'plan' } },
    { id: 'w3', from: { node: 'n_b', port: 'done' }, to: { node: 'n_end', port: 'result' } },
  ],
});

const seen = (ctx) => ({
  node: ctx.nodeId,
  enabled: !!ctx.questionsEnabled,
  own: (ctx.questionsAnswered || []).map((a) => a.choice),
  run: (ctx.runAnswers || []).map((e) => [e.nodeId, e.answers.map((a) => a.choice)]),
});

for (const secondAsks of [true, false]) {
  test(`a later step (${secondAsks ? 'asking' : 'not asking'}) sees the first step's answers; own rounds stay its own`, { timeout: 60000 }, async () => {
    const calls = [];
    const orch = await orchFor(SHARE_SEQ(`wf_share_${secondAsks}`, secondAsks), {
      tag: `share-${secondAsks}`,
      producer: async (ctx) => {
        calls.push(seen(ctx));
        if (ctx.nodeId === 'n_a' && !ctx.questionsAnswered.length) await writeQuestions(ctx.questionsFile, QUESTION('q1', 'Which storage?'));
        return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
      },
    });
    orch.on('question', (q) => setImmediate(() => orch.answer(q.id, { answers: [{ id: 'q1', choice: 'Postgres' }] })));
    const res = await orch.run();
    assert.equal(res.status, 'done', res.error);
    assert.deepEqual(calls, [
      { node: 'n_a', enabled: true, own: [], run: [] },
      { node: 'n_a', enabled: true, own: ['Postgres'], run: [] },
      { node: 'n_b', enabled: secondAsks, own: [], run: [['n_a', ['Postgres']]] },
    ]);
  });
}

const G_SIBLINGS = {
  ...G_PARALLEL, id: 'wf_share_siblings', name: 'Share siblings',
  nodes: G_PARALLEL.nodes.map((n) => (n.id === 'n_pa' ? { ...n, key: 'planner' } : n)),
  wires: G_PARALLEL.wires.map((w) => (w.id === 'w1' ? { ...w, to: { node: 'n_pa', port: 'task' } }
    : w.id === 'w3' ? { ...w, from: { node: 'n_pa', port: 'plan' } } : w)),
};

for (const kind of ['questions', 'form']) {
  test(`a resumed ${kind} round re-reads the answers other steps gave meanwhile`, { timeout: 60000 }, async () => {
    const calls = [];
    let started = 0;
    let release;
    const bothStarted = new Promise((r) => { release = r; });
    const orch = await orchFor(G_SIBLINGS, {
      tag: `share-par-${kind}`,
      producer: async (ctx) => {
        const call = { ...seen(ctx), forms: (ctx.formAnswers || []).length };
        calls.push(call);
        if (!call.own.length && !call.forms) {
          if (kind === 'form') await writeFile(ctx.questionsFile, JSON.stringify({ form: 'f', data: {} }), 'utf8');
          else await writeQuestions(ctx.questionsFile, QUESTION('q1', `From ${ctx.nodeId}?`));
          if (++started === 2) release();
          await bothStarted;
        }
        return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
      },
    });
    if (kind === 'form') {
      orch._prepareFormAsk = async () => ({ ask: { kind: 'form', form: 'f', version: 1 }, autoValues: null, secrets: {}, questions: [] });
      const ask = orch._ask.bind(orch);
      orch._ask = (q) => ask(q.kind === 'form' ? { ...q, validate: undefined } : q);
    }
    const order = [];
    orch.on('question', (q) => {
      order.push(q.nodeId);
      setImmediate(() => orch.answer(q.id, q.kind === 'form' ? { values: {} } : { answers: [{ id: 'q1', choice: `ans-${q.nodeId}` }] }));
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', res.error);
    const [first, second] = order;
    const [asking, resumed] = calls.filter((c) => c.node === second);
    assert.deepEqual(asking.run, [], 'primed before the sibling answered');
    assert.equal(kind === 'form' ? resumed.forms : resumed.own.length, 1, `resumed through the ${kind} arm`);
    assert.deepEqual(resumed.run.map((e) => e[0]), [first]);
  });
}

test('a question left out of the reply reaches later steps marked as not answered', { timeout: 60000 }, async () => {
  let block = null;
  const orch = await orchFor(SHARE_SEQ('wf_share_default', false), {
    tag: 'share-default',
    producer: async (ctx) => {
      if (ctx.nodeId === 'n_a' && !ctx.questionsAnswered.length) await writeQuestions(ctx.questionsFile, QUESTION('q1', 'Which storage?'));
      if (ctx.nodeId === 'n_b') block = runAnswersPromptBlock(ctx);
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  orch.on('question', (q) => setImmediate(() => orch.answer(q.id, { answers: [] })));
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.match(block, /Which storage\? — \*\*A:\*\* .+ _\(not answered: the first option was used/);
});

test('a run where nobody asks gives every step an empty runAnswers', { timeout: 60000 }, async () => {
  const lists = [];
  const orch = await orchFor(SHARE_SEQ('wf_share_quiet', true), {
    tag: 'share-quiet',
    producer: async (ctx) => { lists.push(ctx.runAnswers); return { outputs: outsOf(ctx), verdict: null, summary: 'x' }; },
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(lists, [[], []]);
});

test('an Away-mode row from another step is rendered as chosen automatically', { timeout: 60000 }, async () => {
  let block = null;
  const orch = await orchFor(SHARE_SEQ('wf_share_night', false), {
    tag: 'share-night',
    producer: async (ctx) => {
      if (ctx.nodeId === 'n_a' && !ctx.questionsAnswered.length) {
        await writeStepQuestions(orch.pipeline.id, 'x:n_other:1', 1, {
          agentKey: 'planner', nodeId: 'n_other',
          answers: { answers: [{ id: 'q1', question: 'Engine?', choice: 'Redis' }], answeredBy: 'night-mode', night: { why: 'x' } },
        });
        await writeStepQuestions(orch.pipeline.id, 'x:n_human:1', 1, {
          agentKey: 'planner', nodeId: 'n_human',
          answers: { answers: [{ id: 'q1', question: 'Cache?', choice: 'None' }] },
        });
      }
      if (ctx.nodeId === 'n_b') block = runAnswersPromptBlock(ctx);
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.match(block, /\*\*A:\*\* Redis _\(chosen automatically by Away mode\)_/);
  assert.match(block, /\*\*A:\*\* None$/m);
});

test('a question still open when the run reaches its end is withdrawn, and the agent goes on', { timeout: 60000 }, async () => {
  const asked = Promise.withResolvers();
  let rounds = 0;
  const orch = await orchFor({ ...G_MIXED, id: 'wf_q_late', name: 'Questions late', nodes: G_MIXED.nodes.filter((n) => n.id !== 'n_and'),
    wires: [G_MIXED.wires[0], G_MIXED.wires[1], { id: 'w3', from: { node: 'n_off', port: 'plan' }, to: { node: 'n_end', port: 'result' } }] }, {
    tag: 'q7',
    producer: async (ctx) => {
      if (ctx.nodeId === 'n_off') await asked.promise;
      else if ((rounds += 1) === 1) await writeQuestions(ctx.questionsFile, QUESTION('q1', 'Which storage?'));
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    },
  });
  orch.on('question', () => asked.resolve());
  let open;
  orch.on('exec', (e) => { if (e.nodeId === 'n_end' && e.status === 'done') { open = orch.pendingQuestion; if (open) orch.stop(); } });
  const res = await orch.run();
  assert.equal(open, null);
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(readStepQuestions(orch.pipeline.id).map((r) => [r.nodeId, r.source]), [['n_on', 'withdrawn']]);
});

for (const auto of [true, false]) {
  test(`Clarify answers ${auto ? 'an auto run gave itself are marked as such' : 'a person gave carry no automatic mark'} for the next step`, { timeout: 60000 }, async () => {
    const graph = SHARE_SEQ(`wf_share_clarify_${auto}`, false);
    graph.nodes[1] = { id: 'n_a', kind: 'agent', key: 'clarify', x: 200, y: 0, config: {} };
    graph.nodes[2] = { ...graph.nodes[2], key: 'planner' };
    graph.wires = [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'task' } },
      { id: 'w2', from: { node: 'n_a', port: 'answers' }, to: { node: 'n_b', port: 'answers' } },
      { id: 'w4', from: { node: 'n_task', port: 'task' }, to: { node: 'n_b', port: 'task' } },
      { id: 'w3', from: { node: 'n_b', port: 'plan' }, to: { node: 'n_end', port: 'result' } },
    ];
    let block = null;
    const orch = await orchFor(graph, {
      tag: `share-clarify-${auto}`, auto,
      producer: async (ctx) => { block = runAnswersPromptBlock(ctx); return { outputs: outsOf(ctx), verdict: null, summary: 'x' }; },
    });
    orch.on('question', (q) => {
      if (!auto) setImmediate(() => orch.answer(q.id, { answers: q.questions.map((x) => ({ id: x.id, choice: x.options[0] })), source: 'auto' }));
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', res.error);
    assert.match(block, /\*\*A:\*\* \S/);
    assert.equal(/no person confirmed it/.test(block), auto);
  });
}
