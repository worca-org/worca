import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { okClarifier, outsOf, pausingOnce } from './helpers/orchestrator-runners.mjs';

useTempHome(after);

function recording(getOrch, seen) {
  const note = (ctx) => seen.models.push(ctx.claudeOpts?.model ?? null);
  const producer = pausingOnce(getOrch, seen, { session: false });
  return {
    clarifier: async (ctx) => { note(ctx); return okClarifier(ctx); },
    verifier: async (ctx) => { note(ctx); return { outputs: outsOf(ctx), verdict: { issues: [], summary: '' }, summary: '' }; },
    producer: async (ctx) => { note(ctx); return producer(ctx); },
  };
}

async function pausedRun(name, claude) {
  const dir = gitDir(name);
  const seen = { models: [] };
  let orch;
  orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', prompt: 'demo', auto: true, claude: { mock: true, ...claude }, runners: recording(() => orch, seen) });
  const first = await orch.run();
  assert.equal(first.status, 'paused', first.error);
  return { dir, saved: readPipelineForResume(orch.getState().id) };
}

async function resumeWith(dir, saved, claude = {}) {
  const seen = { models: [], paused: true };
  const logs = [];
  let orch;
  orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', auto: true, claude: { mock: true, ...claude }, resume: saved, runners: recording(() => orch, seen) });
  orch.on('log', (l) => logs.push(l));
  const res = await orch.resume();
  assert.equal(res.status, 'done', res.error);
  return { models: seen.models, logs, orch };
}

const isWorcaDefault = (m) => /^claude-(opus|sonnet|haiku)-5-5$/.test(m || '');

test('the run-level model and effort ride the resume point, and a bare resume spawns with them', { timeout: 120000 }, async () => {
  const { dir, saved } = await pausedRun('rmodel-keep', { model: 'claude-sonnet-5', effort: 'high' });
  assert.deepEqual(saved.resumePoint.claude, { model: 'claude-sonnet-5', effort: 'high' });
  const { models, orch } = await resumeWith(dir, saved);
  assert.ok(models.length > 0);
  assert.ok(models.every((m) => m === 'claude-sonnet-5'), JSON.stringify(models));
  assert.equal(orch.claude.effort, 'high');
});

test('a resume that names its own model wins over the saved one', { timeout: 120000 }, async () => {
  const { dir, saved } = await pausedRun('rmodel-override', { model: 'claude-sonnet-5' });
  const { models } = await resumeWith(dir, saved, { model: 'claude-opus-5' });
  assert.ok(models.length > 0 && models.every((m) => m === 'claude-opus-5'), JSON.stringify(models));
});

test('a saved model that left the catalog is dropped with a warning; the run resumes on the default', { timeout: 120000 }, async () => {
  const { dir, saved } = await pausedRun('rmodel-stale', { model: 'claude-sonnet-5' });
  saved.resumePoint.claude = { model: 'openrouter-gone-model', effort: 'high' };
  const { models, logs } = await resumeWith(dir, saved);
  assert.ok(models.length && models.every(isWorcaDefault), JSON.stringify(models));
  assert.ok(logs.some((l) => l.level === 'warn' && /openrouter-gone-model/.test(l.text) && /no longer in the catalog/.test(l.text)), JSON.stringify(logs.map((l) => l.text)));
});

test('a point without the field (an older run, or none named) resumes exactly as before', { timeout: 120000 }, async () => {
  const { dir, saved } = await pausedRun('rmodel-old', {});
  assert.equal(saved.resumePoint.claude, undefined, 'nothing named, nothing saved');
  const { models, logs } = await resumeWith(dir, saved);
  assert.ok(models.length && models.every(isWorcaDefault), JSON.stringify(models));
  assert.ok(!logs.some((l) => /no longer in the catalog/.test(l.text || '')));
});

test('a mock run rides the resume point, and a resume that passes no mock flag stays mock', { timeout: 120000 }, async () => {
  const { dir, saved } = await pausedRun('rmock-keep', {});
  assert.equal(saved.resumePoint.mock, true);
  const orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', auto: true, claude: {}, resume: saved });
  assert.equal(orch.claude.mock, true, 'restored from the resume point');
  const res = await orch.resume();
  assert.equal(res.status, 'done', res.error);
  assert.equal(readPipelineForResume(orch.getState().id).row.status, 'done');
});

test('a point without the flag (a real run, or one written before it) resumes real', { timeout: 120000 }, async () => {
  const { dir, saved } = await pausedRun('rmock-real', {});
  delete saved.resumePoint.mock;
  const orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', auto: true, claude: {}, resume: saved });
  assert.equal(orch.claude.mock, false);
});
