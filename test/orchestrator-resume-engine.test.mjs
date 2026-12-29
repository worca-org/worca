import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { okClarifier, outsOf, pausingOnce } from './helpers/orchestrator-runners.mjs';

useTempHome(after);

function recording(getOrch, seen) {
  const note = (ctx) => { seen.models.push(ctx.claudeOpts?.model ?? null); seen.engines.push(ctx.claudeOpts?.engine ?? null); };
  const producer = pausingOnce(getOrch, seen, { session: false });
  return {
    clarifier: async (ctx) => { note(ctx); return okClarifier(ctx); },
    verifier: async (ctx) => { note(ctx); return { outputs: outsOf(ctx), verdict: { issues: [], summary: '' }, summary: '' }; },
    producer: async (ctx) => { note(ctx); return producer(ctx); },
  };
}

async function pausedRun(name, claude, extra = {}) {
  const dir = gitDir(name);
  const seen = { models: [], engines: [] };
  let orch;
  orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', prompt: 'demo', auto: true, guardrailsId: 'permissive', ...extra, claude: { mock: true, ...claude }, runners: recording(() => orch, seen) });
  const first = await orch.run();
  assert.equal(first.status, 'paused', first.error);
  return { dir, seen, saved: readPipelineForResume(orch.getState().id) };
}

async function resumeWith(dir, saved, claude = {}) {
  const seen = { models: [], engines: [], paused: true };
  let orch;
  orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', auto: true, claude: { mock: true, ...claude }, resume: saved, runners: recording(() => orch, seen) });
  const res = await orch.resume();
  return { orch, res, seen };
}


test('a resume that names no engine runs on the saved one, with the saved consent', async () => {
  const { dir, saved } = await pausedRun('eng-restore', { engine: 'codex', allowUnguardedEngine: true }, { guardrailsId: 'normal' });
  const { orch, res, seen } = await resumeWith(dir, saved);
  assert.equal(res.status, 'done', res.error);
  assert.equal(orch.claude.engine, 'codex');
  assert.equal(orch._allowUnguardedEngine, true);
  assert.ok(seen.engines.length > 0 && seen.engines.every((e) => e === 'codex'), JSON.stringify(seen.engines));
});

const PIN = { overlay: { nodes: { n_plan: { model: 'gpt-5.5', engine: 'codex' } } } };

test('a Claude-default run with a step on Codex is refused on resume without the consent, naming Codex; the consent lifts it', async () => {
  const { dir, saved } = await pausedRun('eng-mixed-refuse', { allowUnguardedEngine: true }, { guardrailsId: 'normal', ...PIN });
  delete saved.resumePoint.claude;
  const probe = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', auto: true, claude: { mock: true }, resume: saved });
  const r = await probe.engineResumeRefusal();
  assert.deepEqual([r?.overridable, r?.engines], [true, ['codex']], JSON.stringify(r));
  await assert.rejects(resumeWith(dir, saved), { engineRefused: true, engine: 'codex' }, 'resume() itself refuses too');
  const again = readPipelineForResume(saved.row.id);
  assert.equal(again.row.status, 'paused', 'the refused run stays paused');
  const ok = await resumeWith(dir, again, { allowUnguardedEngine: true });
  assert.equal(ok.res.status, 'done', ok.res.error);
});
