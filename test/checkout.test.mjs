import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';

import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline, seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { checkoutNameIn, sweepRunRoots } from '../src/core/worktree.mjs';
import { readRunManifest, updateRunManifest } from '../src/core/run-manifest.mjs';
import { checkoutRecordsFor, lookupPipelineRow, persistPrState, runRootSweepLookups } from '../src/core/artifacts.mjs';
import { archivePipeline, purgePipeline } from '../src/core/pipeline-delete.mjs';
import { pruneOldRuns } from '../src/core/run-retention.mjs';
import { checkoutRun, discardCheckout, enforceCheckoutCap, fastForwardSource, freeBranchCheckout, listCheckouts, releaseCheckoutForArchive, releaseKeptCheckouts } from '../src/core/checkout.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { checkRows } from './helpers/rows.mjs';
import { withUnopenable } from './helpers/fs-gate.mjs';
import { withGitOutOfHandles } from './helpers/git-off.mjs';

useTempHome(after, 'worca-cc-checkout-');

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const created = [];
function freshRepo({ initialBranch = 'main' } = {}) {
  const dir = templateRepo('co', { branch: initialBranch, user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  return dir;
}
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

async function seedDoneRun(repo, feature, { status = 'done', runRootMode = 'detached' } = {}) {
  const { id, dir, key } = await seedPipeline(repo, { status,
    branch: { source: 'main', feature, runRootMode, workSettled: true, worktreeRemoved: true, branchKept: true } });
  const worktreeDir = runRootMode === 'detached'
    ? join(worcaHome(), 'runs', id, 'repos', checkoutNameIn(key, repo))
    : join(await realpath(repo), '.worca-cc', 'worktrees', id);
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`).run(worktreeDir, id);
  return { id, dir, key };
}

async function seedWithRemoteOnlyBranch(branch) {
  const origin = await freshRepo();
  git(origin, ['branch', branch]);
  const repo = tmpDir('worca-cc-co-clone-');
  created.push(repo);
  git(tmpdir(), ['clone', '-q', origin, repo]);
  git(repo, ['config', 'user.email', 't@t']);
  git(repo, ['config', 'user.name', 't']);
  const { id } = await seedDoneRun(repo, branch);
  return { repo, id };
}

test('checks out the branch head at the recorded path, idempotently, and protects it from the sweep', async () => {
  const repo = await freshRepo();
  git(repo, ['branch', 'worca-cc/x']);
  const head = git(repo, ['rev-parse', 'worca-cc/x']).stdout.trim();
  const { id, key } = await seedDoneRun(repo, 'worca-cc/x');
  const r1 = await checkoutRun({ id, by: 'test' });
  const wt = r1.members[0].worktreeDir;
  assert.equal(git(wt, ['rev-parse', 'HEAD']).stdout.trim(), head);
  assert.equal(r1.members[0].state, 'checked-out');
  const r2 = await checkoutRun({ id, by: 'test' });
  assert.equal(r2.members[0].worktreeDir, wt);
  const manifest = await readRunManifest(join(worcaHome(), 'runs', id));
  assert.equal(manifest.retain.reason, 'checkout');
  const sweep = await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
  assert.ok(existsSync(wt), 'kept by the sweep');
  assert.deepEqual(sweep.removed, []);
  await assert.rejects(archivePipeline({ key, id }), (e) => e.code === 'RETAINED_WORKTREE');
});

test('missing local branch: restored from the remote-tracking ref, else BRANCH_MISSING', async () => {
  const { id } = await seedWithRemoteOnlyBranch('worca-cc/y');
  const r = await checkoutRun({ id, by: 'test' });
  assert.equal(r.members[0].state, 'checked-out');
  const { id: id2 } = await seedDoneRun(await freshRepo(), 'worca-cc/gone');
  await assert.rejects(checkoutRun({ id: id2 }), (e) => e.code === 'BRANCH_MISSING');
  gitInfo.setRunner(async () => ({ ok: false, stdout: '', stderr: 'spawn git EACCES', code: -1 }));
  try { await assert.rejects(checkoutRun({ id: id2 }), (e) => e.code === 'NO_ANSWER'); } finally { gitInfo.reset(); }
});

test('discard snapshots dirty work, removes the checkout, clears the marker, keeps the branch', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/d']);
  const { id } = await seedDoneRun(repo, 'worca-cc/d');
  const { members: [m] } = await checkoutRun({ id });
  await writeFile(join(m.worktreeDir, 'edit.txt'), 'x');
  const stopped = [];
  const rep = await discardCheckout({ id, stopServices: async (pk) => { stopped.push(pk); } });
  assert.deepEqual(stopped, [m.projectKey]);
  assert.equal(existsSync(m.worktreeDir), false);
  assert.match(rep.patches[0], /checkout-discard-.*\.patch$/);
  assert.equal(checkoutRecordsFor(lookupPipelineRow(m.projectKey, id)), null);
  assert.ok(git(repo, ['rev-parse', '--verify', 'worca-cc/d']).status === 0);
  assert.equal(existsSync(join(worcaHome(), 'runs', id)), false);
  assert.ok(existsSync(rep.patches[0]), 'the patch survives the run-root removal');
  assert.equal(dirname(rep.patches[0]), join(worcaHome(), 'actions', 'patches', id), 'where no Archive of the run removes it');
});

test('the patches in a run\'s folder that can be all that is left of its work outlive the folder: Archive, Delete and the daily clean-up keep them', async () => {
  await checkRows([
    ['Archive', (key, id) => archivePipeline({ key, id })],
    ['Delete', (key, id) => purgePipeline({ key, id })],
    ['the daily clean-up', () => pruneOldRuns({ days: 1 })],
  ].map(([name, take]) => ({ name, run: async () => {
    const repo = await freshRepo();
    const { id, key, dir } = await seedDoneRun(repo, null);
    const names = ['checkout-discard-a-1.patch', 'e2b-unapplied-a.patch', 'retained-work.patch'];
    for (const n of [...names, 'diff-patch.patch']) await writeFile(join(dir, n), `${n} of ${id}\n`);
    getDb().prepare("UPDATE pipelines SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    await take(key, id);
    const at = join(worcaHome(), 'actions', 'patches', id);
    assert.deepEqual([existsSync(dir), readdirSync(at).sort()], [false, names]);
    assert.equal(await readFile(join(at, names[0]), 'utf8'), `${names[0]} of ${id}\n`);
  } })));
  const { id, key, dir } = await seedDoneRun(await freshRepo(), null);
  await writeFile(join(dir, 'retained-work.patch'), 'x');
  getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.retainedApplied', json('{\"at\":\"x\"}')) WHERE id = ?").run(id);
  await archivePipeline({ key, id });
  assert.equal(existsSync(join(worcaHome(), 'actions', 'patches', id)), false, 'work that was committed on the branch since needs no patch');
});

async function seedCutShortRun(feature) {
  const repo = await freshRepo();
  git(repo, ['branch', feature]);
  const { id, key, dir } = await seedDoneRun(repo, feature);
  const { members: [m] } = await checkoutRun({ id, by: 'test' });
  getDb().prepare("UPDATE pipelines SET branch = json_remove(branch, '$.checkout', '$.worktreeRemoved', '$.branchKept'), updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
  const root = join(worcaHome(), 'runs', id);
  await updateRunManifest(root, { retain: null });
  writeFileSync(join(m.worktreeDir, 'work.txt'), 'the agent\'s change\n');
  return { repo, id, key, dir, root, wt: m.worktreeDir };
}

test('the boot sweep keeps a terminal run root whose checkout still holds uncommitted work, its run.json there or gone', async () => {
  const sweep = () => sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
  await checkRows([
    ['with its run.json', () => {}],
    ['its run.json gone', ({ root }) => rm(join(root, 'run.json'))],
    ['in a repository where git says nothing of new files', ({ repo }) => git(repo, ['config', 'status.showUntrackedFiles', 'no'])],
  ].map(([name, more], i) => ({ name, run: async () => {
    const { root, wt, repo } = await seedCutShortRun(`worca-cc/fin${i}`);
    await more({ root, repo });
    const kept = await sweep();
    assert.ok(existsSync(join(wt, 'work.txt')), 'the uncommitted work survives the sweep');
    assert.ok(kept.keep.includes(root), JSON.stringify(kept));
    assert.ok(kept.warnings.some((w) => w.includes(join(root, 'repos', basename(wt)))), JSON.stringify(kept.warnings));
    await rm(join(wt, 'work.txt'));
    const again = await sweep();
    assert.ok(again.removed.includes(root), JSON.stringify(again));
  } })));
});

test('the daily clean-up leaves a run alone whose work nobody committed, and takes it once it is', async () => {
  const { id, wt, repo } = await seedCutShortRun('worca-cc/old');
  assert.equal((await pruneOldRuns({ days: 30 })).skipped.filter((x) => x.id === id).length, 1);
  assert.ok(existsSync(join(wt, 'work.txt')));
  git(wt, ['add', '-A']); git(wt, ['commit', '-qm', 'work']); git(repo, ['merge', '-q', 'worca-cc/old']);
  git(repo, ['config', 'remote.origin.uploadpack', 'touch x; git-upload-pack']);
  assert.equal((await pruneOldRuns({ days: 30 })).skipped.filter((x) => x.id === id).length, 1, 'git cannot tell whether all is committed');
  git(repo, ['config', '--unset', 'remote.origin.uploadpack']);
  assert.ok((await pruneOldRuns({ days: 30 })).archived.includes(id));
  assert.equal(existsSync(wt), false);
});

test('the daily clean-up leaves a run whose branch has commits on no other branch', async () => {
  const repo = await freshRepo();
  git(repo, ['switch', '-q', '-c', 'worca-cc/only']); git(repo, ['commit', '-q', '--allow-empty', '-m', 'work']); git(repo, ['switch', '-q', 'main']);
  const { id, key } = await seedDoneRun(repo, 'worca-cc/only');
  const { id: ofWorkspace } = await seedWorkspacePipeline(repo, 'wks-only', { status: 'done', projects: [{ projectKey: key, projectDir: repo }],
    branches: { [key]: { source: 'main', feature: 'worca-cc/only', workSettled: true } } });
  getDb().prepare("UPDATE pipelines SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id IN (?, ?)").run(id, ofWorkspace);
  const { skipped } = await pruneOldRuns({ days: 30 });
  const reason = 'branch worca-cc/only has commits on no other branch';
  assert.deepEqual([id, ofWorkspace].map((run) => skipped.find((x) => x.id === run)), [{ id, reason }, { id: ofWorkspace, reason }], 'finished work stays, a workspace run\'s too');
  git(repo, ['branch', 'keeps-it', 'worca-cc/only']);
  assert.ok((await pruneOldRuns({ days: 30 })).archived.includes(id));
});


test('a checkout whose edits cannot all be saved for now stays: Discard refuses, and an Archive does not take it for a clean one', async () => {
  const statFails = (fn) => withUnopenable((name) => name.endsWith('.part'), fn, { call: 'stat' });
  await checkRows([
    { name: 'the disk errors at the patch', during: statFails },
    ...(process.platform === 'win32' ? [] : [{ name: 'git cannot open the folder with the edit', during: withGitOutOfHandles, archive: true }]),
  ].map(({ name, during, archive }, i) => ({ name, run: async () => {
    const repo = await freshRepo(); git(repo, ['branch', `worca-cc/save-${i}`]);
    const { id } = await seedDoneRun(repo, `worca-cc/save-${i}`);
    const { members: [m] } = await checkoutRun({ id });
    const edit = join(m.worktreeDir, 'deep', 'edit.txt');
    await mkdir(dirname(edit)); await writeFile(edit, 'theirs\n');
    if (archive) await assert.rejects(during(() => releaseCheckoutForArchive({ id })), { code: 'RETAINED_WORKTREE' });
    await assert.rejects(during(() => discardCheckout({ id })), { code: 'SNAPSHOT_FAILED' });
    assert.equal(await readFile(edit, 'utf8'), 'theirs\n');
    const { patches } = await discardCheckout({ id });
    assert.match(await readFile(patches[0], 'utf8'), /^\+theirs$/m);
  } })));
});

test('only a checkout Worca made, that nobody works in and whose time is over, is cleared away; the folder of a person never is', async () => {
  const repo = await freshRepo();
  const own = {};
  const open = async (name, { day, policy = 'until-pr', pr = null }) => {
    git(repo, ['branch', name]);
    const { id } = await seedDoneRun(repo, name);
    const { members: [m] } = await checkoutRun({ id, policy });
    getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.checkout.at', ?) WHERE id = ?").run(`2020-01-0${day}T00:00:00.000Z`, id);
    if (pr) persistPrState(id, { url: `https://github.com/o/r/pull/${pr}`, number: pr, state: 'OPEN' });
    own[name] = { id, dir: m.worktreeDir };
  };
  const there = () => Object.keys(own).filter((name) => existsSync(own[name].dir));
  const nameOf = (id) => Object.keys(own).find((name) => own[name].id === id);

  const mine = join(await realpath(tmpDir('worca-cc-co-mine-')), 'mine');
  git(repo, ['worktree', 'add', '-q', '-b', 'mine', mine]);
  const { id: linked, key } = await seedDoneRun(repo, 'mine');
  await checkoutRun({ id: linked, useExisting: true });
  getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.checkout.at', '2019-01-01T00:00:00.000Z') WHERE id = ?").run(linked);
  await writeFile(join(mine, 'edit.txt'), 'not in git yet\n');

  await open('oldest-in-use', { day: 1, pr: 1 });
  await open('old', { day: 2 });
  await open('newer', { day: 3, pr: 3 });
  await writeFile(join(own.old.dir, 'edit.txt'), 'typed there\n');
  const { evicted } = await enforceCheckoutCap({ max: listCheckouts().length - 1, busy: new Set([own['oldest-in-use'].id]) });
  assert.deepEqual([evicted.map(nameOf), there()], [['old'], ['oldest-in-use', 'newer']]);
  const patches = join(worcaHome(), 'actions', 'patches', own.old.id);
  assert.match(await readFile(join(patches, readdirSync(patches)[0]), 'utf8'), /^\+typed there$/m);

  await open('closed', { day: 4, pr: 4 });
  await open('still-open', { day: 5, pr: 5 });
  await open('git-host-silent', { day: 6, pr: 6 });
  await open('no-pull-request', { day: 7 });
  await open('asked-for-by-hand', { day: 8, pr: 8, policy: 'on-demand' });
  const states = { 1: 'MERGED', 3: 'MERGED', 4: 'CLOSED', 5: 'OPEN', 8: 'MERGED' };
  const { released } = await releaseKeptCheckouts({ busy: new Set([own['oldest-in-use'].id]),
    prState: async ({ prUrl }) => states[prUrl.split('/').pop()] ?? null });
  assert.deepEqual([released.map(nameOf), there()],
    [['newer', 'closed'], ['oldest-in-use', 'still-open', 'git-host-silent', 'no-pull-request', 'asked-for-by-hand']]);

  assert.deepEqual(await discardCheckout({ id: linked }), { removed: [], patches: [], unlinked: [key] });
  assert.deepEqual([await readFile(join(mine, 'edit.txt'), 'utf8'), git(mine, ['branch', '--show-current']).stdout, checkoutRecordsFor(lookupPipelineRow(key, linked))],
    ['not in git yet\n', 'mine\n', null]);
});

test('a check out never takes over work that is there already, and a branch a person holds is never freed', async () => {
  const repo = await freshRepo();
  const set = (id, sql) => getDb().prepare(`UPDATE pipelines SET ${sql} WHERE id = ?`).run(id);
  const recordOf = (id) => getDb().prepare('SELECT status, branch FROM pipelines WHERE id = ?').get(id);
  const personHas = (branch) => { const dir = join(tmpDir('worca-cc-co-person-'), 'theirs'); git(repo, ['worktree', 'add', '-q', dir, branch]); return dir; };
  const madeHere = async (id) => (await checkoutRun({ id })).members[0].worktreeDir;
  const free = (more) => ({ branch }) => freeBranchCheckout({ projectDir: repo, branch, ...more });
  const rows = {
    RETAINED: async (id) => {
      const dir = await madeHere(id);
      set(id, `branch = json_set(json_remove(branch, '$.checkout'), '$.commitFailed', json('{"code":"commit","at":"x"}'))`);
      return { dir };
    },
    'NOT_FINISHED while it runs': async (id) => { const dir = await madeHere(id); set(id, "status = 'running'"); return { dir }; },
    'NOT_FINISHED while it ends': async (id) => ({ dir: await madeHere(id), take: () => checkoutRun({ id, isFinishing: () => true }) }),
    BRANCH_CHECKED_OUT: async (id, branch) => ({ dir: personHas(branch) }),
    TARGET_EXISTS: async (id) => { const dir = JSON.parse(recordOf(id).branch).worktreeDir; await mkdir(dir, { recursive: true }); return { dir }; },
    TEST_TRY: async (id) => { const dir = await madeHere(id); set(id, 'is_test = 1'); return { dir }; },
    FOREIGN_HOLDER: async (id, branch) => ({ dir: personHas(branch), take: free() }),
    BUSY: async (id) => ({ dir: await madeHere(id), take: free({ busy: new Set([id]) }) }),
    MAIN_BRANCH: async () => ({ dir: repo, take: () => freeBranchCheckout({ projectDir: repo, branch: 'main' }) }),
    'in-use while a terminal is open in it': async (id, branch) => {
      const dir = await madeHere(id);
      const at = () => git(repo, ['rev-parse', branch]).stdout;
      const was = at();
      const to = git(repo, ['commit-tree', `${branch}^{tree}`, '-p', branch, '-m', 'more']).stdout.trim();
      const live = join(worcaHome(), 'terminal', 'live.json');
      await mkdir(dirname(live), { recursive: true });
      await writeFile(live, JSON.stringify([{ instanceId: `term:${id}:1`, ownerPid: process.pid }]));
      return { dir, take: async () => {
        const r = await fastForwardSource({ projectDir: repo, base: branch, to }).finally(() => rm(live));
        if (r.holder === id && at() === was) throw Object.assign(new Error(r.error), { code: r.kind });
      } };
    },
  };
  for (const [name, prepare] of Object.entries(rows)) {
    const branch = `held-${name.toLowerCase().replace(/[^a-z]/g, '-')}`;
    git(repo, ['branch', branch]);
    const { id } = await seedDoneRun(repo, branch);
    const { dir, take = () => checkoutRun({ id }) } = await prepare(id, branch);
    await writeFile(join(dir, 'work.txt'), 'not in git yet\n');
    const before = recordOf(id);
    const code = await take({ branch }).then(() => 'taken', (e) => e.code);
    assert.deepEqual([code, await readFile(join(dir, 'work.txt'), 'utf8').catch(() => 'gone'), recordOf(id)], [name.split(' ')[0], 'not in git yet\n', before], name);
  }
});
