import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { projectKey } from '../src/core/store.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { checkoutNameIn } from '../src/core/worktree.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { posix } from './helpers/posix-path.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { recordGit } from './helpers/git-record.mjs';

useTempHome(after);

const _prevRunRootMode = process.env.WORCA_RUN_ROOT;
beforeEach(() => { process.env.WORCA_RUN_ROOT = 'legacy'; });
after(() => {
  if (_prevRunRootMode === undefined) delete process.env.WORCA_RUN_ROOT;
  else process.env.WORCA_RUN_ROOT = _prevRunRootMode;
});

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

const git = recordGit();
after(() => assert.deepEqual(git.ranIn(process.cwd()), [],
  'workspace tests must not touch the PRODUCT repo: no worktree or worca-cc/* branch may come or go there'));

async function freshRepo(prefix = 'worca-cc-ws-') {
  const dir = templateRepo('ws', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, prefix });
  created.push(dir);
  return dir;
}

function branchList(dir) {
  return spawnSync('git', ['-C', dir, 'branch', '--format=%(refname:short)'])
    .stdout.toString().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function workspaceOpts(dirs, { name = 'Demo WS', description = '', branch = { source: 'main' } } = {}) {
  const projects = dirs.map((d) => ({ projectDir: d, projectKey: projectKey(d), projectName: require_basename(d) }));
  projects.sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0));
  return {
    workspace: {
      id: `wks-demo-${projects.map((p) => p.projectKey).join('').slice(0, 8)}`,
      key: `wks-demo-${projects.map((p) => p.projectKey).join('').slice(0, 8)}`,
      name, description,
      projects: projects.map((p) => ({ ...p, branch })),
    },
    branch,
  };
}
function require_basename(p) { return p.split('/').filter(Boolean).pop(); }

function stopWhenCheckedOut(orch, keys, beforeStop = () => {}) {
  let fired = false;
  orch.on('state', (s) => {
    if (fired || !s.branches) return;
    const dirs = keys.map((k) => s.branches[k]?.worktreeDir);
    if (!dirs.every((d) => d && existsSync(d))) return;
    fired = true;
    beforeStop(s);
    orch.stop();
  });
  return () => fired;
}

test('detached workspace run: member worktrees under runs/<id>/repos/<key>, every node at the neutral run root, branches kept, run root removed', async () => {
  process.env.WORCA_RUN_ROOT = 'detached';
  const a = await freshRepo();
  const b = await freshRepo();
  const ws = workspaceOpts([a, b], { branch: { source: 'main', feature: 'add-pagination' } });
  const orch = createOrchestrator({ ...ws, prompt: 'Add pagination', auto: true, claude: { mock: true } });
  let live = null;
  orch.on('state', (s) => {
    if (live || !s.branches) return;
    const ka = projectKey(a), kb = projectKey(b);
    if (s.branches[ka]?.worktreeDir && s.branches[kb]?.worktreeDir) {
      live = { id: s.id, [ka]: s.branches[ka].worktreeDir, [kb]: s.branches[kb].worktreeDir };
    }
  });
  const seen = spyNodeCtxs(orch);
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));

  await checkRows([
    { name: 'detached: every member worktree lives under <worcaHome>/runs/<id>/repos/<projectKey>', run: () => {
      assert.ok(live, 'both member worktrees were registered');
      for (const dir of [a, b]) {
        const k = projectKey(dir);
        assert.match(posix(live[k]), new RegExp(`/runs/${live.id}/repos/${checkoutNameIn(k, dir)}$`),
          `member ${k} worktree sits under the run root: ${live[k]}`);
        assert.ok(!existsSync(join(dir, '.worca-cc')), `nothing was created inside member ${k}'s repo`);
      }
    } },
    { name: 'detached: per-member branches + checkpoints are unchanged, and every branch is KEPT at teardown', run: () => {
      const state = orch.getState();
      const ka = projectKey(a), kb = projectKey(b);
      assert.notEqual(state.branches[ka].feature, state.branches[kb].feature);
      for (const dir of [a, b]) {
        const k = projectKey(dir);
        assert.ok(branchList(dir).includes(state.branches[k].feature), `member ${k} branch KEPT`);
        assert.ok(!existsSync(state.branches[k].worktreeDir), `member ${k} checkout removed`);
      }
      assert.ok(!existsSync(join(worcaHome(), 'runs', state.id)), 'the run root is removed');
    } },
    { name: 'detached workspace: EVERY node runs with cwd = the run root (never a member)', run: () => {
      const runRoot = join(worcaHome(), 'runs', orch.getState().id);
      assert.ok(seen.length >= 3, `several nodes ran: ${seen.map((s) => s.key).join(',')}`);
      for (const s of seen) {
        assert.equal(s.cwd, runRoot, `node ${s.key} cwd is the run root`);
        for (const dir of [a, b]) assert.notEqual(s.cwd, dir, `node ${s.key} is not inside a member`);
      }
    } },
  ]);
});

function spyNodeCtxs(orch) {
  const seen = [];
  const orig = orch._execCtx.bind(orch);
  orch._execCtx = (node, nc, args) => {
    const ctx = orig(node, nc, args);
    seen.push({ key: nc.key, cwd: ctx.projectDir, runRoot: ctx.runRoot, workspace: !!ctx.workspace });
    return ctx;
  };
  return seen;
}

test('detached: an agent\'s own commit (nothing left uncommitted at teardown) still keeps that member\'s branch', async () => {
  process.env.WORCA_RUN_ROOT = 'detached';
  const a = await freshRepo();
  const b = await freshRepo();
  const ws = workspaceOpts([a, b]);
  const ka = projectKey(a), kb = projectKey(b);
  const orch = createOrchestrator({ ...ws, prompt: 'x', auto: true, claude: { mock: true } });
  stopWhenCheckedOut(orch, [ka, kb], (s) => {
    const wt = s.branches[ka].worktreeDir;
    writeFileSync(join(wt, 'agent.txt'), 'by the agent\n');
    spawnSync('git', ['-C', wt, 'add', 'agent.txt']);
    spawnSync('git', ['-C', wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'agent commit']);
  });
  assert.equal((await orch.run()).status, 'stopped');
  const st = orch.getState();
  assert.ok(branchList(a).includes(st.branches[ka].feature), 'a: the agent-committed branch is KEPT');
  assert.equal(spawnSync('git', ['-C', a, 'show', `${st.branches[ka].feature}:agent.txt`]).status, 0);
  assert.equal(st.branches[ka].branchKept, true);
  assert.equal(st.branches[ka].branchDeleted, undefined);
  assert.ok(!branchList(b).includes(st.branches[kb].feature), 'b: unchanged, deleted');
});
