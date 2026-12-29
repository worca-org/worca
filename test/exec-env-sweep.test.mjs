import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createFakeE2b } from '../src/core/exec-env/e2b-fake.mjs';
import { sweepOrphanSandboxes, keepRunFromDb } from '../src/core/exec-env/sweep.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';

useTempHome(after);

const POSIX = { skip: process.platform === 'win32' ? 'e2b mode is POSIX-only' : false };
const dirs = []; after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const conn = { opts: {}, template: 'worca-agent' };

async function world() {
  const root = tmpDir('worca-e2b-sweep-'); dirs.push(root);
  const sdk = createFakeE2b({ root });
  const make = (instance, runId) => sdk.Sandbox.create('worca-agent', { metadata: { worca: '1', worcaInstance: instance, worcaRunId: runId } });
  const done = await make('me', 'done-run');
  const paused = await make('me', 'paused-run');
  const other = await make('them', 'their-run');
  return { sdk, done, paused, other };
}
const keepRun = (id) => id === 'paused-run';

test('a sweep kills only this instance\'s sandboxes of runs that cannot resume', POSIX, async () => {
  const { sdk, done, paused, other } = await world();
  const r = await sweepOrphanSandboxes({ sdk, conn, instance: 'me', keepRun });
  assert.deepEqual(r.killed, [{ sandboxId: done.sandboxId, runId: 'done-run' }]);
  assert.deepEqual(r.kept, [{ sandboxId: paused.sandboxId, runId: 'paused-run' }]);
  assert.deepEqual([...sdk.live.keys()].sort(), [paused.sandboxId, other.sandboxId].sort());
});

test('a sweep keeps the sandbox of a run that is live, paused or interrupted, not of one that ended or is unknown', () => {
  const statuses = ['starting', 'running', 'pausing', 'paused', 'interrupted', 'done', 'error', 'stopped'];
  for (const status of statuses) seedPipelineRow({ id: `run-${status}`, status });
  assert.deepEqual([...statuses, 'unknown'].filter((s) => keepRunFromDb(`run-${s}`)), ['starting', 'running', 'pausing', 'paused', 'interrupted']);
});

