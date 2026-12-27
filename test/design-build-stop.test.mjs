import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { newBuild, newDesign, useDesignEnv, waitForFrame } from './helpers/design-fixture.mjs';
import { prepare } from '../src/core/db.mjs';
import { getBuild, listAgents } from '../src/core/design/store.mjs';

useDesignEnv(after);
const hung = (brief, deps) => newBuild(newDesign(), { brief, deps });
const ledger = (b) => prepare('SELECT agent_id, amount_usd FROM design_cost_ledger WHERE build_id = ?').all(b);

test('killed before result books its priced usage once', async () => {
  let built = null; let atExit = null;
  const { build, frames } = hung('MOCK_SECTIONS=1 MOCK_HANG_SECTION=hero MOCK_PRICED', {
    onLiveChange: () => { if (built.runningCount === 0) atExit = getBuild(built.id).costUsd; },
  });
  built = build;
  const p = build.run();
  await waitForFrame(frames, (f) => f.type === 'design-delta' && f.sectionId === 'hero');
  await build.stop('user'); await p;
  const a = listAgents(build.id).find((x) => x.sectionId === 'hero');
  const hero = ledger(build.id).filter((r) => r.agent_id === a.id);
  assert.equal(hero.length, 1);
  assert.ok(Math.abs(hero[0].amount_usd - 0.007) < 1e-9);
  assert.ok(Math.abs(a.costUsd - 0.007) < 1e-9);
  const total = ledger(build.id).reduce((s, r) => s + r.amount_usd, 0);
  assert.ok(total >= 0.007 && Math.abs(atExit - total) < 1e-9, `the build row has the kill booking before the settle (${atExit} of ${total})`);
});

