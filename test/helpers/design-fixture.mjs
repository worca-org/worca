import { runClaude } from '../../src/core/claude-runner.mjs';
import { DesignBuild } from '../../src/core/design/build.mjs';
import { createDesign } from '../../src/core/design/store.mjs';
import { useTempHome } from './temp-home.mjs';
import { sleep, waitFor } from './wait.mjs';

export function useDesignEnv(after) {
  const saved = {
    WORCA_MOCK: process.env.WORCA_MOCK,
    WORCA_FLAGS: process.env.WORCA_FLAGS,
    WORCA_DESIGN_MAX_BUILDERS: process.env.WORCA_DESIGN_MAX_BUILDERS,
    WORCA_DESIGN_MAX_AGENTS: process.env.WORCA_DESIGN_MAX_AGENTS,
  };
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_FLAGS = 'design';
  delete process.env.WORCA_DESIGN_MAX_BUILDERS;
  delete process.env.WORCA_DESIGN_MAX_AGENTS;
  const home = useTempHome(after, 'worca-design-');
  after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  return home;
}

export function newDesign({ createdBy = 'local', ...fields } = {}) {
  return createDesign({ kind: 'web', title: 'T', engine: 'claude', fast: false, ...fields }, { by: createdBy });
}

export function newBuild(design, { brief, instruction, deps = {}, ...startFields } = {}) {
  const calls = [];
  const inner = deps.runClaude ?? ((o) => runClaude({ ...o, mock: true }));
  const build = DesignBuild.create({
    design,
    brief: brief || instruction || 'MOCK_SECTIONS=1',
    ...startFields,
    deps: {
      staggerMs: 0,
      retryDelayMs: 0,
      ...deps,
      runClaude: async (o) => { calls.push(o); return inner(o); },
    },
  });
  const frames = [];
  build.on('frame', (f) => frames.push(f));
  return { build, frames, calls };
}

export function framesOf(frames, type) {
  return frames.filter((f) => f.type === type);
}

export async function waitForFrame(frames, pred, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const hit = frames.find(pred);
    if (hit) return hit;
    if (Date.now() >= end) throw new Error(`no matching frame within ${ms} ms (${frames.length} frames seen)`);
    await sleep(5);
  }
}

export const waitUntil = (pred, ms = 5000) => waitFor(pred, { timeout: ms, step: 5 });

export async function recordMockBuild({ brief = 'MOCK_SECTIONS=3', kind = 'web', fast = false } = {}) {
  if (!process.env.WORCA_HOME) throw new Error('recordMockBuild needs a temp WORCA_HOME');
  const design = newDesign({ kind, fast });
  const build = DesignBuild.create({
    design,
    brief,
    deps: { mock: true, staggerMs: 0, retryDelayMs: 0, runClaude: (o) => runClaude({ ...o, mock: true }) },
  });
  const frames = [];
  build.on('frame', (f) => frames.push(f));
  await build.run();
  return frames;
}
