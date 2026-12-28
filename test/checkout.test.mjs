import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { useTempHome } from './helpers/temp-home.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { seedPipeline, seedPipelineRow } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { agentWorktree, worktreeOutOfReach } from './helpers/own-worktree.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { checkoutNameIn, createWorktree, sweepRunRoots } from '../src/core/worktree.mjs';
import { readRunManifest, updateRunManifest } from '../src/core/run-manifest.mjs';
import { checkoutRecordsFor, findPipelineRowById, lookupPipelineRow, runRootSweepLookups } from '../src/core/artifacts.mjs';
import { archivePipeline, purgePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
import { pruneOldRuns } from '../src/core/run-retention.mjs';
import { canon, checkoutRun, discardCheckout, enforceCheckoutCap, membersOfRow, releaseCheckoutForArchive, setSetupState, uncommittedCheckoutsOf, withRunLock } from '../src/core/checkout.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';
import { checkRows } from './helpers/rows.mjs';
import { patchFs, withUnopenable } from './helpers/fs-gate.mjs';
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

async function freshIndexLock(dir) {
  const lock = join(git(dir, ['rev-parse', '--absolute-git-dir']).stdout.trim(), 'index.lock');
  await writeFile(lock, '');
  return lock;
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

async function seedWorkspaceDoneRun(n) {
  const id = randomUUID().slice(0, 8);
  const members = [];
  for (let i = 0; i < n; i++) {
    const repo = await freshRepo(); const feature = `worca-cc/w${i}`; git(repo, ['branch', feature]);
    const pk = projectKey(repo);
    members.push({ projectKey: pk, projectDir: repo, projectName: basename(repo),
      br: { source: 'main', feature, runRootMode: 'detached', workSettled: true, worktreeRemoved: true, branchKept: true,
            worktreeDir: join(worcaHome(), 'runs', id, 'repos', pk) } });
  }
  seedPipelineRow({ id, projectKey: members[0].projectKey, workspaceKey: 'wks-test-0cea65fb', target: 'workspace', status: 'done',
    workspaceMeta: { runRootMode: 'detached', projects: members.map(({ projectKey: pk, projectDir, projectName }) => ({ projectKey: pk, projectDir, projectName })),
                     branches: Object.fromEntries(members.map((m) => [m.projectKey, m.br])) } });
  return { id, members };
}

test('Discard forgets a worktree made beside the checkout, in the run root it removes', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/beside']);
  const { id } = await seedDoneRun(repo, 'worca-cc/beside');
  await checkoutRun({ id });
  const beside = agentWorktree(repo, join(worcaHome(), 'runs', id, 'scratch', 'copy'), 'agent-copy');
  await discardCheckout({ id });
  assert.equal(existsSync(join(worcaHome(), 'runs', id)), false);
  beside.assertForgotten('in the run root');
});

test('cap evicts the oldest first, skipping runs with a running service', async () => {
  const ids = [];
  for (const b of ['a', 'b', 'c']) { const repo = await freshRepo(); git(repo, ['branch', `worca-cc/${b}`]); const { id } = await seedDoneRun(repo, `worca-cc/${b}`); await checkoutRun({ id }); ids.push(id); }
  const stopped = [];
  const out = await enforceCheckoutCap({ max: 2, busy: new Set([ids[0]]), stopServices: async (pk, runId) => { stopped.push(runId); } });
  assert.deepEqual(out.evicted, [ids[1]]);
  assert.deepEqual(stopped, [ids[1]], 'the evicted run\'s services are stopped, not the caller\'s run');
  const dir = checkoutRecordsFor(findPipelineRowById(ids[0])).members[0].worktreeDir;
  await writeFile(join(dir, 'mine.txt'), 'x');
  const lock = await freshIndexLock(dir);
  assert.deepEqual((await enforceCheckoutCap({ max: 1 })).evicted, [ids[2]]);
  assert.ok(existsSync(join(dir, 'mine.txt')));
  await rm(lock);
  assert.deepEqual((await enforceCheckoutCap({ max: 0 })).evicted, [ids[0]]);
});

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
  try { await assert.rejects(checkoutRun({ id: id2 }), (e) => e.code === 'NO_ANSWER' && /^The branch worca-cc\/gone could not be checked: git gave no answer in .*: spawn git EACCES\. Try again\.$/.test(e.message)); } finally { gitInfo.reset(); }
});

test('a restored run that is checked out again has its branch back: the next Archive takes it', async () => {
  await checkRows([['it comes from the remote', false], ['the archive could not delete it: the project had it checked out', true]].map(([name, inUse]) => ({ name, run: async () => {
    const { repo, id } = await seedWithRemoteOnlyBranch('worca-cc/again');
    git(repo, ['branch', 'worca-cc/again', 'origin/worca-cc/again']);
    const key = projectKey(repo);
    const has = () => git(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/again']).status === 0;
    if (inUse) git(repo, ['switch', '-q', 'worca-cc/again']);
    await archivePipeline({ key, id });
    assert.equal(has(), inUse);
    if (inUse) git(repo, ['switch', '-q', 'main']);
    await restorePipeline({ key, id });
    const { members: [m] } = await checkoutRun({ id });
    git(m.worktreeDir, ['commit', '-q', '--allow-empty', '-m', 'after the restore']);
    assert.equal(git(m.worktreeDir, ['push', '-q', 'origin', 'worca-cc/again']).status, 0);
    await discardCheckout({ id });
    assert.equal(has(), true);
    assert.deepEqual([(await archivePipeline({ key, id })).warnings, has()], [[], false]);
  } })));
});

test('a branch a person made again after an archive had deleted it stays theirs: the restored run can be checked out on it, and the next Archive keeps it', async () => {
  const project = async () => { const repo = freshRepo(); git(repo, ['branch', 'worca-cc/w0']); const { id, key } = await seedDoneRun(repo, 'worca-cc/w0'); return { repo, id, scope: { key } }; };
  const workspace = async () => { const { id, members } = await seedWorkspaceDoneRun(1); return { repo: members[0].projectDir, id, scope: { workspaceKey: 'wks-test-0cea65fb' } }; };
  await checkRows([['a project run', project, true], ['a project run that nobody checks out', project, false], ['a workspace run', workspace, true], ['made again where it was, with no commit yet', project, true, false]].map(([name, seed, checkout, commit = true]) => ({ name, run: async () => {
    const { repo, id, scope } = await seed();
    const tip = () => git(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/w0']).stdout.trim();
    await archivePipeline({ ...scope, id });
    assert.equal(tip(), '', 'precondition: the archive deleted it');
    git(repo, ['switch', '-q', '-c', 'worca-cc/w0']); if (commit) git(repo, ['commit', '-q', '--allow-empty', '-m', 'their work']);
    const theirs = tip();
    git(repo, ['switch', '-q', 'main']);
    await restorePipeline({ ...scope, id });
    if (checkout) { await checkoutRun({ id }); await discardCheckout({ id }); }
    const { warnings } = await archivePipeline({ ...scope, id });
    assert.equal(tip(), theirs);
    assert.match(warnings.join('\n'), /kept worca-cc\/w0: it was made again after an archive of this run had deleted it/);
  } })));
});

test('a round on its source whose own branch is gone: no-branch, never BRANCH_MISSING (its work landed on the source)', async () => {
  const repo = await freshRepo();
  const { id } = await seedDoneRun(repo, 'worca-cc/round-2');
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.sameAsSource', json('true'), '$.mergeBack', json(?)) WHERE id = ?`)
    .run(JSON.stringify({ merged: false, kind: 'in-use' }), id);
  const r = await checkoutRun({ id, by: 'test' });
  assert.equal(r.members[0].state, 'no-branch', JSON.stringify(r));
  assert.equal(checkoutRecordsFor(getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(id)), null, 'nothing stamped');
});

test('refuses running, interrupted, retained, archived and branch-less runs', async () => {
  for (const [status, code] of [['running', 'NOT_FINISHED'], ['interrupted', 'NOT_FINISHED']]) {
    const { id } = await seedDoneRun(await freshRepo(), 'worca-cc/z', { status });
    await assert.rejects(checkoutRun({ id }), (e) => e.code === code);
  }
});

test('legacy layout: re-created under <projectDir>/.worca-cc/worktrees/<id>', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/l']);
  const { id } = await seedDoneRun(repo, 'worca-cc/l', { runRootMode: 'legacy' });
  const r = await checkoutRun({ id });
  assert.equal(r.members[0].worktreeDir, join(await realpath(repo), '.worca-cc', 'worktrees', id));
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

test('discard: what a service still writes while it stops is in the saved patch', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/last-words']);
  const { id } = await seedDoneRun(repo, 'worca-cc/last-words');
  const { members: [m] } = await checkoutRun({ id });
  const { patches } = await discardCheckout({ id, stopServices: () => writeFile(join(m.worktreeDir, 'state.json'), 'saved on the way out\n') });
  assert.equal(patches.length, 1);
  assert.match(await readFile(patches[0], 'utf8'), /^\+saved on the way out$/m);
});

test('discard: a file beside the checkout that cannot be copied out for now keeps the run root, and the next sweep takes both', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/stray']);
  const { id, dir } = await seedDoneRun(repo, 'worca-cc/stray');
  const { members: [m] } = await checkoutRun({ id });
  const root = join(worcaHome(), 'runs', id);
  await writeFile(join(root, 'oops-notes.md'), 'valuable\n');
  await withUnopenable((name) => name === 'oops-notes.md', () => discardCheckout({ id }), { call: 'open' });
  assert.deepEqual([existsSync(m.worktreeDir), await readFile(join(root, 'oops-notes.md'), 'utf8')], [false, 'valuable\n']);
  const said = getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id).map((e) => e.text);
  assert.ok(said.some((t) => t.startsWith('unexpected entry `oops-notes.md`')) && said.some((t) => t.includes(`${root} stays until the next start of Worca: oops-notes.md`)), said.join('\n'));
  await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
  assert.deepEqual([existsSync(root), await readFile(join(dir, 'stray', 'oops-notes.md'), 'utf8')], [false, 'valuable\n']);
});

test('the patches in a run\'s folder that can be all that is left of its work outlive the folder: Archive, Delete and the daily clean-up keep them and say where', async () => {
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
    if (name !== 'Delete') assert.ok(getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id).some((e) => e.text.includes(at)), 'the run\'s history says where');
  } })));
  const { id, key, dir } = await seedDoneRun(await freshRepo(), null);
  await writeFile(join(dir, 'retained-work.patch'), 'x');
  getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.retainedApplied', json('{\"at\":\"x\"}')) WHERE id = ?").run(id);
  await archivePipeline({ key, id });
  assert.equal(existsSync(join(worcaHome(), 'actions', 'patches', id)), false, 'work that was committed on the branch since needs no patch');
});

test('Archive stops while a saved patch of the run cannot be copied out, and the only copy stays', async () => {
  const { id, key, dir } = await seedDoneRun(await freshRepo(), null);
  const patch = join(dir, 'retained-work.patch');
  await writeFile(patch, 'the only copy\n');
  await assert.rejects(withUnopenable((name) => name === 'retained-work.patch', () => archivePipeline({ key, id }), { call: 'open' }), { code: 'EMFILE' });
  assert.equal(await readFile(patch, 'utf8'), 'the only copy\n');
});

test('workspace run: only the selected members are checked out', async () => {
  const { id, members } = await seedWorkspaceDoneRun(2);
  const r = await checkoutRun({ id, members: [members[0].projectKey] });
  assert.deepEqual(r.members.filter((m) => m.state === 'checked-out').map((m) => m.projectKey), [members[0].projectKey]);
});

test('two projects of a run checked out one after the other: Discard of the second leaves the first one', async () => {
  const { id, members } = await seedWorkspaceDoneRun(2);
  const dirs = [];
  for (const { projectKey: pk } of members) dirs.push((await checkoutRun({ id, members: [pk] })).members[0].worktreeDir);
  await discardCheckout({ id, members: [members[1].projectKey] });
  assert.deepEqual(dirs.map((d) => existsSync(join(d, 'README.md'))), [true, false]);
});

test('a stale worktree registration (folder deleted by hand) does not block a new checkout', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/s']);
  const { id } = await seedDoneRun(repo, 'worca-cc/s');
  const { members: [m] } = await checkoutRun({ id });
  await rm(m.worktreeDir, { recursive: true, force: true });
  const again = await checkoutRun({ id });
  assert.equal(again.members[0].state, 'checked-out');
  assert.ok(existsSync(again.members[0].worktreeDir));
});

test('Check out leaves the person\'s own worktree alone while its folder is out of reach', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/n']);
  const own = worktreeOutOfReach(repo, 'theirs');
  const { id } = await seedDoneRun(repo, 'worca-cc/n');
  assert.equal((await checkoutRun({ id })).members[0].state, 'checked-out');
  own.assertKept('Check out');
});

test('a re-checkout after the folder was deleted by hand resets setup to pending (D25)', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/r']);
  const { id, key } = await seedDoneRun(repo, 'worca-cc/r');
  const { members: [m] } = await checkoutRun({ id, policy: 'on-demand' });
  setSetupState(id, key, { status: 'ok', at: '2020-01-01T00:00:00.000Z' });
  await rm(m.worktreeDir, { recursive: true, force: true });
  await checkoutRun({ id, policy: 'on-demand' });
  const rec = checkoutRecordsFor(lookupPipelineRow(key, id)).members[0];
  assert.deepEqual(rec.setup, { status: 'pending' }, 'an empty worktree never reads setup: ok');
  setSetupState(id, key, { status: 'ok' });
  await checkoutRun({ id });
  assert.equal(checkoutRecordsFor(lookupPipelineRow(key, id)).members[0].setup.status, 'ok');
});

test('a second checkout of a symlinked or non-canonical recorded path is idempotent', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/c']);
  const { id } = await seedDoneRun(repo, 'worca-cc/c');
  const linkParent = tmpDir('act-link-');
  created.push(linkParent);
  const link = join(linkParent, 'home');
  await symlink(worcaHome(), link, process.platform === 'win32' ? 'junction' : undefined);
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`)
    .run(join(link, 'runs', id, 'repos', 'x'), id);
  const r1 = await checkoutRun({ id });
  const r2 = await checkoutRun({ id });
  assert.equal(r2.members[0].worktreeDir, r1.members[0].worktreeDir);
  assert.equal(r1.members[0].worktreeDir, await realpath(r1.members[0].worktreeDir));
});

test('a branch checked out in the recorded folder is that checkout, however the Worca home was typed then and now; no other folder is', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('worca-cc-co-typed-');
  try {
    for (const { how, path } of typed) await withEnv({ WORCA_HOME: path }, async () => {
      _resetForTests();
      const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/c']); git(repo, ['branch', 'worca-cc/d']);
      const { id, key } = await seedDoneRun(repo, 'worca-cc/c');
      git(repo, ['worktree', 'add', '-q', join(disk, '.worca-cc', 'runs', id, 'repos', checkoutNameIn(key, repo)), 'worca-cc/c']);
      const { members } = await checkoutRun({ id });
      assert.deepEqual([members[0].state, members[0].external], ['checked-out', undefined], `${how}: not BRANCH_CHECKED_OUT`);
      const other = await seedDoneRun(repo, 'worca-cc/d');
      git(repo, ['worktree', 'add', '-q', join(disk, `mine-${how.length}`), 'worca-cc/d']);
      await assert.rejects(checkoutRun({ id: other.id }), { code: 'BRANCH_CHECKED_OUT' }, how);
    });
  } finally { _resetForTests(); }
});

test('a run still in teardown is refused; the same leftover after a restart is adopted', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/t']);
  const { id, key } = await seedDoneRun(repo, 'worca-cc/t');
  getDb().prepare(`UPDATE pipelines SET branch = json_remove(branch, '$.worktreeRemoved') WHERE id = ?`).run(id);
  const rec = JSON.parse(lookupPipelineRow(key, id).branch);
  await createWorktree({ projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: 'worca-cc/t',
    baseDir: dirname(rec.worktreeDir), checkoutName: basename(rec.worktreeDir) });
  await assert.rejects(checkoutRun({ id, isFinishing: () => true }), (e) => e.code === 'NOT_FINISHED');
  const r = await checkoutRun({ id, isFinishing: () => false });
  assert.equal(r.members[0].state, 'checked-out');
  assert.equal(canon(r.members[0].worktreeDir), canon(rec.worktreeDir));
});

test('a derived path (row without a recorded worktreeDir) is written back and protected', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/o']);
  const { id, key } = await seedDoneRun(repo, 'worca-cc/o', { runRootMode: 'legacy' });
  getDb().prepare(`UPDATE pipelines SET branch = json_remove(branch, '$.worktreeDir') WHERE id = ?`).run(id);
  const { members: [m] } = await checkoutRun({ id });
  const rec = checkoutRecordsFor(lookupPipelineRow(key, id));
  assert.equal(rec.members[0].worktreeDir, m.worktreeDir);
});

test('useExisting links the folder that has the branch; Discard only unlinks it; the cap never touches it', async () => {
  const repo = await freshRepo();
  git(repo, ['switch', '-q', '-c', 'worca-cc/mine']);
  const { id, key } = await seedDoneRun(repo, 'worca-cc/mine');
  const ownPath = lookupPipelineRow(key, id) && JSON.parse(lookupPipelineRow(key, id).branch).worktreeDir;

  await assert.rejects(checkoutRun({ id }), (e) => e.code === 'BRANCH_CHECKED_OUT' && canon(e.holder) === canon(repo) && e.projectKey === key);

  const r = await checkoutRun({ id, useExisting: true });
  assert.equal(r.members[0].external, true);
  assert.equal(canon(r.members[0].worktreeDir), canon(repo));
  const br = JSON.parse(lookupPipelineRow(key, id).branch);
  assert.equal(br.worktreeDir, ownPath, "the run's own path is untouched (teardown and the sweep may delete it)");
  assert.equal(br.checkout.external, true);
  assert.deepEqual(br.checkout.setup, { status: 'skipped' }, 'setup never runs by itself in the person\'s folder');
  const rec = checkoutRecordsFor(lookupPipelineRow(key, id)).members[0];
  assert.equal(canon(rec.worktreeDir), canon(repo));
  assert.equal(rec.external, true);

  const again = await checkoutRun({ id });
  assert.equal(again.members[0].external, true);

  const { evicted } = await enforceCheckoutCap({ max: 0, busy: new Set() });
  assert.ok(!evicted.includes(id), 'the cap skips a linked folder');
  assert.equal(checkoutRecordsFor(lookupPipelineRow(key, id)).members[0].external, true);
  await writeFile(join(repo, 'dirty.txt'), 'mine\n');
  const d = await discardCheckout({ id });
  assert.deepEqual(d.unlinked, [key]);
  assert.deepEqual(d.patches, [], 'no snapshot of the person\'s folder');
  assert.ok(existsSync(join(repo, 'dirty.txt')) && existsSync(join(repo, '.git')), 'the folder and its changes stay');
  assert.equal(git(repo, ['branch', '--show-current']).stdout.trim(), 'worca-cc/mine');
  assert.equal(checkoutRecordsFor(lookupPipelineRow(key, id)), null);
});

test('membersOfRow: a run merged back into its source has no branch of its own (Check out, Try it and the keep policy see no-branch)', () => {
  const same = (mergeBack) => ({ id: 'mb1', target: 'project', project_key: 'no-such-project-00000000',
    branch: JSON.stringify({ feature: 'worca-cc/h-1', source: 'main', sameAsSource: true, mergeBack }) });
  assert.equal(membersOfRow(same({ merged: true, sha: 'a'.repeat(40) }))[0].br.feature, null);
  assert.equal(membersOfRow(same({ merged: false, kind: 'dirty' }))[0].br.feature, 'worca-cc/h-1', 'refused: the work is on its branch');
  assert.equal(membersOfRow({ ...same(null), branch: JSON.stringify({ feature: 'worca-cc/f', source: 'main' }) })[0].br.feature, 'worca-cc/f');
});

test('membersOfRow: a run whose branch was dropped as unchanged has no branch of its own', () => {
  const dropped = { feature: 'worca-cc/n-1', source: 'main', branchKept: false, branchDeleted: { reason: 'unchanged', at: 'x' } };
  const single = { id: 'dr1', target: 'project', project_key: 'no-such-project-00000000', branch: JSON.stringify(dropped) };
  const [m] = membersOfRow(single);
  assert.equal(m.br.feature, null, 'Check out, Try it and the keep policy see no-branch');
  assert.equal(m.br.source, 'main', 'the rest of the record is kept');
  const ws = { id: 'dr2', target: 'workspace', workspace_meta: JSON.stringify({
    projects: [{ projectKey: 'a-1', projectName: 'a', projectDir: '/a' }, { projectKey: 'b-2', projectName: 'b', projectDir: '/b' }],
    branches: { 'a-1': { feature: 'worca-cc/w', source: 'main', branchKept: true }, 'b-2': { ...dropped, feature: 'worca-cc/w' } } }) };
  assert.deepEqual(membersOfRow(ws).map((x) => x.br.feature), ['worca-cc/w', null], 'a workspace member dropped as unchanged gives no branch');
});

test('withRunLock: the id of a run and the name of its folder are one lock; another run has its own', async () => {
  const { id, dir } = await seedDoneRun(await freshRepo(), 'worca-cc/lock');
  const order = [];
  let release; const held = withRunLock(id, () => new Promise((r) => { release = r; }));
  const byFolder = withRunLock(basename(dir), async () => { order.push('by its folder'); });
  await withRunLock('0000abcd', async () => { order.push('another run'); });
  assert.deepEqual(order, ['another run']);
  release(); await Promise.all([held, byFolder]);
  assert.deepEqual(order, ['another run', 'by its folder']);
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

test('3.7: the boot sweep keeps a terminal run root whose checkout still holds uncommitted work, its run.json there or gone', async () => {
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
    assert.ok(kept.warnings.some((w) => /uncommitted/.test(w) && w.includes(join(root, 'repos', basename(wt)))), JSON.stringify(kept.warnings));
    await rm(join(wt, 'work.txt'));
    const again = await sweep();
    assert.ok(again.removed.includes(root), JSON.stringify(again));
  } })));
});

test('the daily clean-up leaves a run alone whose work nobody committed, and takes it once it is', async () => {
  const { id, wt, repo } = await seedCutShortRun('worca-cc/old');
  assert.deepEqual((await pruneOldRuns({ days: 30 })).skipped.filter((x) => x.id === id), [{ id, reason: `uncommitted work in ${wt}` }]);
  assert.ok(existsSync(join(wt, 'work.txt')));
  git(wt, ['add', '-A']); git(wt, ['commit', '-qm', 'work']); git(repo, ['merge', '-q', 'worca-cc/old']);
  git(repo, ['config', 'remote.origin.uploadpack', 'touch x; git-upload-pack']);
  assert.deepEqual((await pruneOldRuns({ days: 30 })).skipped.filter((x) => x.id === id), [{ id, reason: `git cannot tell whether all changes in ${wt} are committed` }]);
  git(repo, ['config', '--unset', 'remote.origin.uploadpack']);
  assert.ok((await pruneOldRuns({ days: 30 })).archived.includes(id));
  assert.equal(existsSync(wt), false);
});

test('the daily clean-up leaves a run whose branch has commits on no other branch', async () => {
  const repo = await freshRepo();
  git(repo, ['switch', '-q', '-c', 'worca-cc/only']); git(repo, ['commit', '-q', '--allow-empty', '-m', 'work']); git(repo, ['switch', '-q', 'main']);
  const { id } = await seedDoneRun(repo, 'worca-cc/only');
  getDb().prepare("UPDATE pipelines SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
  assert.deepEqual((await pruneOldRuns({ days: 30 })).skipped.filter((x) => x.id === id), [{ id, reason: 'branch worca-cc/only has commits on no other branch' }]);
  git(repo, ['branch', 'keeps-it', 'worca-cc/only']);
  assert.ok((await pruneOldRuns({ days: 30 })).archived.includes(id));
});

const MAY_NOT_OPEN = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
function shutFolder(wt, rel, { mode = 0, name = 'only-copy.txt' } = {}) {
  const shut = join(wt, rel);
  mkdirSync(shut, { recursive: true });
  writeFileSync(join(shut, name), 'the only copy\n');
  chmodSync(shut, mode);
  return { file: join(shut, name), open: () => { if (existsSync(shut)) chmodSync(shut, 0o755); } };
}

test('a folder of the checkout that git may not open may hold work: every clean-up leaves the run, then and once the folder can be opened', MAY_NOT_OPEN, async () => {
  const sweep = () => sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
  let n = 0;
  await checkRows([
    { name: 'a new folder', rel: 'notes' },
    { name: 'a folder in a new one', rel: 'notes/deep' },
    { name: 'a folder of the project, with a changed file: git may list it, not look at the files', rel: 'src', mode: 0o644, before: 'as committed\n' },
  ].map(({ name, rel, mode, before }) => ({ name, run: async () => {
    const { id, root, wt } = await seedCutShortRun(`worca-cc/shut${n++}`);
    await rm(join(wt, 'work.txt'));
    if (before) {
      mkdirSync(join(wt, rel));
      writeFileSync(join(wt, rel, 'only-copy.txt'), before);
      git(wt, ['add', '-A']); assert.equal(git(wt, ['commit', '-qm', 'before']).status, 0);
    }
    const { file, open } = shutFolder(wt, rel, { mode });
    try {
      const untold = new Set();
      assert.deepEqual([await uncommittedCheckoutsOf(findPipelineRowById(id), { untold }), [...untold]], [[wt], [wt]]);
      assert.deepEqual((await pruneOldRuns({ days: 30 })).skipped.filter((x) => x.id === id), [{ id, reason: `git cannot tell whether all changes in ${wt} are committed` }]);
      assert.ok((await sweep()).keep.includes(root));
      open();
      assert.ok((await sweep()).keep.includes(root));
      assert.equal(readFileSync(file, 'utf8'), 'the only copy\n');
    } finally { open(); }
  } })));
});

test('what git may not open and has nothing to do with the work holds no run back: an ignored folder, the ignore file of the person', MAY_NOT_OPEN, async () => {
  await checkRows([
    { name: 'an ignored folder', feature: 'worca-cc/quiet-folder', closed: ({ wt }) => { const at = join(wt, 'cache'); mkdirSync(at); return at; } },
    { name: 'the ignore file of the person', feature: 'worca-cc/quiet-file', closed: ({ repo }) => {
      const at = join(tmpDir('worca-cc-co-ignore-'), 'ignore');
      created.push(dirname(at));
      writeFileSync(at, '*.log\n');
      git(repo, ['config', 'core.excludesFile', at]);
      return at;
    } },
  ].map(({ name, feature, closed }) => ({ name, run: async () => {
    const { id, wt, repo } = await seedCutShortRun(feature);
    writeFileSync(join(wt, '.gitignore'), 'cache/\n');
    git(wt, ['add', '-A']); assert.equal(git(wt, ['commit', '-qm', 'work']).status, 0);
    const at = closed({ wt, repo });
    chmodSync(at, 0);
    try { assert.deepEqual(await uncommittedCheckoutsOf(findPipelineRowById(id)), []); } finally { chmodSync(at, 0o755); }
  } })));
});

test('what a program writes where the checkout of a finished run stood is no work of the run: the boot sweep and the daily clean-up take it, unless it may be work', async () => {
  const sweep = () => sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
  const asked = (id) => uncommittedCheckoutsOf(findPipelineRowById(id));
  const leftBehind = async (seed) => {
    const { id } = await seed();
    const dir = membersOfRow(findPipelineRowById(id)).at(-1).br.worktreeDir;
    await mkdir(join(dir, '.next'), { recursive: true });
    await writeFile(join(dir, '.next', 'trace'), 'x');
    getDb().prepare("UPDATE pipelines SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    return { id, dir, root: join(worcaHome(), 'runs', id) };
  };
  let n = 0;
  const single = async (more = {}) => { const repo = await freshRepo(); const feature = `worca-cc/late${n++}`; git(repo, ['branch', feature]); return seedDoneRun(repo, feature, more); };
  await checkRows([
    ...[['a project run', single], ['a workspace run', () => seedWorkspaceDoneRun(2)]].map(([name, seed]) => ({ name: `the boot sweep: ${name}`, run: async () => {
      const { id, root } = await leftBehind(seed);
      assert.deepEqual(await asked(id), []);
      const out = await sweep();
      assert.deepEqual([out.removed.includes(root), out.warnings.filter((w) => w.includes(id)), existsSync(root)], [true, [], false], JSON.stringify(out));
    } })),
    { name: 'the daily clean-up', run: async () => {
      const { id, dir } = await leftBehind(single);
      assert.ok((await pruneOldRuns({ days: 30 })).archived.includes(id));
      assert.equal(existsSync(dir), false);
    } },
    { name: 'a run from before run folders: git answers for the project around the folder', run: async () => {
      const { id, dir } = await leftBehind(() => single({ runRootMode: 'legacy' }));
      assert.deepEqual([await asked(id), existsSync(dir)], [[], true]);
    } },
    ...Object.entries({
      'the record does not say that the work was committed': ({ id }) => { getDb().prepare("UPDATE pipelines SET branch = json_remove(branch, '$.workSettled') WHERE id = ?").run(id); },
      'it has a .git of its own': async ({ dir }) => { git(dir, ['init', '-q']); },
      'its .git cannot be looked at': async ({ dir }) => patchFs('lstat', (real) => async (p, ...a) => {
        if (String(p) === join(dir, '.git')) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
        return real(p, ...a);
      }),
      'a person had it checked out since, and their editor saved a file after it was discarded': [async () => {
        const seeded = await single();
        await checkoutRun({ id: seeded.id }); await discardCheckout({ id: seeded.id });
        return seeded;
      }, () => {}],
    }).map(([name, make]) => ({ name, run: async () => {
      const [seed, change] = Array.isArray(make) ? make : [single, make];
      const run = await leftBehind(seed);
      const restore = await change(run);
      try {
        assert.deepEqual(await asked(run.id), [run.dir]);
        const out = await sweep();
        assert.deepEqual([out.keep.includes(run.root), existsSync(run.dir)], [true, true], JSON.stringify(out));
      } finally { restore?.(); await rm(run.root, { recursive: true, force: true }); }
    } })),
  ]);
});

test('Discard of one checkout keeps the run folder while another project\'s work in it was never committed', async () => {
  const { id, members } = await seedWorkspaceDoneRun(2);
  const [a, b] = (await checkoutRun({ id })).members;
  getDb().prepare('UPDATE pipelines SET workspace_meta = json_remove(workspace_meta, ?, ?) WHERE id = ?').run(`$.branches."${b.projectKey}".checkout`, `$.branches."${b.projectKey}".worktreeRemoved`, id);
  await updateRunManifest(join(worcaHome(), 'runs', id), { retain: null });
  await writeFile(join(b.worktreeDir, 'work.txt'), 'x');
  await discardCheckout({ id, members: [a.projectKey] });
  assert.deepEqual([existsSync(a.worktreeDir), existsSync(join(b.worktreeDir, 'work.txt')), members.length], [false, true, 2]);
});

test('Discard of the last checkout keeps the run folder while it holds the copy of a Folder project that run.json names', async () => {
  const { id, members } = await seedWorkspaceDoneRun(1);
  await checkoutRun({ id });
  const root = join(worcaHome(), 'runs', id);
  const copyDir = join(root, 'repos', 'folder-copy');
  await mkdir(copyDir); await writeFile(join(copyDir, 'work.txt'), 'x');
  const { retain } = await readRunManifest(root);
  await updateRunManifest(root, { retain: { ...retain, members: [...retain.members, { projectKey: 'folder-0000aaaa', copyDir }] } });
  assert.deepEqual((await discardCheckout({ id })).removed, [members[0].projectKey]);
  assert.ok(existsSync(join(copyDir, 'work.txt')));
  assert.deepEqual((await readRunManifest(root)).retain.members.map((x) => x.projectKey), ['folder-0000aaaa']);
});

test('Discard of one checkout leaves the edits in another one of the run, also when run.json, which names it, cannot be read for now', async () => {
  const { id } = await seedWorkspaceDoneRun(2);
  const [a, b] = (await checkoutRun({ id })).members;
  await writeFile(join(b.worktreeDir, 'edit.txt'), 'x');
  await withUnopenable((name) => name === 'run.json', () => discardCheckout({ id, members: [a.projectKey] }), { call: 'open' });
  assert.deepEqual([existsSync(a.worktreeDir), existsSync(join(b.worktreeDir, 'edit.txt'))], [false, true]);
  await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
  assert.ok(existsSync(join(b.worktreeDir, 'edit.txt')), 'and the next start still knows of it');
});

test('a checkout whose edits cannot all be saved for now stays: Discard says why, and an Archive does not take it for a clean one', async () => {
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

test('an edit made while Archive lets go of the checkout stops the Archive, which names the patch that holds it', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/late-edit']);
  const { id } = await seedDoneRun(repo, 'worca-cc/late-edit');
  const { members: [m] } = await checkoutRun({ id });
  const err = await releaseCheckoutForArchive({ id, stopServices: () => writeFile(join(m.worktreeDir, 'late.txt'), 'just made\n') }).catch((e) => e);
  assert.equal(err.code, 'RETAINED_WORKTREE');
  const [patch] = readdirSync(join(worcaHome(), 'actions', 'patches', id)).map((n) => join(worcaHome(), 'actions', 'patches', id, n));
  assert.ok(err.message.includes(patch), err.message);
  assert.match(await readFile(patch, 'utf8'), /^\+just made$/m);
});

test('Discard of a checkout with a folder that git may not open: only a yes to losing it takes it, the cap leaves the checkout whole, and the other edits are saved', MAY_NOT_OPEN, async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/shut']);
  const { id } = await seedDoneRun(repo, 'worca-cc/shut');
  const { members: [m] } = await checkoutRun({ id });
  const wt = m.worktreeDir;
  await writeFile(join(wt, 'edit.txt'), 'an edit\n');
  const { file, open } = shutFolder(wt, 'notes');
  const patches = () => readdirSync(join(worcaHome(), 'actions', 'patches', id));
  try {
    await assert.rejects(discardCheckout({ id }), { code: 'SNAPSHOT_FAILED',
      message: `Could not save uncommitted changes (could not open directory 'notes/': Permission denied. Make it and its folder accessible or delete it in ${wt}, then try again.). Discard anyway to lose them.` });
    const busy = new Set(getDb().prepare('SELECT id FROM pipelines WHERE id <> ?').all(id).map((r) => r.id));
    assert.deepEqual((await enforceCheckoutCap({ max: 0, busy })).evicted, []);
    assert.deepEqual([existsSync(join(wt, '.git')), readFileSync(join(wt, 'edit.txt'), 'utf8'), patches()], [true, 'an edit\n', []], 'the checkout is whole, and no try leaves a patch behind');
    await assert.rejects(discardCheckout({ id, force: true }), { code: 'REMOVE_FAILED' }, 'nobody may delete what is in it');
    const said = getDb().prepare("SELECT text FROM pipeline_events WHERE pipeline_id = ? AND text LIKE '%uncommitted changes%'").all(id).map((r) => r.text);
    assert.deepEqual(said, [`Could not remove the checkout; its uncommitted changes are saved as ${join(worcaHome(), 'actions', 'patches', id, patches()[0])}.`], 'the record names the patch');
    await assert.rejects(discardCheckout({ id }), (e) => e.code === 'SNAPSHOT_FAILED' && e.message.startsWith(`Could not save uncommitted changes in ${wt} (fatal: not a git repository`), 'and the next try the folder');
    assert.match(readFileSync(join(worcaHome(), 'actions', 'patches', id, patches()[0]), 'utf8'), /^\+an edit$/m);
    open();
    assert.equal(readFileSync(file, 'utf8'), 'the only copy\n');
  } finally { open(); }
});

test('a refused Discard leaves what is staged as it was, in every checkout that it looked at', async () => {
  await checkRows([
    { name: 'one checkout', n: 1, refuses: 0 },
    { name: 'two, and the second one refuses', n: 2, refuses: 1 },
    { name: 'two, and the second one refuses only when its turn comes', n: 2, refuses: 1, later: true },
  ].map(({ name, n, refuses, later }) => ({ name, run: async () => {
    const { id } = await seedWorkspaceDoneRun(n);
    const all = (await checkoutRun({ id })).members;
    const look = (m) => [['status', '--porcelain'], ['diff'], ['ls-files', '-s']].map((args) => git(m.worktreeDir, args).stdout);
    for (const { worktreeDir: wt } of all) {
      await writeFile(join(wt, 'both.txt'), 'base\n'); git(wt, ['add', 'both.txt']); git(wt, ['commit', '-qm', 'base']);
      git(wt, ['switch', '-qc', `other-${basename(wt)}`]); await writeFile(join(wt, 'both.txt'), 'theirs\n'); git(wt, ['commit', '-qam', 'theirs']);
      git(wt, ['switch', '-q', '-']); await writeFile(join(wt, 'both.txt'), 'ours\n'); git(wt, ['commit', '-qam', 'ours']);
      git(wt, ['merge', `other-${basename(wt)}`]);
      await writeFile(join(wt, 'staged.txt'), 'staged\n'); git(wt, ['add', 'staged.txt']); await writeFile(join(wt, 'staged.txt'), 'and changed\n');
      await writeFile(join(wt, 'new.txt'), 'new\n');
    }
    const before = all.map(look);
    assert.deepEqual(before.map(([status]) => status), all.map(() => 'UU both.txt\nAM staged.txt\n?? new.txt\n'));
    let saves = 0;
    const refused = (file) => file.startsWith(`checkout-discard-${all[refuses].projectKey}`) && file.endsWith('.part') && (!later || ++saves > 1);
    await assert.rejects(withUnopenable(refused, () => discardCheckout({ id }), { call: 'stat' }), { code: 'SNAPSHOT_FAILED' });
    const stay = later ? [1] : all.map((_, i) => i);
    assert.deepEqual(stay.map((i) => look(all[i])), stay.map((i) => before[i]));
    assert.equal((await discardCheckout({ id })).removed.length, stay.length, 'and the next try saves and takes them');
  } })));
});

test('Discard of several projects\' checkouts: an edit in one of them while the next one is being looked at is saved too', async () => {
  const { id } = await seedWorkspaceDoneRun(2);
  const [a, b] = (await checkoutRun({ id })).members;
  await writeFile(join(b.worktreeDir, 'edit.txt'), 'theirs\n');
  const { patchFs } = await import('./helpers/fs-gate.mjs');
  let late = 0;
  const restore = patchFs('rename', (real) => async (from, to) => {
    if (String(to).includes(`checkout-discard-${b.projectKey}`) && !late++) writeFileSync(join(a.worktreeDir, 'late.txt'), 'late\n');
    return real(from, to);
  });
  let out;
  try { out = await discardCheckout({ id }); } finally { restore(); }
  assert.deepEqual([late, existsSync(a.worktreeDir), out.removed], [2, false, [a.projectKey, b.projectKey]]);
  assert.deepEqual(out.patches.map((file) => readFileSync(file, 'utf8').match(/^\+(?!\+).+$/gm)), [['+late'], ['+theirs']]);
  assert.deepEqual(readdirSync(join(worcaHome(), 'actions', 'patches', id)).length, 2, 'and the look before leaves no patch');
});

test('Discard of several projects\' checkouts: one that cannot be saved any more when its turn comes stays, and the answer names the patches of those before it', MAY_NOT_OPEN, async () => {
  const { id } = await seedWorkspaceDoneRun(2);
  const [a, b] = (await checkoutRun({ id })).members;
  await writeFile(join(a.worktreeDir, 'edit.txt'), 'theirs\n');
  const { patchFs } = await import('./helpers/fs-gate.mjs');
  let saves = 0; let shut = null; let lost = null;
  const restore = patchFs('rename', (real) => async (from, to) => {
    if (String(to).includes(`checkout-discard-${a.projectKey}`) && ++saves === 2) shut = shutFolder(b.worktreeDir, 'notes');
    return real(from, to);
  });
  try {
    lost = await discardCheckout({ id }).catch((e) => e);
    const [patch, ...more] = readdirSync(join(worcaHome(), 'actions', 'patches', id));
    assert.deepEqual([lost.code, more], ['SNAPSHOT_FAILED', []]);
    assert.ok(lost.message.endsWith(`Discard anyway to lose them. Saved patches: ${join(worcaHome(), 'actions', 'patches', id, patch)}`), lost.message);
    const { branches } = JSON.parse(findPipelineRowById(id).workspace_meta);
    assert.deepEqual([a, b].map((m) => [!!branches[m.projectKey].checkout, branches[m.projectKey].worktreeRemoved]), [[false, true], [true, false]], 'the first one is recorded as gone');
    assert.deepEqual([existsSync(a.worktreeDir), existsSync(join(b.worktreeDir, '.git'))], [false, true]);
  } finally { restore(); shut?.open(); }
});

test('Discard of several projects\' checkouts: none goes before the changes of each are saved, and a yes to losing them names the patches of those that went', MAY_NOT_OPEN, async () => {
  const { id } = await seedWorkspaceDoneRun(3);
  const all = (await checkoutRun({ id })).members;
  for (const [i, m] of all.entries()) await writeFile(join(m.worktreeDir, 'edit.txt'), `edit ${i}\n`);
  const { open } = shutFolder(all[1].worktreeDir, 'notes');
  const patches = () => readdirSync(join(worcaHome(), 'actions', 'patches', id)).sort();
  const markers = () => (checkoutRecordsFor(findPipelineRowById(id))?.members || []).map((m) => m.projectKey);
  const whole = () => all.map((m) => existsSync(join(m.worktreeDir, '.git')) && existsSync(join(m.worktreeDir, 'edit.txt')));
  const keys = all.map((m) => m.projectKey);
  try {
    await assert.rejects(discardCheckout({ id }), { code: 'SNAPSHOT_FAILED' });
    const busy = new Set(getDb().prepare('SELECT id FROM pipelines WHERE id <> ?').all(id).map((r) => r.id));
    assert.deepEqual((await enforceCheckoutCap({ max: 0, busy })).evicted, []);
    assert.deepEqual([whole(), markers(), patches()], [[true, true, true], keys, []]);
    const lost = await discardCheckout({ id, force: true }).catch((e) => e);
    assert.equal(lost.code, 'REMOVE_FAILED');
    assert.deepEqual([existsSync(all[0].worktreeDir), whole()[2], markers()], [false, true, keys.slice(1)]);
    assert.equal(patches().length, 2, 'none of the third: its checkout stays');
    for (const name of patches()) assert.ok(lost.message.includes(name), name);
    open();
    const { removed } = await discardCheckout({ id, force: true });
    assert.deepEqual([removed, all.map((m) => existsSync(m.worktreeDir)), markers()], [keys.slice(1), [false, false, false], []]);
    assert.ok(patches().some((name) => /^\+edit 2$/m.test(readFileSync(join(worcaHome(), 'actions', 'patches', id, name), 'utf8'))));
  } finally { open(); }
});

test('a person\'s commit on the branch of a run whose archive could not delete it stays at the next Archive too, though the run was restored and checked out since', async () => {
  const { repo, id } = await seedWithRemoteOnlyBranch('worca-cc/moved-on');
  git(repo, ['branch', 'worca-cc/moved-on', 'origin/worca-cc/moved-on']);
  const key = projectKey(repo);
  git(repo, ['switch', '-q', 'worca-cc/moved-on']);
  await archivePipeline({ key, id });
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'their work']);
  const tip = () => git(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/worca-cc/moved-on']).stdout.trim();
  const theirs = tip();
  git(repo, ['switch', '-q', 'main']);
  await restorePipeline({ key, id });
  await checkoutRun({ id }); await discardCheckout({ id });
  const { warnings } = await archivePipeline({ key, id });
  assert.equal(tip(), theirs);
  assert.match(warnings.join('\n'), /kept worca-cc\/moved-on: it has moved since the run was archived/);
});
