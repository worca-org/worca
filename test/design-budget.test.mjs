import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { sep } from 'node:path';
import { framesOf, newBuild, newDesign, useDesignEnv } from './helpers/design-fixture.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { prepare } from '../src/core/db.mjs';
import { bridgeCostFor, recordBridgeCost } from '../src/core/bridge/telemetry.mjs';
import { getBuild, listAgents } from '../src/core/design/store.mjs';
import { createAgentMeter } from '../src/core/design/cost.mjs';

const home = useDesignEnv(after);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ? `${msg}: ` : ''}${a} vs ${b}`);
const cwdNames = (calls) => calls.map((c) => c.cwd.split(sep).at(-1));
const sectionStatuses = (build) => getBuild(build.id).sections.map((s) => s.status);

test('the per-run cap set in Settings stops the crew: paused, total-limit, per-process flags are what remains', async () => {
  const readCaps = async () => ({ perRunCapUsd: 0.5, totalCapUsd: null });
  const { build, calls, frames } = newBuild(newDesign(), { brief: 'MOCK_SECTIONS=2 MOCK_COST=0.3', deps: { maxBuildersFor: () => 1, readCaps } });
  assert.deepEqual(await build.run(), { status: 'paused', reason: 'total-limit' });
  near(calls[0].maxBudgetUsd, 0.5);
  near(calls[1].maxBudgetUsd, 0.2);
  assert.equal(calls.length, 2, 'the second builder never starts');
  const end = framesOf(frames, 'design-build').at(-1);
  assert.equal(end.reason, 'total-limit');
  near(end.stats.costUsd, 0.6);
  assert.equal(end.status, 'paused');
  assert.deepEqual(sectionStatuses(build), ['done', 'planned'], 'the builder whose own result crossed the cap keeps its outcome (L2.31)');
  assert.equal(listAgents(build.id).find((a) => a.sectionId === 'hero').status, 'done');
});

const bridged = (o) => {
  const a = listAgents(o.runId).find((x) => x.sectionId === (o.cwd.includes('sections') ? o.cwd.split(sep).at(-1) : null));
  if (a.role === 'builder') recordBridgeCost({ tag: a.id, costUsd: 0.4 });
  return runClaude({ ...o, mock: true });
};

test('a bridged model books what its upstream reported, as runs do; a turn that was cut short is paid once when its session goes on', async () => {
  const { build } = newBuild(newDesign(), { brief: 'MOCK_SECTIONS=1', deps: { runClaude: bridged } });
  await build.run();
  const hero = listAgents(build.id).find((x) => x.sectionId === 'hero');
  assert.ok(Math.abs(prepare('SELECT SUM(amount_usd) s FROM design_cost_ledger WHERE agent_id = ?').get(hero.id).s - 0.4) < 1e-9);
  assert.equal(bridgeCostFor(hero.id), null, 'the tag is forgotten');
  near(hero.costUsd, 0.4, 'the agent shows it too');

  const capped = newBuild(newDesign(), { brief: 'MOCK_SECTIONS=2', deps: { runClaude: bridged, maxBuildersFor: () => 1, readCaps: async () => ({ perRunCapUsd: 0.3, totalCapUsd: null }) } });
  assert.deepEqual(await capped.build.run(), { status: 'paused', reason: 'total-limit' }, 'the bridged 0.4 trips the cap');
  assert.deepEqual(cwdNames(capped.calls), ['work', 'hero'], 'features never spawns');
  assert.deepEqual(sectionStatuses(capped.build), ['done', 'planned']);
  near(framesOf(capped.frames, 'design-build').at(-1).stats.costUsd, 0.4);
  near(framesOf(capped.frames, 'design-agent').filter((f) => f.sectionId === 'hero').at(-1).costUsd, 0.4, "the hero's frame");

  const priced = newBuild(newDesign(), { brief: 'MOCK_SECTIONS=1 MOCK_COST=0.1', deps: { runClaude: bridged } });
  await priced.build.run();
  const h = listAgents(priced.build.id).find((x) => x.sectionId === 'hero');
  near(prepare('SELECT SUM(amount_usd) s FROM design_cost_ledger WHERE agent_id = ?').get(h.id).s, 0.4, 'the CLI booked 0.1, the upstream 0.4: only the 0.3 beyond it is added');
  near(h.costUsd, 0.4);

  const meter = createAgentMeter({ model: 'claude-sonnet-5', costCfg: null, ratesFor: () => ({ input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }) });
  const total = (costUsd) => meter.observe({ type: 'result', cumulativeCost: true, costUsd, usage: {} });
  near(total(0.5), 0.5);
  meter.observe({ type: 'usage', phase: 'start', messageId: 'm1', usage: { input_tokens: 100_000, output_tokens: 1000 } });
  const cut = meter.settleCut();
  assert.ok(cut > 0.1, `${cut}`);
  near(total(1), 0.5 - cut, 'the total of the session holds the cut turn too');
  near(total(1.25), 0.25);
  assert.deepEqual([meter.snapshot().costUsd, meter.sessionTotalUsd()], [1.25, 1.25]);
});

