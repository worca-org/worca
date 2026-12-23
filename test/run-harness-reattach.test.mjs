// test/run-harness-reattach.test.mjs — a resume that cannot get every checkout back. The run ends as an error either
// way; what must survive is the work in the checkouts that are still there, and the row's own record of the run.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { folder, metaOf, pausedWorkspace, repo } from './helpers/paused-workspace.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { writeProjectFiles } from '../src/core/engines/project-files.mjs';
import { createFakeE2b } from '../src/core/exec-env/e2b-fake.mjs';
import { _setE2bForTests } from '../src/core/exec-env/e2b-sdk.mjs';
import { GLOBAL_SCOPE, memoryRoot, writeMemory } from '../src/core/memory-store.mjs';

useTempHome(after);
after(() => _setE2bForTests(null));
const noProjectsRoot = tmpDir('worca-cc-reattach-projects-');
const prevEnv = { WORCA_RUN_ROOT: process.env.WORCA_RUN_ROOT, WORCA_PROJECTS_ROOT: process.env.WORCA_PROJECTS_ROOT };
process.env.WORCA_PROJECTS_ROOT = noProjectsRoot;
after(() => { for (const [k, v] of Object.entries(prevEnv)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const treeOf = (dir, ref) => spawnSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', ref], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const rootOf = (id) => join(worcaHome(), 'runs', id);

const gone = (id) => assert.deepEqual(
  { ...getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(id) }, { status: 'error', resume_point: null });

test('a resumed workspace whose 2nd checkout is gone ends in error and keeps the others\' work on their branches', async () => {
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'private', 'A private note.\n', { source: 'user' });
  await checkRows(['detached', 'legacy'].map((mode) => ({ name: mode, run: async () => {
    const { id, at, meta, resume, runCwd } = await pausedWorkspace(mode, [[repo(), 'git'], [repo(), 'git'], [repo(), 'git']]);
    const [first, second, third] = at;
    writeFileSync(join(first.worktreeDir, 'wip.txt'), 'first\n');
    writeFileSync(join(third.worktreeDir, 'wip.txt'), 'third\n');
    // Without its own ignore file nothing but the run's own record keeps the notes copy out of a commit.
    const rules = join(runCwd, '.claude', 'rules', 'worca');
    assert.ok(existsSync(rules), 'the pause keeps the notes copy');
    rmSync(join(rules, '.gitignore'));
    rmSync(second.worktreeDir, { recursive: true, force: true });

    const res = await resume().resume();
    assert.deepEqual([res.status, res.error], ['error', `worktree missing: ${second.worktreeDir}; cannot resume`]);
    gone(id);
    for (const m of [first, third]) {
      assert.deepEqual(treeOf(m.dir, m.feature), ['seed.txt', 'wip.txt'], 'the uncommitted work, and no file of Worca\'s own');
      assert.equal(existsSync(m.worktreeDir), false, 'a committed checkout is removed');
    }
    const now = metaOf(id);
    for (const k of ['workspaceId', 'workspaceName', 'workspaceDescription', 'projectKeys', 'projects', 'checkpointRefs', 'runRootMode']) {
      assert.deepEqual(now[k], meta[k], `workspace_meta.${k}`);
    }
    assert.deepEqual(Object.keys(now.branches).sort(), Object.keys(meta.branches).sort());
    assert.equal(now.branches[third.key].worktreeRemoved, true);
  } })));
});

test('a checkout such an end has to keep, because its commit failed, holds the work but no file Worca wrote for an engine', async () => {
  const { id, at: [first, second], resume, runCwd } = await pausedWorkspace('legacy', [[repo(), 'git'], [repo(), 'git']]);
  assert.equal(runCwd, first.worktreeDir, 'the steps ran in the first checkout');
  writeProjectFiles('cursor', runCwd, { '.cursor/cli.json': '{"permissions":{}}' });
  writeFileSync(join(runCwd, 'wip.txt'), 'first\n');
  rmSync(second.worktreeDir, { recursive: true, force: true });
  const orch = resume();
  orch._commitWork = async () => ({ ok: false, step: 'commit', message: 'the disk is full' });
  assert.equal((await orch.resume()).error, `worktree missing: ${second.worktreeDir}; cannot resume`);
  gone(id);
  assert.equal(readFileSync(join(runCwd, 'wip.txt'), 'utf8'), 'first\n');
  assert.equal(existsSync(join(runCwd, '.cursor', 'cli.json')), false);
});

test('a resumed workspace whose git checkout is gone keeps its Folder member\'s copy, with the changes nobody had listed yet', async () => {
  // The primary is the member whose key sorts first, and its checkout is looked for before any member's.
  await checkRows([['the git member is the primary', 'worca-cc-z-'], ['the Folder member is the primary', 'worca-cc-a-']].map(([name, prefix]) => ({ name, run: async () => {
    const f = folder(prefix);
    const { id, at, resume } = await pausedWorkspace('detached', [[repo(), 'git'], [f, 'folder']]);
    const git = at.find((m) => m.worktreeDir); const copied = at.find((m) => m.copyDir);
    assert.equal(at[0], name.startsWith('the git') ? git : copied);
    writeFileSync(join(copied.copyDir, 'new.txt'), 'work so far\n');
    rmSync(git.worktreeDir, { recursive: true, force: true });
    const orch = resume();
    const res = await orch.resume();
    assert.deepEqual([res.status, res.error], ['error', `worktree missing: ${git.worktreeDir}; cannot resume`]);
    gone(id);
    assert.equal(readFileSync(join(copied.copyDir, 'new.txt'), 'utf8'), 'work so far\n', 'the copy stays until it is applied');
    const changes = JSON.parse(readFileSync(join(orch.getState().pipelineDir, 'members', copied.key, 'changes.json'), 'utf8'));
    assert.deepEqual(changes.files.map((x) => `${x.change} ${x.path}`), ['added new.txt']);
    assert.equal(JSON.parse(readFileSync(join(rootOf(id), 'run.json'), 'utf8')).retain.reason, 'folder-apply');
    assert.equal(existsSync(join(f, 'new.txt')), false, 'nothing is applied by itself');
  } })));
});

test('a resume that breaks before its checkouts are back removes none of them, but its MCP file and its sandbox go', async () => {
  const fake = createFakeE2b({ root: tmpDir('worca-cc-reattach-e2b-') });
  _setE2bForTests(fake);
  const broken = async (breakIt) => {
    const run = await pausedWorkspace('detached', [[repo(), 'git'], [repo(), 'git']]);
    for (const m of run.at) writeFileSync(join(m.worktreeDir, 'wip.txt'), 'half done\n');
    const mcp = join(rootOf(run.id), 'mcp.json');
    writeFileSync(mcp, '{"mcpServers":{"s":{"env":{"TOKEN":"secret"}}}}');
    const sandbox = await fake.Sandbox.create('base', {});
    const orch = run.resume();
    orch._savedExecEnv = { kind: 'e2b', sandboxId: sandbox.sandboxId };
    breakIt(orch);
    const res = await orch.resume();
    assert.equal(res.status, 'error', JSON.stringify(res));
    assert.match(res.error, /^broke/);
    for (const m of run.at) assert.equal(readFileSync(join(m.worktreeDir, 'wip.txt'), 'utf8'), 'half done\n', 'the checkout stays');
    assert.equal(existsSync(mcp), false, 'the file holds secrets');
    assert.equal(fake.live.has(sandbox.sandboxId), false, 'the parked sandbox is ended');
    const now = metaOf(run.id);
    for (const k of Object.keys(run.meta)) assert.deepEqual(now[k], run.meta[k], `workspace_meta.${k}`);
  };
  await checkRows([
    { name: 'before the checkouts are read at all', run: () => broken((o) => { o._resolveGuardrails = async () => { throw new Error('broke at the guardrails'); }; }) },
    { name: 'with some of them back', run: () => broken((o) => { o._reconcileDiffBases = async () => { throw new Error('broke late'); }; }) },
  ]);
});
