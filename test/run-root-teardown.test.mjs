// test/run-root-teardown.test.mjs
// Phase 1 (run-root plumbing): _teardownRunRoot — the ONLY owner of normal-path
// teardown, wired into BOTH terminal finallys. Covers the normative per-member
// order (rescue → strip-section → commit → remove-injected → remove-worktree), the
// run-root-level triple (§8.20 rescue → §8.11 stray scan → §5.2 run.json copy →
// §8.13 guarded rm), the pause exemption, and detached partial-setup containment.
//
// MODE PINNING (§6 intro): every test here pins process.env.WORCA_RUN_ROOT.
//
// The Phase-1 fixture HAND-WRITES `injectedPaths` entries into run.json: the schema
// field formally lands with Phase 3's assembly, but readRunManifest is shape-tolerant
// JSON, so the teardown/rescue machinery is fully testable now.
import { realpathSync } from 'node:fs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir, readFile, realpath, utimes } from 'node:fs/promises';
import { chmodSync, existsSync, writeFileSync, readFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { checkoutNameIn, createWorktree, sweepRunRoots } from '../src/core/worktree.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { findPipelineRowById, readPipelineForResume, readPipelineByKey, listPipelines, runRootSweepLookups } from '../src/core/artifacts.mjs';
import { setActionsSettings } from '../src/core/settings.mjs';
import { checkoutRun, uncommittedCheckoutsOf } from '../src/core/checkout.mjs';
import { applyRetainedWork, archivePipeline, discardRetainedWorktrees } from '../src/core/pipeline-delete.mjs';
import { updateRunBranch } from '../src/core/base-conflicts.mjs';
import { withGitOutOfHandles } from './helpers/git-off.mjs';
import {
  readRunManifest, updateRunManifest, claudeMdFenceBegin, CLAUDE_MD_FENCE_END, RUN_ROOT_KNOWN_SET, scanStrayEntries,
} from '../src/core/run-manifest.mjs';
import { RUN_LOG_FILE } from '../src/core/run-log.mjs';
import { STALE_INDEX_LOCK_MS } from '../src/core/git-lock.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { gitCalls } from './helpers/git-calls.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { stopAt, afterStarts } from './helpers/engines.mjs';
import { pausedWorkspace } from './helpers/paused-workspace.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { getDb } from '../src/core/db.mjs';
import { GRAPH_SHAPER_WORKFLOW } from '../src/core/graph/shaper-workflow.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { createPrAutoFinisher } from '../src/core/pr-auto-finish.mjs';
import { readRunPrAuto } from '../src/core/pr-auto.mjs';
import { predecessorState } from '../src/core/scheduler.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';
import { checkBranchTips } from '../src/core/run-teardown.mjs';
import { writeProjectFiles } from '../src/core/engines/project-files.mjs';
import { agentWorktree } from './helpers/own-worktree.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { pausingOnce } from './helpers/orchestrator-runners.mjs';
import { withDiskError, withUnopenable } from './helpers/fs-gate.mjs';

useTempHome(after);

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))));

async function tmp(prefix = 'worca-cc-rrt-') {
  const dir = tmpDir(prefix);
  created.push(dir);
  return realpath(dir);   // macOS /var -> /private/var, matching git's own reports
}

/** Files under `dir`: `{ 'a/b': 'text' }`. */
async function writeFiles(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), text);
  }
}

async function freshRepo(prefix = 'worca-cc-rrt-repo-') {
  return templateRepo('rrt-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, into: await tmp(prefix) });
}

function branchList(dir) {
  return spawnSync('git', ['-C', dir, 'branch', '--format=%(refname:short)'])
    .stdout.toString().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}
/** Files in the tip commit of `branch`. */
function treeOf(dir, branch) {
  return spawnSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', branch])
    .stdout.toString().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}
function showFile(dir, branch, path) {
  const r = spawnSync('git', ['-C', dir, 'show', `${branch}:${path}`]);
  return r.status === 0 ? r.stdout.toString() : null;
}

// Phase 3's assembleRunContext reads the §5.1 ROOT layer, whose default is the
// developer's real home. Pin it at an empty dir so these orchestrator-driven tests
// stay hermetic (and so a stray ~/CLAUDE.md can never change an assertion).
const HERMETIC_PROJECTS_ROOT = tmpDir('worca-cc-rrt-proot-');
after(() => rmSync(HERMETIC_PROJECTS_ROOT, { recursive: true, force: true }));

async function withMode(mode, fn) {
  const prev = process.env.WORCA_RUN_ROOT;
  const prevRoot = process.env.WORCA_PROJECTS_ROOT;
  process.env.WORCA_RUN_ROOT = mode;
  process.env.WORCA_PROJECTS_ROOT = HERMETIC_PROJECTS_ROOT;
  try { return await fn(); }
  finally {
    if (prev === undefined) delete process.env.WORCA_RUN_ROOT;
    else process.env.WORCA_RUN_ROOT = prev;
    if (prevRoot === undefined) delete process.env.WORCA_PROJECTS_ROOT;
    else process.env.WORCA_PROJECTS_ROOT = prevRoot;
  }
}

function workspaceOpts(dirs, { branch = { source: 'main' } } = {}) {
  const projects = dirs.map((d) => ({
    projectDir: d, projectKey: projectKey(d), projectName: d.split('/').filter(Boolean).pop(),
  }));
  projects.sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0));
  const key = `wks-rrt-${projects.map((p) => p.projectKey).join('').slice(0, 8)}`;
  return {
    workspace: { id: key, key, name: 'RRT WS', description: '', projects: projects.map((p) => ({ ...p, branch })) },
    branch,
  };
}

// ── the run root is destroyed on completion, kept on pause ───────────────────

// One detached default run that also plants strays at the run root (§8.11 stray scan):
// an agent writing at cwd instead of repos/<key>.
test('detached: a completed run removes <worcaHome>/runs/<id>, copies run.json to the pipeline dir first, and rescues an unexpected run-root file to stray/ with a warning', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    let liveRunRoot = null;
    orch.on('state', (s) => { if (!liveRunRoot && s.branch?.worktreeDir) liveRunRoot = join(worcaHome(), 'runs', s.id); });
    const warnings = [];
    orch.on('log', (e) => { if (e.level === 'warn') warnings.push(e.text); });
    let planted = false;
    let sawScratch = false;
    orch.on('state', (s) => {
      if (s.id && existsSync(join(worcaHome(), 'runs', s.id, '.scratch'))) sawScratch = true;
      if (planted || !s.branch?.worktreeDir) return;
      const runRoot = join(worcaHome(), 'runs', s.id);
      if (!existsSync(runRoot)) return;
      planted = true;
      // An agent writing at cwd instead of repos/<key>.
      writeFileSync(join(runRoot, 'oops-notes.md'), '# valuable notes\n');
      mkdirSync(join(runRoot, 'scratch'), { recursive: true });
      writeFileSync(join(runRoot, 'scratch', 'deep.txt'), 'deep\n');
    });
    const res = await orch.run();
    const pdir = orch.getState().pipelineDir;

    await checkRows([
      { name: 'detached: a completed run leaves NO <worcaHome>/runs/<id> behind', run: () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(liveRunRoot, 'a run root existed during the run');
        assert.ok(existsSync(liveRunRoot) === false, `run root must be gone: ${liveRunRoot}`);
        // The branch survives and carries the mock agent's work.
        const feature = orch.getState().branch.feature;
        assert.ok(branchList(repo).includes(feature), 'the feature branch is KEPT');
        assert.ok(treeOf(repo, feature).includes('src/feature.mjs'), 'the agent work was committed');
      } },
      { name: 'detached: the end-of-run commit has a body with file stats and a Worca-Run trailer, no Pipeline line', run: () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        const feature = orch.getState().branch.feature;
        const log = (fmt) => spawnSync('git', ['-C', repo, 'log', '-1', `--format=${fmt}`, feature], { encoding: 'utf8' }).stdout;
        const body = log('%B');
        assert.match(body, /^worca: /);
        assert.match(body, /^worca: [^\n]*\n\nDeterministic mock plan for /, 'the summary paragraph is the plan goal');
        assert.match(body, /\n\n\d+ files? changed/);
        assert.doesNotMatch(body, /\n\nPipeline /);
        assert.equal(log('%(trailers:key=Worca-Run,valueonly)').trim(), orch.getState().id);
      } },
      { name: 'detached: an unexpected file at the run root is copied to <pipelineDir>/stray/ with a warning', run: async () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(planted, 'precondition: a stray was planted at the run root');
        assert.ok(sawScratch, 'the run had its scratch folder while nodes ran');
        assert.equal(await readFile(join(pdir, 'stray', 'oops-notes.md'), 'utf8'), '# valuable notes\n');
        assert.equal(await readFile(join(pdir, 'stray', 'scratch', 'deep.txt'), 'utf8'), 'deep\n');
        assert.ok(warnings.some((w) => /oops-notes\.md/.test(w) && /run root/.test(w)),
          `a loud warning names the stray: ${JSON.stringify(warnings)}`);
        // The durable ledger carries it too (run.json copied out before removal).
        const manifest = JSON.parse(await readFile(join(pdir, 'run.json'), 'utf8'));
        assert.ok((manifest.warnings || []).some((w) => /oops-notes\.md/.test(w)),
          'the warning is in run.json.warnings');
      } },
      { name: 'detached: run.json is copied to <pipelineDir>/run.json before the run root is removed', run: async () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        const copied = JSON.parse(await readFile(join(pdir, 'run.json'), 'utf8'));
        assert.equal(copied.pipelineId, orch.getState().id);
        assert.equal(copied.runRootMode, 'detached');
        assert.ok(Array.isArray(copied.members) && copied.members.length === 1);
        assert.ok(!existsSync(join(worcaHome(), 'runs', orch.getState().id)), 'the original is gone');
      } },
      { name: 'what a program writes into the folder of the checkout afterwards is no work of the run', run: async () => {
        await writeFiles(orch.getState().branch.worktreeDir, { 'server.log': 'x\n' });
        assert.deepEqual(await uncommittedCheckoutsOf(findPipelineRowById(orch.getState().id)), []);
      } },
    ]);
  });
});

// Keep policy (issue #529, D10): settingsFile() lives under HOME, so repoint HOME/USERPROFILE at a
// temp dir for the test; otherwise it would rewrite the developer's real settings.json.
test('detached + keep on-success: a finished run keeps its checkout, protected and recorded', async () => {
  const repo = await freshRepo();
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  process.env.HOME = process.env.USERPROFILE = await tmp('worca-cc-rrt-home-');
  try {
    await setActionsSettings({ keep: 'on-success' });
    await withMode('detached', async () => {
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      const key = projectKey(repo);
      const runRoot = join(worcaHome(), 'runs', st.id);
      assert.ok(existsSync(join(runRoot, 'repos', checkoutNameIn(key, repo))), 'the checkout is re-created at runs/<id>/repos/<key>');
      assert.equal((await readRunManifest(runRoot))?.retain?.reason, 'checkout');
      // A later persist of the in-memory state must not erase the targeted checkout stamp.
      await orch._persist();
      const entry = (await listPipelines(repo)).find((e) => e.id === st.id);
      assert.equal(entry?.checkout?.members[0].policy, 'on-success');
    });
  } finally {
    await setActionsSettings({ keep: null });
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
  }
});

test('detached: a failed teardown commit retains the worktree + run root and persists the reason', async () => {
  const repo = await freshRepo();
  // G22: a literal secret the WORCA_MCP_SECRETS=warn screen lets through lands in <runRoot>/mcp.json.
  await writeFile(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/db.js'], env: { DB_TOKEN: 'literal-secret' } } } }));
  const prevMode = process.env.WORCA_MCP_SECRETS;
  process.env.WORCA_MCP_SECRETS = 'warn';
  after(() => { if (prevMode === undefined) delete process.env.WORCA_MCP_SECRETS; else process.env.WORCA_MCP_SECRETS = prevMode; });
  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    const realGit = orch._git.bind(orch);
    orch._git = (args, opts) => {
      const msgAt = args.indexOf('-m');
      if (args.includes('commit') && msgAt >= 0 && String(args[msgAt + 1] || '').startsWith('worca:')) {
        return Promise.resolve({ ok: false, code: 1, stdout: '', stderr: 'simulated commit failure' });
      }
      return realGit(args, opts);
    };
    const res = await orch.run();
    assert.equal(res.status, 'done');
    const st = orch.getState();
    assert.ok(existsSync(st.branch.worktreeDir), 'the only checkout containing the work survives');
    const runRoot = join(worcaHome(), 'runs', st.id);
    assert.ok(existsSync(runRoot), 'the containing run root survives too');
    assert.ok(!existsSync(join(runRoot, 'mcp.json')), 'G22: the merged MCP config (literal secrets) does not outlive the run');
    assert.deepEqual((await readRunManifest(runRoot)).mcpServerNames, ['db'], 'the run did get the server');
    const saved = await readPipelineByKey(projectKey(repo), st.id);
    assert.equal(saved.state.status, 'done', 'commit failure is orthogonal to pipeline status');
    assert.equal(saved.state.branch.commitFailed.code, 'commit_failed');
    assert.equal(saved.state.branch.commitFailed.step, 'commit');
    assert.equal(saved.state.branch.worktreeRemoved, false);
    const liveManifest = await readRunManifest(runRoot);
    assert.equal(liveManifest.retain.reason, 'commit_failed');
    assert.equal(existsSync(join(runRoot, '.scratch')), false, 'a retained root keeps its checkouts, not its scratch folder');
    assert.equal(liveManifest.retain.members[0].worktreeDir, st.branch.worktreeDir);
    assert.deepEqual(Object.keys(liveManifest.retain.members[0]).sort(), ['at', 'branch', 'message', 'projectKey', 'step', 'worktreeDir'],
      'a git member carries no reason (P1: only a Folder member does)');
    const durableManifest = JSON.parse(await readFile(join(st.pipelineDir, 'run.json'), 'utf8'));
    assert.equal(durableManifest.retain.reason, 'commit_failed', 'retain is written before the durable copy');
    const patchText = await readFile(join(st.pipelineDir, 'retained-work.patch'), 'utf8');
    assert.match(patchText, /diff --git/, 'a durable patch exists the moment work is retained');
  });
});

// Phase 3 addition: the generated context files are part of the run root, so they go
// with it — and they are NOT strays (RUN_ROOT_KNOWN_SET whitelists all of them), so
// the §8.11 scan must stay silent about them.
test('a Cursor run\'s .cursor config at a workspace run root is a known entry, not a stray', async () => {
  assert.ok(RUN_ROOT_KNOWN_SET.has('.cursor'));
  const runRoot = tmpDir('worca-cc-cursor-root-');
  const pipelineDir = tmpDir('worca-cc-cursor-pipe-');
  try {
    mkdirSync(join(runRoot, '.cursor'));
    writeFileSync(join(runRoot, '.cursor', 'cli.json'), '{}');
    assert.deepEqual(await scanStrayEntries({ runRoot, pipelineDir }), []);
    assert.ok(!existsSync(join(pipelineDir, 'stray')));
  } finally {
    rmSync(runRoot, { recursive: true, force: true });
    rmSync(pipelineDir, { recursive: true, force: true });
  }
});

test('detached: the generated CLAUDE.md / mcp.json / skill mount are removed WITH the run root, never rescued as strays', async () => {
  const repo = await freshRepo();
  await writeFile(join(repo, 'CLAUDE.md'), '# memory\n');
  await mkdir(join(repo, '.claude', 'skills', 'deploy'), { recursive: true });
  await writeFile(join(repo, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\n---\nbody\n');
  await writeFile(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/db.js'] } } }));

  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    const warnings = [];
    orch.on('log', (e) => { if (e.level === 'warn') warnings.push(e.text); });
    let live = null;
    orch.on('state', async (s) => {
      if (live || !s.branch?.worktreeDir) return;
      const runRoot = join(worcaHome(), 'runs', s.id);
      if (!existsSync(join(runRoot, 'CLAUDE.md'))) return;
      live = { runRoot, mcp: existsSync(join(runRoot, 'mcp.json')), worktree: s.branch.worktreeDir };
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    assert.ok(live, 'the generated CLAUDE.md existed during the run');
    assert.ok(live.mcp, 'so did the merged mcp.json');
    assert.ok(!existsSync(live.runRoot), 'the whole run root — context files included — is gone');
    // The generated files are in the known set, so nothing was "rescued" as a stray.
    const pdir = orch.getState().pipelineDir;
    for (const f of ['CLAUDE.md', 'mcp.json']) {
      assert.ok(!existsSync(join(pdir, 'stray', f)), `${f} is a KNOWN run-root entry, not a stray`);
      assert.ok(!warnings.some((w) => w.includes(`unexpected entry \`${f}\``)), `no stray warning for ${f}`);
    }
    // The single-mode skill mount lived in the worktree and left no trace in the commit.
    const tree = treeOf(repo, orch.getState().branch.feature);
    assert.ok(!tree.some((p) => p.startsWith('.claude/skills/')), `the mount is not committed: ${tree.join(',')}`);
    // The durable manifest copy survives with the context fields (§5.2 ledger).
    const manifest = JSON.parse(await readFile(join(pdir, 'run.json'), 'utf8'));
    assert.deepEqual(manifest.injectedSkillNames, ['deploy']);
    assert.deepEqual(manifest.mcpServerNames, ['db']);
  });
});

test('detached: a PAUSED run keeps its run root whole; the resumed run that completes tears it down', async () => {
  const dir = await freshRepo();
  await withMode('detached', async () => {
    let orchRef = null;
    const seen = {};
    const mkRunners = () => ({
      producer: pausingOnce(() => orchRef, seen),
      verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }),
    });
    const orch1 = createOrchestrator({
      projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, runners: mkRunners(),
      branch: { source: 'main' },
    });
    orchRef = orch1;
    assert.equal((await orch1.run()).status, 'paused');
    const id = orch1.state.id;
    const runRoot = join(worcaHome(), 'runs', id);
    assert.ok(existsSync(runRoot), 'paused: run root kept');
    // §8.13 pause exemption: the run root stays WHOLE.
    assert.ok(existsSync(join(runRoot, 'run.json')), 'the live manifest is still there');
    assert.ok(existsSync(orch1.getState().branch.worktreeDir), 'the checkout we resume into survives');

    // Restart simulation: a brand-new instance built ONLY from the DB.
    const saved = readPipelineForResume(id);
    const orch2 = createOrchestrator({
      projectDir: dir, auto: true, claude: { mock: true }, runners: mkRunners(), resume: saved,
    });
    orchRef = orch2;
    const r2 = await orch2.resume();
    assert.equal(r2.status, 'done', JSON.stringify(r2));
    assert.equal(orch2.runRootMode, 'detached', 'resume honored the RECORDED mode');
    assert.ok(!existsSync(runRoot),
      `a detached run finishing after a resume must tear its run root down too: ${runRoot}`);
    assert.equal(orch2.getState().nothingChanged, true, 'a resumed run that commits nothing records the same fact as a fresh one');
  });
});

// An unexpected throw inside the teardown (between the commit and the merge-back) skips the merge-back and the
// cleanup. The run must still end, and the log must say so: work that was not merged back leaves a trace.
test('a teardown that throws: run, resume and stopping a paused run all still end, each with a worktree warn', async () => {
  const dir = await freshRepo();
  const boom = async () => { throw new Error('git exploded mid-merge\nsecond line'); };
  const teardownWarns = (orch) => {
    const got = [];
    orch.on('log', (e) => { if (e.source === 'worktree' && e.level === 'warn' && /teardown/.test(e.text)) got.push(e.text); });
    return got;
  };
  const pausingRunners = () => {
    const seen = {};
    let orchRef = null;
    return {
      bind: (o) => { orchRef = o; },
      runners: {
        producer: pausingOnce(() => orchRef, seen, { session: false }),
        verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }),
      },
    };
  };
  const pausedRun = async () => {
    const p = pausingRunners();
    const orch1 = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, runners: p.runners, branch: { source: 'main' } });
    p.bind(orch1);
    assert.equal((await orch1.run()).status, 'paused');
    return { saved: readPipelineForResume(orch1.state.id), p };
  };
  await withMode('detached', async () => {
    await checkRows([
      { name: 'run(): the run ends done and logs the teardown failure', run: async () => {
        const orch = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
        orch._teardownRunRoot = boom;
        const warns = teardownWarns(orch);
        const res = await orch.run();
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.deepEqual(warns, ['teardown: git exploded mid-merge']);
      } },
      { name: 'resume(): the resumed run ends done and logs the teardown failure', run: async () => {
        const { saved, p } = await pausedRun();
        const orch2 = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: p.runners, resume: saved });
        p.bind(orch2);
        orch2._teardownRunRoot = boom;
        const warns = teardownWarns(orch2);
        const res = await orch2.resume();
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.deepEqual(warns, ['teardown: git exploded mid-merge']);
      } },
      { name: 'stopPaused(): the stop settles and logs the teardown failure', run: async () => {
        const { saved, p } = await pausedRun();
        const stopper = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: p.runners, resume: saved });
        stopper._teardownRunRoot = boom;
        const warns = teardownWarns(stopper);
        const res = await stopper.stopPaused('local');
        assert.equal(res.status, 'stopped', JSON.stringify(res));
        assert.deepEqual(warns, ['teardown: git exploded mid-merge']);
      } },
    ]);
  });
});

// Phase 3 (§5.2): the resume path re-assembles, IDEMPOTENTLY, from the persisted
// skillResolutions map — it never re-runs collectRequiredSkills/validateSkills. A
// deleted CLAUDE.md / mcp.json / skill mount therefore self-heals byte-identically.
test('detached resume: assembleRunContext re-runs and SELF-HEALS the deleted context files', async () => {
  const dir = await freshRepo();
  await writeFile(join(dir, 'CLAUDE.md'), '# memory\nRESUME-TOKEN\n');
  await mkdir(join(dir, '.claude', 'skills', 'deploy'), { recursive: true });
  await writeFile(join(dir, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\n---\nbody\n');
  await writeFile(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/db.js'] } } }));

  await withMode('detached', async () => {
    let orchRef = null;
    const seen = {};
    const mkRunners = () => ({
      producer: pausingOnce(() => orchRef, seen, { session: false }),
      verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }),
    });
    const orch1 = createOrchestrator({
      projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, runners: mkRunners(),
      branch: { source: 'main' },
    });
    orchRef = orch1;
    assert.equal((await orch1.run()).status, 'paused');
    const id = orch1.state.id;
    const runRoot = join(worcaHome(), 'runs', id);
    const wt = orch1.getState().branch.worktreeDir;
    const before = {
      md: await readFile(join(runRoot, 'CLAUDE.md'), 'utf8'),
      mcp: await readFile(join(runRoot, 'mcp.json'), 'utf8'),
    };
    assert.match(before.md, /RESUME-TOKEN/);
    // Wipe everything the assembly owns, as a crash mid-write would.
    await rm(join(runRoot, 'CLAUDE.md'), { force: true });
    await rm(join(runRoot, 'mcp.json'), { force: true });
    await rm(join(wt, '.claude', 'skills', 'deploy'), { recursive: true, force: true });

    const orch2 = createOrchestrator({
      projectDir: dir, auto: true, claude: { mock: true }, runners: mkRunners(),
      resume: readPipelineForResume(id),
    });
    orchRef = orch2;
    let healed = null;
    orch2.on('state', async () => {
      if (healed) return;
      const md = await readFile(join(runRoot, 'CLAUDE.md'), 'utf8').catch(() => null);
      if (md) {
        healed = {
          md, mcp: await readFile(join(runRoot, 'mcp.json'), 'utf8').catch(() => null),
          skill: existsSync(join(wt, '.claude', 'skills', 'deploy', 'SKILL.md')),
          grants: orch2.mcpServerGrants.slice(),
        };
      }
    });
    const r2 = await orch2.resume();
    assert.equal(r2.status, 'done', JSON.stringify(r2));
    assert.ok(healed, 'the resume re-assembled the context');
    assert.equal(healed.md, before.md, 'IDEMPOTENT: the regenerated CLAUDE.md is byte-identical');
    assert.equal(healed.mcp, before.mcp, 'and so is the merged mcp.json');
    assert.ok(healed.skill, 'the skill mount was re-created');
    assert.deepEqual(healed.grants, ['mcp__db'], 'and the resumed nodes get the same V1(a) grants');
  });
});

// ── the normative per-member order, driven by a hand-written injectedPaths set ──

/**
 * Plant a mounted skill, a linkPaths symlink, and a fenced CLAUDE.md section into a
 * live worktree, and record all three in run.json exactly as Phase 3's assembly
 * will. Returns the recorded source paths so the rescue can be asserted.
 */
async function plantInjected({ runRoot, worktreeDir, key, pipelineId, realSkillDir }) {
  const skillRel = join('.claude', 'skills', 'deploy');
  await mkdir(join(worktreeDir, skillRel), { recursive: true });
  await writeFile(join(worktreeDir, skillRel, 'SKILL.md'), 'original skill body\n');

  const linkRel = '.env';
  await writeFile(join(worktreeDir, linkRel), 'SECRET=1\n');

  // The tracked CLAUDE.md variant: a real tracked file plus a worca-cc fence.
  const claudeRel = 'CLAUDE.md';
  const fenceBody = 'generated worca-cc context\n';
  await writeFile(
    join(worktreeDir, claudeRel),
    `# project memory\n\n${claudeMdFenceBegin(pipelineId)}\n${fenceBody}${CLAUDE_MD_FENCE_END}\n`,
  );
  const sectionSource = join(realSkillDir, 'section.md');
  await writeFile(sectionSource, fenceBody);

  // MERGE, never replace: from Phase 3 on, assembleRunContext owns
  // injectedPaths[<key>] (its skill mounts), and these fixtures add the two kinds
  // assembly does not produce yet (`link` from §8.1 linkPaths and the §4.1 V3
  // `claudeMdSection` fallback, whose teardown machinery landed in Phase 1).
  const cur = (await readRunManifest(runRoot))?.injectedPaths || {};
  await updateRunManifest(runRoot, {
    injectedPaths: {
      ...cur,
      [key]: [
        ...(Array.isArray(cur[key]) ? cur[key] : []).filter((e) => e.path !== skillRel),
        { path: skillRel, source: join(realSkillDir, 'deploy'), kind: 'skill' },
        { path: linkRel, source: join(realSkillDir, '.env'), kind: 'link' },
        { path: claudeRel, source: sectionSource, kind: 'claudeMdSection' },
      ],
    },
  });
  return { skillRel, linkRel, claudeRel, fenceBody };
}

/**
 * Plant the fixture AFTER Phase 3's assembly has run — `orch.runContext` is set only
 * by _assembleContext, and run() emits `state` again at step 5 (right before
 * _dispatch), so this latches on the first post-assembly emit. Planting on the
 * earlier _setupRunRoot emit would be silently clobbered by the assembly's own
 * injectedPaths write.
 */
function plantAfterAssembly(orch, build) {
  let planted = null;
  orch.on('state', (s) => {
    if (planted || !orch.runContext || !s.branch?.worktreeDir || !existsSync(s.branch.worktreeDir)) return;
    planted = build(s);
  });
  return () => planted;
}

test('detached: the worktrees an agent made in its checkout and beside it go with the run root', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const teardown = orch._teardownRunRoot.bind(orch);
    let made;
    orch._teardownRunRoot = async () => {
      const { worktreeDir } = orch.getState().branch;
      made = [agentWorktree(repo, join(worktreeDir, '.claude', 'worktrees', 'task'), 'agent-task'), agentWorktree(repo, join(orch.runRoot, '.scratch', 'copy'), 'agent-copy')];
      return teardown();
    };
    assert.equal((await orch.run()).status, 'done');
    for (const wt of made) wt.assertForgotten(wt.dir);
  });
});

test('detached: per-member order — mounts/fence never reach the commit and are gone before removeWorktree', async () => {
  const repo = await freshRepo();
  // The recorded `source` tree the rescue byte-compares against.
  const real = await tmp('worca-cc-rrt-real-');
  await mkdir(join(real, 'deploy'), { recursive: true });
  await writeFile(join(real, 'deploy', 'SKILL.md'), 'original skill body\n');
  await writeFile(join(real, '.env'), 'SECRET=1\n');
  // The worktree must TRACK CLAUDE.md for the fence variant to be the real case.
  await writeFile(join(repo, 'CLAUDE.md'), '# project memory\n');
  spawnSync('git', ['-C', repo, 'add', '-A']);
  spawnSync('git', ['-C', repo, 'commit', '-qm', 'add memory']);

  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    let seenWorktree = null;
    const planted = plantAfterAssembly(orch, (s) => {
      const runRoot = join(worcaHome(), 'runs', s.id);
      seenWorktree = s.branch.worktreeDir;
      return plantInjected({
        runRoot, worktreeDir: s.branch.worktreeDir, key: projectKey(repo),
        pipelineId: s.id, realSkillDir: real,
      }).then(async (info) => {
        // Phase 3 owns this field (assembleRunContext's return); the fixture
        // re-reads the MERGED manifest set, exactly as resume() rehydrates it.
        orch.injectedPaths = (await readRunManifest(runRoot)).injectedPaths;
        // An honest agent edit that MUST survive.
        await writeFile(join(s.branch.worktreeDir, 'agent.txt'), 'real work\n');
        return info;
      });
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const info = await planted();
    assert.ok(info, 'precondition: injected paths were planted');

    const feature = orch.getState().branch.feature;
    const tree = treeOf(repo, feature);
    // (3) the commit excludes every injected path…
    assert.ok(!tree.some((p) => p.startsWith('.claude/')), `no mount in the commit: ${tree.join(',')}`);
    assert.ok(!tree.some((p) => p.startsWith('.claude/rules/worca/')), 'the memory mount is excluded too');
    assert.ok(!tree.includes('.env'), 'no linkPaths entry in the commit');
    // …and the fenced block never reaches it, while the tracked file itself does.
    assert.ok(tree.includes('CLAUDE.md'), 'the tracked CLAUDE.md is still committed');
    const committedMemory = showFile(repo, feature, 'CLAUDE.md');
    assert.doesNotMatch(committedMemory, /worca-cc:context:begin/, 'the fence was stripped BEFORE the commit');
    assert.doesNotMatch(committedMemory, /generated worca-cc context/, 'the generated body is not committed');
    assert.match(committedMemory, /# project memory/, 'the user content is untouched');
    // …the agent's honest work IS committed.
    assert.equal(showFile(repo, feature, 'agent.txt'), 'real work\n');
    // (4)+(5) the checkout (and hence every injected path in it) is gone.
    assert.ok(!existsSync(seenWorktree), 'the checkout was removed after the injected paths');
    assert.ok(!existsSync(join(worcaHome(), 'runs', orch.getState().id)), 'the run root is gone');
    // The run root is gone: read the DURABLE manifest copy for the memory record the boot sweep
    // and pipeline-delete need. plantInjected MERGES, so the entry registered at step 3f survives.
    const durable = JSON.parse(await readFile(join(orch.getState().pipelineDir, 'run.json'), 'utf8'));
    assert.ok(durable.injectedPaths[projectKey(repo)].some((e) => e.kind === 'memory'), 'run.json carries the memory record for the sweep / pipeline-delete');
  });
});

test('detached: §8.20 — a MODIFIED mounted skill is rescued with a warning naming the skill and both paths', async () => {
  const repo = await freshRepo();
  const real = await tmp('worca-cc-rrt-real2-');
  await mkdir(join(real, 'deploy'), { recursive: true });
  await writeFile(join(real, 'deploy', 'SKILL.md'), 'original skill body\n');
  await writeFile(join(real, '.env'), 'SECRET=1\n');

  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    const warnings = [];
    orch.on('log', (e) => { if (e.level === 'warn') warnings.push(e.text); });
    const planted = plantAfterAssembly(orch, (s) => {
      const runRoot = join(worcaHome(), 'runs', s.id);
      const wt = s.branch.worktreeDir;
      return plantInjected({ runRoot, worktreeDir: wt, key: projectKey(repo), pipelineId: s.id, realSkillDir: real })
        .then(async (info) => {
          orch.injectedPaths = (await readRunManifest(runRoot)).injectedPaths;
          // The agent "improves the deploy skill" — an edit to a DISPOSABLE copy.
          await writeFile(join(wt, info.skillRel, 'SKILL.md'), 'IMPROVED skill body\n');
          await writeFile(join(wt, info.skillRel, 'extra.md'), 'a brand new file\n');
          // A write-through link edit must NOT be rescued (exempt by design).
          await writeFile(join(wt, info.linkRel), 'SECRET=2\n');
          return info;
        });
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const info = await planted();
    const pdir = orch.getState().pipelineDir;
    const strayBase = join(pdir, 'stray', projectKey(repo), info.skillRel);
    assert.equal(await readFile(join(strayBase, 'SKILL.md'), 'utf8'), 'IMPROVED skill body\n',
      'the modified mount content is preserved verbatim');
    assert.equal(await readFile(join(strayBase, 'extra.md'), 'utf8'), 'a brand new file\n',
      'an ADDED file inside the mount counts as a change and is rescued too');
    const named = warnings.find((w) => /deploy/.test(w));
    assert.ok(named, `a warning names the skill: ${JSON.stringify(warnings)}`);
    assert.match(named, /stray/, 'the warning names the rescue destination');
    assert.match(named, new RegExp(real.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'the warning names the real source path so the operator can apply it');
    // run.json.warnings carries it durably.
    const manifest = JSON.parse(await readFile(join(pdir, 'run.json'), 'utf8'));
    assert.ok((manifest.warnings || []).some((w) => /deploy/.test(w)), 'durable in run.json.warnings');
    // The write-through link was NOT rescued.
    assert.ok(!existsSync(join(pdir, 'stray', projectKey(repo), info.linkRel)),
      'kind:link is exempt — it is write-through by design');
  });
});

// The checkout stands in folders the agent can write in, and what Worca mounted there is listed in run.json, which it can
// write too: a link put in place of the checkout, or of the folder above it, costs nothing behind it, whatever is listed.
test('a checkout swapped for a link before the teardown: nothing behind the link is rescued or removed, and the run says so', { skip: process.platform === 'win32' }, async () => {
  const theirs = { '.claude/skills/deploy/SKILL.md': 'theirs', 'data/worca.db': 'theirs' };
  for (const [mode, swapped] of [['detached', 'checkout'], ['detached', 'repos'], ['legacy', 'checkout']]) {
    const label = `${mode}/${swapped}`;
    const repo = await freshRepo();
    await writeFiles(repo, { '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nbody\n' });
    const victim = await tmp('worca-cc-rrt-victim-');
    await withMode(mode, async () => {
      const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
      const warnings = [];
      orch.on('log', (e) => { if (e.level === 'warn') warnings.push(e.text); });
      const teardown = orch._teardownRunRoot.bind(orch);
      let checkout, behind;
      orch._teardownRunRoot = async () => {
        checkout = orch.getState().branch.worktreeDir;
        const at = swapped === 'repos' ? dirname(checkout) : checkout;
        behind = swapped === 'repos' ? join(victim, basename(checkout)) : victim;
        await writeFiles(behind, theirs);
        renameSync(at, `${at}-moved`);
        symlinkSync(victim, at);
        const key = projectKey(repo);
        const listed = ['.claude/skills/deploy', 'data'].map((path) => ({ path, kind: 'skill', source: join(repo, path) }));
        orch.injectedPaths = { ...orch.injectedPaths, [key]: [...(orch.injectedPaths?.[key] ?? []), ...listed] };
        return teardown();
      };
      await orch.run();
      for (const [rel, text] of Object.entries(theirs)) assert.equal(await readFile(join(behind, rel), 'utf8').catch((err) => err.code), text, `${label}: ${rel}`);
      assert.equal(existsSync(join(orch.getState().pipelineDir, 'stray', projectKey(repo))), false, `${label}: nothing copied from behind it`);
      assert.ok(warnings.some((w) => w.includes(checkout) && /not the run's own folder/.test(w)), `${label}: ${JSON.stringify(warnings)}`);
      assert.equal(orch.getState().branch.workSettled, undefined, `${label}: nobody looked at the work in the run's own checkout`);
    });
  }
});

// The server is out of file handles for a moment, or the disk errors: the checkout is there with the run's only copy of its work.
test('a checkout that cannot be opened at the end of the run is a failed commit: the checkout, the work in it and the branch stay', async () => {
  for (const mode of ['detached', 'legacy']) {
    const repo = await freshRepo();
    await withMode(mode, async () => {
      const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
      const warnings = [];
      orch.on('log', (e) => { if (e.level === 'warn') warnings.push(e.text); });
      const teardown = orch._teardownRunRoot.bind(orch);
      let checkout;
      orch._teardownRunRoot = () => {
        checkout = orch.getState().branch.worktreeDir;
        writeFileSync(join(checkout, 'agent-work.txt'), 'the only copy\n');
        return withUnopenable((name) => name === basename(checkout), teardown);
      };
      assert.equal((await orch.run()).status, 'done');
      const { branch, nothingChanged } = readPipelineForResume(orch.getState().id).state;
      assert.equal(readFileSync(join(checkout, 'agent-work.txt'), 'utf8'), 'the only copy\n', mode);
      assert.deepEqual([branch.commitFailed?.step, branch.worktreeRemoved, branch.branchKept, nothingChanged ?? false], ['status', false, true, false], mode);
      assert.ok(branch.commitFailed.message.endsWith(`${basename(checkout)} cannot be opened (EMFILE)`), branch.commitFailed.message);
      assert.ok(branchList(repo).includes(branch.feature), `${mode}: the branch is kept`);
      assert.deepEqual(warnings.filter((w) => /^teardown:/.test(w)), [], `${mode}: the teardown went on to its end`);
      if (mode === 'detached') assert.equal((await readRunManifest(join(worcaHome(), 'runs', orch.getState().id))).retain?.reason, 'commit_failed');
      assert.ok(warnings.some((w) => /cannot be opened \(EMFILE\).*KEEPING the worktree/.test(w)), `${mode}: ${JSON.stringify(warnings)}`);
    });
  }
});

test('git that cannot look into a folder of the checkout at the end of the run: a failed commit, and the work in there stays', { skip: process.platform === 'win32' }, async () => {
  const repo = await freshRepo();
  await checkRows([
    { name: 'the server is out of file handles', around: (dir, fn) => fn() },
    { name: 'and the disk errors for the checkout itself', around: (dir, fn) => withDiskError((p) => p === dir, fn) },
  ].map(({ name, around }) => ({ name, run: () => withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const teardown = orch._teardownRunRoot.bind(orch);
    let checkout;
    orch._teardownRunRoot = async () => {
      checkout = orch.getState().branch.worktreeDir;
      await writeFiles(checkout, { 'deep/agent-work.txt': 'the only copy\n' });
      return withGitOutOfHandles(() => around(checkout, teardown));
    };
    assert.equal((await orch.run()).status, 'done');
    const { branch } = readPipelineForResume(orch.getState().id).state;
    assert.equal(readFileSync(join(checkout, 'deep', 'agent-work.txt'), 'utf8'), 'the only copy\n');
    assert.deepEqual([branch.commitFailed?.step, branch.branchKept], ['status', true]);
    assert.match(branch.commitFailed.message, /could not open directory 'deep\/': Too many open files/);
  }) })));
});

test('a folder of the checkout that git may not open: the run ends well, and once it can be opened its files are kept and asked about', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  await checkRows([
    { name: 'at the end of the run' },
    { name: 'in a repository where git says nothing of new files', quiet: true },
    { name: 'in a new folder with other files, where git status stops at the first', work: Object.fromEntries([...'abcdefnopqrs'].map((c) => [`data/${c}.txt`, 'x\n'])) },
    { name: 'with nothing else to commit: the files that the run had made are gone again', work: {}, gone: ['src/feature.mjs', 'test/feature.test.mjs'] },
    { name: 'at Apply to branch', apply: true },
    { name: 'a folder of the project that git may list, with a changed file that it may not look at', mode: 0o644, before: 'as committed\n' },
  ].map(({ name, quiet, apply, gone = [], mode = 0, before, work = { 'agent-work.txt': 'x\n' } }) => ({ name, run: () => withMode('detached', async () => {
    const repo = await freshRepo();
    const config = (...args) => assert.equal(spawnSync('git', ['-C', repo, 'config', ...args]).status, 0);
    if (quiet) config('status.showUntrackedFiles', 'no');
    if (apply) { config('commit.gpgsign', 'true'); config('gpg.program', 'false'); }
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const teardown = orch._teardownRunRoot.bind(orch);
    let checkout, shut;
    orch._teardownRunRoot = async () => {
      checkout = orch.getState().branch.worktreeDir;
      shut = join(checkout, 'data', 'm');
      if (before) {
        await writeFiles(checkout, { 'data/m/only-copy.txt': before });
        for (const args of [['add', 'data'], ['commit', '-qm', 'before']]) assert.equal(spawnSync('git', args, { cwd: checkout }).status, 0);
      }
      await writeFiles(checkout, { ...work, 'data/m/only-copy.txt': 'the only copy\n' });
      for (const rel of gone) rmSync(join(checkout, rel));
      if (!apply) chmodSync(shut, mode);
      return teardown();
    };
    try {
      assert.equal((await orch.run()).status, 'done');
      const { id } = orch.getState();
      const recordOf = () => readPipelineForResume(id).state.branch;
      assert.equal(recordOf().commitFailed?.step, apply && 'commit');
      if (apply) {
        chmodSync(shut, 0o000);
        config('commit.gpgsign', 'false');
        assert.equal((await applyRetainedWork({ projectDir: repo, id })).applied.length, 1);
      }
      for (const [rel, text] of Object.entries(work)) assert.equal(showFile(repo, recordOf().feature, rel), text);
      chmodSync(shut, 0o755);
      assert.deepEqual(await uncommittedCheckoutsOf(findPipelineRowById(id)), [checkout], 'what Archive asks about first');
      await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
      assert.equal(readFileSync(join(shut, 'only-copy.txt'), 'utf8'), 'the only copy\n');
    } finally { if (existsSync(shut)) chmodSync(shut, 0o755); }
  }) })));
});

test('a new file that git may not read: Apply, Discard and Archive name it and the way out, and after that each says what works', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => withMode('detached', async () => {
  const repo = await freshRepo();
  const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
  const teardown = orch._teardownRunRoot.bind(orch);
  let checkout;
  orch._teardownRunRoot = async () => {
    checkout = orch.getState().branch.worktreeDir;
    await writeFiles(checkout, { 'secret.txt': 'x\n' });
    chmodSync(join(checkout, 'secret.txt'), 0o000);
    return teardown();
  };
  assert.equal((await orch.run()).status, 'done');
  const at = { projectDir: repo, id: orch.getState().id };
  const wayOut = `error: open("secret.txt"): Permission denied. Make this file readable or delete it in ${checkout}, then try again.`;
  const archive = (message) => assert.rejects(archivePipeline(at), { code: 'RETAINED_WORKTREE', message: `cannot archive while retained uncommitted work exists${message}` });
  await archive(`, which cannot be applied or discarded yet: ${wayOut}`);
  assert.deepEqual((await applyRetainedWork(at)).failed.map((f) => f.message), [wayOut]);
  await assert.rejects(discardRetainedWorktrees(at), (e) => e.code === 'SNAPSHOT_FAILED' && e.message.endsWith(`: git add failed: ${wayOut}`));
  await archive(`, which cannot be applied or discarded yet: ${wayOut}`);
  chmodSync(join(checkout, 'secret.txt'), 0o644);
  await archive('; recover it or discard the worktree first');
  assert.equal((await discardRetainedWorktrees(at)).patches.length, 1);
}));

test('kept work with a folder in it that git may not open: Discard names it and the way out and takes nothing, and the log does not call the checkout clean', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => withMode('detached', () => checkRows([
  ['next to other work', { 'agent-work.txt': 'x\n' }, /retained-work patch not whole \(could not open directory 'data\/m\/'/],
  ['alone', {}, /retained-work patch not saved \(could not open directory 'data\/m\/'/],
].map(([name, work, says]) => ({ name, run: async () => {
  const repo = await freshRepo();
  const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
  const log = [];
  orch.on('log', (e) => log.push(e.text));
  const teardown = orch._teardownRunRoot.bind(orch);
  let checkout, shut;
  orch._teardownRunRoot = async () => {
    checkout = orch.getState().branch.worktreeDir;
    shut = join(checkout, 'data', 'm');
    if (name === 'alone') for (const args of [['add', '-A'], ['commit', '-qm', 'the agent\'s own']]) spawnSync('git', args, { cwd: checkout });
    await writeFiles(checkout, { ...work, 'data/m/only-copy.txt': 'the only copy\n' });
    chmodSync(shut, 0o000);
    orch._commitWork = async () => ({ ok: false, step: 'commit', message: 'a hook said no', fromStderr: false });
    return teardown();
  };
  try {
    assert.equal((await orch.run()).status, 'done');
    assert.ok(log.some((t) => says.test(t)), JSON.stringify(log.filter((t) => /retained/i.test(t))));
    assert.ok(!log.some((t) => /nothing uncommitted to save/.test(t)));
    const at = { projectDir: repo, id: orch.getState().id };
    await assert.rejects(discardRetainedWorktrees(at), (e) => e.code === 'SNAPSHOT_FAILED'
      && e.message.endsWith(`: could not open directory 'data/m/': Permission denied. Make it and its folder accessible or delete it in ${checkout}, then try again.`));
    assert.ok(existsSync(join(checkout, '.git')), 'the checkout is whole');
    chmodSync(shut, 0o755);
    const { discarded, patches } = await discardRetainedWorktrees(at);
    assert.deepEqual([discarded, existsSync(checkout)], [true, false]);
    assert.match(readFileSync(patches[0], 'utf8'), /^\+the only copy$/m);
  } finally { if (existsSync(shut)) chmodSync(shut, 0o755); }
} })))));

test('detached: an engine config file of the agent\'s that only Worca\'s exclude line hides: without git\'s answer about it the commit fails, and Apply commits it, not Worca\'s own', async () => {
  const MCP = '.cursor/mcp.json';
  const repo = await freshRepo();
  await checkRows([
    { name: 'where in the repository the checkout is', fails: (args) => args.includes('--show-prefix') },
    { name: 'where the exclude file is', fails: (args) => args.includes('--git-path') },
    { name: 'what the index has', fails: (args) => args[0] === 'ls-files' && args.at(-1).endsWith(MCP) },
    { name: 'what hides it', fails: (args) => args.includes('check-ignore') && args.includes(MCP) },
    { name: 'its staging', fails: (args) => args[0] === 'add' && args.includes('-f') },
    { name: 'no git call, but the checkout could not be opened to rescue a skill' },
    { name: 'and the agent had staged everything, what Worca hides too', staged: true },
  ].map(({ name, fails, staged }) => ({ name, run: () => withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const [teardown, git, rescue] = ['_teardownRunRoot', '_git', '_rescueMounts'].map((m) => orch[m].bind(orch));
    let checkout;
    orch._teardownRunRoot = async () => {
      checkout = orch.getState().branch.worktreeDir;
      writeProjectFiles('cursor', checkout, { '.cursor/cli.json': '{}\n', [MCP]: '{}\n' });
      await writeFiles(checkout, { [MCP]: 'the agent\'s\n' });
      if (staged) assert.equal(spawnSync('git', ['-C', checkout, 'add', '-A', '-f']).status, 0);
      let left = fails ? 1 : 0;
      orch._git = (args, o) => (left && fails(args) ? (left--, Promise.resolve({ ok: false, code: -1, stdout: '', stderr: 'spawn git EMFILE' })) : git(args, o));
      if (!fails) orch._rescueMounts = (...args) => withUnopenable((n) => n === basename(checkout), () => rescue(...args));
      await teardown();
      assert.equal(left, 0, 'git was asked');
    };
    assert.equal((await orch.run()).status, 'done');
    const { id, branch } = orch.getState();
    assert.match(branch.commitFailed?.message ?? '', fails ? /^spawn git EMFILE$/ : /cannot be opened \(EMFILE\)$/);
    assert.equal(readFileSync(join(checkout, MCP), 'utf8'), 'the agent\'s\n');
    const out = await applyRetainedWork({ projectDir: repo, id });
    assert.deepEqual([out.applied.length, out.failed], [1, []]);
    assert.deepEqual(treeOf(repo, branch.feature).filter((p) => p.startsWith('.cursor')), [MCP]);
  }) })));
});

test('detached: Apply to branch after that commits the run\'s files and none of Worca\'s: a skill of the person\'s stays off the branch, what an agent changed in it is rescued', async () => {
  const repo = await freshRepo();
  await writeFiles(repo, { '.claude/skills/local/SKILL.md': 'the person\'s own\n' });   // not committed: the run mounts it
  const SKILL = join('.claude', 'skills', 'local', 'SKILL.md');
  const COULD_NOT = /^what an agent changed in \S*\.claude\S*skills\S*local could not be saved$/;
  await checkRows([
    { name: 'it could not be opened at all' },
    { name: 'it could not be opened when the changed skill was to be rescued, and then it could', only: '_rescueMounts', edit: 'IMPROVED\n' },
    { name: 'the agent had staged everything, what Worca hides too', edit: 'IMPROVED\n', staged: true },
    { name: 'only the folder of the skills could not be opened', edit: 'IMPROVED\n', shut: 'skills', why: COULD_NOT },
    { name: 'only the skill could not be listed', edit: 'IMPROVED\n', shut: 'local', call: 'readdir', why: COULD_NOT },
    { name: 'an agent had broken run.json, which names it too', edit: 'IMPROVED\n', after: ({ runRoot }) => writeFileSync(join(runRoot, 'run.json'), 'not json') },
    { name: 'the agent had staged the skill, and it was changed once more since', edit: 'IMPROVED\n', staged: true, after: ({ skill }) => writeFileSync(skill, 'AGAIN\n'), kept: 'AGAIN\n' },
  ].map(({ name, only = '_teardownRunRoot', edit, staged, shut, call, why = /cannot be opened \(EMFILE\)$/, after: then = () => {}, kept = edit ?? null }) => ({ name, run: () => withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    let checkout;
    const closed = orch[only].bind(orch);
    orch[only] = (...args) => withUnopenable((n) => n === (shut ?? basename(checkout)), () => closed(...args), { call });
    const teardown = orch._teardownRunRoot.bind(orch);
    orch._teardownRunRoot = () => {
      checkout = orch.getState().branch.worktreeDir;
      writeFileSync(join(checkout, 'agent-work.txt'), 'the only copy\n');
      if (edit) writeFileSync(join(checkout, SKILL), edit);
      if (staged) assert.equal(spawnSync('git', ['-C', checkout, 'add', '-A', '-f']).status, 0);
      return teardown();
    };
    assert.equal((await orch.run()).status, 'done');
    const { id, branch, pipelineDir } = orch.getState();
    assert.match(readPipelineForResume(id).state.branch.commitFailed?.message ?? '', why);
    then({ runRoot: join(worcaHome(), 'runs', id), skill: join(checkout, SKILL) });
    const apply = () => applyRetainedWork({ projectDir: repo, id });
    const early = await withUnopenable((n) => n === 'skills', apply);
    assert.deepEqual([early.applied, early.failed.map((f) => [f.step, COULD_NOT.test(f.message)]), existsSync(checkout)], [[], [['status', true]], true], 'too early');
    if (edit) {
      renameSync(pipelineDir, `${pipelineDir}-away`);
      const lost = await apply();
      renameSync(`${pipelineDir}-away`, pipelineDir);
      assert.deepEqual([lost.applied, lost.failed.map((f) => f.step), existsSync(checkout)], [[], ['status'], true], 'no run folder to save the change in');
    }
    const out = await apply();
    assert.deepEqual([out.applied.length, out.failed, existsSync(checkout)], [1, [], false]);
    const files = spawnSync('git', ['-C', repo, 'ls-tree', '-r', '--name-only', branch.feature], { encoding: 'utf8' }).stdout.trim().split('\n');
    assert.deepEqual(files.filter((f) => f.startsWith('.claude') || f === 'agent-work.txt'), ['agent-work.txt']);
    assert.equal(await readFile(join(pipelineDir, 'stray', projectKey(repo), SKILL), 'utf8').catch(() => null), kept);
    assert.equal(out.warnings.filter((w) => w.includes('mounted skill `local`')).length, kept ? 1 : 0, JSON.stringify(out.warnings));
    await writeFiles(checkout, { 'server.log': 'x\n' });
    assert.deepEqual(await uncommittedCheckoutsOf(findPipelineRowById(id)), [], 'what is written there now is no work of the run');
  }) })));
});

test('detached: a skill of the person\'s that an agent staged and then changed again does not go on the branch either', async () => {
  const repo = await freshRepo();
  await writeFiles(repo, { '.claude/skills/local/SKILL.md': 'the person\'s own\n' });
  await withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const teardown = orch._teardownRunRoot.bind(orch);
    orch._teardownRunRoot = async () => {
      const checkout = orch.getState().branch.worktreeDir;
      await writeFiles(checkout, { 'agent-work.txt': 'x\n', '.claude/skills/local/SKILL.md': 'IMPROVED\n' });
      assert.equal(spawnSync('git', ['-C', checkout, 'add', '-A', '-f']).status, 0);
      await writeFiles(checkout, { '.claude/skills/local/SKILL.md': 'AGAIN\n' });
      return teardown();
    };
    await orch.run();
    const { branch, pipelineDir } = orch.getState();
    assert.equal(branch.commitFailed, undefined);
    const files = spawnSync('git', ['-C', repo, 'ls-tree', '-r', '--name-only', branch.feature], { encoding: 'utf8' }).stdout.trim().split('\n');
    assert.deepEqual(files.filter((f) => f.startsWith('.claude') || f === 'agent-work.txt'), ['agent-work.txt']);
    assert.equal(readFileSync(join(pipelineDir, 'stray', projectKey(repo), '.claude', 'skills', 'local', 'SKILL.md'), 'utf8'), 'AGAIN\n');
  });
});

test('detached: a commit that failed for another reason: Apply commits what the agent put where a skill of Worca\'s was', { skip: process.platform === 'win32' }, async () => {
  const repo = await freshRepo();
  await writeFiles(repo, { '.claude/skills/local/SKILL.md': 'the person\'s own\n' });
  await withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const teardown = orch._teardownRunRoot.bind(orch);
    orch._teardownRunRoot = async () => {
      const checkout = orch.getState().branch.worktreeDir;
      rmSync(join(checkout, '.claude', 'skills'), { recursive: true });
      await writeFiles(checkout, { 'skills/local/SKILL.md': 'the agent\'s\n' });
      symlinkSync(join('..', 'skills'), join(checkout, '.claude', 'skills'));
      spawnSync('git', ['-C', repo, 'config', 'commit.gpgsign', 'true']); spawnSync('git', ['-C', repo, 'config', 'gpg.program', 'false']);
      return teardown();
    };
    await orch.run();
    const { id, branch } = orch.getState();
    assert.deepEqual([branch.commitFailed?.step, branch.commitFailed?.mountsLeft], ['commit', undefined]);
    spawnSync('git', ['-C', repo, 'config', 'commit.gpgsign', 'false']);
    assert.equal((await applyRetainedWork({ projectDir: repo, id })).applied.length, 1);
    const files = spawnSync('git', ['-C', repo, 'ls-tree', '-r', '--name-only', branch.feature], { encoding: 'utf8' }).stdout.trim().split('\n');
    assert.deepEqual(files.filter((f) => f.includes('skills')), ['.claude/skills', 'skills/local/SKILL.md']);
  });
});

test('detached: a file at the run root that cannot be copied for now keeps the run root, and the next sweep takes both', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const teardown = orch._teardownRunRoot.bind(orch);
    const root = () => join(worcaHome(), 'runs', orch.getState().id);
    orch._teardownRunRoot = () => {
      writeFileSync(join(root(), 'oops-notes.md'), '# valuable notes\n');
      return withUnopenable((name) => name === 'oops-notes.md', teardown, { call: 'open' });
    };
    await orch.run();
    assert.equal(readFileSync(join(root(), 'oops-notes.md'), 'utf8'), '# valuable notes\n');
    assert.equal(existsSync(orch.getState().branch.worktreeDir), false, 'the checkout went: its work is committed');
    await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
    assert.equal(existsSync(root()), false);
    assert.equal(readFileSync(join(orch.getState().pipelineDir, 'stray', 'oops-notes.md'), 'utf8'), '# valuable notes\n');
  });
});

// #411: a long project path shortens the checkout's folder name (checkoutNameIn), which is then not the project's key.
test('a checkout with a shortened folder name is still the run\'s own: a changed mounted skill is rescued and no warning is given', { skip: process.platform === 'win32' }, async () => {
  const base = realpathSync(mkdtempSync('/tmp/wrt-')); created.push(base);   // the suite's own tmp is too long: nothing is cut there
  const repo = join(base, 'a-project-with-a-longer-name');
  await mkdir(repo);
  await templateRepo('rrt-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, into: repo });
  await writeFiles(repo, { '.claude/skills/local/SKILL.md': '---\nname: local\n---\nbody\n' });   // not committed: the run mounts it
  await withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const warnings = [];
    orch.on('log', (e) => { if (e.level === 'warn') warnings.push(e.text); });
    const teardown = orch._teardownRunRoot.bind(orch);
    orch._teardownRunRoot = async () => {
      const checkout = orch.getState().branch.worktreeDir;
      assert.notEqual(basename(checkout), projectKey(repo), 'the name was cut');
      writeFileSync(join(checkout, '.claude', 'skills', 'local', 'SKILL.md'), 'IMPROVED\n');
      return teardown();
    };
    await orch.run();
    assert.equal(await readFile(join(orch.getState().pipelineDir, 'stray', projectKey(repo), '.claude', 'skills', 'local', 'SKILL.md'), 'utf8').catch((err) => err.code), 'IMPROVED\n');
    assert.deepEqual(warnings.filter((w) => /not the run's own folder/.test(w)), []);
  });
});

test('a checkout swapped for a link to another repository before the teardown: nothing is committed there', { skip: process.platform === 'win32' }, async () => {
  const [repo, other] = [await freshRepo(), await freshRepo('worca-cc-rrt-other-')];
  await writeFiles(other, { 'theirs.txt': 'not committed yet' });
  const headOf = () => spawnSync('git', ['-C', other, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout;
  const head = headOf();
  await withMode('detached', async () => {
    const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const teardown = orch._teardownRunRoot.bind(orch);
    orch._teardownRunRoot = async () => {
      const checkout = orch.getState().branch.worktreeDir;
      renameSync(checkout, `${checkout}-moved`);
      symlinkSync(other, checkout);
      return teardown();
    };
    await orch.run();
  });
  assert.deepEqual([headOf(), await readFile(join(other, 'theirs.txt'), 'utf8')], [head, 'not committed yet']);
});

test('detached: §8.20 — an edit INSIDE the CLAUDE.md fence is rescued, never committed, never lost', async () => {
  const repo = await freshRepo();
  const real = await tmp('worca-cc-rrt-real3-');
  await mkdir(join(real, 'deploy'), { recursive: true });
  await writeFile(join(real, 'deploy', 'SKILL.md'), 'original skill body\n');
  await writeFile(join(real, '.env'), 'SECRET=1\n');
  await writeFile(join(repo, 'CLAUDE.md'), '# project memory\n');
  spawnSync('git', ['-C', repo, 'add', '-A']);
  spawnSync('git', ['-C', repo, 'commit', '-qm', 'add memory']);

  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    const planted = plantAfterAssembly(orch, (s) => {
      const runRoot = join(worcaHome(), 'runs', s.id);
      const wt = s.branch.worktreeDir;
      return plantInjected({ runRoot, worktreeDir: wt, key: projectKey(repo), pipelineId: s.id, realSkillDir: real })
        .then(async (info) => {
          orch.injectedPaths = (await readRunManifest(runRoot)).injectedPaths;
          // The agent edits INSIDE the fence and, separately, the user's own section.
          await writeFile(
            join(wt, info.claudeRel),
            `# project memory\n\nMY OWN EDIT\n\n${claudeMdFenceBegin(s.id)}\nAGENT EDITED THE FENCE\n${CLAUDE_MD_FENCE_END}\n`,
          );
          return info;
        });
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const info = await planted();
    const pdir = orch.getState().pipelineDir;
    const rescued = await readFile(join(pdir, 'stray', projectKey(repo), info.claudeRel), 'utf8');
    assert.match(rescued, /AGENT EDITED THE FENCE/, 'the fence-internal edit is rescued');
    const feature = orch.getState().branch.feature;
    const committed = showFile(repo, feature, 'CLAUDE.md');
    assert.doesNotMatch(committed, /AGENT EDITED THE FENCE/, 'the fence body never reaches the commit');
    assert.doesNotMatch(committed, /worca-cc:context/, 'no fence markers in the commit');
    // The agent's LEGITIMATE edit to the tracked file IS committed — the whole reason
    // claudeMdSection is never in the pathspec exclusion set.
    assert.match(committed, /MY OWN EDIT/, "the agent's own CLAUDE.md edit is committed");
  });
});

// ── detached partial-setup containment ───────────────────────────────────────

test('detached: one member failing createWorktree PAUSES the run — the run root is KEPT, and the resume replays the setup', async () => {
  const a = await freshRepo('worca-cc-rrt-a-');
  const b = await freshRepo('worca-cc-rrt-b-');
  const ws = workspaceOpts([a, b], { branch: { source: 'main', feature: 'collide' } });
  // Pre-occupy member b's feature branch in a separate live worktree so its
  // createWorktree throws the M2 "already checked out" error mid-setup.
  const bSlug = b.split('/').filter(Boolean).pop().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const bFeature = `collide-${bSlug}`.slice(0, 80);
  const squatDir = join(b, 'squatter');
  const add = spawnSync('git', ['-C', b, 'worktree', 'add', '-b', bFeature, '--', squatDir, 'main']);
  assert.equal(add.status, 0, `precondition: squat b's feature branch: ${add.stderr}`);

  await withMode('detached', async () => {
    const orch = createOrchestrator({ ...ws, prompt: 'x', auto: true, claude: { mock: true } });
    const res = await orch.run();
    assert.equal(res.status, 'paused', JSON.stringify(res));
    assert.equal(res.reason, 'error');
    assert.match(res.detail, /already checked out/);
    const id = orch.getState().id;
    const reposBase = join(worcaHome(), 'runs', id, 'repos');
    // A pause never tears down: whichever member DID get a checkout keeps it, and the
    // run root with it — that is what the resume replays INTO.
    assert.ok(existsSync(reposBase), `the checkout under ${reposBase} is kept for the resume`);
    assert.ok(existsSync(join(worcaHome(), 'runs', id)), 'the run root is kept too');
    const saved = readPipelineForResume(id);
    assert.equal(saved.row.status, 'paused');
    assert.equal(saved.resumePoint.setupIncomplete, true);

    // Free b's branch, then resume: the replay re-attaches a and creates b, and the
    // finished run reclaims the whole run root exactly as a fresh run would.
    assert.equal(spawnSync('git', ['-C', b, 'worktree', 'remove', '--force', squatDir]).status, 0);
    const orch2 = createOrchestrator({ ...ws, auto: true, claude: { mock: true }, resume: saved });
    const res2 = await orch2.resume();
    assert.equal(res2.status, 'done', JSON.stringify(res2));
    assert.ok(!existsSync(join(worcaHome(), 'runs', id)), 'the run root is reclaimed on done');
    // a's branch is still KEPT (only the disposable checkout goes).
    assert.ok(branchList(a).some((x) => x.startsWith('collide-')), "member a's branch is kept");
  });
});

// ── legacy delegation (the rollback guard) ───────────────────────────────────

test('legacy (pinned): _teardownRunRoot delegates verbatim — worktree removed, branch kept, no run root', async () => {
  const repo = await freshRepo();
  await withMode('legacy', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const st = orch.getState();
    assert.ok(!existsSync(st.branch.worktreeDir), 'the legacy checkout is removed');
    assert.equal(st.branch.worktreeRemoved, true);
    assert.equal(st.branch.branchKept, true);
    assert.ok(branchList(repo).includes(st.branch.feature), 'the branch is kept');
    assert.ok(!existsSync(join(worcaHome(), 'runs', st.id)), 'a legacy run never makes a run root');
    // No stray/ artifact dir is created when there is no run root to scan.
    assert.ok(!existsSync(join(st.pipelineDir, 'stray')), 'no stray dir on a legacy run');
    assert.ok(!existsSync(join(st.pipelineDir, 'run.json')), 'no manifest copy on a legacy run');
    assert.ok(!treeOf(repo, st.branch.feature).some((p) => p.startsWith('.claude/')), 'legacy: the memory mount is excluded from the commit');
  });
});

test('legacy: a failed teardown commit survives a DB round trip and keeps the checkout', async () => {
  const repo = await freshRepo();
  await withMode('legacy', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    const commitArgvs = [];
    const realGit = orch._git.bind(orch);
    orch._git = (args, opts) => {
      const msgAt = args.indexOf('-m');
      if (args.includes('commit') && msgAt >= 0 && String(args[msgAt + 1] || '').startsWith('worca:')) {
        commitArgvs.push(args);
        return Promise.resolve({ ok: false, code: 1, stdout: '', stderr: 'legacy commit failure' });
      }
      return realGit(args, opts);
    };
    const res = await orch.run();
    assert.equal(res.status, 'done');
    const st = orch.getState();
    assert.ok(existsSync(st.branch.worktreeDir));
    const saved = await readPipelineByKey(projectKey(repo), st.id);
    assert.equal(saved.state.branch.commitFailed.code, 'commit_failed');
    assert.equal(saved.state.branch.commitFailed.step, 'commit');
    assert.equal(saved.state.branch.worktreeRemoved, false);
    // §8.8: the hooks-bypass retry is gated on the MODE, not on the exclusion set. A legacy run
    // now carries one exclusion pathspec (the memory mount), and must STILL keep its verbatim,
    // hooks-enabled commit — it never even ATTEMPTS a core.hooksPath= retry. (Asserting on the
    // log alone would not catch a wrong gate here: this spy fails the retry too, and the
    // 'hooks BYPASSED' line is only written when the retry SUCCEEDS.)
    assert.ok(commitArgvs.length >= 1, 'the forced failure was reached');
    assert.ok(!commitArgvs.some((a) => a.some((x) => String(x).startsWith('core.hooksPath='))),
      `legacy never retries with hooks bypassed: ${JSON.stringify(commitArgvs)}`);
    const log = await readFile(join(st.pipelineDir, RUN_LOG_FILE), 'utf8');
    assert.equal(/hooks BYPASSED/.test(log), false);
  });
});

test('detached: a hook-failing commit is retried with hooks bypassed even on the default workflow (no skill mount) — the gate is the mode, not the exclusion set', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    const realGit = orch._git.bind(orch);
    orch._git = (args, opts) => {
      const msgAt = args.indexOf('-m');
      const isWorcaCommit = args.includes('commit') && msgAt >= 0 && String(args[msgAt + 1] || '').startsWith('worca:');
      if (isWorcaCommit && !args.some((a) => String(a).startsWith('core.hooksPath='))) {
        return Promise.resolve({ ok: false, code: 1, stdout: '', stderr: 'pre-commit hook failed' });
      }
      return realGit(args, opts);
    };
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const st = orch.getState();
    assert.match(String(st.branch.commit), /^[0-9a-f]{40}$/, 'the bypassed retry produced the commit');
    const log = await readFile(join(st.pipelineDir, RUN_LOG_FILE), 'utf8');
    assert.match(log, /retried the commit with hooks BYPASSED/);
    assert.match(log, /retried with hooks bypassed/);
    assert.ok(treeOf(repo, st.branch.feature).includes('src/feature.mjs'), 'the agent work reached the kept branch');
  });
});

/** Plant a git lock (`index.lock` by default) aged `ageMs` — what a git killed mid-write leaves behind. */
async function plantGitLock(repo, ageMs, name = 'index.lock') {
  const lock = join(repo, '.git', name);
  await writeFile(lock, '');
  const t = (Date.now() - ageMs) / 1000;
  await utimes(lock, t, t);
  return lock;
}

test('the end-of-run commit leaves the paths a test try keeps out as they are, and takes nothing else of the project\'s out of the branch', async () => {
  const repo = await freshRepo();
  await writeFiles(repo, { '.gitignore': 'both.txt\n', 'both.txt': 'ignored, and in the project\n', 'setup.txt': 'before\n' });
  for (const args of [['add', '-A', '-f'], ['commit', '-qm', 'files']]) assert.equal(spawnSync('git', ['-C', repo, ...args]).status, 0);
  await writeFiles(repo, { 'setup.txt': 'what the setup made\n', 'work.txt': 'x\n' });
  const orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' } });
  const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' }, undefined, { excludePathspecs: [':(exclude,literal)setup.txt'] });
  assert.equal(res.committed, true, JSON.stringify(res));
  assert.deepEqual(['both.txt', 'setup.txt', 'work.txt'].filter((f) => treeOf(repo, 'main').includes(f)), ['both.txt', 'setup.txt', 'work.txt']);
  assert.equal(spawnSync('git', ['-C', repo, 'show', 'main:setup.txt'], { encoding: 'utf8' }).stdout, 'before\n');
});

test('git locks: a stale index or branch ref lock left by a killed git is removed and the commit goes through; a fresh one is left alone', async () => {
  await checkRows([
    { name: 'a stale index.lock left by a killed git is removed and the commit goes through', run: async () => {
      const repo = await freshRepo();
      await writeFile(join(repo, 'feature.mjs'), 'export {};\n');
      const lock = await plantGitLock(repo, STALE_INDEX_LOCK_MS + 60_000);
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.committed, true);
      assert.equal(existsSync(lock), false);
      assert.ok(treeOf(repo, 'main').includes('feature.mjs'));
    } },
    { name: 'a stale refs/heads/main.lock left by a killed git is removed and the end-of-run commit goes through', run: async () => {
      const repo = await freshRepo();
      await writeFile(join(repo, 'feature.mjs'), 'export {};\n');
      const lock = await plantGitLock(repo, STALE_INDEX_LOCK_MS + 60_000, 'refs/heads/main.lock');
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      const warnings = [];
      orch._recordRunWarning = async (text) => { warnings.push(text); };
      const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.committed, true);
      assert.equal(existsSync(lock), false);
      assert.ok(treeOf(repo, 'main').includes('feature.mjs'));
      assert.equal(warnings.length, 1, JSON.stringify(warnings));
      assert.match(warnings[0], /^removed a stale git branch ref lock \(\d+ min old, left by a killed git process\): /);
      assert.ok(warnings[0].endsWith(`: ${lock}`), warnings[0]);
    } },
    { name: 'a run warning names every lock it removed (a git commit killed while it updated the branch)', run: async () => {
      const repo = await freshRepo();
      await writeFile(join(repo, 'feature.mjs'), 'export {};\n');
      const locks = [];
      for (const name of ['index.lock', 'HEAD.lock', 'refs/heads/main.lock']) {
        locks.push(await plantGitLock(repo, STALE_INDEX_LOCK_MS + 60_000, name));
      }
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      const warnings = [];
      orch._recordRunWarning = async (text) => { warnings.push(text); };
      const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.committed, true);
      assert.deepEqual(locks.filter((p) => existsSync(p)), []);
      assert.deepEqual(warnings.map((w) => w.match(/^removed a stale git (.+?) lock \(\d+ min old, left by a killed git process\): (.+)$/)?.slice(1)),
        [['index', locks[0]], ['HEAD', locks[1]], ['branch ref', locks[2]]]);
    } },
    { name: 'a fresh index.lock is left alone: a live git may own it', run: async () => {
      const repo = await freshRepo();
      await writeFile(join(repo, 'feature.mjs'), 'export {};\n');
      const lock = await plantGitLock(repo, 1_000);
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' });
      assert.equal(res.ok, false);
      assert.equal(res.step, 'add');
      assert.equal(existsSync(lock), true);
    } },
    { name: 'a fresh refs/heads/main.lock is left alone (another worktree\'s live commit may hold it) and the commit fails as before', run: async () => {
      const repo = await freshRepo();
      await writeFile(join(repo, 'feature.mjs'), 'export {};\n');
      const lock = await plantGitLock(repo, 1_000, 'refs/heads/main.lock');
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' });
      assert.equal(res.ok, false);
      assert.equal(res.step, 'commit');
      assert.equal(existsSync(lock), true);
      assert.equal(treeOf(repo, 'main').includes('feature.mjs'), false);
    } },
  ]);
});

test('per-step staging clears a stale index.lock and records a run warning', async () => {
  const repo = await freshRepo();
  await writeFile(join(repo, 'feature.mjs'), 'export {};\n');
  const lock = await plantGitLock(repo, STALE_INDEX_LOCK_MS + 60_000);
  const orch = createOrchestrator({
    projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
  });
  orch.workDirs = new Map([['k', repo]]);
  const warnings = [];
  orch._recordRunWarning = async (text) => { warnings.push(text); };
  await orch._stageWorkingTree();
  assert.equal(existsSync(lock), false);
  assert.match(spawnSync('git', ['-C', repo, 'diff', '--name-only'], { encoding: 'utf8' }).stdout, /feature\.mjs/,
    'the new file is intent-to-added, so the reviewer diff sees it');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /removed a stale git index lock/);
});

test('a worktree that vanished mid-run is not retained (nothing to retain)', async () => {
  const repo = await freshRepo();
  const orch = createOrchestrator({
    projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
  });
  const res = await orch._commitWork({ worktreeDir: join(repo, 'no-such-dir'), branch: 'worca/x' });
  assert.equal(res.ok, true, 'missing checkout is the clean no-op, not a retention trigger');
  assert.equal(res.committed, false);
});

test('_recordCommitFailure: synthesizes a branch record when none exists, and the retention stamp is durable in the DB before it returns', async () => {
  await checkRows([
    { name: 'a commit failure with no branch record synthesizes one so retention is machine-readable', run: async () => {
      const repo = await freshRepo();
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      orch.state.branch = null; // the abnormal row shape F6 describes
      const kept = await orch._recordCommitFailure(
        { ok: false, step: 'commit', message: 'hook failed' },
        { info: { worktreeDir: join(repo, 'wt'), branch: 'worca/x' }, branchRecord: null },
      );
      assert.equal(kept, true);
      assert.equal(orch.state.branch.commitFailed.code, 'commit_failed');
      assert.equal(orch.state.branch.worktreeDir, join(repo, 'wt'));
      assert.equal(orch.state.branch.worktreeRemoved, false);
    } },
    { name: 'the retention stamp is durable in the DB before _recordCommitFailure returns', run: async () => {
      const repo = await freshRepo();
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      orch.state.id = 'rcf00001'; // writeState keys its UPSERT on state.id
      orch.state.branch = { feature: 'worca/x', worktreeDir: join(repo, 'wt') };
      const kept = await orch._recordCommitFailure(
        { ok: false, step: 'commit', message: 'hook failed' },
        { info: { worktreeDir: join(repo, 'wt'), branch: 'worca/x' }, branchRecord: orch.state.branch },
      );
      assert.equal(kept, true);
      const persisted = await readPipelineByKey(projectKey(repo), 'rcf00001');
      assert.equal(persisted.state.branch.commitFailed.code, 'commit_failed',
        'the row is durable before any caller-side persist runs');
    } },
  ]);
});

test('detached workspace: the rules copy sits at <runRoot>/.claude/rules/worca (never a stray, goes with the run root); the writable copy sits under the pipeline dir', async () => {
  const a = await freshRepo('worca-cc-rrt-a-'); const b = await freshRepo('worca-cc-rrt-b-');
  await withMode('detached', async () => {
    let seenRules = null; let seenMount = null;
    const orch = createOrchestrator({ projectDir: a, prompt: 'x', auto: true, claude: { mock: true }, ...workspaceOpts([a, b]) });
    orch.on('state', (s) => { if (!seenRules && s.memoryRules) seenRules = s.memoryRules; if (!seenMount && s.memoryMount) seenMount = s.memoryMount; });   // captured live: the run root is gone after teardown
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const runRoot = join(worcaHome(), 'runs', orch.getState().id);
    assert.equal(seenRules, join(runRoot, '.claude', 'rules', 'worca'));
    assert.equal(seenMount, join(orch.getState().pipelineDir, 'memory'), 'the writable copy is never at the run root');
    assert.ok(!existsSync(runRoot), 'the run root is gone');
    assert.ok(!existsSync(join(orch.getState().pipelineDir, 'stray')), 'the mount was never rescued as a stray (.claude is in the known set)');
    for (const repo of [a, b]) for (const br of branchList(repo).filter((x) => x !== 'main')) assert.ok(!treeOf(repo, br).some((p) => p.startsWith('.claude/')), `${repo}: no mount in the commit`);
  });
});

test('legacy workspace: the scalar mirror is NOT stamped removed while a member is retained', async () => {
  const repo = await freshRepo();
  const orch = createOrchestrator({
    projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
  });
  const info = { worktreeDir: join(repo, 'wt-a'), branch: 'worca/x' };
  orch.branchInfos = new Map([['proj-a', info]]);
  orch.state.branches = { 'proj-a': { feature: 'worca/x', worktreeDir: info.worktreeDir } };
  orch.state.branch = { feature: 'worca/x', worktreeDir: info.worktreeDir }; // the scalar mirror
  orch._commitWork = async () => ({ ok: false, step: 'commit', message: 'x' });
  await orch._teardownWorktreeAll();
  assert.notEqual(orch.state.branch.worktreeRemoved, true,
    'a retained checkout must never be recorded as removed');
  assert.equal(orch.state.branches['proj-a'].commitFailed.code, 'commit_failed');
  assert.equal(orch.state.branches['proj-a'].worktreeRemoved, false);
});

test('legacy workspace: a commit-failed (retained) member is never branch-dropped', async () => {
  const repo = await freshRepo();
  const orch = createOrchestrator({
    projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
  });
  orch.isWorkspace = true;   // a plain field (run-harness.mjs:635), assigned the same way by the test at :835
  const head = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD']).stdout.toString().trim();
  spawnSync('git', ['-C', repo, 'branch', 'worca/keep-me', head]);
  const info = { worktreeDir: join(repo, 'wt-a'), branch: 'worca/keep-me' };
  orch.branchInfos = new Map([['proj-a', info]]);
  orch.state.branches = { 'proj-a': { feature: 'worca/keep-me', worktreeDir: info.worktreeDir, baseSha: head } };
  orch.state.branch = { feature: 'worca/keep-me', worktreeDir: info.worktreeDir };
  orch._commitWork = async () => ({ ok: false, step: 'commit', message: 'x' });
  let dropCalled = false;
  orch._dropUnchangedMemberBranch = async () => { dropCalled = true; return true; };
  await orch._teardownWorktreeAll();
  assert.equal(dropCalled, false, 'retention short-circuits before any drop');
  assert.ok(branchList(repo).includes('worca/keep-me'));
  assert.equal(orch.state.branches['proj-a'].branchKept, true);
  assert.equal(orch.state.branches['proj-a'].branchDeleted, undefined);
});

test('workspace members snapshot to distinct retained-work-<key>.patch files', async () => {
  const repo = await freshRepo();
  const orch = createOrchestrator({
    projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
  });
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'snapkey01', sourceBranch: 'main', featureBranch: 'worca-cc/snapkey01',
  });
  await writeFile(join(wt.worktreeDir, 'w.txt'), 'x\n');
  const dir = tmpDir('worca-snapkey-');
  orch.pipeline = { id: 'snapkey01', dir };
  orch.isWorkspace = true;
  await orch._snapshotRetained({ worktreeDir: wt.worktreeDir }, 'proj-0000abcd');
  assert.ok(existsSync(join(dir, 'retained-work-proj-0000abcd.patch')),
    'member patches must not collide on one filename');
});

// ── Run on the source branch (branch.sameAsSource) ───────────────────────────
const git = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).stdout.trim();
/** A same-branch run whose "agent" also writes agent-output.txt into the worktree once it exists. */
function sameRun(repo, { source = 'main', onWorktree = null, ...extra } = {}) {
  const orch = createOrchestrator({ projectDir: repo, prompt: 'Add login flow', auto: true, claude: { mock: true },
    branch: { source, sameAsSource: true }, ...extra });
  let wrote = false;
  orch.on('state', (s) => {
    const wt = s.branch?.worktreeDir;
    if (!wrote && wt && existsSync(wt)) { wrote = true; writeFileSync(join(wt, 'agent-output.txt'), 'work\n'); onWorktree?.(); }
  });
  return orch;
}

for (const mode of ['detached', 'legacy']) {
  test(`${mode}: same-branch + main checked out here + clean → main fast-forwarded, hidden branch deleted`, async () => {
    const repo = await freshRepo();
    await withMode(mode, async () => {
      const orch = sameRun(repo);
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const b = orch.getState().branch;
      assert.equal(b.mergeBack.merged, true, JSON.stringify(b.mergeBack));
      assert.equal(git(repo, 'rev-parse', 'main'), b.mergeBack.sha);
      assert.equal(git(repo, 'show', 'main:agent-output.txt'), 'work');
      assert.ok(existsSync(join(repo, 'agent-output.txt')), 'the main checkout itself moved (merge --ff-only)');
      assert.ok(!branchList(repo).includes(b.feature), 'the hidden branch is gone after a successful merge back');
      assert.equal(b.branchKept, false);
    });
  });
}

test('detached: same-branch + dirty main checkout → not merged back, hidden branch kept, user edit untouched', async () => {
  const repo = await freshRepo();
  writeFileSync(join(repo, 'seed.txt'), 'my local edit\n');
  const mainBefore = git(repo, 'rev-parse', 'main');
  await withMode('detached', async () => {
    const orch = sameRun(repo);
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const b = orch.getState().branch;
    assert.deepEqual([b.mergeBack.merged, b.mergeBack.kind], [false, 'dirty']);
    assert.equal(b.branchKept, true);
    assert.equal(git(repo, 'rev-parse', 'main'), mainBefore);
    assert.ok(branchList(repo).includes(b.feature), 'the work stays on the hidden branch');
    assert.equal(git(repo, 'show', `${b.feature}:agent-output.txt`), 'work');
    assert.equal(git(repo, 'diff', '--name-only'), 'seed.txt', 'the user edit is still there');
  });
});

test('detached: same-branch + main moved during the run → not merged back (diverged)', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = sameRun(repo, { onWorktree: () => {
      writeFileSync(join(repo, 'mate.txt'), 'x\n'); git(repo, 'add', 'mate.txt'); git(repo, 'commit', '-qm', 'moved');
    } });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const b = orch.getState().branch;
    assert.deepEqual([b.mergeBack.merged, b.mergeBack.kind], [false, 'diverged']);
    assert.ok(branchList(repo).includes(b.feature));
  });
});

test('detached: same-branch + main checked out in ANOTHER worktree → in-use, and the record names that worktree for the banner', async () => {
  const repo = await freshRepo();
  git(repo, 'checkout', '-q', '-b', 'elsewhere');
  const other = `${repo}-other`;
  git(repo, 'worktree', 'add', '-q', other, 'main');
  await withMode('detached', async () => {
    const orch = sameRun(repo);
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const b = orch.getState().branch;
    assert.deepEqual([b.mergeBack.merged, b.mergeBack.kind], [false, 'in-use']);
    assert.equal(b.mergeBack.paths.length, 1);
    assert.equal(realpathSync(b.mergeBack.paths[0]), realpathSync(other));
    assert.ok(branchList(repo).includes(b.feature));
  });
});

test("detached: a round's source checked out in Worca's own checkout of the run before → merged back there, the checkout shows the work", async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    // Round 1: a run on its own feature branch, then Check out (the person tries it locally).
    const first = createOrchestrator({ projectDir: repo, prompt: 'Add login flow', auto: true, claude: { mock: true }, branch: { source: 'main' } });
    const r1 = await first.run();
    assert.equal(r1.status, 'done', JSON.stringify(r1));
    const feature = first.getState().branch.feature;
    const { members: [co] } = await checkoutRun({ id: first.getState().id });
    assert.equal(git(co.worktreeDir, 'rev-parse', '--abbrev-ref', 'HEAD'), feature);
    // Round 2 runs on that feature branch and merges back into it.
    const orch = sameRun(repo, { source: feature });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const b = orch.getState().branch;
    assert.equal(b.mergeBack.merged, true, JSON.stringify(b.mergeBack));
    assert.equal(b.mergeBack.holder, first.getState().id);
    assert.equal(git(repo, 'rev-parse', feature), b.mergeBack.sha);
    assert.equal(readFileSync(join(co.worktreeDir, 'agent-output.txt'), 'utf8'), 'work\n', 'the checkout moved with its branch');
    assert.ok(!branchList(repo).includes(b.feature), 'the hidden branch is gone after the merge back');
  });
});

test('detached: same-branch + main checked out nowhere → update-ref; the project checkout is untouched', async () => {
  const repo = await freshRepo();
  git(repo, 'checkout', '-q', '-b', 'elsewhere');
  await withMode('detached', async () => {
    const orch = sameRun(repo);
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    assert.equal(orch.getState().branch.mergeBack.merged, true);
    assert.equal(git(repo, 'show', 'main:agent-output.txt'), 'work');
    assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'elsewhere');
    assert.ok(!existsSync(join(repo, 'agent-output.txt')));
  });
});

test('detached: same-branch + stopped → never merged back, hidden branch kept with the partial work', async () => {
  const repo = await freshRepo();
  const mainBefore = git(repo, 'rev-parse', 'main');
  await withMode('detached', async () => {
    const orch = sameRun(repo);
    let asked = false;
    orch.on('state', (s) => { if (!asked && s.branch?.feature) { asked = true; orch.stop(); } });
    const res = await orch.run();
    assert.equal(res.status, 'stopped', JSON.stringify(res));
    const b = orch.getState().branch;
    assert.deepEqual([b.mergeBack.merged, b.mergeBack.kind], [false, 'not-done']);
    assert.equal(git(repo, 'rev-parse', 'main'), mainBefore);
    assert.ok(branchList(repo).includes(b.feature));
  });
});

test('detached: same-branch + stopped before any commit → nothing to merge: no warning, empty hidden branch deleted', async () => {
  const repo = await freshRepo();
  const mainBefore = git(repo, 'rev-parse', 'main');
  await withMode('detached', async () => {
    // No agent output: stopped as soon as the worktree exists, so the hidden branch is the source's own tip.
    const orch = createOrchestrator({ projectDir: repo, prompt: 'Add login flow', auto: true, claude: { mock: true },
      branch: { source: 'main', sameAsSource: true } });
    let asked = false;
    orch.on('state', (s) => { if (!asked && s.branch?.feature) { asked = true; orch.stop(); } });
    const res = await orch.run();
    assert.equal(res.status, 'stopped', JSON.stringify(res));
    const b = orch.getState().branch;
    assert.equal(b.mergeBack.merged, true, `nothing was left behind, so no "not merged back": ${JSON.stringify(b.mergeBack)}`);
    assert.equal(b.mergeBack.commits, 0);
    assert.equal(git(repo, 'rev-parse', 'main'), mainBefore, 'the source is untouched');
    assert.ok(!branchList(repo).includes(b.feature), 'the empty hidden branch is deleted');
  });
});

test('detached workspace: same-branch → every member fast-forwards ITS OWN source; no suffixed branch remains', async () => {
  const a = await freshRepo('worca-cc-rrt-wsa-');
  const b = await freshRepo('worca-cc-rrt-wsb-');
  git(b, 'branch', '-m', 'main', 'dev');                 // member b's source is dev
  await withMode('detached', async () => {
    const opts = workspaceOpts([a, b], { branch: { source: 'main', sameAsSource: true } });
    opts.workspace.projects = opts.workspace.projects.map((p) => (p.projectDir === b ? { ...p, branch: { source: 'dev' } } : p));
    const orch = createOrchestrator({ projectDir: a, prompt: 'x', auto: true, claude: { mock: true }, ...opts });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    for (const rec of Object.values(orch.getState().branches)) {
      assert.equal(rec.sameAsSource, true);
      assert.equal(rec.mergeBack.merged, true, JSON.stringify(rec.mergeBack));
    }
    assert.deepEqual(branchList(a).filter((x) => x.startsWith('worca-cc/')), []);
    assert.deepEqual(branchList(b).filter((x) => x.startsWith('worca-cc/')), []);
    assert.ok(branchList(b).includes('dev'));
  });
});

// ── C14: a single-project run whose branch never moved leaves no branch (07-3) ─────────────────

/** task → planner → End: the mock planner writes only into the plan store, never into the checkout. */
const PLAN_ONLY = {
  id: 'wf_rrt_plan_only', name: 'RRT plan only', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 200, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_end', port: 'result' } },
  ],
};
let planOnlySaved = null;
const planOnly = async (repo, extra = {}) => {
  planOnlySaved ||= writeGraphWorkflow(PLAN_ONLY);
  await planOnlySaved;
  return createOrchestrator({ projectDir: repo, workflowId: PLAN_ONLY.id, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' }, ...extra });
};
const auditOf = (id) => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(id).map((r) => r.text);
const savedBranch = (id) => JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch);

async function expectDropped(orch, repo) {
  const st = orch.getState();
  const feature = st.branch.feature;
  assert.ok(feature, 'the run had a branch');
  assert.ok(!branchList(repo).includes(feature), 'the empty branch is gone');
  assert.equal(st.branch.branchKept, false);
  assert.equal(st.branch.branchDeleted?.reason, 'unchanged');
  assert.equal(savedBranch(st.id).branchKept, false, 'the row says so too');
  assert.equal(savedBranch(st.id).branchDeleted?.reason, 'unchanged');
  assert.ok(auditOf(st.id).some((l) => l.includes(`(deleted branch \`${feature}\`; no changes)`)), auditOf(st.id).join('\n'));
}

test('detached: a single-project run that changed nothing drops its branch', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = await planOnly(repo);
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    await expectDropped(orch, repo);
    assert.equal(orch.getState().branch.worktreeRemoved, true);
  });
});

test('legacy: a single-project run that changed nothing drops its branch too', async () => {
  const repo = await freshRepo();
  await withMode('legacy', async () => {
    const orch = await planOnly(repo);
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    await expectDropped(orch, repo);
    assert.ok(!existsSync(orch.getState().branch.worktreeDir), 'the legacy checkout is removed');
  });
});

test('a run that changed nothing on a reused branch keeps it', () => checkRows([false, true].map((unknownStart) => ({ name: unknownStart ? 'no record of where it began' : 'as it is', run: async () => {
  const repo = await freshRepo();
  git(repo, 'branch', 'worca/existing', 'main');
  await withMode('detached', async () => {
    let orch = null;
    const producer = (ctx) => { if (unknownStart) delete orch.state.branch.startHead; return runAgentExecution(ctx); };
    orch = await planOnly(repo, { branch: { source: 'main', feature: 'worca/existing' }, runners: { producer } });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const st = orch.getState();
    assert.equal(st.branch.feature, 'worca/existing');
    assert.ok(branchList(repo).includes('worca/existing'), 'a branch this run did not create is never dropped');
    assert.equal(st.branch.branchKept, true);
    assert.equal(st.branch.branchDeleted, undefined);
    assert.equal(savedBranch(st.id).startHead === undefined, unknownStart, 'precondition');
    assert.equal(savedBranch(st.id).tipSha, undefined, 'the run did not leave the branch there: it found it so');
  });
} }))));

test('a run whose agent made the commit itself: the record says where the run leaves its branch, in both layouts', async () => {
  await checkRows(['detached', 'legacy'].map((mode) => ({ name: mode, run: async () => {
    const repo = await freshRepo();
    await withMode(mode, async () => {
      let tip = null;
      const producer = async (ctx) => { git(ctx.projectDir, 'commit', '-q', '--allow-empty', '-m', 'by the agent'); tip = git(ctx.projectDir, 'rev-parse', 'HEAD'); return runAgentExecution(ctx); };
      const orch = await planOnly(repo, { runners: { producer } });
      assert.equal((await orch.run()).status, 'done');
      const br = savedBranch(orch.getState().id);
      assert.deepEqual([br.tipSha, git(repo, 'rev-parse', br.feature), br.commit], [tip, tip, undefined]);
    });
  } })));
});

test('Archive takes the branch of a paused run with it when only its agent made commits, and never a commit of a person', async () => {
  const commitIn = (dir, m) => git(dir, 'commit', '-q', '--allow-empty', '-m', m);
  const subject = (dir, branch) => git(dir, 'log', '-1', '--format=%s', branch, '--');
  let atWork = null;   // what the row says of the branch while the agent works
  let others = 0;
  /** One go of the run: the agent makes a commit or none, and the run pauses, or goes to its end. */
  const go = async (repo, { commits = true, ends = false, before = () => {}, ...opts }) => {
    let orch = null;
    const producer = (ctx) => {
      before(orch);
      if (commits) commitIn(ctx.projectDir, 'by the agent');
      atWork = JSON.stringify(savedBranch(orch.state.id));
      if (ends) return runAgentExecution(ctx);
      queueMicrotask(() => orch.pause());
      return new Promise((_, rej) => { ctx.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }); });
    };
    orch = await planOnly(repo, { runners: { producer }, ...opts });
    assert.equal((await (opts.resume ? orch.resume() : orch.run())).status, ends ? 'done' : 'paused');
    return orch.getState();
  };
  const person = ({ branch }) => { commitIn(branch.worktreeDir, 'by a person'); };
  const goesOn = (opts) => ({ id }, repo) => go(repo, { ...opts, resume: readPipelineForResume(id) });
  const stops = async ({ id }, repo) => { assert.equal((await (await planOnly(repo, { resume: readPipelineForResume(id) })).stopPaused()).status, 'stopped'); };
  /** The server died while the agent was at work, not the pause that `go` made. */
  const cutShort = ({ id }) => { getDb().prepare("UPDATE pipelines SET status = 'interrupted', branch = ? WHERE id = ?").run(atWork, id); };
  const own = (repo) => { git(repo, 'switch', '-q', '-c', 'mine'); commitIn(repo, 'by a person'); git(repo, 'switch', '-q', 'main'); };
  /** A run of the project that is archived, and left `feature` where it is now. */
  const leftBy = (repo, id, feature) => {
    seedPipelineRow({ id, projectKey: projectKey(repo), status: 'done', branch: { source: 'main', feature, tipSha: git(repo, 'rev-parse', feature) } });
    getDb().prepare("UPDATE pipelines SET archived_at = 'x' WHERE id = ?").run(id);
  };
  const otherRun = ({ branch }, repo) => { commitIn(branch.worktreeDir, 'by another run'); leftBy(repo, `other${++others}`, branch.feature); };
  /** An earlier run of the project ended on `mine`; the run of the row goes on from there. */
  let earlierId = null;
  const earlier = (repo) => { own(repo); earlierId = `early${++others}`; leftBy(repo, earlierId, 'mine'); };
  const updateBranch = async ({ branch }, repo) => {
    const archivedAt = (at) => getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(at, earlierId);
    archivedAt(null);
    commitIn(repo, 'main goes on');
    await updateRunBranch({ id: earlierId, isLive: () => false, isFinishing: () => false });
    assert.equal(git(repo, 'log', '-1', '--format=%P', branch.feature).split(' ').length, 2, 'precondition: merged');
    archivedAt('x');
  };
  let readable = null;
  const unreadable = ({ branch }, repo) => {
    const ref = join(repo, '.git/refs/heads', branch.feature); const text = readFileSync(ref);
    writeFileSync(ref, 'not a commit\n');
    readable = () => writeFileSync(ref, text);
  };
  const rows = [
    { name: 'paused' },
    { name: 'paused, legacy', mode: 'legacy' },
    { name: 'paused, and the record has only the commit that its branch was made from', first: { before: (orch) => { delete orch.state.branch.startHead; } } },
    { name: 'paused twice, with a commit each time', then: [goesOn({})] },
    { name: 'cut short, and went on to its end', then: [cutShort, goesOn({ commits: false, ends: true })] },
    { name: 'paused, cut short after another commit, and went on to its end', then: [goesOn({}), cutShort, goesOn({ commits: false, ends: true })] },
    { name: 'paused, cut short with nothing new, and paused again after another commit', then: [goesOn({ commits: false }), cutShort, goesOn({})] },
    { name: 'paused, another run moved the branch, and it went on to its end', then: [otherRun, goesOn({ ends: true })] },
    { name: 'paused on the branch of an earlier run, Update branch on that run\'s page, and it went on to its end', before: earlier, first: { branch: { source: 'main', feature: 'mine' } }, then: [updateBranch, goesOn({ ends: true })] },
    { name: 'paused, another run moved the branch, and it paused again', then: [otherRun, goesOn({})], kept: true },
    { name: 'cut short', then: [cutShort], kept: true },
    { name: 'paused, a person, paused again', then: [person, goesOn({ commits: false })], kept: true },
    { name: 'paused with nothing done, a person, paused again after a commit of the agent', first: { commits: false }, then: [person, goesOn({})], kept: true },
    { name: 'paused, a person, went on to its end', then: [person, goesOn({ ends: true })], kept: true },
    { name: 'paused, a person, stopped', then: [person, stops], kept: true },
    { name: 'paused, a person, went on, cut short, went on to its end', then: [person, goesOn({}), cutShort, goesOn({ commits: false, ends: true })], kept: true },
    { name: 'paused, a person, and git could not say where the branch is when it went on to its end', then: [person, unreadable, goesOn({ commits: false, ends: true, before: () => readable() })], kept: true },
    { name: 'cut short, a person, paused', then: [cutShort, person, goesOn({ commits: false })], kept: true },
    { name: 'paused, on a branch with a commit of a person', before: own, first: { branch: { source: 'main', feature: 'mine' } }, kept: true },
    { name: 'the same, and an earlier run had ended on that branch', before: earlier, first: { branch: { source: 'main', feature: 'mine' } }, kept: true },
  ];
  await checkRows([...rows.map(({ name, mode = 'detached', before, first = {}, then = [], kept = false }) => ({ name, run: async () => {
    const repo = await freshRepo();
    await before?.(repo);
    await withMode(mode, async () => {
      const run = await go(repo, first);
      for (const step of then) await step(run, repo);
      const { feature } = run.branch;
      const { warnings } = await archivePipeline({ key: projectKey(repo), id: run.id });
      assert.deepEqual([branchList(repo).includes(feature), warnings.length], [kept, kept ? 1 : 0], JSON.stringify(warnings));
      if (kept) assert.match(warnings[0], /^kept .*Worca cannot tell whether a person made some of them/);
    });
  } })), { name: 'workspace', run: () => withMode('detached', async () => {
    const { id, at, orch } = await pausedWorkspace('detached', [[await freshRepo(), 'git'], [await freshRepo(), 'git']], { work: (dir) => commitIn(dir, 'by the agent') });
    commitIn(at[1].worktreeDir, 'by a person');
    const { warnings } = await archivePipeline({ workspaceKey: orch.opts.workspace.key, id });
    assert.deepEqual(at.map((m) => subject(m.dir, m.feature)), ['', 'by a person']);
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
  }) }]);
});

test('a stopped run that changed nothing drops its branch', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = await planOnly(repo);
    const res = await stopAt(orch, afterStarts(1));
    assert.equal(res.status, 'stopped', JSON.stringify(res));
    await expectDropped(orch, repo);
  });
});

// ── S29 / C18: a run whose agents all say writesProject: false commits nothing (07-3) ──────────────────────────────

const SHAPER_COPY = {
  ...GRAPH_SHAPER_WORKFLOW, id: 'wf_rrt_shaper_copy', name: 'RRT Shaper copy',
  // Δ2: a user-layer agent with a built-in's key is skipped as shadowing it, so the copy names its own key.
  nodes: GRAPH_SHAPER_WORKFLOW.nodes.map((n) => (n.id === 'n_sweep' ? { ...n, key: 'planSweepCopy' } : n)),
};
let shaperSaved = null;
async function saveShaperGraphs() {
  shaperSaved ||= (async () => {
    await writeGraphWorkflow(GRAPH_SHAPER_WORKFLOW);
    // A user-layer copy of planSweep WITHOUT the key (Δ2): <worcaHome>/agents.
    const dir = join(worcaHome(), 'agents');
    await mkdir(dir, { recursive: true });
    const meta = JSON.parse(await readFile(new URL('../agents/planSweep.meta.json', import.meta.url), 'utf8'));
    delete meta.writesProject;
    await writeFile(join(dir, 'planSweepCopy.meta.json'),
      JSON.stringify({ ...meta, key: 'planSweepCopy', displayName: 'Sweep copy', agentFile: 'planSweepCopy.md' }, null, 2), 'utf8');
    await writeFile(join(dir, 'planSweepCopy.md'), await readFile(new URL('../agents/worca-cc-plan-sweep.md', import.meta.url), 'utf8'), 'utf8');
    await writeGraphWorkflow(SHAPER_COPY);
  })();
  await shaperSaved;
}
const PR_READY = { open: 'ready', slices: 'each', scope: 'project', source: { open: 'project', slices: 'default' } };
/** Δ6: the runner acts only on n_sweep: it writes src/x.js into the checkout, then runs the step as the mock does. */
const sweepWritesX = async (ctx) => {
  if (ctx.node?.id === 'n_sweep') {
    await mkdir(join(ctx.projectDir, 'src'), { recursive: true });
    await writeFile(join(ctx.projectDir, 'src', 'x.js'), 'export const x = 1;\n', 'utf8');
  }
  return runAgentExecution(ctx);
};
const shaperRun = async (repo, { workflowId = GRAPH_SHAPER_WORKFLOW.id, producer = null, ...extra } = {}) => {
  await saveShaperGraphs();
  return createOrchestrator({ projectDir: repo, workflowId, prompt: 'Team accounts: roles, invites, billing.', auto: true,
    claude: { mock: true }, branch: { source: 'main' }, ...(producer ? { runners: { producer } } : {}), ...extra });
};

test('a run of agents that do not write the project, one of which wrote `src/x.js`: nothing is committed, the checkout is kept, the audit names the file, no pull request opens', { timeout: 120000 }, async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = await shaperRun(repo, { producer: sweepWritesX, prAuto: PR_READY });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const st = orch.getState();
    const feature = st.branch.feature;
    assert.equal(st.branch.commitFailed?.code, 'not_written', `commitFailed: ${JSON.stringify(st.branch.commitFailed ?? null)}`);
    assert.equal(st.branch.worktreeRemoved, false, 'Δ4: the kept checkout is never stamped removed');
    assert.ok(existsSync(join(st.branch.worktreeDir, 'src', 'x.js')), 'the checkout still holds src/x.js');
    assert.ok(branchList(repo).includes(feature), 'the kept checkout holds the branch');
    assert.equal(git(repo, 'rev-list', '--count', `main..${feature}`), '0', 'the branch has no commit ahead of main');
    const audit = auditOf(st.id);
    assert.ok(audit.includes('This run\'s steps do not change the project. 1 changed file was left uncommitted: src/x.js'), audit.join('\n'));
    const manifest = JSON.parse(await readFile(join(st.pipelineDir, 'run.json'), 'utf8'));
    assert.equal(manifest.retain?.reason, 'commit_failed', 'Δ4: not_written lives only in commitFailed.code');
    const opened = [];
    const fin = createPrAutoFinisher({ openRunPrs: async (id, o) => { opened.push({ id, ...o }); return { ok: true, url: 'https://x/pull/1', prs: [] }; } });
    await fin.afterSettled({ ...st, projectDir: repo, target: 'project' });
    assert.deepEqual(opened, [], 'no pull request opens');
    assert.equal(readRunPrAuto(st.id).outcome?.reason, `the run committed no work on ${feature}`);
  });
});

test('the same graph with one agent that does not declare it commits as today', { timeout: 120000 }, async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = await shaperRun(repo, { workflowId: SHAPER_COPY.id, producer: sweepWritesX });
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const st = orch.getState();
    assert.equal(st.stepper.graph.nodes.find((n) => n.id === 'n_sweep').key, 'planSweepCopy', 'the copy ran');
    assert.equal(st.branch.commitFailed, undefined, 'no retention is recorded');
    assert.ok(treeOf(repo, st.branch.feature).includes('src/x.js'), 'src/x.js is committed on the branch');
    assert.equal(st.branch.branchKept, true);
    assert.ok(!existsSync(join(worcaHome(), 'runs', st.id)), 'the run root is removed');
  });
});

// 07-3 C18.7: the changed-file list, on a real checkout, with a stub harness whose `_git` runs git itself.
const listChanged = (cwd, opts) => RunHarness.prototype._changedProjectFiles.call({
  _git: async (args, o) => {
    const r = spawnSync('git', args, { cwd: o.cwd, encoding: 'utf8' });
    return { ok: r.status === 0, code: r.status, stdout: r.stdout, stderr: r.stderr };
  },
  _addableExcludes: async (ex) => ex,
}, cwd, opts);

test('_changedProjectFiles: never Worca\'s engine config or the mounts; a rename counts once, by its new path, staged or not; null off git', async () => {
  const repo = await freshRepo();
  await mkdir(join(repo, '.gemini'), { recursive: true });
  await writeFile(join(repo, '.gemini', 'settings.json'), '{}\n');
  await mkdir(join(repo, 'mnt'), { recursive: true });
  await writeFile(join(repo, 'mnt', 'note.md'), 'mounted\n');
  await mkdir(join(repo, 'src'), { recursive: true });
  await writeFile(join(repo, 'src', 'y.js'), 'y\n');
  assert.deepEqual(await listChanged(repo, { excludePathspecs: [':(exclude)mnt'], unstagePaths: ['.gemini/settings.json'] }), ['src/y.js']);
  const renamed = await freshRepo();
  await writeFile(join(renamed, 'a.txt'), 'a file long enough for git to see it as renamed\n');
  git(renamed, 'add', 'a.txt');
  git(renamed, 'commit', '-qm', 'a');
  git(renamed, 'mv', 'a.txt', 'b.txt');
  assert.deepEqual(await listChanged(renamed, {}), ['b.txt'], 'a staged rename (R )');
  git(renamed, 'reset', '-q');
  git(renamed, 'add', '-N', 'b.txt');
  assert.deepEqual(await listChanged(renamed, {}), ['b.txt'], 'an unstaged rename ( R): its original path is no entry of its own');
  assert.equal(await listChanged(await tmp('worca-cc-rrt-nogit-'), {}), null);
});

test('a run of agents that do not write the project whose git status fails: kept as a status failure, never not_written, the branch stays', { timeout: 120000 }, async () => {
  const repo = await freshRepo();
  const real = RunHarness.prototype._changedProjectFiles;
  RunHarness.prototype._changedProjectFiles = async () => null;
  try {
    await withMode('detached', async () => {
      const orch = await shaperRun(repo, { producer: sweepWritesX });
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      assert.equal(st.branch.commitFailed?.step, 'status', JSON.stringify(st.branch.commitFailed ?? null));
      assert.notEqual(st.branch.commitFailed?.code, 'not_written');
      assert.equal(st.branch.branchDeleted, undefined);
      assert.ok(branchList(repo).includes(st.branch.feature), 'the branch stays');
    });
  } finally {
    RunHarness.prototype._changedProjectFiles = real;
  }
});

test('a run of agents that do not write the project and changed nothing: no retention, the branch is dropped', { timeout: 120000 }, async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = await shaperRun(repo);
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    const st = orch.getState();
    assert.equal(st.branch.commitFailed, undefined, 'the memory mount and the other mounts do not count');
    await expectDropped(orch, repo);
    assert.ok(!existsSync(join(worcaHome(), 'runs', st.id)), 'no run root is kept');
    const manifest = JSON.parse(await readFile(join(st.pipelineDir, 'run.json'), 'utf8'));
    assert.equal(manifest.retain ?? null, null);
  });
});

/** task → testWriter → End: a build step whose mock writes only into the run store, never into the checkout. */
const BUILD_NOOP = {
  id: 'wf_rrt_build_noop', name: 'RRT build noop', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_test', kind: 'agent', key: 'testWriter', x: 200, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_test', port: 'plan' } },
    { id: 'w2', from: { node: 'n_test', port: 'tests' }, to: { node: 'n_end', port: 'result' } },
  ],
};
let buildNoopSaved = null;
const buildNoop = async (repo, extra = {}) => {
  buildNoopSaved ||= writeGraphWorkflow(BUILD_NOOP);
  await buildNoopSaved;
  return createOrchestrator({ projectDir: repo, workflowId: BUILD_NOOP.id, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' }, ...extra });
};
const savedOutcome = (id) => JSON.parse(getDb().prepare('SELECT outcome FROM pipelines WHERE id = ?').get(id).outcome || '{}');

for (const mode of ['detached', 'legacy']) {
  test(`${mode}: a build run that commits nothing stays done and records nothingChanged`, async () => {
    const repo = await freshRepo();
    await withMode(mode, async () => {
      const orch = await buildNoop(repo);
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      assert.equal(st.branch.branchDeleted?.reason, 'unchanged');
      assert.equal(st.nothingChanged, true);
      assert.equal(savedOutcome(st.id).nothingChanged, true, 'saved on the row');
    });
  });
}

for (const mode of ['detached', 'legacy']) {
  test(`${mode}: a plan-only run that commits nothing stays done, records no nothingChanged, and a Run after it starts`, async () => {
    const repo = await freshRepo();
    await withMode(mode, async () => {
      const orch = await planOnly(repo);
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      assert.equal(st.branch.branchDeleted?.reason, 'unchanged');
      assert.equal(st.nothingChanged, undefined);
      assert.equal('nothingChanged' in savedOutcome(st.id), false);
      assert.equal(predecessorState({ kind: 'pipeline', id: st.id }, { now: Date.now() }).state, 'ok');
    });
  });
}

test('a stopped build run never records nothingChanged', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = await buildNoop(repo);
    const res = await stopAt(orch, afterStarts(1));
    assert.equal(res.status, 'stopped', JSON.stringify(res));
    assert.equal(orch.getState().nothingChanged, undefined);
  });
});

test('a paused run that goes on or is stopped asks for the branches of all its members at once: with a slow git nobody waits for one after the other', async () => {
  const members = [];
  for (const key of ['a', 'b', 'c']) members.push([key, { projectDir: await templateRepo('tips', { branch: 'main' }), rec: { baseSha: '1'.repeat(40) } }]);
  const by = new Map(members);
  const host = { branchInfos: new Map(members.map(([key]) => [key, { branch: 'main' }])), memberByKey: by, _diffBaseRecord: (key) => by.get(key).rec };
  const answered = [];
  await gitCalls(() => checkBranchTips(host, {}), { before: () => answered.push(members.filter(([, m]) => m.rec.movedOutside).length) });
  assert.deepEqual([answered, members.map(([, m]) => m.rec.movedOutside)], [[0, 0, 0], ['maybe', 'maybe', 'maybe']]);
});
