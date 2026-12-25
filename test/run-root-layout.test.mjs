// test/run-root-layout.test.mjs
// Phase 1 (run-root plumbing): the §10 flag reader, the detached worktree layout
// under <worcaHome>/runs/<pipelineId>/repos/<projectKey>, the minimal run.json,
// the §8.13 removal guard, and BOTH sweeps (§8.12).
//
// MODE PINNING (§6 intro): the DEFAULT mode is `legacy` through Phase 4, so every
// mode-sensitive assertion pins process.env.WORCA_RUN_ROOT per test and restores
// it in finally. runRootMode() reads the env fresh on every call and the
// orchestrator consults it exactly once per pipeline (at _setupRunRoot), so a pin
// that lives only for the duration of one test is sufficient AND necessary — the
// Phase-5 default flip must change zero test outcomes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { existsSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import {
  runRootMode, DEFAULT_RUN_ROOT_MODE, setWorcaRoot, settingsFile,
} from '../src/core/settings.mjs';
import {
  checkoutNameIn, createWorktree, sweepRunRoots, sweepLegacyWorktrees, sweepLegacyWorktreesAll,
  listLocalBranches,
} from '../src/core/worktree.mjs';
import { writeRunManifest, readRunManifest, updateRunManifest, rmGuarded } from '../src/core/run-manifest.mjs';
import { RESULTS_FILE, DIFF_PATCH_FILE } from '../src/core/results.mjs';
import { findPipelineRowById, listArtifacts, runRootSweepLookups, legacySweepLookups, writeStoreMeta } from '../src/core/artifacts.mjs';
import { archivePipeline, discardRetainedWorktrees, purgePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
import { discardCheckout, uncommittedCheckoutsOf } from '../src/core/checkout.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { posix } from './helpers/posix-path.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { withUnopenable } from './helpers/fs-gate.mjs';
import { agentWorktree, isRegistered, moveAway, worktreeOutOfReach } from './helpers/own-worktree.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

// realpath: macOS mkdtemp hands back /var/... while git (and createWorktree's own
// base canonicalization) reports /private/var/... — canonicalize here so path
// assertions compare like with like.
async function tmp(prefix = 'worca-cc-rr-') {
  const dir = tmpDir(prefix);
  created.push(dir);
  return realpath(dir);
}

async function freshRepo(prefix = 'worca-cc-rr-repo-') {
  return templateRepo('rr-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, into: await tmp(prefix) });
}

function branchList(dir) {
  return spawnSync('git', ['-C', dir, 'branch', '--format=%(refname:short)'])
    .stdout.toString().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

// Phase 3's assembleRunContext reads the §5.1 ROOT layer, whose default is the
// developer's real home. Pin it at an empty dir so these orchestrator-driven tests
// stay hermetic (a stray ~/CLAUDE.md must never change an assertion).
const HERMETIC_PROJECTS_ROOT = tmpDir('worca-cc-rr-proot-');
after(() => rmSync(HERMETIC_PROJECTS_ROOT, { recursive: true, force: true }));

/** Run `fn` with WORCA_RUN_ROOT pinned, restoring the previous value after. */
async function withMode(mode, fn) {
  const prev = process.env.WORCA_RUN_ROOT;
  const prevRoot = process.env.WORCA_PROJECTS_ROOT;
  if (mode === undefined) delete process.env.WORCA_RUN_ROOT;
  else process.env.WORCA_RUN_ROOT = mode;
  process.env.WORCA_PROJECTS_ROOT = HERMETIC_PROJECTS_ROOT;
  try { return await fn(); }
  finally {
    if (prev === undefined) delete process.env.WORCA_RUN_ROOT;
    else process.env.WORCA_RUN_ROOT = prev;
    if (prevRoot === undefined) delete process.env.WORCA_PROJECTS_ROOT;
    else process.env.WORCA_PROJECTS_ROOT = prevRoot;
  }
}

// ── §10 flag reader: precedence + validation ──────────────────────────────────

test('runRootMode: default is detached, env is read fresh, precedence env > settings > default, invalid values fall back with a warning', async () => {
  // Sandbox HOME so settingsFile() resolves into a temp dir (mirrors settings.test.mjs).
  const home = await tmp('worca-cc-rr-home-');
  const prev = {
    HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
    WORCA_HOME: process.env.WORCA_HOME,
    ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK,
    MODE: process.env.WORCA_RUN_ROOT,
  };
  process.env.HOME = home; process.env.USERPROFILE = home;
  delete process.env.WORCA_HOME;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  delete process.env.WORCA_RUN_ROOT;
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    // No settings key, no env -> the code constant.
    assert.equal(runRootMode(), DEFAULT_RUN_ROOT_MODE);
    // The default is detached (the Phase-5 flip landed).
    assert.equal(DEFAULT_RUN_ROOT_MODE, 'detached');
    assert.equal(runRootMode(), 'detached');

    // WORCA_RUN_ROOT is honored and read FRESH on every call: same process, same module
    // instance, so flipping the env must take effect at once (no module-load caching —
    // the whole per-test pinning scheme depends on it).
    process.env.WORCA_RUN_ROOT = 'detached';
    assert.equal(runRootMode(), 'detached');
    process.env.WORCA_RUN_ROOT = 'legacy';
    assert.equal(runRootMode(), 'legacy');
    process.env.WORCA_RUN_ROOT = 'detached';
    assert.equal(runRootMode(), 'detached');
    delete process.env.WORCA_RUN_ROOT;

    // settings.runRootMode is read (unknown keys already survive read-modify-write,
    // so it is hand-writable from day one).
    await setWorcaRoot('');                        // ensure the file exists
    const cur = JSON.parse(await readFile(settingsFile(), 'utf8'));
    await writeFile(settingsFile(), JSON.stringify({ ...cur, runRootMode: 'detached' }, null, 2));
    assert.equal(runRootMode(), 'detached', 'settings tier is consulted');

    // env beats settings.
    process.env.WORCA_RUN_ROOT = 'legacy';
    assert.equal(runRootMode(), 'legacy', 'env beats settings');
    delete process.env.WORCA_RUN_ROOT;

    // An invalid value falls back to the default WITH a warning naming it.
    warnings.length = 0;
    await writeFile(settingsFile(), JSON.stringify({ ...cur, runRootMode: 'sideways' }, null, 2));
    assert.equal(runRootMode(), DEFAULT_RUN_ROOT_MODE, 'invalid settings value -> default');
    assert.ok(warnings.some((w) => /invalid run-root mode/.test(w) && /sideways/.test(w)),
      `warning names the bad value: ${JSON.stringify(warnings)}`);

    warnings.length = 0;
    process.env.WORCA_RUN_ROOT = 'DETACHED';        // case-sensitive on purpose
    assert.equal(runRootMode(), DEFAULT_RUN_ROOT_MODE, 'invalid env value -> default');
    assert.ok(warnings.some((w) => /DETACHED/.test(w)), 'warning names the bad env value');
  } finally {
    console.warn = origWarn;
    _resetForTests();
    for (const [k, v] of [['HOME', prev.HOME], ['USERPROFILE', prev.USERPROFILE],
      ['WORCA_HOME', prev.WORCA_HOME], ['WORCA_TEST_ALLOW_HOME_FALLBACK', prev.ALLOW],
      ['WORCA_RUN_ROOT', prev.MODE]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    _resetForTests();
  }
});

// ── detached layout: worktrees under the run root, nothing in the project ─────

// ONE detached default-workflow run carries the five detached-layout checks. The
// default workflow declares ZERO skills (`grep requiresSkills agents/` → nothing), so the
// #411: a projectKey that would push git's fsmonitor socket past sun_path gets a shortened checkout dir,
// and every agent-facing `repos/<…>` names that dir. Under /tmp: macOS's tmpdir alone is too deep to fix.
test('detached run: an over-long projectKey gets a shortened checkout dir, and CLAUDE.md names that dir', { skip: process.platform === 'win32' }, async () => {
  const root = await realpath(await mkdtemp('/tmp/wtr-'));
  created.push(root);
  const repo = join(root, 'my-awesome-microservice');
  await mkdir(repo);
  execSync('git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repo });
  const key = projectKey(repo);
  await withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'Add login flow', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    let seen = null;
    let text = null;
    orch.on('state', async (s) => {
      if (!s.branch?.worktreeDir) return;
      seen = seen || s.branch.worktreeDir;
      if (!text) text = await readFile(join(worcaHome(), 'runs', s.id, 'CLAUDE.md'), 'utf8').catch(() => null);
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const dir = basename(seen);
    assert.notEqual(dir, key, 'the projectKey would overflow, so the checkout dir is shortened');
    assert.ok(dir.endsWith(key.slice(-8)), `the key's hash is kept: ${dir}`);
    assert.equal(seen, join(await realpath(worcaHome()), 'runs', orch.getState().id, 'repos', dir));
    assert.ok(text, '<runRoot>/CLAUDE.md was assembled');
    assert.ok(text.includes(`- \`repos/${dir}\``), 'the roster names the dir on disk');
    assert.ok(!text.includes(`repos/${key}`), 'never the projectKey');
  });
});

// CLAUDE.md row fails if context assembly is ever re-nested under the
// `if (requiredSkills.length)` guard.
test('detached single run: worktree under <worcaHome>/runs/<id>/repos/<key>, nothing under <projectDir>/.worca-cc, run.json (minimal + extended) and CLAUDE.md assembled from the real dir, results.json/diff.patch carry the edit', async () => {
  const repo = await freshRepo();
  await writeFile(join(repo, 'CLAUDE.md'), '# real project memory\nMEMBER-TOKEN-1\n');
  spawnSync('git', ['-C', repo, 'add', '-A']);
  spawnSync('git', ['-C', repo, 'commit', '-qm', 'memory']);
  // An UNCOMMITTED edit: the whole point of assembling from the real dir (E6).
  await writeFile(join(repo, 'CLAUDE.md'), '# real project memory\nUNCOMMITTED-TOKEN-2\n');

  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'Add login flow', auto: true, claude: { mock: true },
      branch: { source: 'main' },
    });
    // Capture the worktree path while the run is live (teardown removes it).
    let seen = null;
    orch.on('state', (s) => { if (!seen && s.branch?.worktreeDir) seen = s.branch.worktreeDir; });
    // Read the minimal manifest at the first state with a worktree — teardown removes the run root.
    let manifest = null;
    orch.on('state', async (s) => {
      if (manifest || !s.branch?.worktreeDir) return;
      manifest = await readRunManifest(join(worcaHome(), 'runs', s.id));
    });
    // Read CLAUDE.md + the extended manifest once assembly has run.
    let assembled = null;
    orch.on('state', async (s) => {
      if (assembled || !s.branch?.worktreeDir) return;
      const runRoot = join(worcaHome(), 'runs', s.id);
      const text = await readFile(join(runRoot, 'CLAUDE.md'), 'utf8').catch(() => null);
      if (!text) return;                                   // assembly has not run yet
      assembled = { text, manifest: await readRunManifest(runRoot) };
    });
    // Inject an agent-like edit into the worktree so the diff is non-empty.
    let injected = false;
    orch.on('state', (s) => {
      if (injected || !s.branch?.worktreeDir || !existsSync(s.branch.worktreeDir)) return;
      injected = true;
      writeFileSync(join(s.branch.worktreeDir, 'agent.txt'), 'agent\n');
    });
    const res = await orch.run();

    await checkRows([
      { name: 'detached: the worktree lands at <worcaHome>/runs/<id>/repos/<projectKey>', run: async () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        const id = orch.getState().id;
        const expected = join(await realpath(worcaHome()), 'runs', id, 'repos', checkoutNameIn(projectKey(repo), repo));   // #411: a long path shortens it
        assert.equal(seen, expected, `worktree under the run root: ${seen}`);
        assert.equal(orch.getState().branch.runRootMode, 'detached', 'the mode pin rides state.branch');
      } },
      { name: 'detached: NOTHING is created under <projectDir>/.worca-cc', run: () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(!existsSync(join(repo, '.worca-cc')),
          `<projectDir>/.worca-cc must not exist on a detached run: ${join(repo, '.worca-cc')}`);
      } },
      { name: 'detached: _setupRunRoot writes a readable minimal run.json with REAL projectDirs', run: async () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(manifest, 'run.json was readable during the run');
        assert.equal(manifest.pipelineId, orch.getState().id);
        assert.equal(manifest.runRootMode, 'detached');
        assert.equal(manifest.isWorkspace, false);
        assert.equal(manifest.members.length, 1);
        const m = manifest.members[0];
        assert.equal(m.projectKey, projectKey(repo));
        assert.equal(m.projectDir, repo, 'the REAL repo — what `git worktree remove` needs');
        assert.equal(m.worktreeDir,
          join(await realpath(worcaHome()), 'runs', orch.getState().id, 'repos', checkoutNameIn(m.projectKey, repo)));
      } },
      { name: 'detached: the default workflow writes <runRoot>/CLAUDE.md and the EXTENDED run.json', run: () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(assembled, '<runRoot>/CLAUDE.md existed during the run (§9.2 post-condition)');
        assert.match(assembled.text, new RegExp(`^# Worca CC run ${orch.getState().id}\\n`));
        assert.match(assembled.text, /UNCOMMITTED-TOKEN-2/, 'the REAL dir was inlined, not the checkout');
        assert.match(assembled.text, new RegExp(`repos/${checkoutNameIn(projectKey(repo), repo)}`), 'the roster names the checkout path');
        // §5.4: the roster carries each member's branch and checkpoint ref.
        assert.match(assembled.text, new RegExp(`branch: \`${orch.getState().branch.feature}\``));
        assert.match(assembled.text, /checkpoint: `[0-9a-f]{7,}`/, 'the diff base is in the roster');
        // The manifest carries the Phase-3 context fields beside the Phase-1 minimal ones.
        const m = assembled.manifest;
        assert.equal(m.pipelineId, orch.getState().id);
        assert.ok(m.bytes && typeof m.bytes.total === 'number' && m.bytes.total > 0, JSON.stringify(m.bytes));
        assert.ok(m.renames && m.renames.skills && m.renames.mcpServers, 'the rename maps are recorded');
        assert.deepEqual(m.skillResolutions, {}, 'the default workflow declares zero skills');
        assert.ok(Array.isArray(m.warnings));
        assert.equal(m.capabilities.mcpGrants, 'server', 'the V1(a) outcome is recorded in run.json');
        assert.equal(m.capabilities.probed, false, 'mock runs never spawn claude, so no probe');
        assert.equal(m.mcpConfigPath, null, 'no MCP server anywhere in this fixture');
      } },
      { name: 'detached single run: results.json / diff.patch carry the mock edit (checkpoint mirror)', run: async () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(injected, 'precondition: a file was injected into the worktree');
        const dir = orch.getState().pipelineDir;
        const results = JSON.parse(await readFile(join(dir, RESULTS_FILE), 'utf8'));
        const patch = await readFile(join(dir, DIFF_PATCH_FILE), 'utf8');
        // Single-project OUTPUT shape is byte-identical: ONE results.json with the flat
        // shape (no perProject rollup) and ONE un-prefixed patch.
        assert.equal(results.perProject, undefined, 'single-project results keep the flat shape');
        const touched = [...(results.newFiles || []), ...(results.changedFiles || [])];
        assert.ok(touched.length > 0, `single-run results must be non-empty: ${JSON.stringify(results)}`);
        assert.ok(touched.some((f) => f.path === 'agent.txt'), 'the injected edit is in results.json');
        assert.ok(results.summary.filesNew + results.summary.filesChanged > 0, 'the summary counts it too');
        assert.match(patch, /agent\.txt/, 'the injected edit is in diff.patch');
        assert.doesNotMatch(patch, /^# /m, 'no per-member `# <key>` prefix on a single run');
      } },
    ]);
  });
});

test('legacy (pinned): the worktree stays at <projectDir>/.worca-cc/worktrees/<id> and NO context is assembled', async () => {
  const repo = await freshRepo();
  await withMode('legacy', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    let seen = null;
    orch.on('state', (s) => { if (!seen && s.branch?.worktreeDir) seen = s.branch.worktreeDir; });
    const res = await orch.run();
    await checkRows([
      { name: 'legacy (pinned): the worktree stays at <projectDir>/.worca-cc/worktrees/<id>', run: () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        const id = orch.getState().id;
        assert.match(posix(seen), /\.worca-cc\/worktrees\//, `legacy placement retained: ${seen}`);
        assert.ok(seen.endsWith(join('.worca-cc', 'worktrees', id)), `legacy dir is the pipelineId: ${seen}`);
        assert.ok(!existsSync(join(worcaHome(), 'runs', id)), 'legacy runs create no run root');
      } },
      { name: 'legacy (pinned): the default workflow assembles NO context at all', run: () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.equal(orch.runContext, null, 'no assembly on a legacy run (§10 rollback contract)');
        assert.equal(orch.mcpConfigPath, null, 'so no --mcp-config can reach argv');
        assert.deepEqual(orch.mcpServerGrants, []);
        // The memory mount is the ONE legacy injected path (mounted in both modes since P1; without
        // the exclusion a legacy run would commit its memory into the user's branch).
        assert.deepEqual(orch.injectedPaths, { [projectKey(repo)]: [{ path: '.claude/rules/worca', kind: 'memory', source: null }] });
        assert.ok(!existsSync(join(worcaHome(), 'runs', orch.getState().id)));
      } },
    ]);
  });
});

test('createWorktree: baseDir + checkoutName place the checkout; omitting baseDir keeps the legacy default', async () => {
  const repo = await freshRepo();
  const base = await tmp('worca-cc-rr-base-');
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'pid1', sourceBranch: 'main', featureBranch: 'worca-cc/a-pid1',
    baseDir: join(base, 'repos'), checkoutName: 'my-key',
  });
  assert.equal(wt.worktreeDir, join(base, 'repos', 'my-key'));
  assert.ok(existsSync(join(base, 'repos', 'my-key', 'seed.txt')), 'a real checkout landed there');
  assert.ok(!existsSync(join(repo, '.worca-cc')), 'nothing under the project when baseDir is given');

  // No baseDir/checkoutName -> today's exact path.
  const legacy = await createWorktree({
    projectDir: repo, pipelineId: 'pid2', sourceBranch: 'main', featureBranch: 'worca-cc/b-pid2',
  });
  assert.match(posix(legacy.worktreeDir), /\.worca-cc\/worktrees\/pid2$/);
});

test('createWorktree: the containment guard rejects a traversal-shaped checkoutName', async () => {
  const repo = await freshRepo();
  const base = await tmp('worca-cc-rr-base2-');
  for (const bad of ['../escape', '..', '.', 'a/b', 'a\\b']) {
    await assert.rejects(
      () => createWorktree({
        projectDir: repo, pipelineId: 'ok', sourceBranch: 'main', featureBranch: 'worca-cc/x',
        baseDir: base, checkoutName: bad,
      }),
      /invalid checkout name|escapes base|invalid pipelineId/,
      `expected rejection for checkoutName ${JSON.stringify(bad)}`,
    );
  }
  // Nothing was created for any rejected attempt.
  assert.deepEqual(await readdir(base), []);
});

// ── §8.13 removal guard ──────────────────────────────────────────────────────

test('rmGuarded refuses a path outside <worcaHome>/runs/ or with a mismatched basename', async () => {
  const home = await tmp('worca-cc-rr-guard-');
  const runs = join(home, 'runs');
  const good = join(runs, 'abc12345');
  await mkdir(good, { recursive: true });
  await writeFile(join(good, 'run.json'), '{}');
  const outside = await tmp('worca-cc-rr-outside-');
  await writeFile(join(outside, 'keep.txt'), 'keep\n');

  const off = await rmGuarded(outside, { worcaHome: home, pipelineId: 'abc12345' });
  assert.equal(off.removed, false);
  assert.match(off.reason, /outside/);
  assert.ok(existsSync(join(outside, 'keep.txt')), 'the outside path is untouched');

  const mismatch = await rmGuarded(good, { worcaHome: home, pipelineId: 'other-id' });
  assert.equal(mismatch.removed, false);
  assert.match(mismatch.reason, /basename/);
  assert.ok(existsSync(good), 'a basename mismatch removes nothing');

  // The run root itself is refused (basename 'runs' !== pipelineId), so a bad
  // caller can never wipe every run at once.
  const wipeAll = await rmGuarded(runs, { worcaHome: home, pipelineId: 'abc12345' });
  assert.equal(wipeAll.removed, false);
  assert.ok(existsSync(good));

  const ok = await rmGuarded(good, { worcaHome: home, pipelineId: 'abc12345' });
  assert.equal(ok.removed, true);
  assert.ok(!existsSync(good));
});

// ── §8.12 sweepRunRoots: the POSITIVE keep-set ───────────────────────────────

/** A run root with a manifest whose single member's worktree is a real checkout. */
async function seedRunRoot(home, id, repo) {
  const runRoot = join(home, 'runs', id);
  const wt = await createWorktree({
    projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}`,
    baseDir: join(runRoot, 'repos'), checkoutName: 'key1',
  });
  await writeRunManifest(runRoot, {
    pipelineId: id, runRootMode: 'detached', isWorkspace: false,
    members: [{ projectKey: 'key1', projectName: 'r', projectDir: repo, worktreeDir: wt.worktreeDir }],
  });
  return { runRoot, worktreeDir: wt.worktreeDir, branch: wt.branch };
}

test('sweep: KEEP running/pausing/paused/interrupted; REMOVE done/stopped/error; branches always survive', async () => {
  const home = await tmp('worca-cc-rr-sweep-');
  const repo = await freshRepo();
  const keepStatuses = ['running', 'pausing', 'paused', 'interrupted'];
  const removeStatuses = ['done', 'stopped', 'error'];
  const byId = new Map();
  let n = 0;
  for (const st of [...keepStatuses, ...removeStatuses]) {
    const id = `sw${String(++n).padStart(6, '0')}`;
    byId.set(id, { status: st, ...(await seedRunRoot(home, id, repo)) });
  }
  const res = await sweepRunRoots({
    worcaHome: home,
    statusOf: (id) => byId.get(id)?.status ?? null,
    log: () => {},
  });
  for (const st of keepStatuses) {
    const [, e] = [...byId].find(([, v]) => v.status === st);
    assert.ok(existsSync(e.runRoot), `${st} run root must SURVIVE the sweep (crash-recovery guard)`);
    assert.ok(res.keep.includes(e.runRoot), `${st} is reported as kept`);
    assert.ok(existsSync(e.worktreeDir), `${st} member checkout survives`);
  }
  for (const st of removeStatuses) {
    const [, e] = [...byId].find(([, v]) => v.status === st);
    assert.ok(!existsSync(e.runRoot), `${st} run root must be RECLAIMED`);
    assert.ok(res.removed.includes(e.runRoot), `${st} is reported as removed`);
  }
  // Every feature branch survives every disposition — only checkouts are disposable.
  const branches = branchList(repo);
  for (const [, e] of byId) assert.ok(branches.includes(e.branch), `branch ${e.branch} KEPT`);
});

test('sweep: a run.json that names another run\'s checkout, or another run, never costs that run anything', async () => {
  const home = await tmp('worca-cc-rr-forged-');
  const repo = await freshRepo();
  const mine = await seedRunRoot(home, 'forge001', repo);
  const other = await seedRunRoot(home, 'other001', repo);
  await writeRunManifest(mine.runRoot, {
    pipelineId: 'other001', runRootMode: 'detached', isWorkspace: false, injectedPaths: { key1: [{ path: '.claude/skills/demo', kind: 'skill' }] },
    members: [{ projectKey: 'key1', projectName: 'r', projectDir: repo, worktreeDir: other.worktreeDir }],
  });
  const asked = [];
  const res = await sweepRunRoots({ worcaHome: home, statusOf: (id) => { asked.push(id); return id === 'forge001' ? 'done' : 'running'; }, log: () => {} });
  assert.deepEqual(asked, ['forge001', 'other001'], 'a run root is its folder\'s run, not the one run.json names');
  assert.deepEqual([res.removed, res.keep], [[mine.runRoot], [other.runRoot]]);
  assert.ok(existsSync(join(other.worktreeDir, '.git')), 'the other run\'s checkout stays');
});

test('sweep: retention — a live manifest retain record or a retainOf answer keeps a terminal root; a stale retain record self-clears', async () => {
  await checkRows([
    { name: 'sweep: terminal run with a live manifest retention record is kept', run: async () => {
      const home = await tmp('worca-cc-rr-retain-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'retain01', repo);
      await updateRunManifest(e.runRoot, {
        retain: { reason: 'commit_failed', members: [{ worktreeDir: e.worktreeDir }] },
      });
      const res = await sweepRunRoots({ worcaHome: home, statusOf: () => 'done', log: () => {} });
      assert.deepEqual(res.keep, [e.runRoot]);
      assert.ok(existsSync(e.worktreeDir));
    } },
    { name: 'sweep: stale manifest retention self-clears after the worktree is removed by hand', run: async () => {
      const home = await tmp('worca-cc-rr-retain-stale-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'retain02', repo);
      await updateRunManifest(e.runRoot, {
        retain: { reason: 'commit_failed', members: [{ worktreeDir: e.worktreeDir }] },
      });
      await rm(e.worktreeDir, { recursive: true, force: true });
      const res = await sweepRunRoots({ worcaHome: home, statusOf: () => 'done', log: () => {} });
      assert.deepEqual(res.removed, [e.runRoot]);
      assert.ok(!existsSync(e.runRoot));
    } },
    { name: 'sweep: retainOf keeps a terminal root when the manifest has no retain block', run: async () => {
      const home = await tmp('worca-cc-rr-retain-db-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'retain03', repo);
      const retained = { reason: 'commit_failed', members: [{ worktreeDir: e.worktreeDir }] };
      const res = await sweepRunRoots({
        worcaHome: home, statusOf: () => 'done', retainOf: () => retained, log: () => {},
      });
      assert.deepEqual(res.keep, [e.runRoot]);
    } },
  ]);
});

test('sweep: a root it keeps loses its mcp.json once the run is over, never while the run can still resume (G22)', async () => {
  const home = await tmp('worca-cc-rr-mcp-');
  const repo = await freshRepo();
  const done = await seedRunRoot(home, 'mcpdone1', repo);
  await updateRunManifest(done.runRoot, { retain: { reason: 'commit_failed', members: [{ worktreeDir: done.worktreeDir }] } });
  const paused = await seedRunRoot(home, 'mcppaus1', repo);
  for (const e of [done, paused]) await writeFile(join(e.runRoot, 'mcp.json'), '{"mcpServers":{"db":{"command":"x","env":{"DB_TOKEN":"s"}}}}\n');
  const res = await sweepRunRoots({ worcaHome: home, statusOf: (id) => (id === 'mcpdone1' ? 'done' : 'paused'), log: () => {} });
  assert.deepEqual(res.keep.sort(), [done.runRoot, paused.runRoot].sort());
  assert.ok(!existsSync(join(done.runRoot, 'mcp.json')), 'a retained terminal root keeps no MCP secrets');
  assert.ok(existsSync(join(paused.runRoot, 'mcp.json')), 'a paused run keeps its config (its resume re-assembles it anyway)');
});

test('sweep: an unknown status is quarantine-logged, never removed', async () => {
  const home = await tmp('worca-cc-rr-unk-');
  const repo = await freshRepo();
  const e = await seedRunRoot(home, 'weird001', repo);
  const res = await sweepRunRoots({ worcaHome: home, statusOf: () => 'levitating', log: () => {} });
  assert.deepEqual(res.removed, []);
  assert.deepEqual(res.quarantined, [e.runRoot]);
  assert.ok(existsSync(e.runRoot));
});

test('sweep: a row-less run root WITH a readable manifest is reclaimed (deleted pipeline)', async () => {
  const home = await tmp('worca-cc-rr-rowless-');
  const repo = await freshRepo();
  const e = await seedRunRoot(home, 'rowless1', repo);
  const res = await sweepRunRoots({ worcaHome: home, statusOf: () => null, log: () => {} });
  assert.deepEqual(res.removed, [e.runRoot]);
  assert.ok(!existsSync(e.runRoot));
  assert.ok(!existsSync(e.worktreeDir), 'the recorded real dirs let us remove the worktree properly');
  assert.ok(branchList(repo).includes(e.branch), 'the branch is still KEPT');
});

test('sweep: a row-less run root WITHOUT a manifest is quarantined ONCE and skipped afterwards', async () => {
  const home = await tmp('worca-cc-rr-orphan-');
  const dir = join(home, 'runs', 'orphan01');
  await mkdir(join(dir, 'repos'), { recursive: true });
  await writeFile(join(dir, 'run.json'), 'not json at all');   // unparseable
  const logs = [];
  const first = await sweepRunRoots({
    worcaHome: home, statusOf: () => null, log: (lvl, m) => logs.push(`${lvl}:${m}`),
  });
  assert.deepEqual(first.removed, [], 'nothing is deleted on a guess');
  assert.equal(first.quarantined.length, 1);
  assert.match(first.quarantined[0], /orphan01\.orphan-\d+$/);
  assert.ok(!existsSync(dir), 'the original name is gone (renamed, not deleted)');
  assert.ok(existsSync(first.quarantined[0]), 'the content survives under the quarantine name');
  assert.ok(logs.some((l) => /quarantine/.test(l)), 'the rename is logged');

  // A second sweep must skip `*.orphan-*` entirely: nothing re-logged forever.
  const logs2 = [];
  const second = await sweepRunRoots({
    worcaHome: home, statusOf: () => null, log: (lvl, m) => logs2.push(`${lvl}:${m}`),
  });
  assert.deepEqual(second, { keep: [], removed: [], quarantined: [], failed: [], warnings: [] });
  assert.deepEqual(logs2, [], 'a quarantined root is silent on every later sweep');
  assert.ok(existsSync(first.quarantined[0]), 'and still not deleted');
});

test('sweep: with run.json deleted it falls back to the injected membersOf callback', async () => {
  const home = await tmp('worca-cc-rr-fallback-');
  const repo = await freshRepo();
  const e = await seedRunRoot(home, 'nomanif1', repo);
  await rm(join(e.runRoot, 'run.json'), { force: true });      // manifest gone
  let asked = 0;
  const res = await sweepRunRoots({
    worcaHome: home,
    statusOf: () => 'done',
    // The DB fallback: no DB in this unit test, just a stub with the same shape
    // ui/server.mjs and `worca doctor` build from the pipelines row.
    membersOf: async (id) => { asked++; return [{ projectKey: 'key1', projectDir: repo, worktreeDir: e.worktreeDir }]; },
    log: () => {},
  });
  assert.equal(asked, 1, 'the injected DB fallback was consulted exactly once');
  assert.deepEqual(res.removed, [e.runRoot]);
  assert.ok(!existsSync(e.worktreeDir), 'the worktree was removed via the fallback members');
  assert.ok(branchList(repo).includes(e.branch), 'branch KEPT');
  // git no longer holds a stale registration for the removed checkout.
  const list = spawnSync('git', ['-C', repo, 'worktree', 'list']).stdout.toString();
  assert.doesNotMatch(list, /nomanif1/, 'the worktree registration was pruned');
});

test('sweep: a run root goes with every worktree an agent made in it, and with the run\'s own checkout that was gone already', async () => {
  const home = await tmp('worca-cc-rr-inner-');
  const repo = await freshRepo();
  const own = worktreeOutOfReach(repo, 'theirs');
  await writeFile(join(repo, '.git', 'info', 'exclude'), 'sub/\n');   // as `.claude/worktrees/` is: nothing uncommitted to keep
  const e = await seedRunRoot(home, 'inner001', repo);
  const inCheckout = agentWorktree(repo, join(e.worktreeDir, 'sub', 'task'), 'agent-task');
  const beside = agentWorktree(repo, join(e.runRoot, '.scratch', 'copy'), 'agent-copy');
  // The checkouts of two more runs are gone: one Worca made for the run, one a person had checked out and moved away.
  const [mine, theirs] = [await seedRunRoot(home, 'gone0001', repo), await seedRunRoot(home, 'moved001', repo)];
  await rm(mine.worktreeDir, { recursive: true });
  const putBack = moveAway(theirs.worktreeDir);
  const roots = { inner001: e, gone0001: mine, moved001: theirs };
  const [order, inside] = [[], []];
  const res = await sweepRunRoots({
    worcaHome: home, statusOf: () => 'done', log: () => {},
    membersOf: async (id) => [{ projectKey: 'key1', projectDir: repo, worktreeDir: roots[id].worktreeDir, checkout: id === 'moved001' }],
    lock: async (id, fn) => { order.push(id); const out = await fn(); inside.push(existsSync(roots[id].runRoot)); return out; },
  });
  assert.deepEqual([res.warnings, order.sort(), inside], [[], Object.keys(roots).sort(), [false, false, false]], 'each removed inside its run\'s lock');
  inCheckout.assertForgotten('below the checkout');
  beside.assertForgotten('beside it, in the run root');
  assert.equal(isRegistered(repo, mine.worktreeDir), false, 'its branch can be checked out again');
  spawnSync('git', ['-C', repo, 'switch', mine.branch]);
  assert.equal(spawnSync('git', ['-C', repo, 'branch', '--show-current']).stdout.toString().trim(), mine.branch);
  assert.equal(isRegistered(repo, theirs.worktreeDir), true);
  await mkdir(join(theirs.runRoot, 'repos'), { recursive: true });
  putBack();
  assert.equal(spawnSync('git', ['-C', theirs.worktreeDir, 'status']).status, 0, 'the moved checkout works once it is back');
  own.assertKept('the person\'s own');
});

test('sweep: the database says whose checkouts these are, whatever the run.json an agent can write says', async () => {
  const home = await tmp('worca-cc-rr-forged-');
  const [repo, other] = [await freshRepo(), await freshRepo()];
  const e = await seedRunRoot(home, 'forged01', repo);
  await writeRunManifest(e.runRoot, { ...(await readRunManifest(e.runRoot)), members: [{ projectKey: 'key1', projectDir: other, worktreeDir: e.worktreeDir }] });
  const res = await sweepRunRoots({
    worcaHome: home, statusOf: () => 'done', log: () => {},
    membersOf: async () => [{ projectKey: 'key1', projectDir: repo, worktreeDir: e.worktreeDir }],
  });
  assert.deepEqual(res.removed, [e.runRoot]);
  assert.doesNotMatch(spawnSync('git', ['-C', repo, 'worktree', 'list']).stdout.toString(), /forged01/, 'the run\'s own repository forgets the checkout');
});

// ── a LOOKUP FAILURE is not "no row" (the reclaim path must never be reached) ──
// The row-less disposition is *reclaim*. If a DB that cannot be opened (corrupt file,
// ABI mismatch after a Node upgrade, bad permissions) collapsed to null, the very next
// boot would force-remove the worktrees and rm -rf the run roots of every paused /
// interrupted run — with the rescue triple skipped too, because that only runs when a
// row exists. These tests pin the three-state contract.

test('sweep: a lookup failure (throwing statusOf / retainOf / membersOf, or no statusOf) leaves the root untouched and reports it in failed', async () => {
  await checkRows([
    { name: 'sweep: a throwing retainOf skips the root untouched (three-state doctrine)', run: async () => {
      const home = await tmp('worca-cc-rr-retain-throw-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'retain04', repo);
      const res = await sweepRunRoots({
        worcaHome: home, statusOf: () => 'done',
        retainOf: () => { throw new Error('db exploded'); }, log: () => {},
      });
      assert.ok(!res.removed.includes(e.runRoot), 'retention-unknown must never mean remove');
      assert.ok(existsSync(e.runRoot), 'run root untouched');
      assert.ok(res.failed.includes(e.runRoot), 'reported as SKIPPED, not silently ignored');
    } },
    { name: 'sweep: a THROWING statusOf leaves the run root untouched, logs, and never throws out', run: async () => {
      const home = await tmp('worca-cc-rr-dbfail-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'dbfail01', repo);
      const logs = [];
      const res = await sweepRunRoots({
        worcaHome: home,
        statusOf: () => { throw new Error('SQLITE_CANTOPEN: unable to open database file'); },
        membersOf: async () => { throw new Error('membersOf must not even be consulted'); },
        log: (lvl, msg) => logs.push(`${lvl}:${msg}`),
      });
      // Nothing removed, nothing renamed — a transient DB problem must not
      // orphan-quarantine everything either.
      assert.deepEqual(res.removed, [], 'nothing was removed');
      assert.deepEqual(res.quarantined, [], 'nothing was renamed');
      assert.deepEqual(res.keep, [], 'and it is not silently counted as kept');
      assert.deepEqual(res.failed, [e.runRoot], 'the root is reported as a classification failure');
      assert.ok(existsSync(e.runRoot), 'the run root survives verbatim');
      assert.ok(existsSync(e.worktreeDir), 'so does the checkout with its uncommitted work');
      assert.ok(existsSync(join(e.runRoot, 'run.json')), 'and its manifest');
      assert.ok(branchList(repo).includes(e.branch), 'the branch is untouched');
      // Loud: both the log sink and the durable warnings list name the failure.
      assert.ok(logs.some((l) => l.startsWith('warn:') && /lookup FAILED/.test(l)), `logs: ${JSON.stringify(logs)}`);
      assert.ok(res.warnings.some((w) => /SQLITE_CANTOPEN/.test(w)), `warnings: ${JSON.stringify(res.warnings)}`);
    } },
    { name: 'sweep: a missing statusOf callback classifies nothing and removes nothing', run: async () => {
      const home = await tmp('worca-cc-rr-nocb-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'nocb0001', repo);
      const res = await sweepRunRoots({ worcaHome: home, log: () => {} }); // no statusOf
      assert.deepEqual(res.removed, []);
      assert.deepEqual(res.quarantined, []);
      assert.deepEqual(res.failed, [e.runRoot]);
      assert.ok(existsSync(e.runRoot), 'a caller that forgets the lookup destroys nothing');
    } },
    { name: 'sweep: a THROWING membersOf (manifest gone) leaves the root untouched too', run: async () => {
      const home = await tmp('worca-cc-rr-mfail-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'mfail001', repo);
      await rm(join(e.runRoot, 'run.json'), { force: true });   // forces the DB fallback
      const res = await sweepRunRoots({
        worcaHome: home,
        statusOf: () => 'done',
        membersOf: async () => { throw new Error('no such table: pipelines'); },
        log: () => {},
      });
      assert.deepEqual(res.removed, [], 'we cannot enumerate what to clean up, so we remove nothing');
      assert.deepEqual(res.failed, [e.runRoot]);
      assert.ok(existsSync(e.runRoot), 'the run root survives');
      assert.ok(existsSync(e.worktreeDir), 'and so does the member checkout');
      assert.ok(res.warnings.some((w) => /member lookup FAILED/.test(w)), JSON.stringify(res.warnings));
    } },
  ]);
});

test('sweep: a run folder that cannot be opened, or a file in it that cannot be copied out for now, stays for the next sweep; the others still go', async () => {
  const home = await tmp('worca-cc-rr-unopened-');
  const repo = await freshRepo();
  const pipelineDir = await tmp('worca-cc-rr-unopened-pipe-');
  const bad = await seedRunRoot(home, 'aaaopen1', repo);
  const stray = await seedRunRoot(home, 'bbbstray', repo);
  const good = await seedRunRoot(home, 'zzzgood2', repo);
  await updateRunManifest(bad.runRoot, { injectedPaths: { key1: [{ path: '.claude/skills/demo', kind: 'skill', source: home }] } });
  await writeFile(join(stray.runRoot, 'notes.md'), 'only here\n');
  const sweep = () => sweepRunRoots({ worcaHome: home, statusOf: () => 'done', pipelineDirOf: async () => pipelineDir, log: () => {} });
  const res = await withUnopenable((name) => name === 'aaaopen1' || name === 'notes.md', sweep);
  assert.deepEqual([res.failed, res.keep, res.removed], [[bad.runRoot], [stray.runRoot], [good.runRoot]]);
  assert.ok(existsSync(bad.worktreeDir), 'nothing of it is touched');
  assert.ok(res.warnings.some((w) => w.includes(`${bad.runRoot} cannot be opened (EMFILE)`)), JSON.stringify(res.warnings));
  assert.equal(await readFile(join(stray.runRoot, 'notes.md'), 'utf8'), 'only here\n');
  assert.deepEqual((await sweep()).removed, [bad.runRoot, stray.runRoot]);
  assert.equal(await readFile(join(pipelineDir, 'stray', 'notes.md'), 'utf8'), 'only here\n');
});

test('sweep: a run.json that names a folder no disk can have does not keep the run folder for good', async () => {
  const home = await tmp('worca-cc-rr-names-');
  const repo = await freshRepo();
  const list = [{ path: '.claude/skills/demo', kind: 'skill', source: home }];
  const { runRoot } = await seedRunRoot(home, 'aaaname1', repo);
  await updateRunManifest(runRoot, { injectedPaths: { ['x'.repeat(300)]: list, ['\u00e9'.repeat(200)]: list, 'x\0y': list } });
  assert.deepEqual((await sweepRunRoots({ worcaHome: home, statusOf: () => 'done', pipelineDirOf: async () => home, log: () => {} })).removed, [runRoot]);
});

test('sweep: a checkout somebody moved out of the run folder still works after the folder is reclaimed', async () => {
  const home = await tmp('worca-cc-rr-moved-');
  const repo = await freshRepo();
  const e = await seedRunRoot(home, 'moved001', repo);
  const putBack = moveAway(e.worktreeDir);
  const res = await sweepRunRoots({ worcaHome: home, statusOf: () => 'done', log: () => {} });
  assert.deepEqual(res.removed, [e.runRoot]);
  assert.ok(isRegistered(repo, e.worktreeDir), 'git still knows it, so nobody can delete its branch meanwhile');
  await mkdir(join(e.worktreeDir, '..'), { recursive: true });
  putBack();
  assert.equal(spawnSync('git', ['-C', e.worktreeDir, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim(), e.branch);
});

test('sweep: one root failing classification does not stop the others', async () => {
  const home = await tmp('worca-cc-rr-mixed-');
  const repo = await freshRepo();
  const bad = await seedRunRoot(home, 'aaabad01', repo);      // sorts first
  const good = await seedRunRoot(home, 'zzzgood1', repo);     // sorts last
  const res = await sweepRunRoots({
    worcaHome: home,
    statusOf: (id) => {
      if (id === 'aaabad01') throw new Error('db is locked');
      return 'done';
    },
    log: () => {},
  });
  assert.deepEqual(res.failed, [bad.runRoot], 'the unclassifiable root is skipped');
  assert.deepEqual(res.removed, [good.runRoot], 'the classifiable one is still reclaimed');
  assert.ok(existsSync(bad.runRoot));
  assert.ok(!existsSync(good.runRoot));
});

test('runRootSweepLookups and legacySweepLookups: a real DB failure (worca-cc.db is a directory) PROPAGATES instead of reading as no row', async () => {
  // Make <worcaHome>/worca-cc.db a DIRECTORY so node:sqlite cannot open it. This is
  // the shape of the real hazard (corrupt/unopenable DB), and the contract is that the
  // callback throws rather than returning null.
  const base = await tmp('worca-cc-rr-realdb-');
  const prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = base;
  _resetForTests();
  try {
    await mkdir(join(base, '.worca-cc', 'worca-cc.db'), { recursive: true });
    await checkRows([
      { name: 'runRootSweepLookups: a real DB failure PROPAGATES instead of reading as "no row"', run: async () => {
        const { statusOf, membersOf } = runRootSweepLookups();
        assert.throws(() => statusOf('whatever'), /.+/, 'statusOf must THROW, not return null');
        await assert.rejects(() => membersOf('whatever'), /.+/, 'membersOf must REJECT, not resolve null');
        // And the sweep survives it: a run root under this broken home is skipped whole.
        const runRoot = join(base, '.worca-cc', 'runs', 'brokendb');
        await mkdir(runRoot, { recursive: true });
        await writeRunManifest(runRoot, { pipelineId: 'brokendb', members: [] });
        const res = await sweepRunRoots({
          worcaHome: join(base, '.worca-cc'), ...runRootSweepLookups(), log: () => {},
        });
        assert.deepEqual(res.removed, []);
        assert.deepEqual(res.quarantined, []);
        assert.deepEqual(res.failed, [runRoot]);
        assert.ok(existsSync(runRoot), 'an unopenable DB reclaims NOTHING');
      } },
      { name: 'legacySweepLookups: a real DB failure PROPAGATES instead of reading as "no rows"', run: () => {
        // An unopenable DB must throw out of the factory, so the caller sweeps NOTHING —
        // rather than handing the sweep a lookup that reads every legacy worktree as row-less.
        assert.throws(() => legacySweepLookups(), /.+/, 'legacySweepLookups must THROW');
      } },
    ]);
  } finally {
    _resetForTests();
    if (prevHome === undefined) delete process.env.WORCA_HOME;
    else process.env.WORCA_HOME = prevHome;
    _resetForTests();
  }
});

test('both sweep lookups ignore ARCHIVED rows (an archived run may not pin a path forever)', async () => {
  const WT = join(tmpdir(), 'worca-cc-arch0001-wt');
  seedPipelineRow({
    id: 'arch0001', projectKey: 'k-arch', status: 'paused',
    branch: { feature: 'worca-cc/arch0001', worktreeDir: WT },
  });
  assert.equal(runRootSweepLookups().statusOf('arch0001'), 'paused', 'a live row reads normally');
  assert.ok(legacySweepLookups().referencedPaths.has(WT), 'and claims its worktree path');

  // History "Archive" soft-deletes: archived_at is stamped, status/branch stay. The
  // hard DELETE it replaced made the row VERIFIABLY absent, which is what let both
  // sweeps reclaim a path that archive-time worktree removal failed to remove (dirty
  // tree, index.lock). Keeping 'paused' here would pin that path permanently, since
  // an archived row can never be resumed, re-archived, or seen in History again.
  getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?')
    .run(new Date().toISOString(), 'arch0001');

  const rr = runRootSweepLookups();
  assert.equal(rr.statusOf('arch0001'), 'archived', 'not paused, which would keep it, and not row-less, which only guesses');
  assert.equal(rr.statusOf('arch0002'), null, 'only a run nobody recorded is row-less');
  const legacy = legacySweepLookups();
  assert.equal(legacy.statusOf('arch0001'), null);
  assert.ok(!legacy.referencedPaths.has(WT), 'an archived row no longer claims its worktree path');
});

/** A run folder below Worca's home with a checkout of `repo`, and its row: a project's run, or a workspace's. */
async function rowedRunRoot(id, repo, { workspace = false, checkout = null } = {}) {
  const key = projectKey(repo);
  const e = await seedRunRoot(await realpath(worcaHome()), id, repo);
  const br = { source: 'main', feature: e.branch, worktreeDir: e.worktreeDir, runRootMode: 'detached', ...(checkout ? { checkout } : {}) };
  if (workspace) {
    seedPipelineRow({ id, projectKey: key, workspaceKey: 'wks-sweep-0000aaaa', target: 'workspace', status: 'done',
      workspaceMeta: { runRootMode: 'detached', projects: [{ projectKey: key, projectDir: repo, projectName: 'm' }], branches: { [key]: br } } });
  } else {
    writeStoreMeta(key, 'project', { key, name: 'p', path: repo });
    seedPipelineRow({ id, projectKey: key, status: 'done', branch: br });
  }
  return e;
}
const sweepHome = async (more = {}) => sweepRunRoots({ worcaHome: await realpath(worcaHome()), ...runRootSweepLookups(), log: () => {}, ...more });
const CHECKED_OUT = { at: '2026-12-22T00:00:00.000Z', by: 'ada', policy: 'on-demand', setup: { status: 'none' } };

test('sweep with the real lookups: only the record of a check out keeps the registration of a checkout that is gone', async () => {
  let n = 0;
  await checkRows([false, true].flatMap((workspace) => [false, true].map((moved) => ({
    name: `${workspace ? 'a workspace' : 'a project'}: ${moved ? 'one a person checked out and moved away' : 'one that Worca made for the run'}`,
    run: async () => {
      const repo = await freshRepo();
      const e = await rowedRunRoot(`lookup0${++n}`, repo, { workspace, checkout: moved ? CHECKED_OUT : null });
      if (moved) moveAway(e.worktreeDir); else await rm(e.worktreeDir, { recursive: true });
      const res = await sweepHome();
      assert.ok(!existsSync(e.runRoot), JSON.stringify(res));
      assert.equal(isRegistered(repo, e.worktreeDir), moved);
    },
  }))));
});

test('sweep: what an archive left of a run folder goes, whatever is missing in it; it is never kept and never renamed', async () => {
  const at = (id) => getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  await checkRows([
    { name: 'run.json went first: the folder used to be renamed to *.orphan-*, where no later Delete looks', id: 'archcut1', cut: async (e) => { await rm(join(e.runRoot, 'run.json')); } },
    { name: 'work nobody committed is in its checkout: the archive was asked for with it', id: 'archcut2', cut: async (e) => { await writeFile(join(e.worktreeDir, 'draft.txt'), 'x'); } },
    { name: 'its run.json says that a checkout is kept: the archive had looked before its claim', id: 'archcut3', cut: async (e) => { await updateRunManifest(e.runRoot, { retain: { reason: 'commit_failed', members: [{ worktreeDir: e.worktreeDir }] } }); } },
    { name: 'the person had linked a folder of their own, which is there', id: 'archcut5', cut: async (e, repo) => {
      getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.checkout', json(?)) WHERE id = 'archcut5'").run(JSON.stringify({ ...CHECKED_OUT, external: true, dir: repo }));
    } },
    { name: 'a workspace', id: 'archcut4', workspace: true, cut: async (e) => { await rm(join(e.runRoot, 'run.json')); } },
  ].map(({ name, id, workspace, cut }) => ({ name, run: async () => {
    const repo = await freshRepo();
    const e = await rowedRunRoot(id, repo, { workspace });
    const beside = agentWorktree(repo, join(e.runRoot, '.scratch', 'copy'), `agent-${id}`);
    await cut(e, repo); at(id);
    const res = await sweepHome();
    assert.deepEqual([res.removed, res.quarantined, res.keep], [[e.runRoot], [], []]);
    assert.deepEqual((await readdir(join(worcaHome(), 'runs'))).filter((name) => name.startsWith(id)), []);
    assert.equal(isRegistered(repo, e.worktreeDir), false);
    beside.assertForgotten('an agent\'s own, beside the checkout');
    assert.ok(branchList(repo).includes(e.branch), 'a sweep deletes no branch');
  } })));
});

test('sweep: a checkout that was out of sight when its run was archived, and came back, keeps the run folder; Restore and Discard are the way out', async () => {
  const runs = join(worcaHome(), 'runs');
  const failed = { commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook', at: '2026-12-22T00:00:00.000Z' } };
  const patch = (id, more) => getDb().prepare('UPDATE pipelines SET branch = json_patch(branch, ?) WHERE id = ?').run(JSON.stringify(more), id);
  const moved = (e) => moveAway(e.worktreeDir);
  const diskAway = () => { renameSync(runs, `${runs}-away`); return () => { rmSync(runs, { recursive: true, force: true }); renameSync(`${runs}-away`, runs); }; };
  const badLink = () => { renameSync(runs, `${runs}-away`); symlinkSync(join(worcaHome(), 'not-mounted'), runs, process.platform === 'win32' ? 'junction' : undefined); return () => { rmSync(runs); renameSync(`${runs}-away`, runs); }; };
  await checkRows([
    { name: 'a checkout the person had moved', id: 'cameback1', checkout: CHECKED_OUT, hide: moved },
    { name: 'a checkout, the folder of all runs away', id: 'cameback2', checkout: CHECKED_OUT, hide: diskAway },
    { name: 'a checkout, the folder of all runs on a disk that is not mounted', id: 'cameback3', checkout: CHECKED_OUT, hide: badLink },
    { name: 'a worktree kept because its commit failed', id: 'cameback4', hide: diskAway, more: failed },
    { name: 'a worktree kept because its commit failed, moved by hand', id: 'cameback5', hide: moved, more: failed },
  ].map(({ name, id, checkout, hide, more }) => ({ name, run: async () => {
    const repo = await freshRepo();
    const e = await rowedRunRoot(id, repo, { checkout });
    if (more) patch(id, more);
    await writeFile(join(e.worktreeDir, 'draft.txt'), 'not committed\n');
    const key = projectKey(repo);
    await assert.rejects(archivePipeline({ key, id }), { code: 'RETAINED_WORKTREE' }, 'precondition: Archive refuses while it can see it');
    const back = hide(e);
    try { assert.equal((await archivePipeline({ key, id })).archived, true); } finally { if (hide === moved) await mkdir(join(e.runRoot, 'repos'), { recursive: true }); back(); }
    await writeFile(join(e.runRoot, 'mcp.json'), '{"a":"secret"}');
    const res = await sweepHome();
    assert.ok(res.keep.includes(e.runRoot), JSON.stringify(res));
    assert.ok(res.warnings.some((w) => w.includes(e.worktreeDir) && /came back after the run was archived; restore the run/.test(w)), JSON.stringify(res.warnings));
    assert.equal(await readFile(join(e.worktreeDir, 'draft.txt'), 'utf8'), 'not committed\n');
    assert.equal(existsSync(join(e.runRoot, 'mcp.json')), false, 'the secrets in it go, as for any run that is over');
    assert.match(spawnSync('git', ['-C', e.worktreeDir, 'status', '--porcelain'], { encoding: 'utf8' }).stdout, /draft\.txt/, 'git still works there');
    await assert.rejects(archivePipeline({ key, id }), (err) => err.code === 'RETAINED_WORKTREE' && err.message.includes(e.worktreeDir) && /restore the run/.test(err.message));
    await restorePipeline({ key, id });
    if (checkout) await discardCheckout({ id });
    else {
      const out = await discardRetainedWorktrees({ key, id });
      assert.deepEqual([out.discarded, out.patches.map((p) => existsSync(p)), await listArtifacts(id)], [true, [true], []], 'the run\'s own folder is gone, so the patch is kept beside it and no artifact points at it');
    }
    assert.equal(existsSync(e.worktreeDir), false);
    assert.equal((await archivePipeline({ key, id })).archived, true);
    assert.equal(existsSync(e.runRoot), false);
  } })));
});

test('sweep: a checkout with work nobody committed, that no record says is kept, came back after its run was archived: it stays, and Archive asks once the run is restored', async () => {
  const runs = join(worcaHome(), 'runs');
  await checkRows([['archived', 'restore the run, then copy what you need out of there before you archive it again'], ['deleted', 'the run was deleted: copy what you need out of there, then delete that folder']].map(([name, wayOut], i) => ({ name, run: async () => {
    const repo = await freshRepo(); const id = `cutshort${i}`; const key = projectKey(repo);
    const e = await rowedRunRoot(id, repo);
    await writeFile(join(e.worktreeDir, 'draft.txt'), 'not committed\n');
    renameSync(runs, `${runs}-away`);
    try { await (name === 'deleted' ? purgePipeline : archivePipeline)({ key, id }); } finally { rmSync(runs, { recursive: true, force: true }); renameSync(`${runs}-away`, runs); }
    const res = await sweepHome();
    assert.ok(res.keep.includes(e.runRoot) && res.warnings.some((w) => w.includes(e.worktreeDir) && w.endsWith(wayOut)), JSON.stringify(res));
    if (name === 'deleted') return;
    await assert.rejects(archivePipeline({ key, id }), (err) => err.code === 'RETAINED_WORKTREE' && err.message.endsWith(wayOut));
    await restorePipeline({ key, id });
    assert.deepEqual(await uncommittedCheckoutsOf(findPipelineRowById(id)), [e.worktreeDir], 'what Archive asks about first');
    await sweepHome();
    assert.equal(await readFile(join(e.worktreeDir, 'draft.txt'), 'utf8'), 'not committed\n');
  } })));
});

test('sweep: no <worcaHome>/runs dir at all is a silent no-op', async () => {
  const home = await tmp('worca-cc-rr-none-');
  const res = await sweepRunRoots({ worcaHome: home, statusOf: () => 'done', log: () => {} });
  assert.deepEqual(res, { keep: [], removed: [], quarantined: [], failed: [], warnings: [] });
});

// ── the legacy sweep (defined + tested HERE; wired at boot in Phase 7) ───────

test('sweepLegacyWorktrees / sweepLegacyWorktreesAll: a TOTAL no-op while the effective mode is legacy', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'legacy01', sourceBranch: 'main', featureBranch: 'worca-cc/legacy01',
  });
  await checkRows([
    { name: 'sweepLegacyWorktrees: a TOTAL no-op while the effective mode is legacy', run: async () => {
      // `done` would normally be removed — but under legacy this dir is the LIVE
      // location of every active run, so sweeping it would make the documented §10
      // rollback self-destroying.
      const res = await sweepLegacyWorktrees(repo, { statusOf: () => 'done', mode: () => 'legacy' });
      assert.equal(res.skipped, true, 'the sweep declares itself skipped');
      assert.deepEqual(res.removed, []);
      assert.ok(existsSync(wt.worktreeDir), 'the live legacy checkout is untouched');
    } },
    { name: 'sweepLegacyWorktreesAll: a TOTAL no-op while the effective mode is legacy', run: async () => {
      const res = await sweepLegacyWorktreesAll([repo], { statusOf: () => 'done', mode: 'legacy', log: () => {} });
      assert.equal(res.skipped, true);
      assert.equal(res.projects, 0, 'not one project dir is even read under legacy');
      assert.deepEqual(res.removed, []);
      assert.ok(existsSync(wt.worktreeDir), 'the live legacy checkout is untouched');
    } },
  ]);
});

test('sweepLegacyWorktrees (mode=detached): skips non-terminal ids, prunes terminal ones, keeps branches', async () => {
  const repo = await freshRepo();
  const mk = (id) => createWorktree({
    projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}`,
  });
  const kept = await mk('keepme01');      // paused -> KEEP
  const live = await mk('running01');     // running -> KEEP
  const gone = await mk('doneme01');      // done -> REMOVE
  const dirty = await mk('donedirt');     // done, but what it did was never committed -> KEEP
  await writeFile(join(dirty.worktreeDir, 'work.txt'), 'x');
  const unknown = await mk('nostatus');   // no row -> quarantine-log, never remove
  const status = { keepme01: 'paused', running01: 'running', doneme01: 'done', donedirt: 'done' };
  const res = await sweepLegacyWorktrees(repo, {
    statusOf: (id) => status[id] ?? null, mode: () => 'detached', log: () => {},
  });
  assert.equal(res.skipped, false);
  assert.ok(existsSync(kept.worktreeDir), 'paused is KEPT');
  assert.ok(existsSync(live.worktreeDir), 'running is KEPT');
  assert.ok(!existsSync(gone.worktreeDir), 'done is removed');
  assert.ok(existsSync(join(dirty.worktreeDir, 'work.txt')), 'uncommitted work is KEPT');
  assert.ok(res.keep.includes(dirty.worktreeDir) && res.warnings.some((w) => w.includes(dirty.worktreeDir) && /uncommitted work/.test(w)), JSON.stringify(res));
  assert.ok(existsSync(unknown.worktreeDir), 'a row-less dir is quarantine-logged, never removed');
  assert.deepEqual(res.removed, [gone.worktreeDir]);
  assert.deepEqual(res.quarantined, [unknown.worktreeDir]);
  const branches = await listLocalBranches(repo);
  for (const b of ['worca-cc/keepme01', 'worca-cc/running01', 'worca-cc/doneme01', 'worca-cc/donedirt', 'worca-cc/nostatus']) {
    assert.ok(branches.includes(b), `branch ${b} survives every disposition`);
  }
});

test('sweepLegacyWorktrees (mode=detached): a still-referenced path is skipped even for a terminal id', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'refd0001', sourceBranch: 'main', featureBranch: 'worca-cc/refd0001',
  });
  const res = await sweepLegacyWorktrees(repo, {
    statusOf: () => 'done', mode: () => 'detached',
    referencedPaths: [wt.worktreeDir],     // a row recorded this path under another id shape
    log: () => {},
  });
  assert.deepEqual(res.removed, []);
  assert.deepEqual(res.keep, [wt.worktreeDir]);
  assert.ok(existsSync(wt.worktreeDir));
});

test('sweepLegacyWorktrees: a path a row still claims is kept when the project is registered in another spelling', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('worca-cc-legacy-typed-');
  for (const { how, path } of typed) {
    const repo = await freshRepo();
    renameSync(repo, join(disk, 'Shop'));
    const make = (id) => createWorktree({ projectDir: join(disk, 'Shop'), pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}` });
    const [kept, free] = [await make('refd0002'), await make('free0002')];
    const res = await sweepLegacyWorktrees(join(path, 'Shop'), { statusOf: () => 'done', mode: 'detached', referencedPaths: [kept.worktreeDir], log: () => {} });
    assert.deepEqual([existsSync(kept.worktreeDir), existsSync(free.worktreeDir), res.keep.length], [true, false, 1], how);
    rmSync(join(disk, 'Shop'), { recursive: true });
  }
});

// ── Phase 7: the legacy sweep's THREE-STATE rule, the registry fan-out, and the
//    DB lookups both wirings (server boot + `worca doctor`) share ────────────────

test('sweepLegacyWorktrees: a THROWING statusOf skips the candidate — never "row-less"', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'dbfail01', sourceBranch: 'main', featureBranch: 'worca-cc/dbfail01',
  });
  const logs = [];
  const res = await sweepLegacyWorktrees(repo, {
    statusOf: () => { throw new Error('SQLITE_CANTOPEN: unable to open database file'); },
    mode: () => 'detached',
    log: (level, msg) => logs.push(`${level}:${msg}`),
  });
  assert.deepEqual(res.removed, []);
  assert.deepEqual(res.quarantined, [], 'a lookup FAILURE is not the row-less disposition');
  assert.deepEqual(res.failed, [wt.worktreeDir], 'it is reported in `failed`, like sweepRunRoots');
  assert.ok(existsSync(wt.worktreeDir), 'the checkout is left untouched');
  assert.ok(logs.some((l) => l.startsWith('warn:') && /lookup FAILED/.test(l)), JSON.stringify(logs));
  assert.ok(res.warnings.some((w) => /SQLITE_CANTOPEN/.test(w)), JSON.stringify(res.warnings));
});

test('sweepLegacyWorktreesAll: fans out over every given project dir, and is idempotent', async () => {
  const a = await freshRepo();
  const b = await freshRepo();
  const mk = (repo, id) => createWorktree({
    projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}`,
  });
  const gone = await mk(a, 'faneda01');    // done   -> REMOVE
  const kept = await mk(b, 'fanepb01');    // paused -> KEEP
  const status = { faneda01: 'done', fanepb01: 'paused' };
  const opts = { statusOf: (id) => status[id] ?? null, mode: 'detached', log: () => {} };

  const res = await sweepLegacyWorktreesAll([a, b], opts);
  assert.equal(res.skipped, false);
  assert.equal(res.projects, 2, 'both registered projects were swept');
  assert.deepEqual(res.removed, [gone.worktreeDir]);
  assert.deepEqual(res.keep, [kept.worktreeDir]);
  assert.ok(!existsSync(gone.worktreeDir));
  assert.ok(existsSync(kept.worktreeDir));

  // Idempotent: every boot re-runs this, so a second pass must remove nothing new.
  const again = await sweepLegacyWorktreesAll([a, b], opts);
  assert.deepEqual(again.removed, []);
  assert.deepEqual(again.keep, [kept.worktreeDir]);
  const branches = await listLocalBranches(a);
  assert.ok(branches.includes('worca-cc/faneda01'), 'branches survive every disposition');
});

test('legacySweepLookups: a snapshot statusOf + every worktree path any row still claims', async () => {
  // Seeded against the module-level temp home (useTempHome), like the rest of the
  // DB-touching assertions in this file.
  seedPipelineRow({
    id: 'lkupdn01', status: 'done',
    branch: { feature: 'worca-cc/lkupdn01', worktreeDir: '/tmp/p1/.worca-cc/worktrees/lkupdn01' },
  });
  seedPipelineRow({
    id: 'lkupws01', status: 'paused', target: 'workspace', workspaceKey: 'wks-lookup',
    workspaceMeta: {
      branches: {
        a: { worktreeDir: '/tmp/wa/.worca-cc/worktrees/lkupws01' },
        b: { worktreeDir: '/tmp/wb/.worca-cc/worktrees/lkupws01' },
      },
    },
  });
  const { statusOf, referencedPaths } = legacySweepLookups();
  assert.equal(statusOf('lkupdn01'), 'done');
  assert.equal(statusOf('lkupws01'), 'paused');
  assert.equal(statusOf('no-such-run'), null, 'a VERIFIABLY absent row reads as null');
  // Single runs record one path; workspace runs record one per member — both are
  // "still referenced" and must survive the sweep no matter what the status says.
  assert.ok(referencedPaths.has('/tmp/p1/.worca-cc/worktrees/lkupdn01'));
  assert.ok(referencedPaths.has('/tmp/wa/.worca-cc/worktrees/lkupws01'));
  assert.ok(referencedPaths.has('/tmp/wb/.worca-cc/worktrees/lkupws01'));
});

test('same-branch: the worktree sits on an auto-named hidden branch, never the source; the flag rides state.branch', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'Add login flow', auto: true, claude: { mock: true },
      branch: { source: 'main', feature: 'typed-name', sameAsSource: true } });
    let live = null;
    orch.on('state', (s) => { if (!live && s.branch?.worktreeDir) live = { ...s.branch }; });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    assert.equal(live.sameAsSource, true);
    assert.equal(live.source, 'main');
    assert.match(live.feature, /^worca-cc\/.+-[0-9a-f]{8}$/, 'the suggested name, not the typed one');
    assert.notEqual(live.feature, 'main');
  });
});

// `fix+1` is a valid git branch name (it resolves as a source today), but isSafeBranchName rejects it, so the
// merge back's syncStatus would refuse it as bad-base only after the whole run. Refuse it before any work.
for (const [what, ref, make] of [['a tag', 'v1', ['tag', 'v1']], ['a branch name the merge back would refuse', 'fix+1', ['branch', 'fix+1']]]) {
  test(`same-branch: ${what} as the source is refused up front (terminal), nothing created`, async () => {
    const repo = await freshRepo();
    spawnSync('git', ['-C', repo, ...make]);
    await withMode('detached', async () => {
      const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true },
        branch: { source: ref, sameAsSource: true } });
      const res = await orch.run();
      assert.equal(res.status, 'error', JSON.stringify(res));
      assert.match(res.error, /needs a local branch/);
      assert.equal(orch.getState().branch?.worktreeDir, undefined, 'no worktree was created');
    });
  });
}

test('sweep with the real lookups: a worktree kept because its commit failed, and then moved by hand, stays registered: what was staged in it is there once it is back', async () => {
  await mkdir(worcaHome(), { recursive: true });
  const commitFailed = { code: 'commit_failed', step: 'commit', message: 'hook', at: '2026-12-22T00:00:00.000Z' };
  await checkRows([false, true].map((workspace) => ({ name: workspace ? 'a workspace' : 'a project', run: async () => {
    const repo = await freshRepo();
    const id = workspace ? 'cfmoved2' : 'cfmoved1';
    const e = await rowedRunRoot(id, repo, { workspace });
    const [col, more] = workspace ? ['workspace_meta', { branches: { [projectKey(repo)]: { commitFailed } } }] : ['branch', { commitFailed }];
    getDb().prepare(`UPDATE pipelines SET ${col} = json_patch(${col}, ?) WHERE id = ?`).run(JSON.stringify(more), id);
    writeFileSync(join(e.worktreeDir, 'new.txt'), 'not committed\n');
    assert.equal(spawnSync('git', ['-C', e.worktreeDir, 'add', 'new.txt']).status, 0);
    const putBack = moveAway(e.worktreeDir);
    const res = await sweepHome();
    assert.equal(existsSync(e.runRoot), false, JSON.stringify(res));
    assert.equal(isRegistered(repo, e.worktreeDir), true);
    await mkdir(join(e.runRoot, 'repos'), { recursive: true });
    putBack();
    assert.equal(spawnSync('git', ['-C', e.worktreeDir, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).stdout.trim(), 'new.txt');
    rmSync(e.runRoot, { recursive: true, force: true });
  } })));
});
