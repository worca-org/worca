import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { metaOf, pausedWorkspace, repo } from './helpers/paused-workspace.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { getDb } from '../src/core/db.mjs';
import { _setE2bForTests } from '../src/core/exec-env/e2b-sdk.mjs';
import { GLOBAL_SCOPE, memoryRoot, writeMemory } from '../src/core/memory-store.mjs';

useTempHome(after);
after(() => _setE2bForTests(null));
const noProjectsRoot = tmpDir('worca-cc-reattach-projects-');
const prevEnv = { WORCA_RUN_ROOT: process.env.WORCA_RUN_ROOT, WORCA_PROJECTS_ROOT: process.env.WORCA_PROJECTS_ROOT };
process.env.WORCA_PROJECTS_ROOT = noProjectsRoot;
after(() => { for (const [k, v] of Object.entries(prevEnv)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const treeOf = (dir, ref) => spawnSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', ref], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);

const gone = (id) => assert.deepEqual(
  { ...getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(id) }, { status: 'error', resume_point: null });

test('a resumed workspace whose 2nd checkout is gone ends in error and keeps the others\' work on their branches', async () => {
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'private', 'A private note.\n', { source: 'user' });
  await checkRows(['detached', 'legacy', 'after a step failed'].map((name) => ({ name, run: async () => {
    const broken = name === 'after a step failed';
    const mode = broken ? 'detached' : name;
    const { id, orch, at, meta, resume, runCwd } = await pausedWorkspace(mode, [[repo(), 'git'], [repo(), 'git'], [repo(), 'git']], { broken });
    const [first, second, third] = at;
    writeFileSync(join(first.worktreeDir, 'wip.txt'), 'first\n');
    writeFileSync(join(third.worktreeDir, 'wip.txt'), 'third\n');
    const rules = join(runCwd, '.claude', 'rules', 'worca');
    assert.ok(existsSync(rules), 'the pause keeps the notes copy');
    rmSync(join(rules, '.gitignore'));
    rmSync(second.worktreeDir, { recursive: true, force: true });
    const saved = (file) => readFileSync(join(orch.pipeline.dir, file), 'utf8');
    const before = broken ? JSON.parse(saved('results.json')).perProject[second.key] : null;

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
    if (!broken) return;
    const { summary, perProject } = JSON.parse(saved('results.json'));
    assert.equal(before.summary.filesNew, 1);
    assert.deepEqual(perProject[second.key], { ...before, carriedOver: true }, 'what was measured of the lost checkout stays in the results');
    assert.deepEqual([Object.keys(perProject).sort(), summary.filesNew], [at.map((m) => m.key).sort(), 3]);
    assert.deepEqual(saved('diff-patch.patch').match(/^\+[^+].*$/gm).sort(), [`+# work of ${second.key}`, '+first', '+third'], 'and its patch');
  } })));
});

