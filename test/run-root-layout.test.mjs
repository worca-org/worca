import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir, readFile, realpath } from 'node:fs/promises';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { checkoutNameIn, createWorktree, sweepRunRoots } from '../src/core/worktree.mjs';
import { writeRunManifest, updateRunManifest, rmGuarded } from '../src/core/run-manifest.mjs';
import { RESULTS_FILE, DIFF_PATCH_FILE } from '../src/core/results.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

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

const HERMETIC_PROJECTS_ROOT = tmpDir('worca-cc-rr-proot-');
after(() => rmSync(HERMETIC_PROJECTS_ROOT, { recursive: true, force: true }));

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

test('detached single run: worktree under <worcaHome>/runs/<id>/repos/<key>, nothing under <projectDir>/.worca-cc, CLAUDE.md read from the real folder, results.json/diff.patch carry the edit', async () => {
  const repo = await freshRepo();
  await writeFile(join(repo, 'CLAUDE.md'), '# real project memory\nMEMBER-TOKEN-1\n');
  spawnSync('git', ['-C', repo, 'add', '-A']);
  spawnSync('git', ['-C', repo, 'commit', '-qm', 'memory']);
  await writeFile(join(repo, 'CLAUDE.md'), '# real project memory\nUNCOMMITTED-TOKEN-2\n');

  await withMode('detached', async () => {
    const orch = createOrchestrator({
      projectDir: repo, prompt: 'Add login flow', auto: true, claude: { mock: true },
      branch: { source: 'main' },
    });
    let seen = null;
    orch.on('state', (s) => { if (!seen && s.branch?.worktreeDir) seen = s.branch.worktreeDir; });
    let memory = null;
    orch.on('state', async (s) => {
      if (!s.id) return;
      memory ??= await readFile(join(worcaHome(), 'runs', s.id, 'CLAUDE.md'), 'utf8').catch(() => null);
    });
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
        const expected = join(await realpath(worcaHome()), 'runs', id, 'repos', checkoutNameIn(projectKey(repo), repo));
        assert.equal(seen, expected, `worktree under the run root: ${seen}`);
      } },
      { name: 'detached: NOTHING is created under <projectDir>/.worca-cc', run: () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(!existsSync(join(repo, '.worca-cc')),
          `<projectDir>/.worca-cc must not exist on a detached run: ${join(repo, '.worca-cc')}`);
      } },
      { name: 'the memory of the project is read from its real folder, open edits too', run: () => {
        assert.match(memory, /UNCOMMITTED-TOKEN-2/);
      } },
      { name: 'detached single run: results.json / diff.patch carry the mock edit (checkpoint mirror)', run: async () => {
        assert.equal(res.status, 'done', JSON.stringify(res));
        assert.ok(injected, 'precondition: a file was injected into the worktree');
        const dir = orch.getState().pipelineDir;
        const results = JSON.parse(await readFile(join(dir, RESULTS_FILE), 'utf8'));
        const patch = await readFile(join(dir, DIFF_PATCH_FILE), 'utf8');
        const touched = [...(results.newFiles || []), ...(results.changedFiles || [])];
        assert.ok(touched.some((f) => f.path === 'agent.txt'), 'the injected edit is in results.json');
        assert.match(patch, /agent\.txt/, 'the injected edit is in diff.patch');
      } },
    ]);
  });
});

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
  assert.ok(existsSync(join(outside, 'keep.txt')), 'the outside path is untouched');

  const mismatch = await rmGuarded(good, { worcaHome: home, pipelineId: 'other-id' });
  assert.equal(mismatch.removed, false);
  assert.ok(existsSync(good), 'a basename mismatch removes nothing');

  const wipeAll = await rmGuarded(runs, { worcaHome: home, pipelineId: 'abc12345' });
  assert.equal(wipeAll.removed, false);
  assert.ok(existsSync(good));

  const ok = await rmGuarded(good, { worcaHome: home, pipelineId: 'abc12345' });
  assert.equal(ok.removed, true);
  assert.ok(!existsSync(good));
});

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
      const res = await sweepRunRoots({
        worcaHome: home,
        statusOf: () => { throw new Error('SQLITE_CANTOPEN: unable to open database file'); },
        membersOf: async () => { throw new Error('membersOf must not even be consulted'); },
        log: () => {},
      });
      assert.deepEqual(res.removed, [], 'nothing was removed');
      assert.deepEqual(res.quarantined, [], 'nothing was renamed');
      assert.deepEqual(res.keep, [], 'and it is not silently counted as kept');
      assert.deepEqual(res.failed, [e.runRoot], 'the root is reported as a classification failure');
      assert.ok(existsSync(e.runRoot), 'the run root survives verbatim');
      assert.ok(existsSync(e.worktreeDir), 'so does the checkout with its uncommitted work');
      assert.ok(existsSync(join(e.runRoot, 'run.json')), 'and its manifest');
      assert.ok(branchList(repo).includes(e.branch), 'the branch is untouched');
    } },
    { name: 'sweep: a missing statusOf callback classifies nothing and removes nothing', run: async () => {
      const home = await tmp('worca-cc-rr-nocb-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'nocb0001', repo);
      const res = await sweepRunRoots({ worcaHome: home, log: () => {} });
      assert.deepEqual(res.removed, []);
      assert.deepEqual(res.quarantined, []);
      assert.deepEqual(res.failed, [e.runRoot]);
      assert.ok(existsSync(e.runRoot), 'a caller that forgets the lookup destroys nothing');
    } },
    { name: 'sweep: a THROWING membersOf (manifest gone) leaves the root untouched too', run: async () => {
      const home = await tmp('worca-cc-rr-mfail-');
      const repo = await freshRepo();
      const e = await seedRunRoot(home, 'mfail001', repo);
      await rm(join(e.runRoot, 'run.json'), { force: true });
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
    } },
  ]);
});
