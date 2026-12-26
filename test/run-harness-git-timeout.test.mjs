import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _testing as guard } from '../src/core/git-guard.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';
import { gitCalls } from './helpers/git-calls.mjs';
import { settle } from './helpers/wait.mjs';

function bareHarness() {
  const h = Object.create(RunHarness.prototype);
  h.projectDir = process.cwd();
  h.abort = new AbortController();
  return h;
}

const HANG = ['-c', 'alias.worca-hang=!node -e "setTimeout(() => {}, 5000)"', 'worca-hang'];

test('_git kills a git that outlives timeoutMs and reports it as a failed step', async () => {
  const h = bareHarness();
  const pipes = () => process.getActiveResourcesInfo().filter((r) => r === 'PipeWrap').length;
  const before = pipes();
  const t0 = Date.now();
  const r = await h._git(HANG, { timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.equal(r.code, -1);
  assert.match(r.stderr, /git timed out/);
  await settle();
  assert.equal(pipes(), before, 'the process git started still sleeps, and nothing of it keeps worca open');
  assert.ok(Date.now() - t0 < 4_000, 'came back on the timeout, not on the 5 s sleep');
});

test('_git starts no more git once the run is stopped, also when that comes while the config is read', async () => {
  for (const [when, started] of [['before', []], ['while the config is read', ['config']]]) {
    guard.clearMemo();
    const h = bareHarness();
    if (when === 'before') h.abort.abort();
    const calls = await gitCalls(() => h._git(['--version']), { before: () => h.abort.abort() });
    assert.deepEqual(calls.map((c) => c.split(' ')[1]), started, when);
  }
});

test('_git with ignoreAbort still honours timeoutMs (the teardown path is bounded too)', async () => {
  const h = bareHarness();
  h.abort.abort();
  const r = await h._git(HANG, { ignoreAbort: true, timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.match(r.stderr, /git timed out/);
});
