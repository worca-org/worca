// test/form-repair.test.mjs
// A refused form gets ONE repair, and both callers of that repair end it the same way: a step of a
// run (the orchestrator's question loop) and a clarifier (the graph executor). The rows drive each
// caller with a stand-in for the agent; the last ones hold the shared function itself.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { runClarifierExecution, _testing } from '../src/core/graph/executor.mjs';
import { getDb } from '../src/core/db.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-cc-formrepair-'); dirs.push(d); return d; };
before(() => {
  sandboxHome = tmpDir('worca-formrepair-home-');
  for (const k of ['HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await Promise.all([sandboxHome, ...dirs].map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })));
});

const FORMS = {
  pick: {
    version: 1, title: 'Pick some',
    data: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'string' } } } },
    answer: { type: 'object', properties: { note: { type: 'string' } } },
    layout: [{ widget: 'text', field: 'note' }], example: { items: [] },
  },
  other: {
    version: 1, title: 'Another one',
    data: { type: 'object', required: ['rows'], properties: { rows: { type: 'array', items: { type: 'string' } } } },
    answer: { type: 'object', properties: { note: { type: 'string' } } },
    layout: [{ widget: 'text', field: 'note' }], example: { rows: [] },
  },
};
const REFUSED = JSON.stringify({ form: 'pick', data: {} });   // `items` is missing

/** A clarifier whose agent is `write(file, n)`, called for its n-th spawn. */
async function clarifierRun(write) {
  const pipelineDir = tmp();
  const file = join(pipelineDir, 'clarify.json');
  const seen = [];
  const spawns = [];
  _testing.runClaude = async (opts) => {
    spawns.push({ resume: opts.resumeSessionId ?? null, prompt: opts.prompt });
    opts.onEvent({ type: 'session', sessionId: `sess-${spawns.length}` });
    write(file, spawns.length);
    return { text: '' };
  };
  try {
    const out = await runClarifierExecution({
      projectDir: tmp(), pipelineDir, pipelineId: null, taskPrompt: 'demo',
      node: { id: 'n_clarify', kind: 'agent', key: 'clarifier', agentPrompt: 'You clarify.' },
      meta: { key: 'clarifier', displayName: 'Clarify', runnerType: 'clarifier', ask: { forms: FORMS } },
      ports: {
        inputs: [{ id: 'task', type: 'md', required: true, as: 'file' }],
        outputs: [{ id: 'answers', type: 'json', when: 'always', filename: 'clarify.json', store: 'run', artifactKind: 'answers' }],
      },
      bindings: {}, outputs: { answers: { path: file, type: 'json' } }, verdict: null,
      ordinal: 1, executionId: 'x:n_clarify:1', runCtx: { pipelineDir, baseName: 'demo' },
      claudeOpts: { mock: true }, onEvent: () => {},
      ask: async (q) => { seen.push(q); return { answers: [] }; },
    });
    return { out, seen, spawns, file };
  } finally { _testing.runClaude = null; }
}

const STEP = {
  id: 'wf_form_repair', name: 'Form repair', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_ask', kind: 'agent', key: 'implementer', x: 200, y: 0, config: { askQuestions: true } },
    { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_ask', port: 'plan' } },
    { id: 'w2', from: { node: 'n_ask', port: 'done' }, to: { node: 'n_end', port: 'result' } },
  ],
};

/** One asking step of a run whose agent is `write(file, n, orch)`. */
async function stepRun(tag, write, { ends = 'done' } = {}) {
  await writeGraphWorkflow(STEP);
  const seen = [];
  const calls = [];
  const orch = createOrchestrator({
    projectDir: gitDir(tag), workflowId: STEP.id, prompt: 'demo', claude: { mock: true }, auto: false,
    runners: { producer: async (ctx) => {
      ctx.meta.ask = { forms: FORMS };
      ctx.askForms = FORMS;
      calls.push({ resume: ctx.resumeSessionId ?? null, repair: ctx.formRepair ?? null });
      ctx.onEvent({ type: 'session', sessionId: `sess-${calls.length}` });
      write(ctx.questionsFile, calls.length, orch);
      return { outputs: outsOf(ctx), verdict: null, summary: `call ${calls.length}` };
    } },
  });
  orch.on('question', (q) => { seen.push(q); setImmediate(() => orch.answer(q.id, { answers: [] })); });
  const kept = [];
  const settle = orch._afterExecution;
  orch._afterExecution = function (nc, ctx, result) { if (nc.key === 'implementer') kept.push(result.summary); return settle.call(this, nc, ctx, result); };
  const res = await orch.run();
  assert.equal(res.status, ends, res.error);
  const lines = getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(orch.pipeline.id)
    .map((r) => r.text).filter((l) => /\bform "/.test(l));
  return { seen, calls, lines, kept };
}

test('a clarifier whose repair writes nothing: no question, and one warning', async () => {
  let atRepair = null;
  const { out, seen, spawns, file } = await clarifierRun((f, n) => {
    if (n === 1) writeFileSync(f, REFUSED);
    else atRepair = existsSync(f);
  });
  assert.equal(spawns.length, 2, 'one repair, and no more');
  assert.equal(atRepair, false, 'the refused file is gone before the repair starts');
  assert.deepEqual(seen, [], 'nobody is asked anything');
  assert.deepEqual(out.questions, []);
  assert.equal(out.warnings.length, 1, out.warnings.join('\n'));
  assert.match(out.warnings[0], /^Clarify: form "pick" was refused: .*items/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { questions: [], answers: [] }, 'the answers port still says so');
  assert.equal(spawns[1].resume, 'sess-1', 'the repair resumes the session that wrote the form');
  assert.equal(out.sessionId, 'sess-2', 'and what follows resumes the one the repair ended in');
});

test('a step whose repair writes nothing: no question, and one warning', { timeout: 60000 }, async () => {
  let atRepair = null;
  const { seen, calls, lines, kept } = await stepRun('fr1', (f, n) => {
    if (n === 1) writeFileSync(f, REFUSED);
    else atRepair = existsSync(f);
  });
  assert.equal(calls.length, 2, 'one repair, and no more');
  assert.equal(atRepair, false, 'the refused file is gone before the repair starts');
  assert.deepEqual(seen, [], 'nobody is asked anything');
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /form "pick" was refused; .*items/);
  assert.equal(calls[1].resume, 'sess-1', 'the repair resumes the session that wrote the form');
  assert.equal(calls[1].repair.form, 'pick');
  assert.deepEqual(calls[1].repair.schema, FORMS.pick.data);
  assert.deepEqual(kept, ['call 2'], 'the step ends with what the repair returned');
});

test('a repair whose file cannot be read ends the same way in both', { timeout: 60000 }, async () => {
  const broken = (f, n) => writeFileSync(f, n === 1 ? REFUSED : 'I could not fix it, sorry.');
  const clarifier = await clarifierRun(broken);
  assert.deepEqual(clarifier.seen, []);
  assert.equal(clarifier.out.warnings.length, 1, clarifier.out.warnings.join('\n'));
  const step = await stepRun('fr2', broken);
  assert.deepEqual(step.seen, []);
  assert.equal(step.lines.length, 1, step.lines.join('\n'));
});

test('a run stopped while its step repairs a form asks nothing, even when the repair wrote a good form', { timeout: 60000 }, async () => {
  const { seen, calls } = await stepRun('fr3', (f, n, orch) => {
    if (n === 2) orch.stop();
    writeFileSync(f, n === 1 ? REFUSED : JSON.stringify({ form: 'pick', data: { items: ['a'] } }));
  }, { ends: 'stopped' });
  assert.equal(calls.length, 2);
  assert.deepEqual(seen, []);
});

/** The shared function over a `second` payload the repair writes (null: it writes nothing). */
async function repairOf(second, { first = { kind: 'form', form: 'pick', data: {} } } = {}) {
  const { prepareFormWithRepair } = await import('../src/core/ask-forms.mjs');
  const file = join(tmp(), 'ask.json');
  writeFileSync(file, JSON.stringify(first));
  const log = [];
  const gate = await prepareFormWithRepair({
    meta: { ask: { forms: FORMS } }, payload: first, cwd: tmp(), pipelineDir: tmp(), askId: 'ask-1', file,
    respawn: async (repair) => {
      log.push({ respawn: repair, fileThere: existsSync(file) });
      if (second != null) writeFileSync(file, JSON.stringify(second));
    },
    report: async (r) => { log.push(r); },
  });
  return { gate, log, file };
}

test('a form that is fine is handed back at once: no repair, nothing reported', async () => {
  const { gate, log, file } = await repairOf(null, { first: { kind: 'form', form: 'pick', data: { items: ['a'] } } });
  assert.deepEqual(log, []);
  assert.equal(gate.ask.form, 'pick');
  assert.deepEqual(gate.questions, []);
  assert.deepEqual(gate.secrets, {});
  assert.ok(existsSync(file), 'the file of a good form is left alone');
});

test('a refused form: the refusal is reported, the file goes, then the agent gets the errors and the schema', async () => {
  const { gate, log, file } = await repairOf({ form: 'pick', data: { items: ['a'] } });
  assert.deepEqual(log.map((l) => l.kind ?? 'respawn'), ['refused', 'respawn'], 'told first, repaired after');
  assert.equal(log[0].form, 'pick');
  assert.match(log[0].why, /items/);
  const { respawn, fileThere } = log[1];
  assert.equal(fileThere, false);
  assert.deepEqual(Object.keys(respawn).sort(), ['errors', 'file', 'form', 'schema']);
  assert.equal(respawn.file, file);
  assert.deepEqual(respawn.schema, FORMS.pick.data);
  assert.ok(respawn.errors.some((e) => e.code === 'required'));
  assert.equal(gate.ask.form, 'pick');
  assert.deepEqual(gate.ask.data, { items: ['a'] });
});

test('a second refusal: one free-text question with the title of the form it failed on last', async () => {
  const { gate, log } = await repairOf({ form: 'other', data: {} });
  assert.deepEqual(log.map((l) => l.kind ?? 'respawn'), ['refused', 'respawn', 'refused', 'downgraded']);
  assert.equal(log[2].form, 'other');
  assert.equal(log[3].form, 'other');
  assert.equal(gate.ask, null);
  assert.deepEqual(gate.questions.map((q) => [q.question, q.options, q.allowFreeText]), [['Another one', [], true]]);
});

test('a repair that gives up on the form and asks plain questions: they are asked', async () => {
  const { gate, log } = await repairOf({ questions: [{ id: 'q1', question: 'Which one?', options: ['A', 'B'] }] });
  assert.deepEqual(log.map((l) => l.kind ?? 'respawn'), ['refused', 'respawn']);
  assert.equal(gate.ask, null);
  assert.deepEqual(gate.questions.map((q) => q.question), ['Which one?']);
});

test('a respawn that throws (Stop, a crashed agent) is the caller\'s to handle', async () => {
  const { prepareFormWithRepair } = await import('../src/core/ask-forms.mjs');
  const file = join(tmp(), 'ask.json');
  writeFileSync(file, REFUSED);
  await assert.rejects(prepareFormWithRepair({
    meta: { ask: { forms: FORMS } }, payload: { form: 'pick', data: {} }, cwd: tmp(), pipelineDir: tmp(), askId: 'ask-1', file,
    respawn: async () => { throw new Error('stopped'); }, report: () => {},
  }), /stopped/);
});
