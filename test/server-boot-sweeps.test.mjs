// test/server-boot-sweeps.test.mjs
// Phase 7: the BOOT WIRING of worca-cc's two janitors, `bootMaintenance()` in
// ui/server/boot-maintenance.mjs. The helpers themselves are unit-tested in
// test/run-root-layout.test.mjs (Phase 1 + the Phase-7 fan-out); what is pinned
// HERE is only what the boot path adds:
//   - the PINNED order reconcileStaleRunning -> sweepRunRoots -> sweepLegacyWorktrees
//     (§8.12: reconcile first, so every stale `running` row is already the
//     KEEP-protected `interrupted` before either sweep classifies anything),
//   - that the legacy sweep runs over EVERY REGISTERED PROJECT (projects.mjs), and
//   - that it removes NOTHING while the effective mode is `legacy` (§10 rollback).
//
// MODE PINNING (§6 intro): the default mode is `legacy`, so every test here pins
// process.env.WORCA_RUN_ROOT itself and restores it in `finally`.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir } from 'node:fs/promises';
import { existsSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { createWorktree, listLocalBranches } from '../src/core/worktree.mjs';
import { writeRunManifest } from '../src/core/run-manifest.mjs';
import { withRunLock } from '../src/core/checkout.mjs';
import { archivePipeline, purgePipeline } from '../src/core/pipeline-delete.mjs';
import { claimForArchive } from '../src/core/runs/run-ownership.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { getDb } from '../src/core/db.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline, seedPipelineRow } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { readServerSource } from '../src/core/read-server-source.mjs';

useTempHome(after);

// ui/server.mjs is imported LAZILY (after useTempHome has pointed WORCA_HOME at
// the throwaway dir), like every other server-importing suite.
let bootMaintenance;
before(async () => {
  const { _testing: { ctx } } = await import('../ui/server.mjs');
  ({ bootMaintenance } = (await import('../ui/server/boot-maintenance.mjs')).createBootMaintenance(ctx));
});

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

/** A fresh git repo with one commit (realpath'd: git reports canonical paths). */
async function freshRepo(prefix = 'worca-cc-boot-repo-') {
  const dir = realpathSync(templateRepo('boot-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, prefix }));
  created.push(dir);
  return dir;
}

/** A LEGACY checkout at <repo>/.worca-cc/worktrees/<id> (the sweep's candidates). */
const legacyWorktree = (repo, id) => createWorktree({
  projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}`,
});

/** A detached run root with a manifest (the OTHER sweep's candidate). */
async function seedRunRoot(id) {
  const runRoot = join(worcaHome(), 'runs', id);
  await mkdir(join(runRoot, 'repos'), { recursive: true });
  await writeRunManifest(runRoot, { pipelineId: id, runRootMode: 'detached', isWorkspace: false, members: [] });
  return runRoot;
}

const statusOf = (id) => getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id)?.status;

/** Run `fn` with WORCA_RUN_ROOT pinned, restoring the previous value after. */
async function withMode(mode, fn) {
  const prev = process.env.WORCA_RUN_ROOT;
  process.env.WORCA_RUN_ROOT = mode;
  try { return await fn(); }
  finally {
    if (prev === undefined) delete process.env.WORCA_RUN_ROOT;
    else process.env.WORCA_RUN_ROOT = prev;
  }
}

test('boot (detached): sweeps run roots FIRST, then legacy worktrees over every registered project', async () => {
  const a = await freshRepo();
  const b = await freshRepo();
  await addProject({ name: 'boot-a', path: a });
  await addProject({ name: 'boot-b', path: b });

  const gone = await legacyWorktree(a, 'lgdone01');    // done   -> REMOVE
  const kept = await legacyWorktree(b, 'lgpaus01');    // paused -> KEEP (resumable)
  const runRoot = await seedRunRoot('rrdone01');       // done   -> reclaimed by the run-root sweep
  seedPipelineRow({ id: 'lgdone01', status: 'done' });
  seedPipelineRow({ id: 'lgpaus01', status: 'paused' });
  seedPipelineRow({ id: 'rrdone01', status: 'done' });

  const events = [];
  const res = await withMode('detached', () => bootMaintenance({
    log: (scope, level, msg) => events.push({ scope, level, msg }),
  }));

  // The legacy sweep ran, over BOTH registered projects, under the keep-set.
  assert.equal(res.legacy.skipped, false);
  assert.equal(res.legacy.projects, 2, 'every registered project was swept');
  assert.deepEqual(res.legacy.removed, [gone.worktreeDir]);
  assert.deepEqual(res.legacy.keep, [kept.worktreeDir]);
  assert.ok(!existsSync(gone.worktreeDir), 'the terminal legacy checkout is gone');
  assert.ok(existsSync(kept.worktreeDir), 'the paused one SURVIVES (resume re-enters it)');
  assert.ok((await listLocalBranches(a)).includes('worca-cc/lgdone01'), 'branches are never touched');
  // …and so did the run-root sweep, on its own candidate.
  assert.deepEqual(res.runRoots.removed, [runRoot]);
  assert.ok(!existsSync(runRoot));

  // ORDER (§8.12): every run-root line precedes every legacy line.
  const lastRunRoot = events.map((e) => e.scope).lastIndexOf('run-root');
  const firstLegacy = events.map((e) => e.scope).indexOf('legacy');
  assert.ok(lastRunRoot >= 0 && firstLegacy >= 0, `both sweeps logged: ${JSON.stringify(events)}`);
  assert.ok(lastRunRoot < firstLegacy, 'the legacy sweep runs AFTER the run-root sweep');

  // Idempotent: a second boot removes nothing new and still keeps the paused tree.
  const again = await withMode('detached', () => bootMaintenance({ log: () => {} }));
  assert.deepEqual(again.legacy.removed, []);
  assert.deepEqual(again.legacy.keep, [kept.worktreeDir]);
  assert.ok(existsSync(kept.worktreeDir));
});

test('boot: the run-root sweep waits for a run somebody works on: an Archive or a Check out that was asked first', async () => {
  const [free, held] = [await seedRunRoot('rrlock01'), await seedRunRoot('rrlock02')];
  for (const id of ['rrlock01', 'rrlock02']) seedPipelineRow({ id, status: 'done' });
  let release; const working = withRunLock('rrlock02', () => new Promise((r) => { release = r; }));
  const boot = withMode('detached', () => bootMaintenance({ log: () => {} }));
  let done;
  try {
    for (const end = Date.now() + 20_000; existsSync(free) && Date.now() < end;) await new Promise((r) => setTimeout(r, 5));
    assert.ok(!existsSync(free), 'the run nobody works on goes');
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(existsSync(held), 'nothing goes while the run is in use');
  } finally { release(); await working; done = await boot; }
  assert.deepEqual(done.runRoots.removed, [free, held]);
});

test('boot: an archive that a stop of the server cut short is finished, so a later Delete leaves nothing', async () => {
  const repo = await freshRepo();
  const events = (id) => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY rowid').all(id).map((e) => e.text);
  const artifacts = (id) => getDb().prepare('SELECT COUNT(*) AS n FROM artifacts WHERE pipeline_id = ?').get(id).n;
  const below = (id) => readdirSync(join(worcaHome(), 'runs')).filter((name) => name.startsWith(id));
  /** A finished run with its run folder, its checkout and its branch; `tip`: the archive had noted where the branch was. */
  const run = async (name, tip) => {
    const p = await seedPipeline(repo, { status: 'done', branch: { source: 'main', feature: `worca-cc/${name}`, runRootMode: 'detached' } });
    const wt = await createWorktree({
      projectDir: repo, pipelineId: p.id, sourceBranch: 'main', featureBranch: `worca-cc/${name}`,
      baseDir: join(await seedRunRoot(p.id), 'repos'), checkoutName: 'm',
    });
    const more = { worktreeDir: wt.worktreeDir, ...(tip ? { archiveBranch: { tip: spawnSync('git', ['rev-parse', 'main'], { cwd: repo, encoding: 'utf8' }).stdout.trim() } } : {}) };
    getDb().prepare('UPDATE pipelines SET branch = json_patch(branch, ?) WHERE id = ?').run(JSON.stringify(more), p.id);
    return p;
  };
  const [cut, whole, listed, broken, asked] = [await run('cut', true), await run('whole'), await run('listed'), await run('broken', true), await run('asked', true)];
  await archivePipeline({ key: whole.key, id: whole.id });
  for (const { id } of [broken, cut, asked]) {
    assert.ok(claimForArchive(id));
    await rm(join(worcaHome(), 'runs', id, 'run.json'));   // it went among the first files
  }
  // The first in the list cannot be finished.
  getDb().prepare("UPDATE pipelines SET project_key = '', archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(broken.id);
  let release; const working = withRunLock(asked.id, async () => { await new Promise((r) => { release = r; }); await archivePipeline({ key: asked.key, id: asked.id }); });
  const boot = withMode('detached', () => bootMaintenance({ log: () => {} }));
  try {
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(artifacts(asked.id) > 0, 'an Archive that was asked first has the run to itself');
  } finally { release(); await working; await boot; }

  assert.deepEqual([below(cut.id), existsSync(cut.dir), artifacts(cut.id)], [[], false, 0]);
  assert.ok(!(await listLocalBranches(repo)).includes('worca-cc/cut'), 'its branch goes too');
  assert.deepEqual(events(cut.id).filter((t) => /rchived/.test(t)), ['Run archived: the server had stopped in the middle of it.']);
  assert.deepEqual(below(broken.id), [], 'and one that cannot be finished loses its run folder to the sweep');
  assert.deepEqual([whole, listed, asked].flatMap((r) => events(r.id)).filter((t) => /rchived/.test(t)), [], 'an archive that is done, meanwhile or before, and a run in the list are left alone');
  assert.ok(existsSync(listed.dir));
  assert.equal((await purgePipeline({ key: cut.key, id: cut.id })).ok, true);
  assert.deepEqual(below(cut.id), []);
});

test('boot: a cut-short archive is not finished while a checkout that came back since may hold work that is nowhere else', async () => {
  const repo = await freshRepo();
  const p = await seedPipeline(repo, { status: 'done', branch: { source: 'main', feature: 'worca-cc/came-back', runRootMode: 'detached' } });
  const wt = await createWorktree({ projectDir: repo, pipelineId: p.id, sourceBranch: 'main', featureBranch: 'worca-cc/came-back', baseDir: join(await seedRunRoot(p.id), 'repos'), checkoutName: 'm' });
  getDb().prepare('UPDATE pipelines SET branch = json_patch(branch, ?) WHERE id = ?').run(JSON.stringify({ worktreeDir: wt.worktreeDir, checkout: { at: '2026-12-22T00:00:00.000Z', by: 'ada' } }), p.id);
  writeFileSync(join(wt.worktreeDir, 'draft.txt'), 'not committed\n');
  assert.ok(claimForArchive(p.id));   // the server stopped here; the checkout was out of sight then
  const said = [];
  await withMode('detached', () => bootMaintenance({ log: (...a) => said.push(a.join(' ')) }));
  assert.ok(existsSync(join(wt.worktreeDir, 'draft.txt')));
  assert.ok(existsSync(p.dir), 'nor does the rest of the run go');
  assert.ok((await listLocalBranches(repo)).includes('worca-cc/came-back'));
  assert.ok(said.some((l) => l.includes(`did not finish the archive of run ${p.id}`) && l.includes(wt.worktreeDir)), said.join('\n'));
});

test('boot (legacy): the legacy sweep removes NOTHING — the §10 rollback stays non-destructive', async () => {
  const c = await freshRepo();
  await addProject({ name: 'boot-c', path: c });
  // `done` would be removed under detached; under legacy this dir is the LIVE
  // location of every active run, so the sweep must not even look at it.
  const live = await legacyWorktree(c, 'lgleg001');
  seedPipelineRow({ id: 'lgleg001', status: 'done' });

  const events = [];
  const res = await withMode('legacy', () => bootMaintenance({
    log: (scope, level, msg) => events.push({ scope, level, msg }),
  }));

  assert.equal(res.legacy.skipped, true, 'the sweep declares itself skipped');
  assert.equal(res.legacy.projects, 0, 'not one registered project is even read');
  assert.deepEqual(res.legacy.removed, []);
  assert.ok(existsSync(live.worktreeDir), 'the legacy checkout is untouched');
  assert.equal(events.filter((e) => e.scope === 'legacy').length, 0, 'and it logs nothing');
});

test('boot: reconcile runs BEFORE the sweeps, so a stale `running` row is KEPT as interrupted', async () => {
  const d = await freshRepo();
  await addProject({ name: 'boot-d', path: d });
  const crashed = await legacyWorktree(d, 'lgcrsh01');
  const OLD = new Date(Date.now() - 60 * 60 * 1000).toISOString();  // 1h > the 30min window
  seedPipelineRow({ id: 'lgcrsh01', status: 'running', startedAt: OLD, updatedAt: OLD });

  const res = await withMode('detached', () => bootMaintenance({ log: () => {} }));

  assert.ok(res.reconciled >= 1, 'the stale running row was reconciled first');
  assert.equal(statusOf('lgcrsh01'), 'interrupted');
  assert.ok(res.legacy.keep.includes(crashed.worktreeDir), 'and its checkout lands in KEEP');
  assert.ok(existsSync(crashed.worktreeDir),
    'the boot that made the run resumable must not delete the work it would resume');
});

// P4/T8: the third janitor — ask worktrees. Reconciles ask_worktrees rows against
// the on-disk checkouts BOTH ways, and reports through the same `log(scope,…)`
// sink the other two use (so a bare production boot keeps each sweep's own
// console default).
test('boot: ask-worktree sweep removes an orphan dir, drops a stale row, and reports both', async () => {
  const repo = await freshRepo('worca-cc-boot-askwt-');
  const { addProject } = await import('../src/core/projects.mjs');
  const { createThread } = await import('../src/core/ask/store.mjs');
  const { openAskWorktree } = await import('../src/core/ask/worktrees.mjs');
  const p = (await addProject({ name: 'bswt', path: repo })).find((x) => x.name === 'bswt');
  const t = createThread();
  const a = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  const b = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  rmSync(a.path, { recursive: true, force: true });                              // stale row (dir gone)
  getDb().prepare('DELETE FROM ask_worktrees WHERE id = ?').run(b.worktreeId);   // orphan dir (row gone)

  const events = [];
  const res = await bootMaintenance({ log: (scope, level, msg) => events.push({ scope, level, msg }) });

  assert.equal(res.askWorktrees.prunedRows, 1);
  assert.equal(res.askWorktrees.removedDirs, 1);
  assert.equal(res.askWorktrees.failed, 0);
  assert.ok(!existsSync(b.path), 'the orphan checkout is gone');
  assert.ok(events.some((e) => e.scope === 'ask-worktrees'),
    `the sweep logs through sink('ask-worktrees'): ${JSON.stringify(events)}`);
  assert.ok(!String(spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo }).stdout).includes('/wt/'),
    'both registrations were git-pruned in the source repo');
});

// The fourth janitor — chat repo looks (auto-look-*) a crashed MCP child left under
// <worcaHome>/tmp/ask. The helper is unit-tested in auto-repo-look.test.mjs; this pins
// the WIRING (a typo'd identifier would only log "sweep failed").
test('boot: repo-look sweep removes a stale auto-look-* dir under tmp/ask and reports it', async () => {
  const repo = await freshRepo('worca-cc-boot-look-');
  const { openRepoLook } = await import('../src/core/auto/repo-look.mjs');
  const base = join(worcaHome(), 'tmp', 'ask');
  await mkdir(base, { recursive: true });
  const look = await openRepoLook(repo, base);
  assert.ok(look && existsSync(look.cwd), 'fixture: a single-project look checked out');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);                     // 2h > the 1h window
  utimesSync(look.cwd, old, old);

  const events = [];
  const res = await bootMaintenance({ log: (scope, level, msg) => events.push({ scope, level, msg }) });

  assert.deepEqual(res.repoLooks.removed, [look.cwd]);
  assert.deepEqual(res.repoLooks.failed, []);
  assert.ok(!existsSync(look.cwd), 'the stale look is gone');
  assert.ok(!String(spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo }).stdout).includes('auto-look-'),
    'its registration was removed from the source repo');
});

// Requirements code looks (plans/requirements-design.md D7) live under <worcaHome>/tmp/requirements: a
// crash mid-orientation leaves the checkout there, so boot sweeps that base too.
test('boot: repo-look sweep also removes a stale look under tmp/requirements', async () => {
  const repo = await freshRepo('worca-cc-boot-reqlook-');
  const { openRepoLook } = await import('../src/core/auto/repo-look.mjs');
  const base = join(worcaHome(), 'tmp', 'requirements');
  await mkdir(base, { recursive: true });
  const look = await openRepoLook(repo, base);
  assert.ok(look && existsSync(look.cwd), 'fixture: a single-project look checked out');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(look.cwd, old, old);

  const res = await bootMaintenance({ log: () => {} });

  assert.deepEqual(res.requirementsRepoLooks.removed, [look.cwd]);
  assert.deepEqual(res.requirementsRepoLooks.failed, []);
  assert.ok(!existsSync(look.cwd), 'the stale requirements look is gone');
});

// P8a: a DB stamped past 24 by a divergent ladder can still hold v1 resume
// points, so boot sweeps them once, idempotently.
test('bootMaintenance retires runs left paused on the v1 engine', async () => {
  seedPipelineRow({ id: 'v1sweep1', status: 'paused' });
  getDb().prepare('UPDATE pipelines SET resume_point = ? WHERE id = ?')
    .run(JSON.stringify({ version: 1, kind: 'boundary' }), 'v1sweep1');
  const summary = await withMode('legacy', () => bootMaintenance({ log: () => {} }));
  assert.equal(summary.sweptV1, 1);
  const row = getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get('v1sweep1');
  assert.equal(row.status, 'interrupted');
  assert.equal(row.resume_point, null);
});

// Requirements A7 (D15): a product brief left `making` by a restart, whose job is not running, gets INTERRUPTED
// through the boot path (next to the interview's own sweep). The helper is unit-tested in
// requirements-brief-job.test.mjs; this pins the WIRING.
test('boot: a product brief left making by a restart becomes INTERRUPTED', async () => {
  const { beginBrief, getBrief } = await import('../src/core/requirements/store.mjs');
  beginBrief('project', 'boot-brief-1');
  assert.equal(getBrief('project', 'boot-brief-1').status, 'making');

  const res = await bootMaintenance({ log: () => {} });

  assert.equal(res.recoveredBriefs, 1);
  const b = getBrief('project', 'boot-brief-1');
  assert.equal(b.status, 'empty', 'never made: back to empty');
  assert.equal(b.error.code, 'INTERRUPTED');
  assert.equal(b.error.message, 'The code look did not finish because Worca restarted. Try again.');
  assert.equal((await bootMaintenance({ log: () => {} })).recoveredBriefs, 0, 'idempotent');
});

// Requirements A8 (D5, D9): the three file janitors run at boot. The helpers are unit-tested in
// requirements-attachment-job.test.mjs; this pins the WIRING.
test('boot: a file left reading fails INTERRUPTED; old read folders and temp bodies go, fresh ones stay', async () => {
  const store = await import('../src/core/requirements/store.mjs');
  const left = store.insertAttachment({ id: store.mintAttachmentId(), ownerType: 'feature', ownerId: 1, name: 'x.md', kind: 'text', mime: 'text/plain', bytes: 1, sha256: 'boot-att-1' });
  const reads = join(worcaHome(), 'tmp', 'requirements');
  const bodies = join(worcaHome(), 'requirements', 'att');
  const oldRead = join(reads, 'att-read-0123abcd');
  const freshRead = join(reads, 'att-read-4567cdef');
  const oldTemp = join(bodies, 'ratt_0123456789ab.txt.tmp-0123abcd');
  const freshTemp = join(bodies, 'ratt_0123456789ab.txt.tmp-4567cdef');
  for (const d of [oldRead, freshRead]) await mkdir(d, { recursive: true });
  await mkdir(bodies, { recursive: true });
  const { writeFileSync } = await import('node:fs');
  for (const f of [oldTemp, freshTemp]) writeFileSync(f, 'x');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const p of [oldRead, oldTemp]) utimesSync(p, old, old);

  const res = await bootMaintenance({ log: () => {} });

  assert.equal(res.recoveredAttachmentReads, 1);
  assert.equal(store.getAttachment(left.id).error.code, 'INTERRUPTED');
  assert.deepEqual([res.attachmentReadFolders.removed, res.attachmentTempBodies.removed], [[oldRead], [oldTemp]]);
  assert.deepEqual([existsSync(oldRead), existsSync(freshRead), existsSync(oldTemp), existsSync(freshTemp)], [false, true, false, true]);
  assert.equal((await bootMaintenance({ log: () => {} })).recoveredAttachmentReads, 0, 'idempotent');
});

// bootMaintenance names the reconciled runs through onReconciled before its first await (the boot itself passes none).
test('bootMaintenance reports the reconciled ids before its first await', async () => {
  seedPipelineRow({ id: 'bootmk01', status: 'running', heartbeatAt: '2000-01-01T00:00:00.000Z' });
  let seen = null;
  const pending = bootMaintenance({ log: () => {}, onReconciled: (ids) => { seen = ids; } });
  const beforeAwait = seen;
  const res = await pending;
  assert.ok(Array.isArray(beforeAwait), 'onReconciled is called synchronously');
  assert.ok(beforeAwait.includes('bootmk01'));
  assert.deepEqual(beforeAwait, res.reconciledIds);
});

test('bootMaintenance: a throwing onReconciled does not stop maintenance', async () => {
  seedPipelineRow({ id: 'bootmk02', status: 'running', heartbeatAt: '2000-01-01T00:00:00.000Z' });
  let calls = 0;
  const res = await bootMaintenance({ log: () => {}, onReconciled: () => { calls += 1; throw new Error('boom'); } });
  assert.equal(calls, 1);
  assert.ok(res.reconciledIds.includes('bootmk02'));
  assert.ok(res.legacy, 'the later sweeps still ran');
});

test('boot wiring: the boot runs bootMaintenance, then the auto-resume, and its rejection handler records the failure', () => {
  const src = readServerSource(undefined, { routes: false });
  const main = src.slice(src.indexOf('if (isMain) {'));
  const from = main.indexOf('bootMaintenance().then(');
  assert.ok(from > 0, 'the boot calls bootMaintenance');
  const boot = main.slice(from, main.indexOf("server.on('error'"));
  assert.match(boot, /^bootMaintenance\(\)\.then\(\(summary\) => \{[\s\S]*?autoResumeOnBoot\(\{ interruptedIds: summary\?\.reconciledIds/);
  const rejected = boot.slice(boot.lastIndexOf('}, (err) => {'));
  assert.ok(rejected.includes('bootMaintenanceFailed = true'), 'the rejection handler of the boot call');
});

test('boot: the cut-short archive of a workspace run is finished in the workspace\'s store, with each member\'s branch', async () => {
  const { seedWorkspacePipeline } = await import('./helpers/db-seed.mjs');
  const { projectKey } = await import('../src/core/store.mjs');
  const repos = [await freshRepo(), await freshRepo()];
  const tip = (repo) => spawnSync('git', ['rev-parse', 'main'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  const projects = repos.map((r, i) => ({ projectKey: projectKey(r), projectDir: r, projectName: `m${i}` }));
  for (const repo of repos) spawnSync('git', ['branch', 'worca-cc/cut-ws'], { cwd: repo });
  const branches = Object.fromEntries(repos.map((r) => [projectKey(r), { source: 'main', feature: 'worca-cc/cut-ws', archiveBranch: { tip: tip(r) } }]));
  const { id, dir } = await seedWorkspacePipeline(repos[0], 'wks-cut-0000aaaa', { status: 'done', projects, branches }, projects);
  assert.ok(existsSync(dir) && claimForArchive(id));
  await withMode('detached', () => bootMaintenance({ log: () => {} }));
  assert.equal(existsSync(dir), false, 'its folder in the store');
  assert.deepEqual((await Promise.all(repos.map((r) => listLocalBranches(r)))).map((l) => l.includes('worca-cc/cut-ws')), [false, false]);
});

test('boot: a cut-short archive is not finished while a Folder copy that was out of sight then came back: it holds the only version of the changes', async () => {
  const p = await seedPipeline(await freshRepo(), { status: 'done' });
  const copyDir = join(await seedRunRoot(p.id), 'repos', 'm');
  await mkdir(copyDir, { recursive: true });
  writeFileSync(join(copyDir, 'x.txt'), 'x\n');
  getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', copyDir, changes: { state: 'pending' }, unseenAtArchive: true }), p.id);
  assert.ok(claimForArchive(p.id));   // the server stopped here, while the disk of the runs was away
  const said = [];
  await withMode('detached', () => bootMaintenance({ log: (...a) => said.push(a.join(' ')) }));
  assert.ok(existsSync(join(copyDir, 'x.txt')), 'the copy is kept');
  assert.ok(existsSync(p.dir), 'nor does the rest of the run go');
  assert.ok(said.some((l) => l.includes(`did not finish the archive of run ${p.id}`) && l.includes(copyDir)), said.join('\n'));
});
