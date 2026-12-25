// test/checkout-free-branch.test.mjs — freeBranchCheckout (#619): before a PR fix run, Worca
// releases a branch checkout only when it provably owns the one holder and nothing uses it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline, seedPipelineRow } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { getDb, _resetForTests } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { checkoutRecordsFor, lookupPipelineRow } from '../src/core/artifacts.mjs';
import { checkoutRun, discardCheckout, fastForwardSource, freeBranchCheckout } from '../src/core/checkout.mjs';
import { archivePipeline } from '../src/core/pipeline-delete.mjs';
import { checkRows } from './helpers/rows.mjs';
import { withDiskError } from './helpers/fs-gate.mjs';
import { isRegistered, moveAway, worktreeOutOfReach } from './helpers/own-worktree.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { openBranchWorktree } from '../src/core/terminal/worktrees.mjs';
import { createWorktree, removeWorktree } from '../src/core/worktree.mjs';
import { forgetGoneWorktrees } from '../src/core/worktree-registry.mjs';

useTempHome(after, 'worca-cc-free-branch-');

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const created = [];
function freshRepo() {
  const dir = templateRepo('fb', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  return dir;
}
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

async function seedDoneRun(repo, feature) {
  const { id, key } = await seedPipeline(repo, { status: 'done',
    branch: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`)
    .run(join(worcaHome(), 'runs', id, 'repos', key), id);
  return { id, key };
}

async function seedWorkspaceDoneRun(n) {
  const id = randomUUID().slice(0, 8);
  const members = [];
  for (let i = 0; i < n; i++) {
    const repo = freshRepo(); const feature = `worca-cc/fbw${i}`; git(repo, ['branch', feature]);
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

test('no holder: nothing to release', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/none']);
  assert.deepEqual(await freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/none' }), { released: false });
});

test('an idle kept project checkout is released, dirty work patched, the branch kept', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/idle']);
  const { id } = await seedDoneRun(repo, 'worca-cc/idle');
  const { members: [m] } = await checkoutRun({ id });
  await writeFile(join(m.worktreeDir, 'edit.txt'), 'x');
  const stopped = [];
  const out = await freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/idle', stopServices: async (pk) => { stopped.push(pk); } });
  assert.deepEqual(out, { released: true, runId: id, projectKey: m.projectKey });
  assert.deepEqual(stopped, [m.projectKey]);
  assert.equal(existsSync(m.worktreeDir), false);
  assert.equal(checkoutRecordsFor(lookupPipelineRow(m.projectKey, id)), null);
  assert.equal(git(repo, ['rev-parse', '--verify', 'worca-cc/idle']).status, 0);
});

test('workspace: only the matched member is released, its sibling stays', async () => {
  const { id, members } = await seedWorkspaceDoneRun(2);
  const r = await checkoutRun({ id });
  const [a, b] = r.members;
  const out = await freeBranchCheckout({ projectDir: members[0].projectDir, branch: members[0].br.feature });
  assert.equal(out.released, true);
  assert.equal(out.projectKey, members[0].projectKey);
  assert.equal(existsSync(a.worktreeDir), false);
  assert.equal(existsSync(b.worktreeDir), true);
});

test('a busy (live or finishing) holder is refused', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/busy']);
  const { id } = await seedDoneRun(repo, 'worca-cc/busy');
  const { members: [m] } = await checkoutRun({ id });
  await assert.rejects(freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/busy', busy: new Set([id]) }), { code: 'BUSY' });
  assert.equal(existsSync(m.worktreeDir), true);
});

test('main, a foreign worktree, and an external (linked) holder are refused', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/foreign']);
  await assert.rejects(freeBranchCheckout({ projectDir: repo, branch: 'main' }), { code: 'MAIN_BRANCH' });
  const wt = tmpDir('worca-cc-fb-foreign-'); created.push(wt);
  await rm(wt, { recursive: true, force: true });
  assert.equal(git(repo, ['worktree', 'add', wt, 'worca-cc/foreign']).status, 0);
  await assert.rejects(freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/foreign' }), { code: 'FOREIGN_HOLDER' });
  assert.equal(existsSync(wt), true);

  // useExisting links the person's own folder: external, never released.
  const repo2 = freshRepo(); git(repo2, ['branch', 'worca-cc/ext']);
  const { id } = await seedDoneRun(repo2, 'worca-cc/ext');
  const wt2 = tmpDir('worca-cc-fb-ext-'); created.push(wt2);
  await rm(wt2, { recursive: true, force: true });
  assert.equal(git(repo2, ['worktree', 'add', wt2, 'worca-cc/ext']).status, 0);
  await checkoutRun({ id, useExisting: true });
  await assert.rejects(freeBranchCheckout({ projectDir: repo2, branch: 'worca-cc/ext' }), { code: 'FOREIGN_HOLDER' });
  assert.equal(existsSync(wt2), true);
});

test('a checkout deleted by hand holds its branch no longer, on a project run and on a workspace run; a worktree out of reach elsewhere still does', async () => {
  await checkRows([
    { name: 'a project run', seed: async (feature) => { const repo = freshRepo(); git(repo, ['branch', feature]); return { repo, ...(await seedDoneRun(repo, feature)) }; } },
    { name: 'a workspace run', feature: 'worca-cc/fbw1', seed: async () => { const { id, members } = await seedWorkspaceDoneRun(2); return { repo: members[1].projectDir, id }; } },
    ...Object.entries({
      'in the middle of a rebase': (dir) => { git(dir, ['commit', '-q', '--allow-empty', '-m', 'one']); git(dir, ['rebase', '-q', '--exec', 'false', 'HEAD~1']); },
      'in the middle of a bisect': (dir) => { git(dir, ['bisect', 'start']); git(dir, ['checkout', '-q', '--detach']); },
      'on another branch than the run\'s': (dir) => { git(dir, ['switch', '-q', '-c', 'side']); return 'side'; },
    }).map(([name, inIt]) => ({ name, inIt, seed: async (feature) => { const repo = freshRepo(); git(repo, ['branch', feature]); return { repo, ...(await seedDoneRun(repo, feature)) }; } })),
  ].map(({ name, feature: own = 'worca-cc/gone', seed, inIt = () => null }) => ({ name, run: async () => {
    const { repo, id } = await seed(own);
    const { members } = await checkoutRun({ id });
    const dir = members.at(-1).worktreeDir;
    const feature = inIt(dir) || own;
    assert.notEqual(git(repo, ['switch', feature]).status, 0, 'precondition: git holds the branch for the checkout');
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(await freeBranchCheckout({ projectDir: repo, branch: feature }), { released: false });
    assert.equal(isRegistered(repo, dir), false);
    assert.equal(git(repo, ['switch', feature]).status, 0, 'the branch can be used');
  } })));

  const repo = freshRepo();
  // Another run's checkout that is gone may have been moved away by a person: its branch was not asked for.
  const gone = {};
  for (const feature of ['worca-cc/asked', 'worca-cc/other']) {
    git(repo, ['branch', feature]);
    const { id } = await seedDoneRun(repo, feature);
    gone[feature] = (await checkoutRun({ id })).members[0].worktreeDir;
    await rm(gone[feature], { recursive: true, force: true });
  }
  await freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/asked' });
  assert.deepEqual(Object.values(gone).map((dir) => isRegistered(repo, dir)), [false, true]);

  const own = worktreeOutOfReach(repo, 'worca-cc/theirs');
  await seedDoneRun(repo, 'worca-cc/theirs');
  await assert.rejects(freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/theirs' }), { code: 'FOREIGN_HOLDER' });
  own.assertKept('a person\'s worktree on the run\'s branch');
});

test('a checkout that cannot be seen is not a deleted one: an empty folder at its path, or Worca\'s runs folder out of reach', async () => {
  await checkRows(Object.entries({
    'an empty folder': async (dir, refusal) => { refusal.code = 'SNAPSHOT_FAILED'; renameSync(dir, `${dir}-moved`); await mkdir(dir); return () => rm(`${dir}-moved`, { recursive: true }); },
    'the runs folder is on a disk that is away': async () => { const runs = join(worcaHome(), 'runs'); renameSync(runs, `${runs}-disk`); symlinkSync(join(worcaHome(), 'not-mounted'), runs); return async () => { await rm(runs); renameSync(`${runs}-disk`, runs); }; },
  }).map(([name, hide]) => ({ name, run: async () => {
    const feature = `worca-cc/${name.replace(/\W+/g, '-')}`;
    const repo = freshRepo(); git(repo, ['branch', feature]);
    const { id } = await seedDoneRun(repo, feature);
    const { members: [m] } = await checkoutRun({ id });
    const refusal = { code: 'FOREIGN_HOLDER' };
    const back = await hide(m.worktreeDir, refusal);
    try {
      await assert.rejects(freeBranchCheckout({ projectDir: repo, branch: feature }), refusal);
      assert.equal(isRegistered(repo, m.worktreeDir), true);
    } finally { await back(); }
  } })));
});

test('commits in a checkout the person moved away survive: Worca uses the branch again, and Archive then keeps it and says why', async () => {
  await checkRows(Object.entries({
    'Watch PR frees the branch': (projectDir, branch) => freeBranchCheckout({ projectDir, branch }),
    'a merge back looks at the branch': (projectDir, base) => fastForwardSource({ projectDir, base, to: git(projectDir, ['rev-parse', base]).stdout.trim(), busy: new Set() }),
    'nothing looks at it': async () => {},
  }).map(([name, use]) => ({ name, run: async () => {
    const feature = `worca-cc/moved-${name.toLowerCase().replace(/\W+/g, '-')}`;
    const repo = freshRepo(); git(repo, ['branch', feature]);
    const { id, key } = await seedDoneRun(repo, feature);
    const { members: [m] } = await checkoutRun({ id });
    git(m.worktreeDir, ['commit', '-q', '--allow-empty', '-m', 'their commit']);
    const tip = git(m.worktreeDir, ['rev-parse', 'HEAD']).stdout.trim();
    moveAway(m.worktreeDir);
    await use(repo, feature);
    const report = await archivePipeline({ key, id });
    assert.equal(git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${feature}`]).stdout.trim(), tip, 'the branch still has their commit');
    assert.ok(report.warnings.some((w) => w.includes(`kept ${feature}`) && w.includes(m.worktreeDir)), JSON.stringify(report.warnings));
  } })));
});

test('commits in a checkout the person moved away survive on the branch of another run than the one that was checked out', async () => {
  const [first, second] = ['worca-cc/first', 'worca-cc/second'];
  const runCheckout = async (repo, runs) => (await checkoutRun({ id: runs[0].id })).members[0].worktreeDir;
  await checkRows([
    { name: 'two runs on one branch, the checked out one archived first', features: [second, second], order: [0, 1] },
    { name: 'two runs on one branch, the checked out one archived last', features: [second, second], order: [1, 0] },
    { name: 'two runs on one branch, and git itself forgot the checkout', features: [second, second], order: [0, 1], use: async (repo) => { git(repo, ['worktree', 'prune', '--expire', 'now']); } },
    { name: 'the checkout was switched to the other run\'s branch', switchTo: second },
    { name: 'the checkout stopped in a rebase of the other run\'s branch', switchTo: second, rebase: true },
    { name: 'the checkout of a branch terminal, and then a new run worked on the branch', checkout: async (repo) => (await openBranchWorktree({ projectKey: projectKey(repo), projectDir: repo, branch: second })).dir,
      use: async (repo) => { const wt = await createWorktree({ projectDir: repo, pipelineId: 'newer', sourceBranch: 'main', featureBranch: second }); await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, force: true }); } },
  ].map(({ name, features = [first, second], order = [1], switchTo = null, rebase = false, checkout = runCheckout, use = (repo) => freeBranchCheckout({ projectDir: repo, branch: second }) }) => ({ name, run: async () => {
    const repo = freshRepo();
    for (const f of new Set(features)) git(repo, ['branch', f]);
    const runs = [await seedDoneRun(repo, features[0]), await seedDoneRun(repo, features[1])];
    const dir = await checkout(repo, runs);
    if (switchTo) git(dir, ['switch', '-q', switchTo]);
    git(dir, ['commit', '-q', '--allow-empty', '-m', 'their commit']);
    const tip = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
    if (rebase) git(dir, ['rebase', '-q', '--exec', 'false', 'HEAD~1']);
    moveAway(dir);
    await use(repo);
    assert.equal(isRegistered(repo, dir), false, 'precondition: the branch was let go of');
    const said = [];
    for (const i of order) said.push(...(await archivePipeline(runs[i])).warnings);
    assert.equal(git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${second}`]).stdout.trim(), tip, 'the branch still has their commit');
    assert.equal(said.filter((w) => w.includes(`kept ${second}`) && w.includes(dir)).length, order.length, JSON.stringify(said));
  } })));
});

test('an archived run lets go of no checkout: archive kept the branch for the one a person moved away', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/arch']);
  const { id, key } = await seedDoneRun(repo, 'worca-cc/arch');
  const { members: [m] } = await checkoutRun({ id });
  const putBack = moveAway(m.worktreeDir);
  await archivePipeline({ key, id });
  git(repo, ['branch', 'worca-cc/gone']);   // and a run in the list whose own checkout is gone, on a branch of its own
  const { members: [other] } = await checkoutRun({ id: (await seedDoneRun(repo, 'worca-cc/gone')).id });
  await rm(other.worktreeDir, { recursive: true, force: true });
  await freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/arch' }).catch(() => {});
  assert.ok(isRegistered(repo, m.worktreeDir), 'nothing but git knows of it now');
  mkdirSync(dirname(m.worktreeDir), { recursive: true });
  putBack();
  assert.equal(git(m.worktreeDir, ['branch', '--show-current']).stdout.trim(), 'worca-cc/arch', 'it works once it is back');
});

test('Check out of a branch held where no worktree can be used says so with the way out, and never links that folder', async () => {
  const deleted = (own) => { mkdirSync(join(dirname(own.dir), 'other')); };
  await checkRows([
    { name: 'the folder cannot be found', says: /cannot be found now/, kept: true },
    { name: 'something is left at its path', says: /has no "\.git" any more \(if your work is in it, run "git worktree repair"/, make: (own) => { mkdirSync(own.dir); writeFileSync(join(own.dir, 'server.log'), 'x\n'); },
      settle: (own) => { rmSync(own.dir, { recursive: true }); deleted(own); } },
    { name: 'a worktree that lost only its .git', says: /has no "\.git" any more/, make: (own) => { own.assertKept(); rmSync(join(own.dir, '.git')); },
      settle: (own, repo) => {
        writeFileSync(join(own.dir, 'theirs.txt'), 'their edit\n');
        assert.equal(git(repo, ['worktree', 'repair']).status, 0);
        assert.match(git(own.dir, ['status', '--porcelain']).stdout, /^ M theirs\.txt$/m, 'their work is in a worktree again');
        git(own.dir, ['switch', '-q', '--detach']);
      } },
    { name: 'a rebase that is not finished, in a folder that was deleted', says: /a rebase or a bisect of worca-cc\/unseen is not finished in .* cannot be found now/, before: (dir) => {
      assert.notEqual(git(dir, ['rebase', '-q', '--exec', 'false', 'HEAD~1']).status, 0);
    }, make: deleted, settle: (own, repo) => assert.equal(git(repo, ['worktree', 'remove', '-f', '-f', own.dir]).status, 0) },
  ].map(({ name, says, kept = false, before, make = () => {}, settle }) => ({ name, run: async () => {
    const repo = freshRepo();
    const own = worktreeOutOfReach(repo, 'worca-cc/unseen', { before });
    make(own);
    const { id } = await seedDoneRun(repo, 'worca-cc/unseen');
    for (const useExisting of [false, true]) {
      await assert.rejects(checkoutRun({ id, useExisting }), (e) => e.code === 'BRANCH_OUT_OF_REACH' && e.message.includes(own.dir) && says.test(e.message));
    }
    if (kept) own.assertKept();
    settle?.(own, repo);
    if (settle) assert.equal((await checkoutRun({ id })).members[0].state, 'checked-out', 'the way out it names works');
  } })));
});

test('Check out of a branch held in a folder that Worca may not look into names that folder, and never calls it a leftover to delete', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/shut']);
  const dir = join(tmpDir('worca-cc-fb-shut-'), 'theirs');
  assert.equal(git(repo, ['worktree', 'add', '-q', dir, 'worca-cc/shut']).status, 0);
  const { id } = await seedDoneRun(repo, 'worca-cc/shut');
  await withDiskError((p) => p.endsWith(join('theirs', '.git')), () => assert.rejects(checkoutRun({ id }),
    (e) => e.code === 'BRANCH_CHECKED_OUT' && !/any more/.test(e.message)));
});

test('a worktree of the person\'s that they deleted by hand holds its branch no longer, for whatever Worca does with it; Archive keeps what they committed there', async () => {
  const branchOf = (dir) => git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  await checkRows([
    { name: 'Check out', run: async (at) => { assert.equal(branchOf((await checkoutRun({ id: at.id })).members[0].worktreeDir), at.feature); await discardCheckout({ id: at.id }); } },
    { name: 'Use that folder, on a page from before', run: async (at) => { assert.deepEqual((await checkoutRun({ id: at.id, useExisting: true })).members.map((m) => [m.state, m.external]), [['checked-out', undefined]]); await discardCheckout({ id: at.id }); } },
    { name: 'a new run', run: async ({ repo, feature }) => { const wt = await createWorktree({ projectDir: repo, pipelineId: 'next', sourceBranch: 'main', featureBranch: feature }); await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, force: true }); } },
    { name: 'a pull request fix', run: async ({ repo, feature }) => { assert.deepEqual(await freeBranchCheckout({ projectDir: repo, branch: feature }), { released: false }); } },
    { name: 'a merge back', run: async ({ repo, feature, tip }) => {
      const to = git(repo, ['commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'a run']).stdout.trim();
      assert.equal((await fastForwardSource({ projectDir: repo, base: feature, to })).ok, true);
      git(repo, ['update-ref', `refs/heads/${feature}`, tip]);
    } },
    { name: 'a branch terminal', run: async ({ repo, feature }) => { const w = await openBranchWorktree({ projectKey: projectKey(repo), projectDir: repo, branch: feature }); assert.equal(w.detached, false); await removeWorktree({ projectDir: repo, worktreeDir: w.dir, force: true }); } },
  ].map(({ name, run }, i) => ({ name, run: async () => {
    const feature = `worca-cc/by-hand-${i}`;
    const repo = freshRepo(); git(repo, ['branch', feature]);
    const beside = tmpDir('worca-cc-fb-beside-');
    const dir = join(beside, 'theirs');
    mkdirSync(join(beside, 'other'));
    const { id, key } = await seedDoneRun(repo, feature);
    assert.equal(git(repo, ['worktree', 'add', '-q', dir, feature]).status, 0);
    git(dir, ['commit', '-q', '--allow-empty', '-m', 'their commit']);
    const tip = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
    rmSync(dir, { recursive: true });
    await run({ id, repo, feature, tip });
    assert.equal(isRegistered(repo, dir), false);
    const { warnings } = await archivePipeline({ key, id });
    assert.equal(git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${feature}`]).stdout.trim(), tip);
    assert.ok(warnings.some((w) => w.includes(`kept ${feature}`)), JSON.stringify(warnings));
  } })));
});

test('a gone checkout of a run that has not ended keeps its branch: the run goes on in it', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/parked']);
  const { id } = await seedDoneRun(repo, 'worca-cc/parked');
  const { members: [m] } = await checkoutRun({ id });
  await rm(m.worktreeDir, { recursive: true, force: true });
  getDb().prepare("UPDATE pipelines SET status = 'paused' WHERE id = ?").run(id);
  await assert.rejects(freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/parked' }), { code: 'FOREIGN_HOLDER' });
  assert.equal(isRegistered(repo, m.worktreeDir), true);
});

test('two Worca rows claiming the same holder are ambiguous', async () => {
  const repo = freshRepo(); git(repo, ['branch', 'worca-cc/amb']);
  const { id } = await seedDoneRun(repo, 'worca-cc/amb');
  const { members: [m] } = await checkoutRun({ id });
  const { id: id2 } = await seedDoneRun(repo, 'worca-cc/amb');
  const row = lookupPipelineRow(m.projectKey, id);
  getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(row.branch, id2);
  await assert.rejects(freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/amb' }), { code: 'AMBIGUOUS_HOLDER' });
  assert.equal(existsSync(m.worktreeDir), true);
});

test('commits in a checkout in the project\'s own folder (a run from before run folders) that the person moved away survive on another run\'s branch', async () => {
  const [first, second] = ['worca-cc/old-first', 'worca-cc/old-second'];
  const repo = freshRepo();
  for (const f of [first, second]) git(repo, ['branch', f]);
  const [a, b] = [await seedDoneRun(repo, first), await seedDoneRun(repo, second)];
  getDb().prepare("UPDATE pipelines SET branch = json_set(json_remove(branch, '$.worktreeDir'), '$.runRootMode', 'legacy') WHERE id = ?").run(a.id);
  const dir = (await checkoutRun({ id: a.id })).members[0].worktreeDir;
  assert.equal(basename(dir), a.id, 'precondition: <project>/.worca-cc/worktrees/<id>');
  git(dir, ['switch', '-q', second]);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'their commit']);
  const tip = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
  moveAway(dir);
  await freeBranchCheckout({ projectDir: repo, branch: second });
  assert.equal(isRegistered(repo, dir), false, 'precondition: the branch was let go of');
  const { warnings } = await archivePipeline(b);
  assert.equal(git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${second}`]).stdout.trim(), tip, 'the branch still has their commit');
  assert.ok(warnings.some((w) => w.includes(`kept ${second}`) && w.includes(dir)), JSON.stringify(warnings));
});

test('Discard of a checkout that the person had moved away: what they committed there stays on its branch, for Archive knows of it', async () => {
  await checkRows([
    ['they left a link to it', (dir, to) => symlinkSync(to, dir)],
    ['an empty folder stands there', (dir) => mkdirSync(dir)],
  ].map(([name, leave], i) => ({ name, run: async () => {
    const feature = `worca-cc/left-${i}`;
    const repo = freshRepo(); git(repo, ['branch', feature]);
    const { id, key } = await seedDoneRun(repo, feature);
    const { members: [m] } = await checkoutRun({ id });
    git(m.worktreeDir, ['commit', '-q', '--allow-empty', '-m', 'their commit']);
    const tip = git(m.worktreeDir, ['rev-parse', 'HEAD']).stdout.trim();
    const to = join(tmpDir('worca-cc-fb-moved-'), 'wt');
    renameSync(m.worktreeDir, to);
    leave(m.worktreeDir, to);
    await discardCheckout({ id, force: true });
    assert.equal(isRegistered(repo, m.worktreeDir), false, 'precondition: the branch was let go of');
    const { warnings } = await archivePipeline({ key, id });
    assert.equal(git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${feature}`]).stdout.trim(), tip, 'the branch still has their commit');
    assert.ok(warnings.some((w) => w.includes(`kept ${feature}`)), JSON.stringify(warnings));
  } })));
});

test('a home below a folder with an accent as Finder writes it: git still lets go of what Worca removed, and a person\'s commit still keeps its branch', { skip: process.platform !== 'darwin' && 'only macOS has two spellings of one name' }, async () => {
  const home = join(tmpDir('worca-cc-accent-'), 'Mu\u0308ller');   // decomposed, while git writes the composed form
  mkdirSync(home);
  const prev = process.env.WORCA_HOME;
  process.env.WORCA_HOME = home; _resetForTests();
  const registered = (repo) => git(repo, ['worktree', 'list', '--porcelain']).stdout.split('\n').filter((l) => l.startsWith('worktree ')).length - 1;
  const tipOf = (repo, name) => git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]).stdout.trim();
  try {
    await checkRows([
      { name: 'a run\'s checkout: checked out, checked out again, archived', run: async () => {
        const repo = freshRepo(); git(repo, ['branch', 'worca-cc/accent']);
        const run = await seedDoneRun(repo, 'worca-cc/accent');
        const { members: [m] } = await checkoutRun({ id: run.id });
        assert.equal((await checkoutRun({ id: run.id })).members[0].worktreeDir, m.worktreeDir, 'the same one again');
        assert.equal((await freeBranchCheckout({ projectDir: repo, branch: 'worca-cc/accent' })).released, true, 'known as Worca\'s own');
        assert.equal(registered(repo), 0);
        rmSync((await checkoutRun({ id: run.id })).members[0].worktreeDir, { recursive: true });
        assert.equal((await checkoutRun({ id: run.id })).members[0].state, 'checked-out', 'after it was deleted by hand');
        await discardCheckout({ id: run.id });
        assert.equal(registered(repo), 0);
      } },
      { name: 'a run that ended', run: async () => {
        const repo = freshRepo();
        const wt = await createWorktree({ projectDir: repo, pipelineId: 'accent01', sourceBranch: 'main', featureBranch: 'worca-cc/ended', baseDir: join(worcaHome(), 'runs', 'accent01', 'repos'), checkoutName: 'm' });
        await assert.rejects(createWorktree({ projectDir: repo, pipelineId: 'accent02', sourceBranch: 'main', featureBranch: 'worca-cc/ended' }), /already checked out in worktree/);
        await removeWorktree({ projectDir: repo, worktreeDir: wt.worktreeDir, force: true });
        assert.equal(registered(repo), 0);
        const { key, id } = await seedDoneRun(repo, 'worca-cc/ended');
        await archivePipeline({ key, id });
        assert.equal(tipOf(repo, 'worca-cc/ended'), '', 'archive deletes it');
        const gone = await createWorktree({ projectDir: repo, pipelineId: 'accent03', sourceBranch: 'main', featureBranch: 'worca-cc/gone', baseDir: join(worcaHome(), 'runs', 'accent03', 'repos'), checkoutName: 'm' });
        rmSync(gone.worktreeDir, { recursive: true });
        const next = await createWorktree({ projectDir: repo, pipelineId: 'accent04', sourceBranch: 'main', featureBranch: 'worca-cc/gone' });
        assert.equal(next.reusedExisting, true, 'a deleted checkout of another run holds the branch no longer');
      } },
      { name: 'the folder of a branch terminal that a person moved away with a commit', run: async () => {
        const repo = freshRepo(); git(repo, ['branch', 'worca-cc/theirs']);
        const run = await seedDoneRun(repo, 'worca-cc/theirs');
        const open = () => openBranchWorktree({ projectKey: 'accent-0000aaaa', projectDir: repo, branch: 'worca-cc/theirs' });
        const w = await open();
        git(w.dir, ['commit', '-q', '--allow-empty', '-m', 'their commit']);
        const tip = tipOf(repo, 'worca-cc/theirs');
        moveAway(w.dir);
        assert.deepEqual([(await open()).detached, registered(repo)], [false, 1], 'opens attached again');
        moveAway(w.dir);
        await forgetGoneWorktrees(repo, { dir: w.dir });
        assert.equal(registered(repo), 0);
        const { warnings } = await archivePipeline(run);
        assert.equal(tipOf(repo, 'worca-cc/theirs'), tip, JSON.stringify(warnings));
      } },
    ]);
  } finally { process.env.WORCA_HOME = prev; _resetForTests(); }
});
