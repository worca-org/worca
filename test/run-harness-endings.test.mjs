import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { markTerminal } from '../src/core/failure-policy.mjs';

useTempHome(after);
const prevMode = process.env.WORCA_RUN_ROOT;
process.env.WORCA_RUN_ROOT = 'detached';
after(() => { if (prevMode === undefined) delete process.env.WORCA_RUN_ROOT; else process.env.WORCA_RUN_ROOT = prevMode; });

const engine = ENGINES[0];
const okVerifier = async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' });
const repo = () => templateRepo('endings', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
const treeOf = (dir, ref) => spawnSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', ref], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const branchOf = (id) => JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch);
const untilAborted = (signal) => new Promise((_res, rej) => {
  const end = () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  if (signal.aborted) end(); else signal.addEventListener('abort', end, { once: true });
});

const ENDS = {
  done: async () => 'done',
  error: async () => { throw markTerminal(new Error('the run broke for good')); },
  stopped: async (orch) => { orch.stop(); throw Object.assign(new Error('aborted'), { name: 'AbortError' }); },
};

function make(dir, end, extra = {}) {
  let orch;
  orch = engine.create({
    projectDir: dir, auto: true, claude: { mock: true }, branch: { source: 'main' },
    runners: { producer: (ctx) => { queueMicrotask(() => orch.pause()); return untilAborted(ctx.signal); }, verifier: okVerifier }, ...extra,
  });
  if (ENDS[end]) orch._engineRun = () => ENDS[end](orch);
  return orch;
}

async function paused(dir = repo()) {
  const orch = make(dir, 'paused', { prompt: 'demo' });
  assert.equal((await orch.run()).status, 'paused');
  const id = orch.state.id;
  const wt = branchOf(id).worktreeDir;
  writeFileSync(join(wt, 'wip.txt'), 'half done\n');
  return { dir, id, wt, feature: branchOf(id).feature, saved: readPipelineForResume(id) };
}

const together = (rows) => checkRows(rows.map(({ name, run }) => {
  const p = run();
  p.catch(() => {});
  return { name, run: () => p };
}));

const CLOSING = {
  _stopHeartbeat: 'heartbeat', _stopGraphBuild: 'graph build', _finishExecEnv: 'sandbox: finish', _dropSavedSandbox: 'sandbox: drop',
  _teardownRunRoot: 'teardown', _keepCheckoutByPolicy: 'keep policy', _checkBaseAfterRun: 'base check', _closeTelemetry: 'telemetry',
};

function trail(orch) {
  const events = []; const closing = [];
  let over = false;
  let last = null;
  orch.on('state', (s) => { if (s.status !== last) { last = s.status; events.push(`state: ${last}`); } });
  orch.on('error', (e) => events.push(`error: ${e.message}`));
  orch.on('done', (d) => {
    events.push(`done: ${d.status}`);
    over = true;
    orch._runSlot = { release: () => closing.push('run slot') };
  });
  const spy = (target, name, label) => {
    const real = target[name];
    target[name] = function (...a) { if (over) closing.push(label); return real.apply(this, a); };
  };
  for (const [name, label] of Object.entries(CLOSING)) spy(orch, name, label);
  spy(orch.logWriter, 'close', 'log');
  return { events, closing };
}

const START = ['heartbeat', 'run slot', 'graph build'];
const ENDED = [...START, 'sandbox: finish', 'sandbox: drop', 'teardown', 'keep policy', 'base check', 'telemetry', 'log'];
const KEPT = [...START, 'telemetry', 'log'];

test('a run and a resumed run end with the same events and close in the same order', async () => {
  const want = {
    done: { events: ['state: running', 'state: done', 'done: done'], closing: ENDED },
    error: { events: ['state: running', 'state: error', 'error: the run broke for good', 'done: error'], closing: ENDED },
    stopped: { events: ['state: running', 'state: stopped', 'done: stopped'], closing: ENDED },
    paused: { events: ['state: running', 'state: pausing', 'state: paused', 'done: paused'], closing: KEPT },
  };
  await together(Object.keys(want).flatMap((end) => [
    { name: `run, ${end}`, run: async () => {
      const orch = make(repo(), end, { prompt: 'demo' });
      const t = trail(orch);
      const res = await orch.run();
      assert.equal(res.status, end, JSON.stringify(res));
      assert.deepEqual(t, want[end]);
    } },
    { name: `resume, ${end}`, run: async () => {
      const { dir, saved } = await paused();
      const orch = make(dir, end, { resume: saved });
      const t = trail(orch);
      const res = await orch.resume();
      assert.equal(res.status, end, JSON.stringify(res));
      assert.deepEqual(t, want[end]);
    } },
  ]));
});

test('stopping a paused run closes in that order too, and never applies the keep policy', async () => {
  const { dir, id, wt, feature, saved } = await paused();
  const orch = make(dir, 'done', { resume: saved });
  const t = trail(orch);
  assert.equal((await orch.stopPaused('local')).status, 'stopped');
  assert.deepEqual(t.closing, [...START, 'sandbox: drop', 'teardown', 'base check', 'telemetry', 'log']);
  assert.equal(existsSync(wt), false);
  assert.ok(treeOf(dir, feature).includes('wip.txt'), 'the work so far is on the branch');
  assert.equal(branchOf(id).worktreeRemoved, true);
});

test('a resumed run that errors once its checkouts are back is torn down: the work is on its branch, the checkout and the run root are gone', async () => {
  const { dir, id, wt, feature, saved } = await paused();
  const orch = make(dir, 'error', { resume: saved });
  const res = await orch.resume();
  assert.equal(res.status, 'error', JSON.stringify(res));
  assert.equal(existsSync(wt), false, 'the checkout is removed');
  assert.equal(existsSync(join(worcaHome(), 'runs', id)), false, 'the run root is removed');
  assert.ok(treeOf(dir, feature).includes('wip.txt'), 'the uncommitted work was committed first');
  assert.equal(getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(id).status, 'error');
});

test('a temporary file never reaches the branch, and a copy of it stays with the run', async () => {
  const { dir, wt, feature, saved } = await paused();
  writeFileSync(join(wt, 'cart.worcatmp.test.js'), 'a check\n');
  const orch = make(dir, 'done', { resume: saved });
  assert.equal((await orch.stopPaused('local')).status, 'stopped');
  assert.deepEqual(treeOf(dir, feature), ['seed.txt', 'wip.txt']);
  assert.match(readFileSync(join(orch.pipeline.dir, 'working-tests.patch'), 'utf8'), /cart\.worcatmp\.test\.js/);
});

test('leaving temporary files out loses no work beside them, also when the project ignores a folder Worca put files in', async () => {
  const { dir, wt, feature, saved } = await paused(templateRepo('endings', { branch: 'main', user: true, files: { '.gitignore': '.claude/\n' } }));
  mkdirSync(join(wt, 'cart'));
  writeFileSync(join(wt, 'cart', 'total.js'), 'the work\n');
  writeFileSync(join(wt, 'cart', 'total.worcatmp.test.js'), 'a check\n');
  const orch = make(dir, 'done', { resume: saved });
  assert.equal((await orch.resume()).status, 'done');
  assert.ok(Object.values(orch.injectedPaths)[0].some((e) => e.path.startsWith('.claude/')), 'Worca put files under .claude/');
  assert.deepEqual(treeOf(dir, feature), ['.gitignore', 'cart/total.js', 'wip.txt']);
});

test('a run that ends before its row exists: an error tells its clash, a stop says stopped, and neither names a pipeline', async () => {
  const launch = async (step) => {
    const orch = make(repo(), 'done', { prompt: 'demo' });
    orch._resolveGuardrails = () => step(orch);
    const errors = [];
    orch.on('error', (e) => errors.push(e));
    const res = await orch.run();
    return { res, errors, status: orch.getState().status };
  };
  await checkRows([
    { name: 'a launch error', run: async () => {
      const clash = { branch: 'main', by: 'another run' };
      const { res, errors, status } = await launch(async () => { throw Object.assign(new Error('the branch is taken'), { clash }); });
      assert.deepEqual(res, { status: 'error', pipelineDir: null, error: 'the branch is taken' });
      assert.deepEqual(errors, [{ message: 'the branch is taken', clash }]);
      assert.equal(status, 'error');
    } },
    { name: 'a pause with nothing to resume is a stop', run: async () => {
      const { res, errors, status } = await launch(async (orch) => { orch.pause(); orch._checkPause(); });
      assert.deepEqual(res, { status: 'stopped', pipelineDir: null });
      assert.deepEqual([errors, status], [[], 'stopped']);
    } },
  ]);
});

test('a commit that fails is on the row before anything is taken out of the checkout, and the checkout stays', async () => {
  const members = () => ['a', 'b'].map((n) => ({ dir: templateRepo(`endings-${n}`, { branch: 'main', user: true, files: { 'seed.txt': `${n}\n` } }) }));
  const shapes = {
    'one project': async () => ({ extra: {}, dir: repo() }),
    'a workspace': async () => {
      const projects = members().map(({ dir }) => ({ projectDir: dir, projectKey: projectKey(dir), projectName: basename(dir), workMode: 'git', branch: { source: 'main' } }));
      const ws = { id: 'ws_endings', key: 'ws-endings', name: 'Endings', description: '', projects };
      return { extra: { workspace: ws, projectDir: undefined }, dir: projects[0].projectDir };
    },
  };
  for (const mode of ['detached', 'legacy']) {
    process.env.WORCA_RUN_ROOT = mode;
    await together(Object.keys(shapes).map((shape) => ({
      name: `${shape}, ${mode}`,
      run: async () => {
        const { extra, dir } = await shapes[shape]();
        const orch = make(dir, 'done', { prompt: 'demo', ...extra });
        orch._commitWork = async () => ({ ok: false, step: 'commit', message: 'the disk is full' });
        const real = orch._removeMounts;
        const seen = [];
        orch._removeMounts = async function (key, wt) {
          const row = getDb().prepare('SELECT branch, workspace_meta FROM pipelines WHERE id = ?').get(orch.state.id);
          const rec = extra.workspace ? JSON.parse(row.workspace_meta).branches[key] : JSON.parse(row.branch);
          seen.push([rec.commitFailed?.message, existsSync(wt)]);
          return real.call(this, key, wt);
        };
        const res = await orch.run();
        assert.equal(res.status, 'done', JSON.stringify(res));
        const one = ['the disk is full', true];
        assert.deepEqual(seen, extra.workspace ? [one, one] : [one]);
        const kept = extra.workspace ? Object.values(orch.state.branches) : [orch.state.branch];
        assert.deepEqual(kept.map((b) => [b.worktreeRemoved, b.branchKept, existsSync(b.worktreeDir)]), kept.map(() => [false, true, true]));
      },
    })));
  }
  process.env.WORCA_RUN_ROOT = 'detached';
});
