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
  assert.deepEqual(q.files.map((f) => f.rel), ['mockups/a.png']);
  assert.ok(existsSync(join(orch.pipeline.dir, 'ask-files', q.askId, '0.png')), 'the snapshot lives in the pipeline dir');

  assert.equal(calls, 2, 'exactly one resume');
  assert.equal(asked.resume, 'sess-form-1', 'the SAME session is resumed');
  assert.deepEqual(asked.formAnswers, [{ form: 'review-mockups', version: 1, values: { verdict: 'changes' } }]);

  const rounds = readStepQuestions(orch.pipeline.id).filter((r) => r.nodeId === 'n_ask');
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].ask.kind, 'form');
  assert.equal(rounds[0].ask.form, 'review-mockups');
  assert.deepEqual(rounds[0].ask.values, { verdict: 'changes' }, 'the persisted ask carries the answer (§9)');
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
