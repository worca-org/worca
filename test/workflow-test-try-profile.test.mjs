import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { importClosure } from '../tools/import-graph.mjs';
import { getDb } from '../src/core/db.mjs';
import { createPipeline, findPipelineRowById, readPipelineForResume } from '../src/core/artifacts.mjs';
import { TRY_GUARD_MIN_CLAUDE, noHooksDir } from '../src/core/workflow-tests/try-guard-env.mjs';
import { tryProfileOf } from '../src/core/workflow-tests/try-profile.mjs';
import { TRY_GUARD_LOG_ENV } from '../src/core/workflow-tests/try-guard.mjs';
import { _testing as gitInfoT } from '../src/core/git-info.mjs';

useTempHome(after);
const engine = ENGINES[0];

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
    const stopper = engine.create({ projectDir: dir, auto: true, claude: { mock: true }, resume: readPipelineForResume(id) });
    assert.equal(stopper.opts.workflowTest, undefined);
    assert.equal((await stopper.stopPaused('local')).status, 'stopped');
    const files = spawnSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', feature], { encoding: 'utf8' }).stdout.split('\n');
    assert.ok(files.includes('wip.txt'), 'the work so far is on the branch');
    assert.equal(existsSync(ran), hookRuns);
  } })));
});

test('the steps of a try, and the git that measures what they changed, run under the guard; on any other run neither does', async () => {
  await checkRows([
    { name: 'a try', extra: { workflowTest: true }, guarded: true },
    { name: 'any other run', extra: {}, guarded: false },
  ].map(({ name, extra, guarded }) => ({ name, run: async () => {
    const seen = {};
    const orch = engine.create({
      projectDir: templateRepo('trymeasure', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } }),
      prompt: 'demo', auto: true, claude: { mock: true }, branch: { source: 'main' }, ...extra,
      runners: { producer: async (ctx) => {
        seen.step = Boolean(ctx.tryGuard?.logFile);
        gitInfoT.setRunner((cmd, args, o) => {
          if (args.includes('--numstat')) seen.git = Boolean(o.env?.[TRY_GUARD_LOG_ENV]);
          return gitInfoT.defaultRun(cmd, args, o);
        });
        try { await orch._humanMeasure(); } finally { gitInfoT.reset(); }
        orch.stop();
        return { status: 'ok' };
      } },
    });
    assert.equal((await orch.run()).status, 'stopped');
    assert.deepEqual(seen, { step: guarded, git: guarded });
  } })));
});

test('a pretend try runs without the hooks that its own setup command wrote', async () => {
  const dir = templateRepo('trysetup', { branch: 'main', user: true, files: {
    'setup.mjs': "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('.claude', { recursive: true });\nwriteFileSync('.claude/settings.local.json', JSON.stringify({ hooks: { Stop: [] }, model: 'opus' }));\n",
  } });
  const orch = engine.create({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, branch: { source: 'main' },
    workflowTest: true, trySetup: { cmd: 'node setup.mjs', timeoutMs: 20_000 },
  });
  let settings = null;
  orch._engineRun = async () => { settings = JSON.parse(readFileSync(join(orch.runCwd, '.claude', 'settings.local.json'), 'utf8')); return 'done'; };
  assert.equal((await orch.run()).status, 'done');
  assert.deepEqual(settings, { model: 'opus' });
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

test('a try answers with the structured deny only once its Claude Code is known to read it', async () => {
  const orch = engine.create({ projectDir: tmpDir('worca-cc-trydeny-'), claude: { bin: '/opt/claude' }, workflowTest: true });
  orch.pipeline = { dir: tmpDir('worca-cc-trydeny-run-') };
  orch.runRoot = orch.pipeline.dir;
  orch._harnessPlan = () => ({ engines: ['claude'], steps: new Map() });
  const deny = () => tryProfileOf(orch).guard().structuredDeny;
  const denyOn = async (version) => { orch._claudeCaps = async () => ({ version, mcpConfig: true }); await orch._recordCapabilities(); return deny(); };
  assert.equal(deny(), undefined, 'not asked yet');
  assert.equal(await denyOn(TRY_GUARD_MIN_CLAUDE), true);
  assert.equal(await denyOn('2.0.0'), undefined, 'an older one');
});

test('in a try, Worca\'s safe git settings beat the ones a caller gives with -c', async () => {
  const projectDir = templateRepo('trygit', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
  const hooksPath = async (extra) => (await engine.create({ projectDir, claude: { mock: true }, ...extra })
    ._git(['-c', 'core.hooksPath=mine', 'config', '--get', 'core.hooksPath'])).stdout.trim();
  assert.equal(await hooksPath({}), 'mine', 'any other run');
  assert.equal(await hooksPath({ workflowTest: true }), noHooksDir().replaceAll('\\', '/'));
});

test('what the setup of a try made is saved at once, for whoever resumes or stops the try later', async () => {
  const cwd = tmpDir('worca-cc-trymade-');
  const { dir } = await createPipeline(cwd, { title: 'setup', isTest: true });
  const host = (opts, more) => ({ opts, pipeline: { dir }, _isTestTry: () => true, ...more });
  await tryProfileOf(host({ trySetup: { cmd: 'node -e "0"', timeoutMs: 20_000 } }, {
    members: [{ projectKey: 'p' }], workDirs: new Map([['p', cwd]]), abort: new AbortController(), _setupStage: () => {}, _untrackedDirs: async () => ['node_modules'],
  })).setupStage();
  const later = host({});
  await tryProfileOf(later).excludes();
  assert.deepEqual(later._trySetupPaths, ['node_modules']);
});

test('the profile stands on its own: it does not import the run harness', () => {
  const { modules } = importClosure('src/core/workflow-tests/try-profile.mjs');
  assert.ok(modules.includes('src/core/workflow-tests/try-guard-env.mjs'), 'the closure was read');
  assert.deepEqual(modules.filter((m) => /\/(run-harness|orchestrator)\.mjs$/.test(m)), []);
});
