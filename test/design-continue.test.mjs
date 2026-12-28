import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { sep } from 'node:path';
import { newBuild, newDesign, useDesignEnv, waitForFrame } from './helpers/design-fixture.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { DesignBuild } from '../src/core/design/build.mjs';
import { recoverDesignBuilds } from '../src/core/design/recover.mjs';
import { getBuild, listAgents, updateAgent, updateBuild } from '../src/core/design/store.mjs';

useDesignEnv(after);
const crash = (buildId) => { updateBuild(buildId, { status: 'building', endedAt: null }); for (const a of listAgents(buildId)) if (a.status === 'stopped') updateAgent(a.id, { status: 'writing', endedAt: null }); };
const again = (buildId, deps = {}) => { const calls = []; const frames = []; const b = DesignBuild.rehydrate({ buildId, deps: { staggerMs: 0, retryDelayMs: 0, runClaude: (o) => { calls.push(o); return runClaude({ ...o, mock: true }); }, ...deps } }); b.on('frame', (f) => frames.push(f)); return { b, calls, frames }; };

test('Continue after a restart re-spawns only unfinished sections, resuming their sessions', async () => {
  const d = newDesign();
  const first = newBuild(d, { brief: 'MOCK_SECTIONS=2 MOCK_HANG_SECTION=features' });
  const p = first.build.run();
  await waitForFrame(first.frames, (f) => f.type === 'design-delta' && f.sectionId === 'features');
  await waitForFrame(first.frames, (f) => f.type === 'design-section' && f.sectionId === 'hero' && f.status === 'done');
  first.build.pauseForDrain(); await p;
  crash(first.build.id);
  recoverDesignBuilds();
  assert.equal(getBuild(first.build.id).status, 'interrupted');
  const { b, calls } = again(first.build.id);
  assert.deepEqual(await b.continue(), { status: 'done', reason: null });
  assert.deepEqual(calls.map((c) => c.cwd.split(sep).at(-1)), ['features', 'work']);
  const row = listAgents(first.build.id).find((a) => a.sectionId === 'features');
  assert.equal(calls[0].resumeSessionId, row.sessionId);
  assert.equal(getBuild(first.build.id).sections.every((s) => s.status === 'done'), true);
  assert.equal(listAgents(first.build.id).length, 3, 'no new agent row');
  assert.equal(getBuild(first.build.id).agentsTotal, 3);
});

