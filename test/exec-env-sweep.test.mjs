import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createFakeE2b } from '../src/core/exec-env/e2b-fake.mjs';
import { sweepOrphanSandboxes, countRunningSandboxes, keepRunFromDb, sweepAllBackends } from '../src/core/exec-env/sweep.mjs';
import { _registerExecBackendForTests } from '../src/core/exec-env/registry.mjs';
import { cmdE2b } from '../src/cli/e2b.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { createLoopbackBackend } from './helpers/loopback-backend.mjs';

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

test('dryRun kills none; all kills every sandbox of this instance', POSIX, async () => {
  const { sdk, other } = await world();
  const dry = await sweepOrphanSandboxes({ sdk, conn, instance: 'me', keepRun, dryRun: true });
  assert.equal(dry.killed.length, 1);
  assert.equal(sdk.live.size, 3);
  const all = await sweepOrphanSandboxes({ sdk, conn, instance: 'me', keepRun, all: true });
  assert.equal(all.killed.length, 2);
  assert.deepEqual([...sdk.live.keys()], [other.sandboxId]);
});

test('a sweep keeps the sandbox of a run that is live, paused or interrupted, not of one that ended or is unknown', () => {
  const statuses = ['starting', 'running', 'pausing', 'paused', 'interrupted', 'done', 'error', 'stopped'];
  for (const status of statuses) seedPipelineRow({ id: `run-${status}`, status });
  assert.deepEqual([...statuses, 'unknown'].filter((s) => keepRunFromDb(`run-${s}`)), ['starting', 'running', 'pausing', 'paused', 'interrupted']);
});

test('a backend that cannot be reached does not stop the sweep of the others', async (t) => {
  const keep = { WORCA_DOCKER_BIN: process.env.WORCA_DOCKER_BIN, E2B_API_KEY: process.env.E2B_API_KEY };
  process.env.WORCA_DOCKER_BIN = tmpDir('worca-no-docker-');
  delete process.env.E2B_API_KEY;
  dirs.push(process.env.WORCA_DOCKER_BIN);
  const fake = (name, open) => _registerExecBackendForTests({ ...createLoopbackBackend({ root: dirs[0], name }).backend, open });
  const undo = [fake('sweep-down', async () => { throw new Error('no answer'); }), fake('sweep-up', async () => ({ list: async () => [{ id: 'box-1', tags: {} }], remove: async () => true }))];
  t.mock.method(console, 'error', () => {});
  try {
    const swept = await sweepAllBackends();
    assert.deepEqual(swept['sweep-up'].killed, [{ sandboxId: 'box-1', runId: null }]);
  } finally {
    for (const u of undo) u();
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('countRunningSandboxes counts every running sandbox', POSIX, async () => {
  const { sdk } = await world();
  assert.equal(await countRunningSandboxes(sdk, conn), 3);
});

test('worca e2b: sweep --dry-run prints what it would kill; an unknown verb or option fails', async () => {
  const lines = []; const fails = [];
  const out = (s) => lines.push(s); const fail = (s) => fails.push(s);
  let asked = null;
  const sweep = async (o) => { asked = o; return { killed: [{ sandboxId: 'sb1', runId: 'r1' }], kept: [{ sandboxId: 'sb2', runId: 'r2' }] }; };
  assert.equal(await cmdE2b(['sweep', '--dry-run'], { out, fail, sweep }), 0);
  assert.deepEqual(asked, { dryRun: true, all: false });
  assert.deepEqual(lines, ['would kill sb1 (run r1)', 'would kill 1, kept 1']);
  assert.equal(await cmdE2b(['nope'], { out, fail, sweep }), 1);
  assert.match(fails[0], /unknown e2b command: nope/);
  assert.equal(await cmdE2b(['sweep', '--force'], { out, fail, sweep }), 2);
  assert.match(fails[1], /unknown option --force/);
  lines.length = 0;
  assert.equal(await cmdE2b(['sweep'], { out, fail, sweep: async () => ({ skipped: true, killed: [], kept: [] }) }), 0);
  assert.match(lines[0], /not configured/);
  lines.length = 0;
  assert.equal(await cmdE2b([], { out, fail, sweep }), 0);
  assert.match(lines[0], /worca e2b sweep/);
});
