// test/run-harness-lost-member.test.mjs — what a run's results and diff say of a project whose checkout or Folder copy is
// gone when the run ends: what the pause saved, marked as carried over, and never counted as measured again.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { folder, pausedWorkspace, repo } from './helpers/paused-workspace.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { splitMemberPatches } from '../src/core/results.mjs';
import { membersOfRow } from '../src/core/checkout.mjs';
import { memberChangeFacts } from '../src/core/runs/run-state.mjs';
import { findPipelineRowById } from '../src/core/runs/run-rows.mjs';
import { runRootSweepLookups } from '../src/core/runs/run-lookup.mjs';
import { sweepRunRoots } from '../src/core/worktree.mjs';
import { worcaHome } from '../src/core/projects.mjs';

useTempHome(after);
const prevEnv = { WORCA_RUN_ROOT: process.env.WORCA_RUN_ROOT, WORCA_PROJECTS_ROOT: process.env.WORCA_PROJECTS_ROOT };
process.env.WORCA_PROJECTS_ROOT = tmpDir('worca-cc-lost-member-projects-');
after(() => { for (const [k, v] of Object.entries(prevEnv)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

test('a project whose checkout is gone keeps what the pause saved of it, in the results and in the diff', async () => {
  const saved = (orch) => {
    const dir = orch.getState().pipelineDir;
    return { results: JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8')), patches: splitMemberPatches(readFileSync(join(dir, 'diff-patch.patch'), 'utf8')) };
  };
  const ends = { resume: (o) => o.resume(), stop: (o) => o.stopPaused() };
  await checkRows([['the second is gone', 1, 'resume', 'error'], ['the first is gone', 0, 'resume', 'error'], ['stopped instead of resumed', 1, 'stop', 'stopped']]
    .map(([name, which, end, status]) => ({ name, run: async () => {
      const run = await pausedWorkspace('detached', [[repo(), 'git'], [repo(), 'git'], [repo(), 'git']], { broken: true });
      const lost = run.at[which]; const [changed, reverted] = run.at.filter((m) => m !== lost);
      const before = saved(run.orch);
      assert.deepEqual([...before.patches.keys()].sort(), run.at.map((m) => m.key).sort(), 'the pause saved all three');
      rmSync(lost.worktreeDir, { recursive: true, force: true });
      writeFileSync(join(changed.worktreeDir, 'more.txt'), 'by hand\n');
      rmSync(join(reverted.worktreeDir, 'wip.txt'));
      const orch = run.resume();
      assert.equal((await ends[end](orch)).status, status);

      const now = saved(orch);
      assert.equal(now.patches.get(lost.key), before.patches.get(lost.key), 'the same bytes');
      assert.match(now.patches.get(lost.key), new RegExp(`^\\+# work of ${lost.key}$`, 'm'));
      assert.deepEqual(now.results.perProject[lost.key], { ...before.results.perProject[lost.key], carriedOver: true });
      assert.deepEqual(now.results.perProject[changed.key].newFiles.map((f) => f.path), ['more.txt', 'wip.txt'], 'a checkout that is there is measured again');
      assert.deepEqual([now.results.perProject[reverted.key].newFiles, now.patches.get(reverted.key)], [[], ''], 'work taken back does not come back');
      assert.equal(now.results.summary.filesNew, 3);
    } })));
});

/** Which projects of the run History offers a pull request for. */
async function affectedOf(run, results) {
  const row = findPipelineRowById(run.id);
  return [...await memberChangeFacts(row, membersOfRow(row), results)].filter(([, f]) => f.affected).map(([k]) => k);
}

test('with every checkout gone the saved results are marked too: no branch holds that work, so none is offered for a pull request', async () => {
  const read = (orch, file) => readFileSync(join(orch.getState().pipelineDir, file), 'utf8');
  const marked = (perProject) => Object.fromEntries(Object.entries(perProject).map(([k, v]) => [k, { ...v, carriedOver: true }]));
  const rows = [
    { name: 'resumed', members: () => [[repo(), 'git'], [repo(), 'git']], end: (o) => o.resume(), status: 'error' },
    { name: 'stopped', members: () => [[repo(), 'git'], [repo(), 'git']], end: (o) => o.stopPaused(), status: 'stopped' },
    { name: 'Folder projects only, resumed', members: () => [[folder('worca-cc-a-'), 'folder'], [folder('worca-cc-b-'), 'folder']], end: (o) => o.resume(), status: 'error' },
    { name: 'Folder projects only, stopped', members: () => [[folder('worca-cc-a-'), 'folder'], [folder('worca-cc-b-'), 'folder']], end: (o) => o.stopPaused(), status: 'stopped' },
  ];
  await checkRows(rows.map(({ name, members, end, status }) => ({ name, run: async () => {
    const run = await pausedWorkspace('detached', members(), { broken: true });
    const before = JSON.parse(read(run.orch, 'results.json'));
    const git = run.at.every((m) => m.worktreeDir);
    const patch = git ? read(run.orch, 'diff-patch.patch') : null;
    assert.equal(before.summary.filesNew, 2);
    for (const m of run.at) rmSync(m.worktreeDir || m.copyDir, { recursive: true, force: true });
    const orch = run.resume();
    assert.equal((await end(orch)).status, status);
    const now = JSON.parse(read(orch, 'results.json'));
    assert.deepEqual(now.perProject, marked(before.perProject));
    if (git) assert.equal(read(orch, 'diff-patch.patch'), patch, 'the diff still shows the work, the same bytes');
    if (git) assert.deepEqual(await affectedOf(run, now), []);
  } })));
});

test('a project whose checkout is gone is marked when nothing else changed and the saved diff has no text for it', async () => {
  const run = await pausedWorkspace('detached', [[repo(), 'git'], [repo(), 'git']], { broken: true });
  const [lost, reverted] = run.at;
  const dir = run.orch.getState().pipelineDir;
  const before = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'));
  writeFileSync(join(dir, 'diff-patch.patch'), '');
  rmSync(lost.worktreeDir, { recursive: true, force: true });
  rmSync(join(reverted.worktreeDir, 'wip.txt'));
  assert.equal((await run.resume().resume()).status, 'error');
  const now = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'));
  assert.deepEqual(now.perProject[lost.key], { ...before.perProject[lost.key], carriedOver: true });
  assert.deepEqual(now.perProject[reverted.key].newFiles, []);
  assert.deepEqual(await affectedOf(run, now), []);
});

test('a Folder project whose copy is gone keeps its entry in the results too', async () => {
  const run = await pausedWorkspace('detached', [[folder('worca-cc-lost-'), 'folder'], [folder('worca-cc-kept-'), 'folder']], { broken: true });
  const lost = run.at.find((m) => m.dir.includes('worca-cc-lost-')); const kept = run.at.find((m) => m !== lost);
  const read = () => JSON.parse(readFileSync(join(run.orch.getState().pipelineDir, 'results.json'), 'utf8'));
  const before = read();
  rmSync(lost.copyDir, { recursive: true, force: true });
  writeFileSync(join(kept.copyDir, 'more.txt'), 'by hand\n');
  assert.equal((await run.resume().resume()).status, 'error');
  const now = read();
  assert.deepEqual(now.perProject[lost.key], { ...before.perProject[lost.key], carriedOver: true });
  assert.deepEqual(now.perProject[kept.key].newFiles.map((f) => f.path), ['more.txt', 'wip.txt']);
  assert.equal(now.summary.filesNew, 3);
});

test('a Folder project whose run ended before its copy came back keeps the copy, with the work in it, over every later server start', async () => {
  const unreadable = async () => { throw new Error('unreadable'); };
  const rows = [
    { name: 'the resume fails before the copies are attached', end: (orch) => { orch._reattachCheckouts = unreadable; return orch.resume(); }, status: 'error' },
    { name: 'stopped, and the run could not be put back', end: (orch) => { orch._engineRehydrate = unreadable; return orch.stopPaused(); }, status: 'stopped' },
  ];
  await checkRows(rows.map(({ name, end, status }) => ({ name, run: async () => {
    const run = await pausedWorkspace('detached', [[folder('worca-cc-a-'), 'folder'], [folder('worca-cc-b-'), 'folder']]);
    const kept = run.at[0];
    writeFileSync(join(kept.copyDir, 'work.txt'), 'the only copy\n');
    const orch = run.resume();
    const logs = [];
    orch.on('log', (l) => logs.push(l.text));
    assert.equal((await end(orch)).status, status);
    assert.ok(logs.some((t) => t.includes('the copy is kept at') && t.includes(kept.copyDir)), logs.join('\n'));
    await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
    assert.ok(existsSync(join(kept.copyDir, 'work.txt')), 'the sweep of the next server start leaves it');
  } })));
});
