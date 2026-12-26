import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { readPipelineForResume, readStepQuestions } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { execSync } from 'node:child_process';
import { setNightMode } from '../src/core/settings.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-askforms-home-');
  for (const k of ['HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true, maxRetries: 3 });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const FORM = {
  version: 1, title: 'Review mockups',
  data: { type: 'object', required: ['images'], properties: {
    summary: { type: 'string' },
    images: { type: 'array', items: { type: 'object', required: ['id', 'file'], properties: {
      id: { type: 'string' }, file: { type: 'file', accept: ['image/*'] } } } } } },
  answer: { type: 'object', required: ['verdict'], properties: {
    verdict: { type: 'string', enum: ['approve', 'changes'], default: 'approve' } } },
  layout: [{ widget: 'gallery', bind: 'data.images' }, { widget: 'select', field: 'verdict' }],
  example: { images: [] },
};

const ASKS = { askQuestions: true };
const G = {
  id: 'wf_forms_single', name: 'Forms single', domain: 'coding',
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

async function orchWithForm(producer, { tag, auto = false }) {
  await writeGraphWorkflow(G);
  return createOrchestrator({
    projectDir: gitDir(tag), workflowId: G.id, prompt: 'demo',
    claude: { mock: true }, auto, runners: { producer },
  });
}

function graftForm(ctx) {
  ctx.meta.ask = { forms: { 'review-mockups': FORM } };
  ctx.askForms = ctx.meta.ask.forms;
}

const auditLines = (pipelineId) => getDb()
  .prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(pipelineId)
  .map((r) => r.text);

test('a {form,data} ask: gate 2 resolves it, the envelope is kind:form, the agent resumes with values',
  { timeout: 60000 }, async () => {
  let calls = 0;
  let asked = null;
  const orch = await orchWithForm(async (ctx) => {
    calls += 1;
    if (calls === 1) {
      graftForm(ctx);
      await mkdir(join(ctx.projectDir, 'mockups'), { recursive: true });
      await writeFile(join(ctx.projectDir, 'mockups', 'a.png'), PNG);
      ctx.onEvent({ type: 'session', sessionId: 'sess-form-1' });
      await writeFile(ctx.questionsFile, JSON.stringify({
        form: 'review-mockups',
        data: { summary: 'Two directions.', images: [{ id: 'a', file: 'mockups/a.png' }] },
      }), 'utf8');
    } else {
      asked = { resume: ctx.resumeSessionId, formAnswers: ctx.formAnswers };
    }
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  }, { tag: 'af1' });

  const frames = [];
  orch.on('question', (q) => {
    frames.push(q);
    setImmediate(() => orch.answer(q.id, { values: { verdict: 'changes' } }));
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);

  assert.equal(frames.length, 1);
  const q = frames[0];
  assert.equal(q.kind, 'form');
  assert.equal(q.form, 'review-mockups');
  assert.equal(q.version, 1);
  assert.equal(q.title, 'Review mockups');
  assert.equal(q.id, 'questions-x:n_ask:1-r1', 'the QUESTION id — orch.answer(id, …) takes this');
  assert.equal(q.askId, q.id.replace(/[^A-Za-z0-9_-]/g, '_'), 'the ROUTE token — distinct from `id` (X1)');
  assert.notEqual(q.askId, q.id);
  assert.equal(q.surface, 'any', 'X1/E19: every form ask carries a surface');
  assert.deepEqual(q.answerSchema.properties.verdict.enum, ['approve', 'changes']);
  assert.equal(q.files.length, 1);
  assert.equal(q.files[0].mime, 'image/png');
  assert.equal(q.files[0].rel, 'mockups/a.png');
  assert.deepEqual(q.fileRefs, [{ path: 'data.images[0].file', rel: 'mockups/a.png' }],
    'X16: the renderer looks a bound path up here instead of guessing at the string');
  assert.deepEqual(q.fileRefs.map((r) => r.rel), q.files.map((f) => f.rel), 'index for index');
  assert.ok(existsSync(join(orch.pipeline.dir, 'ask-files', q.askId, '0.png')), 'the snapshot lives in the pipeline dir');

  assert.equal(calls, 2, 'exactly one resume');
  assert.equal(asked.resume, 'sess-form-1', 'the SAME session is resumed');
  assert.deepEqual(asked.formAnswers, [{ form: 'review-mockups', version: 1, values: { verdict: 'changes' } }]);
  assert.equal(existsSync(join(orch.pipeline.dir, 'questions-x-n_ask-c1-r1.json')), false, 'the round file is consumed');

  const rounds = readStepQuestions(orch.pipeline.id).filter((r) => r.nodeId === 'n_ask');
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].ask.kind, 'form');
  assert.equal(rounds[0].ask.form, 'review-mockups');
  assert.equal(rounds[0].ask.files.length, 1);
  assert.deepEqual(rounds[0].ask.values, { verdict: 'changes' }, 'the persisted ask carries the answer (§9)');
  assert.deepEqual(rounds[0].questions, [], 'the legacy arrays stay empty for a form row (E13)');
});

test('a key typed into the form of an agent is in no record of the run, not even when it pauses; the agent goes on with a marker',
  { timeout: 60000 }, async () => {
  const typed = `typed-${'k'.repeat(20)}`;
  const form = { ...FORM, answer: { type: 'object', properties: { apiKey: { type: 'string', maxLength: 64 } } },
    layout: [FORM.layout[0], { widget: 'text', field: 'apiKey', secret: true, envDefault: 'WORCA_DEMO_KEY' }] };
  let resumed = null;
  const orch = await orchWithForm(async (ctx) => {
    if (ctx.formAnswers.length) {
      resumed = { values: ctx.formAnswers[0].values, held: ctx.runCtx.secretEnv.WORCA_DEMO_KEY };
      orch.pause();
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    }
    ctx.meta.ask = { forms: { 'review-mockups': form } };
    await writeFile(ctx.questionsFile, JSON.stringify({ form: 'review-mockups', data: { images: [] } }), 'utf8');
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  }, { tag: 'af-secret' });
  orch.on('question', (q) => setImmediate(() => orch.answer(q.id, { values: { apiKey: typed } })));
  assert.equal((await orch.run()).status, 'paused');
  assert.deepEqual(resumed, { values: { apiKey: '[typed]' }, held: typed });
  const { id } = orch.pipeline;
  const kept = JSON.stringify([readPipelineForResume(id), readStepQuestions(id), auditLines(id)]);
  assert.ok(kept.includes('[typed]') && kept.includes('"resumePoint":{'));
  assert.equal(kept.includes(typed), false);
});

test('gate 2 refusal: the agent is resumed ONCE with the errors and the schema, then the fixed ask gates',
  { timeout: 60000 }, async () => {
  const prompts = [];
  let calls = 0;
  const orch = await orchWithForm(async (ctx) => {
    calls += 1;
    prompts.push(ctx.formRepair ? 'repair' : 'normal');
    if (calls === 1) {
      graftForm(ctx);
      ctx.onEvent({ type: 'session', sessionId: 'sess-bad' });
      await writeFile(ctx.questionsFile, JSON.stringify({ form: 'review-mockups', data: { summary: 'no images' } }), 'utf8');
    } else if (calls === 2) {
      assert.ok(ctx.formRepair, 'the repair ctx is what renders the error list + schema');
      assert.equal(ctx.formRepair.form, 'review-mockups');
      assert.ok(ctx.formRepair.errors.some((e) => e.code === 'required'));
      assert.equal(ctx.formRepair.file, ctx.questionsFile, 'the SAME round file is re-armed');
      await writeFile(ctx.questionsFile, JSON.stringify({ form: 'review-mockups', data: { images: [] } }), 'utf8');
    }
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  }, { tag: 'af2' });

  const frames = [];
  orch.on('question', (q) => { frames.push(q); setImmediate(() => orch.answer(q.id, { values: { verdict: 'approve' } })); });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(prompts, ['normal', 'repair', 'normal'], 'one repair spawn, then the post-answer resume');
  assert.equal(frames.length, 1);
  assert.equal(frames[0].kind, 'form');
  assert.ok(auditLines(orch.pipeline.id).some((l) => /was refused/.test(l)), 'the run log records the refusal');
});

test('gate 2 refused TWICE: downgrade to one free-text question, never a crash', { timeout: 60000 }, async () => {
  let calls = 0;
  const orch = await orchWithForm(async (ctx) => {
    calls += 1;
    if (calls <= 2) {
      graftForm(ctx);
      ctx.onEvent({ type: 'session', sessionId: 'sess-worse' });
      await writeFile(ctx.questionsFile, JSON.stringify({ form: 'review-mockups', data: { summary: 'still wrong' } }), 'utf8');
    }
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  }, { tag: 'af3' });

  const frames = [];
  orch.on('question', (q) => { frames.push(q); setImmediate(() => orch.answer(q.id, { answers: [{ id: q.questions[0].id, choice: 'do the safe thing' }] })); });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].kind, 'questions', 'downgraded to the LEGACY kind');
  assert.equal(frames[0].questions[0].question, 'Review mockups', 'the form title verbatim (E12)');
  assert.equal(frames[0].questions[0].allowFreeText, true);
  assert.deepEqual(frames[0].questions[0].options, []);
  assert.ok(auditLines(orch.pipeline.id).some((l) => /downgraded/.test(l)));
});

test('an UNKNOWN form id is a gate-2 refusal, not a crash', { timeout: 60000 }, async () => {
  let calls = 0;
  const orch = await orchWithForm(async (ctx) => {
    calls += 1;
    if (calls <= 2) {
      graftForm(ctx);
      ctx.onEvent({ type: 'session', sessionId: 'sess-unknown' });
      await writeFile(ctx.questionsFile, JSON.stringify({ form: 'no-such-form', data: {} }), 'utf8');
    }
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  }, { tag: 'af4' });
  const frames = [];
  orch.on('question', (q) => { frames.push(q); setImmediate(() => orch.answer(q.id, { answers: [{ id: q.questions[0].id, choice: 'ok' }] })); });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(frames[0].kind, 'questions');
  assert.equal(frames[0].questions[0].question, 'no-such-form', 'no title to fall back on => the id');
});

test('AUTO mode never primes the loop: no round file, no form question, no hang', { timeout: 60000 }, async () => {
  let calls = 0;
  let primed = null;
  const orch = await orchWithForm(async (ctx) => {
    calls += 1;
    if (calls === 1) {
      graftForm(ctx);
      primed = { enabled: !!ctx.questionsEnabled, file: ctx.questionsFile || null };
      if (ctx.questionsFile) await writeFile(ctx.questionsFile, JSON.stringify({ form: 'review-mockups', data: { images: [] } }), 'utf8');
    }
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  }, { tag: 'af5', auto: true });
  const frames = [];
  orch.on('question', (q) => frames.push(q));
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(frames, [], 'auto disables the ask-then-resume gate entirely (_primeQuestions)');
  assert.deepEqual(primed, { enabled: false, file: null }, 'no file is ever handed out, so no {form,data} can be written');
  assert.equal(calls, 1, 'one run, no resume');
});

test('REGRESSION: a legacy {questions} round is untouched', { timeout: 60000 }, async () => {
  let calls = 0;
  const orch = await orchWithForm(async (ctx) => {
    calls += 1;
    if (calls === 1) {
      graftForm(ctx);
      ctx.onEvent({ type: 'session', sessionId: 'sess-legacy' });
      await writeFile(ctx.questionsFile, JSON.stringify({
        questions: [{ id: 'q1', question: 'Which storage?', options: ['Redis', 'Postgres'] }],
      }), 'utf8');
    }
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  }, { tag: 'af6' });
  const frames = [];
  orch.on('question', (q) => { frames.push(q); setImmediate(() => orch.answer(q.id, { answers: [{ id: 'q1', choice: 'Postgres' }] })); });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(frames[0].kind, 'questions');
  const rounds = readStepQuestions(orch.pipeline.id).filter((r) => r.nodeId === 'n_ask');
  assert.deepEqual(rounds[0].answers, [{ id: 'q1', question: 'Which storage?', choice: 'Postgres' }]);
  assert.equal('ask' in rounds[0], false, 'a legacy row gains no form key (Task 9)');
});

test('USER FLOW: a declared form rides registry -> prompt -> mock -> gate 2 -> answer -> resume, once', { timeout: 60000 }, async () => {
  const userDir = join(worcaHome(), 'agents');
  await mkdir(userDir, { recursive: true });
  const payload = { form: 'review-mockups', data: { summary: 'Two directions.', images: [{ id: 'a', file: 'mockups/a.png' }] } };
  await writeFile(join(userDir, 'formAgent.md'),
    `# Form agent\n\nYou review mockups.\n\nMOCK_ROLE: implementer\nMOCK_ASK_FORM: ${JSON.stringify(payload)}\n`, 'utf8');
  await writeFile(join(userDir, 'formAgent.meta.json'), JSON.stringify({
    key: 'formAgent', metaVersion: 2, displayName: 'Form Agent', runnerType: 'producer', order: 99,
    asksQuestions: true, agentFile: 'formAgent.md',
    inputs: [{ id: 'task', type: 'md' }], outputs: [{ id: 'notes', type: 'md', filename: 'notes.md' }],
    ask: { forms: { 'review-mockups': FORM } },
  }, null, 2), 'utf8');
  const GU = {
    id: 'wf_forms_user', name: 'Forms user agent', domain: 'coding',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_ask', kind: 'agent', key: 'formAgent', x: 200, y: 0, config: { ...ASKS } },
      { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_ask', port: 'task' } },
      { id: 'w2', from: { node: 'n_ask', port: 'notes' }, to: { node: 'n_end', port: 'result' } },
    ],
  };
  await writeGraphWorkflow(GU);
  const projectDir = gitDir('af7');
  await mkdir(join(projectDir, 'mockups'), { recursive: true });
  await writeFile(join(projectDir, 'mockups', 'a.png'), PNG);
  execSync('git add -A && git -c user.email=t@t -c user.name=t commit -q -m mockups', { cwd: projectDir });
  const orch = createOrchestrator({ projectDir, workflowId: GU.id, prompt: 'demo', claude: { mock: true }, auto: false });
  const frames = [];
  orch.on('question', (q) => { frames.push(q); setImmediate(() => orch.answer(q.id, { values: { verdict: 'changes' } })); });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(frames.length, 1, 'the mock asks ONCE: the resume prompt carries no MOCK_ASK');
  assert.equal(frames[0].kind, 'form');
  assert.equal(frames[0].form, 'review-mockups');
  assert.equal(frames[0].agent, 'Form Agent');
  assert.equal(frames[0].files[0].rel, 'mockups/a.png');
  const rounds = readStepQuestions(orch.pipeline.id).filter((r) => r.nodeId === 'n_ask');
  assert.equal(rounds.length, 1);
  assert.deepEqual(rounds[0].formAnswer, { form: 'review-mockups', version: 1, values: { verdict: 'changes' } });
  assert.ok(auditLines(orch.pipeline.id).some((l) => /asked with form "review-mockups"/.test(l)));
});

test('USER FLOW: a REAL-mock form refused twice downgrades, the free-text answer resumes the run, once', { timeout: 60000 }, async () => {
  const userDir = join(worcaHome(), 'agents');
  await mkdir(userDir, { recursive: true });
  const bad = { form: 'review-mockups', data: { summary: 'no images here' } };
  await writeFile(join(userDir, 'badFormAgent.md'),
    `# Bad form agent\n\nYou review mockups.\n\nMOCK_ROLE: implementer\nMOCK_ASK_FORM: ${JSON.stringify(bad)}\n`, 'utf8');
  await writeFile(join(userDir, 'badFormAgent.meta.json'), JSON.stringify({
    key: 'badFormAgent', metaVersion: 2, displayName: 'Bad Form Agent', runnerType: 'producer', order: 99,
    asksQuestions: true, agentFile: 'badFormAgent.md',
    inputs: [{ id: 'task', type: 'md' }], outputs: [{ id: 'notes', type: 'md', filename: 'notes.md' }],
    ask: { forms: { 'review-mockups': FORM } },
  }, null, 2), 'utf8');
  const GB = {
    id: 'wf_forms_bad', name: 'Forms bad user agent', domain: 'coding',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_ask', kind: 'agent', key: 'badFormAgent', x: 200, y: 0, config: { ...ASKS } },
      { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_ask', port: 'task' } },
      { id: 'w2', from: { node: 'n_ask', port: 'notes' }, to: { node: 'n_end', port: 'result' } },
    ],
  };
  await writeGraphWorkflow(GB);
  const orch = createOrchestrator({ projectDir: gitDir('af8'), workflowId: GB.id, prompt: 'demo', claude: { mock: true }, auto: false });
  const frames = [];
  orch.on('question', (q) => {
    frames.push(q);
    setImmediate(() => orch.answer(q.id, { answers: [{ id: q.questions[0].id, choice: 'do the safe thing' }] }));
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(frames.length, 1, 'ONE question: the downgrade — the resume prompt carries no MOCK_ASK');
  assert.equal(frames[0].kind, 'questions');
  assert.equal(frames[0].questions[0].question, 'Review mockups', 'the form title verbatim (E12)');
  const lines = auditLines(orch.pipeline.id);
  assert.equal(lines.filter((l) => /form "review-mockups" was refused/.test(l)).length, 2, 'the initial ask AND the repair');
  assert.ok(lines.some((l) => /downgraded to a free-text question/.test(l)));
  const rounds = readStepQuestions(orch.pipeline.id).filter((r) => r.nodeId === 'n_ask');
  assert.equal(rounds.length, 1, 'the repair consumed no round (E5)');
  assert.equal(rounds[0].ask, undefined, 'a downgraded round is a LEGACY row (E20)');
  assert.deepEqual(rounds[0].answers, [{ id: rounds[0].questions[0].id, question: 'Review mockups', choice: 'do the safe thing' }]);
});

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
  };
}

test('a form Away mode answered is stored and resumed with answeredBy "away"; a user answer is not',
  { timeout: 60000 }, async () => {
  const askOnce = async (ctx, calls, seen) => {
    if (calls === 1) {
      graftForm(ctx);
      await mkdir(join(ctx.projectDir, 'mockups'), { recursive: true });
      await writeFile(join(ctx.projectDir, 'mockups', 'a.png'), PNG);
      ctx.onEvent({ type: 'session', sessionId: 'sess-away-1' });
      await writeFile(ctx.questionsFile, JSON.stringify({
        form: 'review-mockups', data: { images: [{ id: 'a', file: 'mockups/a.png' }] },
      }), 'utf8');
    } else {
      seen.push(ctx.formAnswers);
    }
    return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
  };

  await setNightMode({ enabled: false, graceMinutes: 5, window: null, strategy: 'weights' });
  await writeGraphWorkflow(G);
  const clock = fakeClock();
  let calls = 0; const seen = [];
  const orch = createOrchestrator({
    projectDir: gitDir('af-away'), workflowId: G.id, prompt: 'demo', claude: { mock: true },
    runners: { producer: async (ctx) => askOnce(ctx, ++calls, seen) }, nightMode: true, nightClock: clock,
  });
  orch.on('question', () => setImmediate(async () => { await clock.tick(6 * 60_000); }));
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const [row] = readStepQuestions(orch.pipeline.id).filter((r) => r.nodeId === 'n_ask');
  assert.equal(row.answeredBy, 'night-mode', 'the row names night mode as who answered');
  assert.deepEqual(row.formAnswer, { form: 'review-mockups', version: 1, values: { verdict: 'approve' }, answeredBy: 'away' });
  assert.deepEqual(seen, [[row.formAnswer]], 'the resumed agent gets the same marked answer');

  await setNightMode({ enabled: false, graceMinutes: 5, window: null, strategy: 'weights' });
  let ucalls = 0; const useen = [];
  const user = await orchWithForm(async (ctx) => askOnce(ctx, ++ucalls, useen), { tag: 'af-user' });
  user.on('question', (q) => setImmediate(() => user.answer(q.id, { values: { verdict: 'changes' } })));
  const ures = await user.run();
  assert.equal(ures.status, 'done', ures.error);
  const [urow] = readStepQuestions(user.pipeline.id).filter((r) => r.nodeId === 'n_ask');
  assert.deepEqual(urow.formAnswer, { form: 'review-mockups', version: 1, values: { verdict: 'changes' } });
  assert.deepEqual(useen, [[urow.formAnswer]]);
});
