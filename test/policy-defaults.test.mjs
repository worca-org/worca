import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { projectKey } from '../src/core/store.mjs';
import { writeTeamPolicyPrefs, readRunConfig, setHumanInLoop, setActiveWorkflow } from '../src/core/config.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let sandboxHome; const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-policy-defaults-');
  for (const k of ['HOME', 'USERPROFILE']) { prevEnv[k] = process.env[k]; process.env[k] = sandboxHome; }
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
});

const home = tmpDir('worca-policy-home-');
const follower = tmpDir('worca-policy-follower-');
const bare = tmpDir('worca-policy-none-');

const DOC = {
  schema: 1, fields: {
    'workflows.default': { kind: 'default', value: 'wf_default' },
    'run.humanInLoop': { kind: 'default', value: false },
    'models.steps': { kind: 'default', value: { planner: { model: 'claude-opus-5-5', effort: 'high' }, implementer: { model: 'acme-proxy-opus' } } },
    'models.hideBuiltins': { kind: 'default', value: true },
    'ask.maxTurns': { kind: 'default', value: 12 },
    'ask.maxBudgetUsd': { kind: 'default', value: 0.5 },
    'cost.pipelineLimitUsd': { kind: 'soft', value: 10 },
  },
  workspaceRuns: {},
  catalogs: {
    guardrailSets: [{ id: 'gateway-normal', name: 'Gateway normal', protectedPaths: ['.env*'], deny: ['Bash(git push)'] }],
    models: [
      { id: 'acme-proxy-opus', label: 'Opus via Acme gateway', efforts: ['medium', 'high'], env: { ANTHROPIC_BASE_URL: 'https://llm.acme.internal', ANTHROPIC_AUTH_TOKEN: '${ACME_LLM_TOKEN}' } },
      { id: 'gpt-5.5', label: 'GPT-5.5 via Acme gateway', efforts: ['medium'], env: { ANTHROPIC_BASE_URL: 'https://llm.acme.internal' } },
    ],
  },
};

before(() => {
  writeTeamPolicyPrefs(projectKey(home), { present: true, docKnown: true, slug: 'acme/gateway', headSha: 'abc1234', delegateTo: null, doc: DOC });
  writeTeamPolicyPrefs(projectKey(follower), { present: true, docKnown: true, slug: 'acme/billing', delegateTo: 'acme/gateway', doc: { schema: 1, delegateTo: 'acme/gateway' } });
});

test('default workflow and human in the loop start the project off, until it sets its own', async () => {
  let cfg = await readRunConfig(follower);
  assert.equal(cfg.activeWorkflowId, 'wf_default'); assert.equal(cfg.activeWorkflowSource, 'team-policy');
  assert.equal(cfg.humanInLoop, false);
  assert.equal(cfg.humanInLoopSet, undefined, 'bookkeeping never leaks into run config');
  await setActiveWorkflow(follower, 'wf_auto');
  await setHumanInLoop(follower, true);
  cfg = await readRunConfig(follower);
  assert.equal(cfg.activeWorkflowId, 'wf_auto'); assert.equal(cfg.activeWorkflowSource, undefined);
  assert.equal(cfg.humanInLoop, undefined, 'the project switched it back on itself');
  const none = await readRunConfig(bare);
  assert.equal(none.activeWorkflowId, 'wf_auto'); assert.equal(none.humanInLoop, undefined);
});

