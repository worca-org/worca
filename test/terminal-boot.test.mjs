import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile, rm, mkdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { terminalPidFile } from '../src/core/terminal/paths.mjs';
import { openBranchWorktree } from '../src/core/terminal/worktrees.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-cc-termboot-');
const prevHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
const home = tmpDir('worca-cc-termboot-home-');
Object.assign(process.env, { HOME: home, USERPROFILE: home });
const created = [home];
after(async () => {
  for (const [k, v] of Object.entries(prevHome)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await Promise.all(created.map((d) => rm(d, { recursive: true, force: true })));
});

let ctx, bootMaintenance, checkoutRun, listCheckouts, setActionsSettings;
before(async () => {
  ({ _testing: { ctx } } = await import('../ui/server.mjs'));
  ({ bootMaintenance } = (await import('../ui/server/boot-maintenance.mjs')).createBootMaintenance(ctx));
  ({ checkoutRun, listCheckouts } = await import('../src/core/checkout.mjs'));
  ({ setActionsSettings } = await import('../src/core/settings.mjs'));
});

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
async function repoWith(branch) {
  const repo = tmpDir('worca-cc-termboot-repo-');
  created.push(repo);
  git(repo, ['init', '-q', '-b', 'main']); git(repo, ['config', 'user.email', 't@t']); git(repo, ['config', 'user.name', 't']);
  await writeFile(join(repo, 'README.md'), '# hi\n');
  git(repo, ['add', '-A']); git(repo, ['commit', '-qm', 'init']); git(repo, ['branch', branch]);
  return repo;
}
async function checkedOutRun(feature) {
  const repo = await repoWith(feature);
  const { id, key } = await seedPipeline(repo, { status: 'done',
    branch: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`)
    .run(join(worcaHome(), 'runs', id, 'repos', key), id);
  await checkoutRun({ id });
  return id;
}

test('a terminal row left by the previous server (same pid) does not keep its run out of the checkout cap', async () => {
  const older = await checkedOutRun('worca-cc/a');
  await new Promise((r) => setTimeout(r, 20));
  const newer = await checkedOutRun('worca-cc/b');
  await setActionsSettings({ maxCheckouts: 1 });
  const pidFile = terminalPidFile(worcaHome());
  await mkdir(dirname(pidFile), { recursive: true });
  await writeFile(pidFile, JSON.stringify([{ pid: 2 ** 22 + 7, ownerPid: process.pid, sessionId: 't-old', instanceId: `term:${older}:t-old` }]));

  const summary = await bootMaintenance({ log: () => {} });
  assert.deepEqual(JSON.parse(await readFile(pidFile, 'utf8')), []);
  assert.equal(summary.actions.evicted, 1);
  assert.deepEqual(listCheckouts().map((c) => c.runId), [newer], 'the oldest checkout went, as with no terminal open');
});

test('the sweep at the start keeps a branch folder in which a terminal opens while it is checked', async (t) => {
  const repo = await repoWith('feat/swept');
  await addProject({ name: 'swept', path: repo });
  const { dir } = await openBranchWorktree({ projectKey: projectKey(repo), projectDir: repo, branch: 'feat/swept' });
  await setActionsSettings({ keep: 'never' });
  let asked = 0;
  t.mock.method(ctx.terminals, 'busyDirs', () => { asked += 1; return new Set(asked > 1 ? [dir] : []); });
  await bootMaintenance({ log: () => {} });
  assert.deepEqual([asked > 1, existsSync(dir)], [true, true]);
});
