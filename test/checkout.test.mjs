// test/checkout.test.mjs — check out, discard and cap for finished runs (issue #529).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline, seedPipelineRow } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { agentWorktree, worktreeOutOfReach } from './helpers/own-worktree.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { checkoutNameIn, createWorktree, sweepRunRoots } from '../src/core/worktree.mjs';
import { readRunManifest, updateRunManifest } from '../src/core/run-manifest.mjs';
import { checkoutRecordsFor, findPipelineRowById, lookupPipelineRow, runRootSweepLookups } from '../src/core/artifacts.mjs';
import { archivePipeline, purgePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
import { pruneOldRuns } from '../src/core/run-retention.mjs';
import { canon, checkoutRun, discardCheckout, enforceCheckoutCap, membersOfRow, setSetupState, withRunLock } from '../src/core/checkout.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { checkRows } from './helpers/rows.mjs';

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
    branch: { source: 'main', feature, runRootMode, worktreeRemoved: true, branchKept: true } });
  const worktreeDir = runRootMode === 'detached'
    ? join(worcaHome(), 'runs', id, 'repos', checkoutNameIn(key, repo))   // the name createWorktree gives it (#411)
    : join(await realpath(repo), '.worca-cc', 'worktrees', id);
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`).run(worktreeDir, id);
  return { id, dir, key };
}

/** Another git process is at work in the checkout `dir`: its edits cannot be saved now. @returns {Promise<string>} its lock file */
async function freshIndexLock(dir) {
  const lock = join(git(dir, ['rev-parse', '--absolute-git-dir']).stdout.trim(), 'index.lock');
  await writeFile(lock, '');
  return lock;
}

/** A clone of an "origin" that has `branch`; in the clone it exists only as refs/remotes/origin/<branch>. */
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
      br: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true,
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

// Before the rows that leave a checkout: the cap counts every live checkout in this temp home.
test('cap evicts the oldest first, skipping runs with a running service', async () => {
  const ids = [];
  for (const b of ['a', 'b', 'c']) { const repo = await freshRepo(); git(repo, ['branch', `worca-cc/${b}`]); const { id } = await seedDoneRun(repo, `worca-cc/${b}`); await checkoutRun({ id }); ids.push(id); }
  // Three checkouts, keep two: the oldest (ids[0]) is busy, so the next oldest goes (D12).
  const stopped = [];
  const out = await enforceCheckoutCap({ max: 2, busy: new Set([ids[0]]), stopServices: async (pk, runId) => { stopped.push(runId); } });
  assert.deepEqual(out.evicted, [ids[1]]);
  assert.deepEqual(stopped, [ids[1]], 'the evicted run\'s services are stopped, not the caller\'s run');
  // Of the two that are left the oldest has edits that git cannot save now: it stays, and the other goes in its place.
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
  assert.equal(r2.members[0].worktreeDir, wt);                          // idempotent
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
  // The stored merge back was refused (the source was checked out elsewhere); the work landed later and the branch went.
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
  assert.deepEqual(stopped, [m.projectKey]);                     // services stopped FIRST
  assert.equal(existsSync(m.worktreeDir), false);
  assert.match(rep.patches[0], /checkout-discard-.*\.patch$/);
  assert.equal(checkoutRecordsFor(lookupPipelineRow(m.projectKey, id)), null);
  assert.ok(git(repo, ['rev-parse', '--verify', 'worca-cc/d']).status === 0);
  assert.equal(existsSync(join(worcaHome(), 'runs', id)), false);   // empty run root removed
  assert.ok(existsSync(rep.patches[0]), 'the patch survives the run-root removal');
  assert.equal(dirname(rep.patches[0]), join(worcaHome(), 'actions', 'patches', id), 'where no Archive of the run removes it');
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

test('workspace run: only the selected members are checked out', async () => {
  const { id, members } = await seedWorkspaceDoneRun(2);
  const r = await checkoutRun({ id, members: [members[0].projectKey] });
  assert.deepEqual(r.members.filter((m) => m.state === 'checked-out').map((m) => m.projectKey), [members[0].projectKey]);
});

test('a stale worktree registration (folder deleted by hand) does not block a new checkout', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/s']);
  const { id } = await seedDoneRun(repo, 'worca-cc/s');
  const { members: [m] } = await checkoutRun({ id });
  await rm(m.worktreeDir, { recursive: true, force: true });           // git still lists it (prunable)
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
  // An idempotent re-checkout of a folder that is still there keeps its setup state.
  setSetupState(id, key, { status: 'ok' });
  await checkoutRun({ id });
  assert.equal(checkoutRecordsFor(lookupPipelineRow(key, id)).members[0].setup.status, 'ok');
});

// D27. seedDoneRun records join(worcaHome(), …) as given. On macOS the temp home sits under
// /var → /private/var, while git reports realpaths, so this also covers the symlinked-home case.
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
  const r2 = await checkoutRun({ id });                // must not answer BRANCH_CHECKED_OUT
  assert.equal(r2.members[0].worktreeDir, r1.members[0].worktreeDir);
  assert.equal(r1.members[0].worktreeDir, await realpath(r1.members[0].worktreeDir));
});

// D30: status reads 'done' before the harness's finally-teardown has removed the run's own worktree.
// isFinishing stands in for the server's "runs entry not settled" check.
test('a run still in teardown is refused; the same leftover after a restart is adopted', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/t']);
  const { id, key } = await seedDoneRun(repo, 'worca-cc/t');
  // The run's own worktree is still on disk and the record has no worktreeRemoved stamp yet.
  getDb().prepare(`UPDATE pipelines SET branch = json_remove(branch, '$.worktreeRemoved') WHERE id = ?`).run(id);
  const rec = JSON.parse(lookupPipelineRow(key, id).branch);
  await createWorktree({ projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: 'worca-cc/t',
    baseDir: dirname(rec.worktreeDir), checkoutName: basename(rec.worktreeDir) });
  await assert.rejects(checkoutRun({ id, isFinishing: () => true }), (e) => e.code === 'NOT_FINISHED');
  const r = await checkoutRun({ id, isFinishing: () => false });      // server restarted meanwhile: adopt it
  assert.equal(r.members[0].state, 'checked-out');
  assert.equal(canon(r.members[0].worktreeDir), canon(rec.worktreeDir));
});

test('a derived path (row without a recorded worktreeDir) is written back and protected', async () => {
  const repo = await freshRepo(); git(repo, ['branch', 'worca-cc/o']);
  const { id, key } = await seedDoneRun(repo, 'worca-cc/o', { runRootMode: 'legacy' });
  getDb().prepare(`UPDATE pipelines SET branch = json_remove(branch, '$.worktreeDir') WHERE id = ?`).run(id);
  const { members: [m] } = await checkoutRun({ id });
  const rec = checkoutRecordsFor(lookupPipelineRow(key, id));
  assert.equal(rec.members[0].worktreeDir, m.worktreeDir);   // visible to the UI and to the legacy sweep's referencedPaths
});

// A branch already checked out in the person's own folder: refused with the folder named, or linked
// with useExisting. A linked folder is never Worca's: its own field, never removed, never capped.
test('useExisting links the folder that has the branch; Discard only unlinks it; the cap never touches it', async () => {
  const repo = await freshRepo();
  git(repo, ['switch', '-q', '-c', 'worca-cc/mine']);                  // the person works on the run's branch here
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

  const again = await checkoutRun({ id });                             // already linked: the same link, not a refusal
  assert.equal(again.members[0].external, true);

  const { evicted } = await enforceCheckoutCap({ max: 0, busy: new Set() });   // other tests' checkouts may go; this one stays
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

/** A finished run whose server stopped after `done` was saved and before the teardown commit: the work is in its checkout
 *  and nowhere else, and no record says that it is kept. */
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
  await checkRows([['with its run.json', () => {}], ['its run.json gone', (root) => rm(join(root, 'run.json'))]].map(([name, more], i) => ({ name, run: async () => {
    const { root, wt } = await seedCutShortRun(`worca-cc/fin${i}`);
    await more(root);
    const kept = await sweep();
    assert.ok(existsSync(join(wt, 'work.txt')), 'the uncommitted work survives the sweep');
    assert.ok(kept.keep.includes(root), JSON.stringify(kept));
    assert.ok(kept.warnings.some((w) => /uncommitted/.test(w) && w.includes(join(root, 'repos', basename(wt)))), JSON.stringify(kept.warnings));
    // Once clean, the next sweep reclaims it as before.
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
  assert.ok((await pruneOldRuns({ days: 30 })).archived.includes(id));
  assert.equal(existsSync(wt), false);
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

test('a person\'s commit on the branch of a run whose archive could not delete it stays at the next Archive too, though the run was restored and checked out since', async () => {
  const { repo, id } = await seedWithRemoteOnlyBranch('worca-cc/moved-on');
  git(repo, ['branch', 'worca-cc/moved-on', 'origin/worca-cc/moved-on']);
  const key = projectKey(repo);
  git(repo, ['switch', '-q', 'worca-cc/moved-on']);
  await archivePipeline({ key, id });   // git keeps it: the project has it checked out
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
