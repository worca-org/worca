import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { addGlobalModel } from '../src/core/settings.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dirs = [];
const prevEnv = {
  HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_HOME: process.env.WORCA_HOME,
  WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK,
};
beforeEach(async () => {
  const home = tmpDir('worca-cc-mco-home-');
  const whome = tmpDir('worca-cc-mco-whome-');
  dirs.push(home, whome);
  _resetForTests();
  process.env.HOME = home; process.env.USERPROFILE = home;
  process.env.WORCA_HOME = whome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
after(async () => {
  _resetForTests();
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

const USAGE = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 };

test('orchestrator records the override-resolved cost per kind: {free} $0, none = CLI figure, {perMtok} recomputed', async () => {
  await checkRows([
    { name: 'orchestrator: a {free} model records $0 for the step and total, discarding the CLI figure', run: async () => {
      await addGlobalModel({ id: 'onprem', env: { ANTHROPIC_BASE_URL: 'https://p' }, cost: { free: true } });
      const orch = createOrchestrator({ projectDir: join(tmpdir(), 'mco-proj') });
      orch._phase('plan', 0, 'start');
      orch._onAgentEvent('planner',
        { type: 'result', costUsd: 0.4625, raw: { type: 'result', total_cost_usd: 0.4625, usage: USAGE } },
        { model: 'onprem', stepKey: 'plan' });
      const st = orch.getState();
      assert.equal(st.steps.find((s) => s.key === 'plan').costUsd, 0, 'the fabricated 0.4625 is discarded');
      assert.equal(st.totalCostUsd, 0);
    } },
    { name: 'orchestrator: with no override the CLI figure is recorded unchanged', run: async () => {
      await addGlobalModel({ id: 'plain', env: { ANTHROPIC_BASE_URL: 'https://p' } });
      const orch = createOrchestrator({ projectDir: join(tmpdir(), 'mco-proj2') });
      orch._phase('plan', 0, 'start');
      orch._onAgentEvent('planner',
        { type: 'result', costUsd: 0.4625, raw: { type: 'result', usage: USAGE } },
        { model: 'plain', stepKey: 'plan' });
      assert.equal(orch.getState().totalCostUsd, 0.4625);
    } },
    { name: 'orchestrator: a {perMtok} model records the recomputed cost, not the CLI figure', run: async () => {
      await addGlobalModel({ id: 'priced', env: { ANTHROPIC_BASE_URL: 'https://p' }, cost: { perMtok: { input: 1, output: 3 } } });
      const orch = createOrchestrator({ projectDir: join(tmpdir(), 'mco-proj3') });
      orch._phase('plan', 0, 'start');
      orch._onAgentEvent('planner',
        { type: 'result', costUsd: 999, raw: { type: 'result', usage: USAGE } },
        { model: 'priced', stepKey: 'plan' });
      assert.equal(orch.getState().totalCostUsd, 4, '1M input@1 + 1M output@3');
    } },
  ]);
});

