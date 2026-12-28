import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { _resetForTests } from '../src/core/db.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const prevHome = process.env.WORCA_HOME;
let home, proj;
beforeEach(async () => {
  _resetForTests();
  home = tmpDir('worca-cc-preflight-home-');
  process.env.WORCA_HOME = home;
  proj = tmpDir('worca-cc-preflight-proj-');
  await writeFile(join(proj, 'README.md'), '# demo\n', 'utf8');
  execFileSync('git', ['init', '-q'], { cwd: proj });
  execFileSync('git', ['add', '-A'], { cwd: proj });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: proj });
});
afterEach(async () => {
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME;
  else process.env.WORCA_HOME = prevHome;
  for (const d of [home, proj]) if (d) await rm(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('an unknown agent key errors the run BEFORE any pipeline/node work (was: empty-prompt degradation)', async () => {
  const wf = await writeGraphWorkflow({
    id: 'wf_ghost', name: 'Ghost',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_plan', kind: 'agent', key: 'planner', x: 200, y: 0, config: {} },
      { id: 'n_ghost', kind: 'agent', key: 'ghostAgent', x: 400, y: 0, config: {} },
      { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} },
    ],
    wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } }],
  });
  const execs = [];
  const orch = createOrchestrator({ projectDir: proj, prompt: 'demo', workflowId: wf.id, auto: true, claude: { mock: true } });
  orch.on('exec', (p) => execs.push(p));
  orch.on('error', () => {});
  const res = await orch.run();
  assert.equal(res.status, 'error');
  assert.match(res.error, /ghostAgent/);
  assert.equal(res.pipelineDir, null, 'failed BEFORE createPipeline — no pipeline dir, no node ran');
  assert.equal(execs.length, 0, 'not one execution — not even the preflight bookend');
});
