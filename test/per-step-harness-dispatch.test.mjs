import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';

useTempHome(after);

function recording(seen) {
  const note = (ctx) => seen.push({
    key: ctx.node?.key, engine: ctx.claudeOpts?.engine, nodeEngine: ctx.node?.engine, model: ctx.claudeOpts?.model ?? null,
    effort: ctx.claudeOpts?.effort ?? null, bin: ctx.claudeOpts?.bin ?? null, noSubagents: ctx.node?.noSubagents === true,
  });
  const done = (ctx, verdict) => ({ outputs: outsOf(ctx), verdict, summary: '' });
  return {
    clarifier: async (ctx) => { note(ctx); return done(ctx, null); },
    verifier: async (ctx) => { note(ctx); return done(ctx, { issues: [], summary: '' }); },
    producer: async (ctx) => { note(ctx); return done(ctx, null); },
  };
}

test('a step pinned to Codex spawns on Codex with its model and a Codex effort; every other step stays on Claude Code with the run\'s bin', async () => {
  const seen = [];
  const o = createOrchestrator({ projectDir: gitDir('psh-dispatch'), workflowId: 'wf_default', prompt: 'demo', auto: true, guardrailsId: 'permissive',
    claude: { mock: true, bin: '/opt/fake-claude' }, overlay: { nodes: { n_plan: { model: 'gpt-5.5', engine: 'codex', effort: 'max' } } }, runners: recording(seen) });
  const res = await o.run();
  assert.equal(res.status, 'done', res.error);
  const plan = seen.filter((s) => s.key === 'planner');
  assert.ok(plan.length > 0);
  for (const s of plan) assert.deepEqual(s, { key: 'planner', engine: 'codex', nodeEngine: 'codex', model: 'gpt-5.5', effort: 'high', bin: null, noSubagents: true });
  for (const s of seen.filter((x) => x.key !== 'planner')) assert.deepEqual([s.engine, s.nodeEngine, s.bin], ['claude', 'claude', '/opt/fake-claude'], s.key);
});
