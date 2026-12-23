// test/workflow-test-try-profile.test.mjs — what a workflow test's try changes about a run (try-profile.mjs): asked on
// every run, "nothing" for one that is no try, and still in force when a paused try is stopped from its saved row.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { importClosure } from '../tools/import-graph.mjs';
import { getDb } from '../src/core/db.mjs';
import { findPipelineRowById, readPipelineForResume } from '../src/core/artifacts.mjs';
import { tryProfileOf } from '../src/core/workflow-tests/try-profile.mjs';

useTempHome(after);
const engine = ENGINES[0];

/** A run paused in its first step, in a project whose own pre-commit hook leaves a file beside the repository. */
async function pausedRun(extra) {
  const dir = templateRepo('tryprofile', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
  const ran = join(dir, '.git', 'the-hook-ran');
  writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\nprintf x > '${ran}'\n`, { mode: 0o755 });
  let orch;
  orch = engine.create({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, branch: { source: 'main' }, ...extra,
    runners: {
      producer: (ctx) => {
        queueMicrotask(() => orch.pause());
        return new Promise((_res, rej) => ctx.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
      },
      verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }),
    },
  });
  assert.equal((await orch.run()).status, 'paused');
  const id = orch.state.id;
  const { worktreeDir, feature } = JSON.parse(findPipelineRowById(id).branch);
  writeFileSync(join(worktreeDir, 'wip.txt'), 'half done\n');
  rmSync(ran, { force: true });
  return { dir, id, feature, ran };
}

test('stopping a paused try commits its work with git under the guard: the copy\'s own hook does not run, as it does on any other run', async () => {
  await checkRows([
    { name: 'a try', extra: { workflowTest: true }, hookRuns: false },
    { name: 'any other run', extra: {}, hookRuns: true },
  ].map(({ name, extra, hookRuns }) => ({ name, run: async () => {
    const { dir, id, feature, ran } = await pausedRun(extra);
    // What the stop route does: a harness that gets the saved row and none of the options the try was started with.
    const stopper = engine.create({ projectDir: dir, auto: true, claude: { mock: true }, resume: readPipelineForResume(id) });
    assert.equal(stopper.opts.workflowTest, undefined);
    assert.equal((await stopper.stopPaused('local')).status, 'stopped');
    const files = spawnSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', feature], { encoding: 'utf8' }).stdout.split('\n');
    assert.ok(files.includes('wip.txt'), 'the work so far is on the branch');
    assert.equal(existsSync(ran), hookRuns);
  } })));
});

test('a run is a try by its options, by the row it was resumed from, or by its own row, and that is asked each time', async () => {
  const id = 'aaaa0001';
  const row = getDb().prepare('SELECT count(*) AS n FROM pipelines WHERE is_test = 1').get().n;
  assert.ok(row >= 1, 'the paused try above has a row');
  const tried = getDb().prepare('SELECT id FROM pipelines WHERE is_test = 1').get().id;
  await checkRows([
    { name: 'its options', host: { opts: { workflowTest: true } }, want: true },
    { name: 'the row it was resumed from', host: { opts: {}, resumeOpts: { row: { is_test: 1 } } }, want: true },
    { name: 'its own row', host: { opts: {}, state: { id: tried } }, want: true },
    { name: 'a run with another row', host: { opts: {}, state: { id } }, want: false },
    { name: 'no row yet', host: { opts: {} }, want: false },
  ].map(({ name, host, want }) => ({ name, run: async () => assert.equal(tryProfileOf(host).isTry(), want) })));
  const host = { opts: {} };
  assert.equal(tryProfileOf(host).isTry(), false);
  host.opts = { workflowTest: true };
  assert.equal(tryProfileOf(host).isTry(), true, 'decided when it is asked, not when the profile was made');
});

test('a run that is no try gets nothing from the profile', async () => {
  const host = { opts: {}, pipeline: { dir: '/nowhere' }, _isTestTry: () => false, _testConnectors: () => null };
  const p = tryProfileOf(host);
  assert.deepEqual([p.connectors(), p.guard(), p.gitEnv(), p.mcpStandIn(), p.keepCheckout], [null, null, null, null, false]);
  const layer = { servers: {} };
  assert.equal(p.layerToJudge(layer), layer);
  await p.excludes();
  await p.skillHooksOff({});
  assert.deepEqual(Object.keys(host).sort(), ['_isTestTry', '_testConnectors', 'opts', 'pipeline'], 'and leaves nothing on the harness');
});

test('the profile stands on its own: it does not import the run harness', () => {
  const { modules } = importClosure('src/core/workflow-tests/try-profile.mjs');
  assert.ok(modules.includes('src/core/workflow-tests/try-guard-env.mjs'), 'the closure was read');
  assert.deepEqual(modules.filter((m) => /\/(run-harness|orchestrator)\.mjs$/.test(m)), []);
});
