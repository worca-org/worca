import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir, readFile, realpath, utimes } from 'node:fs/promises';
import { existsSync, writeFileSync, readFileSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { findPipelineRowById, readPipelineForResume, readPipelineByKey } from '../src/core/artifacts.mjs';
import { uncommittedCheckoutsOf } from '../src/core/checkout.mjs';
import { readRunManifest, updateRunManifest, claudeMdFenceBegin, CLAUDE_MD_FENCE_END } from '../src/core/run-manifest.mjs';
import { STALE_INDEX_LOCK_MS } from '../src/core/git-lock.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { getDb } from '../src/core/db.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { pausingOnce } from './helpers/orchestrator-runners.mjs';
import { withUnopenable } from './helpers/fs-gate.mjs';

useTempHome(after);

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))));

async function tmp(prefix = 'worca-cc-rrt-') {
  const dir = tmpDir(prefix);
  created.push(dir);
  return realpath(dir);
}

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
function treeOf(dir, branch) {
  return spawnSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', branch])
    .stdout.toString().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}
function showFile(dir, branch, path) {
  const r = spawnSync('git', ['-C', dir, 'show', `${branch}:${path}`]);
  return r.status === 0 ? r.stdout.toString() : null;
}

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
before(() => writeGraphWorkflow(PLAN_ONLY));
const planOnly = (repo, extra = {}) => createOrchestrator({
  projectDir: repo, workflowId: PLAN_ONLY.id, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' }, ...extra });

test('detached: a completed run removes <worcaHome>/runs/<id>, copies run.json to the pipeline dir first, and rescues an unexpected run-root file to stray/ with a warning', async () => {
  const repo = await freshRepo();
  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });
    let liveRunRoot = null;
    orch.on('state', (s) => { if (!liveRunRoot && s.branch?.worktreeDir) liveRunRoot = join(worcaHome(), 'runs', s.id); });
    let planted = false;
    orch.on('state', (s) => {
      if (planted || !s.branch?.worktreeDir) return;
      const runRoot = join(worcaHome(), 'runs', s.id);
      if (!existsSync(runRoot)) return;
      planted = true;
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
        const feature = orch.getState().branch.feature;
        assert.ok(branchList(repo).includes(feature), 'the feature branch is KEPT');
        assert.ok(treeOf(repo, feature).includes('src/feature.mjs'), 'the agent work was committed');
      } },
      { name: 'detached: an unexpected file at the run root is copied to <pipelineDir>/stray/ with a warning', run: async () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(planted, 'precondition: a stray was planted at the run root');
        assert.equal(await readFile(join(pdir, 'stray', 'oops-notes.md'), 'utf8'), '# valuable notes\n');
        assert.equal(await readFile(join(pdir, 'stray', 'scratch', 'deep.txt'), 'utf8'), 'deep\n');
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

test('detached: a failed teardown commit retains the worktree + run root and persists the reason', async () => {
  const repo = await freshRepo();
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
    assert.equal(liveManifest.retain.members[0].worktreeDir, st.branch.worktreeDir);
    const durableManifest = JSON.parse(await readFile(join(st.pipelineDir, 'run.json'), 'utf8'));
    assert.equal(durableManifest.retain.reason, 'commit_failed', 'retain is written before the durable copy');
    const patchText = await readFile(join(st.pipelineDir, 'retained-work.patch'), 'utf8');
    assert.match(patchText, /diff --git/, 'a durable patch exists the moment work is retained');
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
    assert.ok(existsSync(join(runRoot, 'run.json')), 'the live manifest is still there');
    assert.ok(existsSync(orch1.getState().branch.worktreeDir), 'the checkout we resume into survives');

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

test('a teardown that throws: run, resume and stopping a paused run all still end', async () => {
  const dir = await freshRepo();
  let thrown = 0;
  const boom = async () => { thrown += 1; throw new Error('git exploded mid-merge'); };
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
    const orch1 = planOnly(dir, { runners: p.runners });
    p.bind(orch1);
    assert.equal((await orch1.run()).status, 'paused');
    return { saved: readPipelineForResume(orch1.state.id), p };
  };
  await withMode('detached', async () => {
    await checkRows([
      { name: 'run(): the run ends done', run: async () => {
        const orch = planOnly(dir);
        orch._teardownRunRoot = boom;
        const res = await orch.run();
        assert.equal(res.status, 'done', JSON.stringify(res));
      } },
      { name: 'resume(): the resumed run ends done', run: async () => {
        const { saved, p } = await pausedRun();
        const orch2 = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: p.runners, resume: saved });
        p.bind(orch2);
        orch2._teardownRunRoot = boom;
        const res = await orch2.resume();
        assert.equal(res.status, 'done', JSON.stringify(res));
      } },
      { name: 'stopPaused(): the stop settles', run: async () => {
        const { saved, p } = await pausedRun();
        const stopper = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: p.runners, resume: saved });
        stopper._teardownRunRoot = boom;
        const res = await stopper.stopPaused('local');
        assert.equal(res.status, 'stopped', JSON.stringify(res));
      } },
    ]);
    assert.equal(thrown, 3);
  });
});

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

async function plantInjected({ runRoot, worktreeDir, key, pipelineId, realSkillDir }) {
  const skillRel = join('.claude', 'skills', 'deploy');
  await mkdir(join(worktreeDir, skillRel), { recursive: true });
  await writeFile(join(worktreeDir, skillRel, 'SKILL.md'), 'original skill body\n');

  const linkRel = '.env';
  await writeFile(join(worktreeDir, linkRel), 'SECRET=1\n');

  const claudeRel = 'CLAUDE.md';
  const fenceBody = 'generated worca-cc context\n';
  await writeFile(
    join(worktreeDir, claudeRel),
    `# project memory\n\n${claudeMdFenceBegin(pipelineId)}\n${fenceBody}${CLAUDE_MD_FENCE_END}\n`,
  );
  const sectionSource = join(realSkillDir, 'section.md');
  await writeFile(sectionSource, fenceBody);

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

function plantAfterAssembly(orch, build) {
  let planted = null;
  orch.on('state', (s) => {
    if (planted || !orch.runContext || !s.branch?.worktreeDir || !existsSync(s.branch.worktreeDir)) return;
    planted = build(s);
  });
  return () => planted;
}

test('detached: per-member order — mounts/fence never reach the commit and are gone before removeWorktree', async () => {
  const repo = await freshRepo();
  const real = await tmp('worca-cc-rrt-real-');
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
    let seenWorktree = null;
    const planted = plantAfterAssembly(orch, (s) => {
      const runRoot = join(worcaHome(), 'runs', s.id);
      seenWorktree = s.branch.worktreeDir;
      return plantInjected({
        runRoot, worktreeDir: s.branch.worktreeDir, key: projectKey(repo),
        pipelineId: s.id, realSkillDir: real,
      }).then(async (info) => {
        orch.injectedPaths = (await readRunManifest(runRoot)).injectedPaths;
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
    assert.ok(!tree.some((p) => p.startsWith('.claude/')), `no mount in the commit: ${tree.join(',')}`);
    assert.ok(!tree.includes('.env'), 'no linkPaths entry in the commit');
    assert.ok(tree.includes('CLAUDE.md'), 'the tracked CLAUDE.md is still committed');
    const committedMemory = showFile(repo, feature, 'CLAUDE.md');
    assert.doesNotMatch(committedMemory, /worca-cc:context:begin/, 'the fence was stripped BEFORE the commit');
    assert.doesNotMatch(committedMemory, /generated worca-cc context/, 'the generated body is not committed');
    assert.match(committedMemory, /# project memory/, 'the user content is untouched');
    assert.equal(showFile(repo, feature, 'agent.txt'), 'real work\n');
    assert.ok(!existsSync(seenWorktree), 'the checkout was removed after the injected paths');
    assert.ok(!existsSync(join(worcaHome(), 'runs', orch.getState().id)), 'the run root is gone');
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
    const planted = plantAfterAssembly(orch, (s) => {
      const runRoot = join(worcaHome(), 'runs', s.id);
      const wt = s.branch.worktreeDir;
      return plantInjected({ runRoot, worktreeDir: wt, key: projectKey(repo), pipelineId: s.id, realSkillDir: real })
        .then(async (info) => {
          orch.injectedPaths = (await readRunManifest(runRoot)).injectedPaths;
          await writeFile(join(wt, info.skillRel, 'SKILL.md'), 'IMPROVED skill body\n');
          await writeFile(join(wt, info.skillRel, 'extra.md'), 'a brand new file\n');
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
    assert.ok(!existsSync(join(pdir, 'stray', projectKey(repo), info.linkRel)),
      'kind:link is exempt — it is write-through by design');
  });
});

test('a checkout swapped for a link before the teardown: nothing behind the link is rescued or removed, and the run says so', { skip: process.platform === 'win32' }, async () => {
  const theirs = { '.claude/skills/deploy/SKILL.md': 'theirs', 'data/worca.db': 'theirs' };
  for (const [mode, swapped] of [['detached', 'checkout'], ['detached', 'repos'], ['legacy', 'checkout']]) {
    const label = `${mode}/${swapped}`;
    const repo = await freshRepo();
    await writeFiles(repo, { '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nbody\n' });
    const victim = await tmp('worca-cc-rrt-victim-');
    await withMode(mode, async () => {
      const orch = planOnly(repo);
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
      assert.equal(orch.getState().branch.workSettled, undefined, `${label}: nobody looked at the work in the run's own checkout`);
    });
  }
});

test('a checkout that cannot be opened at the end of the run is a failed commit: the checkout, the work in it and the branch stay', async () => {
  for (const mode of ['detached', 'legacy']) {
    const repo = await freshRepo();
    await withMode(mode, async () => {
      const orch = planOnly(repo);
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
      assert.ok(branchList(repo).includes(branch.feature), `${mode}: the branch is kept`);
      if (mode === 'detached') assert.equal((await readRunManifest(join(worcaHome(), 'runs', orch.getState().id))).retain?.reason, 'commit_failed');
    });
  }
});

test('a checkout swapped for a link to another repository before the teardown: nothing is committed there', { skip: process.platform === 'win32' }, async () => {
  const [repo, other] = [await freshRepo(), await freshRepo('worca-cc-rrt-other-')];
  await writeFiles(other, { 'theirs.txt': 'not committed yet' });
  const headOf = () => spawnSync('git', ['-C', other, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout;
  const head = headOf();
  await withMode('detached', async () => {
    const orch = planOnly(repo);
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
    assert.ok(treeOf(repo, st.branch.feature).includes('src/feature.mjs'), 'the agent work reached the kept branch');
  });
});

async function finishedWith(repo, files) {
  const orch = planOnly(repo);
  let wrote = false;
  orch.on('state', ({ branch }) => {
    if (wrote || !branch?.worktreeDir || !existsSync(branch.worktreeDir)) return;
    wrote = true;
    for (const [name, text] of Object.entries(files)) writeFileSync(join(branch.worktreeDir, name), text);
  });
  assert.equal((await orch.run()).status, 'done');
  return { orch, tree: treeOf(repo, orch.getState().branch.feature) };
}

test('a temporary file never reaches the branch, and a copy of it stays with the run', async () => {
  const repo = templateRepo('rrt-marked', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n', 'theirs.worcatmp.js': 'old\n' }, into: await tmp() });
  const { orch, tree } = await finishedWith(repo, { 'cart.js': 'the work\n', 'theirs.worcatmp.js': 'new\n', 'cart.worcatmp.test.js': 'a check\n' });
  const { branch, pipelineDir } = orch.getState();
  assert.deepEqual(tree, ['cart.js', 'seed.txt', 'theirs.worcatmp.js'], 'a file the project already has stays');
  assert.equal(showFile(repo, branch.feature, 'theirs.worcatmp.js'), 'new\n');
  const patch = readFileSync(join(pipelineDir, 'working-tests.patch'), 'utf8');
  assert.deepEqual([...patch.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]), ['cart.worcatmp.test.js']);
  const { warnings } = JSON.parse(readFileSync(join(pipelineDir, 'run.json'), 'utf8'));
  assert.match(warnings.join('\n'), /`theirs\.worcatmp\.js`/, 'the diff leaves the change out, so a warning names it');
});

test('leaving temporary files out loses no work beside them, also when the project ignores a folder Worca put files in', async () => {
  const repo = templateRepo('rrt-ignores', { branch: 'main', user: true, files: { '.gitignore': '.claude/\n' }, into: await tmp() });
  const { orch, tree } = await finishedWith(repo, { 'cart.js': 'the work\n', 'cart.worcatmp.test.js': 'a check\n' });
  assert.ok(Object.values(orch.injectedPaths)[0].some((e) => e.path.startsWith('.claude/')), 'Worca put files under .claude/');
  assert.deepEqual(tree, ['.gitignore', 'cart.js']);
});

async function plantGitLock(repo, ageMs, name = 'index.lock') {
  const lock = join(repo, '.git', name);
  await writeFile(lock, '');
  const t = (Date.now() - ageMs) / 1000;
  await utimes(lock, t, t);
  return lock;
}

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
      const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.committed, true);
      assert.equal(existsSync(lock), false);
      assert.ok(treeOf(repo, 'main').includes('feature.mjs'));
    } },
    { name: 'every lock of a git commit killed while it updated the branch goes', run: async () => {
      const repo = await freshRepo();
      await writeFile(join(repo, 'feature.mjs'), 'export {};\n');
      const locks = [];
      for (const name of ['index.lock', 'HEAD.lock', 'refs/heads/main.lock']) {
        locks.push(await plantGitLock(repo, STALE_INDEX_LOCK_MS + 60_000, name));
      }
      const orch = createOrchestrator({
        projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      });
      const res = await orch._commitWork({ worktreeDir: repo, branch: 'main' });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.committed, true);
      assert.deepEqual(locks.filter((p) => existsSync(p)), []);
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

const git = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).stdout.trim();
function sameRun(repo, { source = 'main', onWorktree = null, ...extra } = {}) {
  const orch = planOnly(repo, { branch: { source, sameAsSource: true }, ...extra });
  let wrote = false;
  orch.on('state', (s) => {
    const wt = s.branch?.worktreeDir;
    if (!wrote && wt && existsSync(wt)) { wrote = true; writeFileSync(join(wt, 'agent-output.txt'), 'work\n'); onWorktree?.(); }
  });
  return orch;
}

test('detached and legacy: same-branch + main checked out here + clean → main fast-forwarded, hidden branch deleted', async () => {
  for (const mode of ['detached', 'legacy']) {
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
  }
});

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

const savedBranch = (id) => JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch);

test('a run that changed nothing on a reused branch keeps it', () => checkRows([false, true].map((unknownStart) => ({ name: unknownStart ? 'no record of where it began' : 'as it is', run: async () => {
  const repo = await freshRepo();
  git(repo, 'branch', 'worca/existing', 'main');
  await withMode('detached', async () => {
    let orch = null;
    const producer = (ctx) => { if (unknownStart) delete orch.state.branch.startHead; return runAgentExecution(ctx); };
    orch = planOnly(repo, { branch: { source: 'main', feature: 'worca/existing' }, runners: { producer } });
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
