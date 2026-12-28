import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir } from 'node:fs/promises';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createWorktree, listLocalBranches } from '../src/core/worktree.mjs';
import { writeRunManifest } from '../src/core/run-manifest.mjs';
import { claimForArchive } from '../src/core/runs/run-ownership.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { getDb } from '../src/core/db.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline, seedPipelineRow } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';

useTempHome(after);

let bootMaintenance;
before(async () => {
  const { _testing: { ctx } } = await import('../ui/server.mjs');
  ({ bootMaintenance } = (await import('../ui/server/boot-maintenance.mjs')).createBootMaintenance(ctx));
});

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

async function freshRepo(prefix = 'worca-cc-boot-repo-') {
  const dir = realpathSync(templateRepo('boot-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, prefix }));
  created.push(dir);
  return dir;
}

const legacyWorktree = (repo, id) => createWorktree({
  projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}`,
});

async function seedRunRoot(id) {
  const runRoot = join(worcaHome(), 'runs', id);
  await mkdir(join(runRoot, 'repos'), { recursive: true });
  await writeRunManifest(runRoot, { pipelineId: id, runRootMode: 'detached', isWorkspace: false, members: [] });
  return runRoot;
}

const statusOf = (id) => getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id)?.status;

async function withMode(mode, fn) {
  const prev = process.env.WORCA_RUN_ROOT;
  process.env.WORCA_RUN_ROOT = mode;
  try { return await fn(); }
  finally {
    if (prev === undefined) delete process.env.WORCA_RUN_ROOT;
    else process.env.WORCA_RUN_ROOT = prev;
  }
}

test('boot: a cut-short archive is not finished while a checkout that came back since may hold work that is nowhere else', async () => {
  const repo = await freshRepo();
  const p = await seedPipeline(repo, { status: 'done', branch: { source: 'main', feature: 'worca-cc/came-back', runRootMode: 'detached' } });
  const wt = await createWorktree({ projectDir: repo, pipelineId: p.id, sourceBranch: 'main', featureBranch: 'worca-cc/came-back', baseDir: join(await seedRunRoot(p.id), 'repos'), checkoutName: 'm' });
  getDb().prepare('UPDATE pipelines SET branch = json_patch(branch, ?) WHERE id = ?').run(JSON.stringify({ worktreeDir: wt.worktreeDir, checkout: { at: '2026-12-22T00:00:00.000Z', by: 'ada' } }), p.id);
  writeFileSync(join(wt.worktreeDir, 'draft.txt'), 'not committed\n');
  assert.ok(claimForArchive(p.id));
  await withMode('detached', () => bootMaintenance({ log: () => {} }));
  assert.ok(existsSync(join(wt.worktreeDir, 'draft.txt')));
  assert.ok(existsSync(p.dir), 'nor does the rest of the run go');
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/came-back'));
});

test('boot: reconcile runs BEFORE the sweeps, so a stale `running` row is KEPT as interrupted', async () => {
  const d = await freshRepo();
  await addProject({ name: 'boot-d', path: d });
  const crashed = await legacyWorktree(d, 'lgcrsh01');
  const OLD = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  seedPipelineRow({ id: 'lgcrsh01', status: 'running', startedAt: OLD, updatedAt: OLD });

  const res = await withMode('detached', () => bootMaintenance({ log: () => {} }));

  assert.ok(res.reconciled >= 1, 'the stale running row was reconciled first');
  assert.equal(statusOf('lgcrsh01'), 'interrupted');
  assert.ok(res.legacy.keep.includes(crashed.worktreeDir), 'and its checkout lands in KEEP');
  assert.ok(existsSync(crashed.worktreeDir),
    'the boot that made the run resumable must not delete the work it would resume');
});

