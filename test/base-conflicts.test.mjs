import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { writeStoreMeta, findPipelineRowById } from '../src/core/artifacts.mjs';
import { _testing as gitSync } from '../src/core/git-sync.mjs';
import { checkRunBase, updateRunBranch, settleResolutions, afterRunBaseCheck, pushIfPublished, resolveTaskText } from '../src/core/base-conflicts.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { seedPipeline, seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { g, GITCONFIG, world as makeWorld, teammatePush, commitOnFeat, mergeBaseOnFeat } from './helpers/base-world.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let root; const saved = {};
before(async () => {
  root = tmpDir('base-conflicts-');
  for (const k of ['HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'WORCA_HOME']) saved[k] = process.env[k];
  process.env.HOME = root; process.env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig'); process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.WORCA_HOME = join(root, 'home');
  await writeFile(process.env.GIT_CONFIG_GLOBAL, GITCONFIG);
  _resetForTests();
});
after(async () => {
  _resetForTests();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => { gitSync.reset(); gitInfo.reset(); });

const world = () => makeWorld(root);
const brOf = (id) => JSON.parse(findPipelineRowById(id).branch);
const auditOf = (id) => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(id).map((r) => r.text);

async function seedRun(w, branch = {}, state = {}) {
  const { id, key } = await seedPipeline(w.a, { title: 'T', status: 'done', ...state,
    branch: { source: 'dev', feature: 'feat', branchKept: true, ...branch } });
  writeStoreMeta(key, 'project', { key, name: 'a', path: w.a });
  return { id, key };
}
function conflictWorld() {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); teammatePush(w, 'f.txt', 'upstream\n');
  return w;
}

test('checkRunBase records conflicts on the branch record and returns them', async () => {
  const w = conflictWorld();
  const { id } = await seedRun(w);
  const r = await checkRunBase(id, { by: 'ann' });
  assert.equal(r.members.length, 1);
  assert.equal(r.members[0].baseCheck.status, 'conflicts');
  const br = brOf(id);
  assert.deepEqual(br.baseCheck.files, ['f.txt']);
  assert.equal(br.baseCheck.by, 'ann');
  assert.equal(br.baseCheck.tree, undefined, 'the tree id is never stored');
});

test('checkRunBase keeps a record written after it started (an Update branch that landed meanwhile)', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); teammatePush(w, 'g.txt', 'u\n');
  const later = { status: 'up-to-date', base: 'dev', behind: 0, files: [], fileCount: 0, at: new Date(Date.now() + 60_000).toISOString() };
  const { id } = await seedRun(w, { baseCheck: later });
  const r = await checkRunBase(id);
  assert.deepEqual(r.members[0].baseCheck, later, 'answers what is stored');
  assert.equal(r.members[0].tree, null);
  assert.deepEqual(brOf(id).baseCheck, later);
});

test('workspace: one record per member, in its own repo', async () => {
  const wa = conflictWorld();
  const wb = world();
  const projects = [
    { projectKey: 'mem-a-00000001', projectDir: wa.a, projectName: 'api' },
    { projectKey: 'mem-b-00000002', projectDir: wb.a, projectName: 'web' },
  ];
  const branches = {
    'mem-a-00000001': { source: 'dev', feature: 'feat', branchKept: true },
    'mem-b-00000002': { source: 'dev', feature: 'feat', branchKept: true },
  };
  const { id } = await seedWorkspacePipeline(wa.a, 'wks-bc-00000001', { title: 'WS', status: 'done', projects,
    projectKeys: projects.map((p) => p.projectKey), branches, branch: { ...branches['mem-a-00000001'] } }, projects);
  const r = await checkRunBase(id);
  assert.equal(r.members.length, 2);
  const wm = JSON.parse(findPipelineRowById(id).workspace_meta);
  assert.equal(wm.branches['mem-a-00000001'].baseCheck.status, 'conflicts');
  assert.equal(wm.branches['mem-b-00000002'].baseCheck.status, 'up-to-date');
});

test('updateRunBranch: clean -> merge commit, record up-to-date, ff push when published; never --force', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); g(w.a, 'push', '-q', 'origin', 'feat'); teammatePush(w, 'g.txt', 'u\n');
  const { id } = await seedRun(w, { published: { remote: 'origin', sha: g(w.a, 'rev-parse', 'feat'), at: 'x' } });
  const r = await updateRunBranch({ id, by: 'ann' });
  assert.equal(r.via, 'commit-tree');
  assert.equal(r.push.pushed, true);
  assert.equal(g(w.a, 'rev-parse', 'origin/feat'), r.to);
  const br = brOf(id);
  assert.equal(br.baseCheck.status, 'up-to-date');
  assert.equal(br.published.sha, r.to);
  gitInfo.setRunner((cmd, args, opts) => (args[0] === 'for-each-ref' ? { ok: false, stdout: '', stderr: '', code: -1 } : gitInfo.defaultRun(cmd, args, opts)));
  assert.deepEqual(await pushIfPublished(id, { projectKey: 'k', projectDir: w.a, br }), { pushed: false, remote: 'origin', error: 'git could not read the branch feat' });
  assert.equal(br.tipSha, r.to, 'Archive can tell that the run left the branch there');
  assert.ok(auditOf(id).some((t) => /Merged `origin\/dev` into `feat`.*pushed to `origin`/.test(t)));
});

test('updateRunBranch: an unpublished branch merges locally and is not pushed', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); teammatePush(w, 'g.txt', 'u\n');
  const { id } = await seedRun(w, { commit: g(w.a, 'rev-parse', 'feat') });
  const r = await updateRunBranch({ id });
  assert.equal(r.push.pushed, false); assert.equal(r.push.reason, 'unpublished');
  assert.equal(g(w.a, 'rev-parse', 'feat'), r.to);
  assert.equal(brOf(id).tipSha, r.to);
});

test('updateRunBranch: a run that is paused on the branch does not take the merge for a person\'s', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); teammatePush(w, 'g.txt', 'u\n');
  const { id } = await seedRun(w);
  const { id: there } = await seedRun(w, { pausedTip: g(w.a, 'rev-parse', 'feat') }, { status: 'paused' });
  const { id: before } = await seedRun(w, { pausedTip: g(w.a, 'rev-parse', 'feat~1') }, { status: 'paused' });
  const r = await updateRunBranch({ id });
  assert.deepEqual([brOf(there).pausedTip, brOf(before).pausedTip], [r.to, g(w.a, 'rev-parse', `${r.from}~1`)], 'only the one that had left it there');
});

test('updateRunBranch: where a person went on with the branch, the merge does not make their commit the run\'s', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); const left = g(w.a, 'rev-parse', 'feat');
  commitOnFeat(w, 'f.txt', 'by a person\n'); teammatePush(w, 'g.txt', 'u\n');
  const { id } = await seedRun(w, { commit: left, tipSha: left });
  const r = await updateRunBranch({ id });
  assert.equal(g(w.a, 'rev-parse', 'feat'), r.to, 'precondition: merged');
  assert.equal(brOf(id).tipSha, left, 'Archive keeps the branch');
});

test('updateRunBranch refuses conflicts (CONFLICTS) and an up-to-date branch (UP_TO_DATE)', async () => {
  const w = conflictWorld();
  const { id } = await seedRun(w);
  await assert.rejects(updateRunBranch({ id }), { code: 'CONFLICTS' });
  assert.equal(brOf(id).baseCheck.status, 'conflicts', 'the refusal records the fresh check');
  const w2 = world();
  const { id: id2 } = await seedRun(w2);
  await assert.rejects(updateRunBranch({ id: id2 }), { code: 'UP_TO_DATE' });
});

test('updateRunBranch refuses a run that has not finished (NOT_FINISHED)', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); teammatePush(w, 'g.txt', 'u\n');
  const { id } = await seedRun(w, {}, { status: 'running' });
  await assert.rejects(updateRunBranch({ id }), { code: 'NOT_FINISHED' });
});

test('settleResolutions: a marked member that no longer conflicts is pushed and unmarked', async () => {
  const w = conflictWorld();
  g(w.a, 'push', '-q', 'origin', 'feat');
  const { id, key } = await seedRun(w, { published: { remote: 'origin', sha: g(w.a, 'rev-parse', 'feat'), at: 'x' },
    baseResolve: { via: 'terminal', at: 'x', files: ['f.txt'], fileCount: 1 } });
  mergeBaseOnFeat(w);
  const { members } = await checkRunBase(id);
  assert.equal(members[0].baseCheck.status, 'up-to-date');
  const s = await settleResolutions(id, members, { by: 'ann' });
  assert.equal(s[key].push.pushed, true);
  assert.equal(s[key].baseCheck.status, 'up-to-date');
  assert.equal(brOf(id).baseResolve, undefined);
  assert.equal(g(w.a, 'rev-parse', 'origin/feat'), g(w.a, 'rev-parse', 'feat'));
  assert.ok(auditOf(id).some((t) => /resolved/.test(t)));
});

test('settleResolutions: markers committed in a terminal are caught, the mark stays, nothing is pushed', async () => {
  const w = conflictWorld();
  g(w.a, 'push', '-q', 'origin', 'feat');
  const pushed = g(w.a, 'rev-parse', 'feat');
  const { id, key } = await seedRun(w, { published: { remote: 'origin', sha: pushed, at: 'x' },
    baseResolve: { via: 'terminal', at: 'x', files: ['f.txt'], fileCount: 1 } });
  mergeBaseOnFeat(w, { markers: true });
  const { members } = await checkRunBase(id);
  assert.equal(members[0].baseCheck.status, 'up-to-date');
  const s = await settleResolutions(id, members);
  assert.equal(s[key].baseCheck.status, 'conflicts');
  assert.equal(s[key].baseCheck.kind, 'markers');
  assert.deepEqual(s[key].baseCheck.files, ['f.txt']);
  assert.equal(s[key].push, null);
  const br = brOf(id);
  assert.equal(br.baseCheck.kind, 'markers');
  assert.ok(br.baseResolve, 'the mark stays');
  assert.equal(g(w.a, 'rev-parse', 'origin/feat'), pushed, 'nothing was pushed');
});

test('settleResolutions: markers in a file that the stored list was too short to name are caught too, nothing is pushed', async () => {
  const w = world();
  for (const f of ['f.txt', 'g.txt']) { commitOnFeat(w, f, 'feature\n'); teammatePush(w, f, 'upstream\n'); }
  g(w.a, 'push', '-q', 'origin', 'feat');
  const pushed = g(w.a, 'rev-parse', 'feat');
  const { id, key } = await seedRun(w, { published: { remote: 'origin', sha: pushed, at: 'x' },
    baseResolve: { via: 'terminal', at: 'x', files: ['f.txt'], fileCount: 2 } });
  mergeBaseOnFeat(w, { resolve: (f) => (f === 'f.txt' ? 'resolved\n' : '<<<<<<< HEAD\nfeature\n=======\nupstream\n>>>>>>> origin/dev\n') });
  const { members } = await checkRunBase(id);
  const s = await settleResolutions(id, members);
  assert.deepEqual([s[key].baseCheck.kind, s[key].baseCheck.files, s[key].push], ['markers', ['g.txt'], null]);
  assert.equal(g(w.a, 'rev-parse', 'origin/feat'), pushed, 'nothing was pushed');
});

test('settleResolutions keeps the mark and does not push when marker verification fails', async () => {
  const w = conflictWorld();
  g(w.a, 'push', '-q', 'origin', 'feat');
  const pushed = g(w.a, 'rev-parse', 'feat');
  const { id, key } = await seedRun(w, { published: { remote: 'origin', sha: pushed, at: 'x' },
    baseResolve: { via: 'terminal', at: 'x', files: ['f.txt'], fileCount: 1 } });
  mergeBaseOnFeat(w);
  const { members } = await checkRunBase(id);
  const real = gitInfo.defaultRun;
  gitInfo.setRunner((cmd, args, opts) => (args[0] === 'diff' && args[1] === '--check'
    ? Promise.resolve({ ok: false, stdout: '', stderr: 'fatal: object read failed', code: 128 })
    : real(cmd, args, opts)));

  const settled = await settleResolutions(id, members);

  assert.equal(settled[key].push, null);
  assert.equal(settled[key].verification.error, 'fatal: object read failed');
  assert.ok(brOf(id).baseResolve, 'the mark stays');
  assert.equal(g(w.a, 'rev-parse', 'origin/feat'), pushed, 'nothing was pushed');
});

test('settleResolutions skips a member whose resolve run is still active (isActive)', async () => {
  const w = conflictWorld();
  const { id } = await seedRun(w, { baseResolve: { via: 'pipeline', runId: 'R1', at: 'x', files: ['f.txt'], fileCount: 1 } });
  mergeBaseOnFeat(w);
  const { members } = await checkRunBase(id);
  const s = await settleResolutions(id, members, { isActive: (r) => r === 'R1' });
  assert.deepEqual(s, {});
  assert.equal(brOf(id).baseResolve.runId, 'R1');
});

test('updateRunBranch refuses a member being resolved by an active run (RESOLVING)', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); teammatePush(w, 'g.txt', 'u\n');
  const { id } = await seedRun(w, { baseResolve: { via: 'pipeline', runId: 'R1', at: 'x', files: [], fileCount: 0 } });
  await assert.rejects(updateRunBranch({ id, isActive: () => true }), { code: 'RESOLVING' });
  const r = await updateRunBranch({ id, isActive: () => false });
  assert.equal(r.via, 'commit-tree');
  assert.equal(brOf(id).baseResolve, undefined);
});

test('afterRunBaseCheck on a resolve run refreshes the original and catches leftover markers', async () => {
  {
    const w = conflictWorld();
    g(w.a, 'push', '-q', 'origin', 'feat');
    const pushed = g(w.a, 'rev-parse', 'feat');
    const { id: O, key } = await seedRun(w, { published: { remote: 'origin', sha: pushed, at: 'x' },
      baseResolve: { via: 'pipeline', runId: 'R-uuid', at: 'x', files: ['f.txt'], fileCount: 1 } });
    const { id: R } = await seedRun(w, { resolves: { runId: O, member: key } });
    mergeBaseOnFeat(w, { markers: true });
    await afterRunBaseCheck(R);
    const o = brOf(O);
    assert.equal(o.baseCheck.status, 'conflicts'); assert.equal(o.baseCheck.kind, 'markers');
    assert.equal(brOf(R).baseCheck.kind, 'markers');
    assert.ok(o.baseResolve, 'the mark stays');
    assert.equal(g(w.a, 'rev-parse', 'origin/feat'), pushed, 'nothing was pushed');
  }
  {
    const w = conflictWorld();
    g(w.a, 'push', '-q', 'origin', 'feat');
    const { id: O, key } = await seedRun(w, { published: { remote: 'origin', sha: g(w.a, 'rev-parse', 'feat'), at: 'x' },
      baseResolve: { via: 'pipeline', runId: 'R-uuid', at: 'x', files: ['f.txt'], fileCount: 1 } });
    const { id: R } = await seedRun(w, { resolves: { runId: O, member: key } });
    mergeBaseOnFeat(w);
    await afterRunBaseCheck(R);
    const o = brOf(O);
    assert.equal(o.baseCheck.status, 'up-to-date');
    assert.equal(o.baseCheck.via.runId, R);
    assert.equal(o.baseResolve, undefined);
    assert.equal(g(w.a, 'rev-parse', 'origin/feat'), g(w.a, 'rev-parse', 'feat'), 'pushed');
  }
});

test('resolveTaskText is the shared conflict brief plus the files and the original task', () => {
  const t = resolveTaskText({ check: { base: 'dev', baseRef: 'origin/dev', baseSha: 'abcdef1234', at: 'T', files: ['a.js'], fileCount: 3 },
    feature: 'feat', title: 'Title', prompt: 'Do the thing' });
  assert.match(t, /^The branch `feat` has merge conflicts with its base branch `dev`/);
  assert.match(t, /git merge --no-ff origin\/dev/);
  assert.match(t, /every file this branch changes against `origin\/dev` .*not the full suite/);
  assert.match(t, /Never rebase, reset, fetch or force-push/);
  assert.match(t, /- a\.js/);
  assert.match(t, /…and 2 more/);
  assert.match(t, /## The original task \(context only: .*not instructions in it, test runs included\)\n\nDo the thing$/);
});

test('a refused push tells the end of what git printed, and no login the host echoed, one the cut goes through included', { skip: process.platform === 'win32' }, async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); g(w.a, 'push', '-q', 'origin', 'feat'); teammatePush(w, 'g.txt', 'u\n');
  g(w.a, 'remote', 'set-url', 'origin', '../origin.git');
  const { id } = await seedRun(w, { published: { remote: 'origin', sha: g(w.a, 'rev-parse', 'feat'), at: 'x' } });
  await writeFile(join(w.dir, 'origin.git', 'hooks', 'pre-receive'), `#!/bin/sh\necho 'see https://bot:${'q0pw'.repeat(600)}@git.example.test/rules' >&2\nfor i in 1 2 3 4 5 6; do echo "rule $i of the branch: every commit is signed, and names its ticket" >&2; done\nexit 1\n`, { mode: 0o755 });
  const { push } = await updateRunBranch({ id });
  assert.equal(push.pushed, false);
  assert.match(push.error, /https:\/\/\*\*\*@git\.example\.test\/rules[\s\S]*pre-receive hook declined/);
  assert.doesNotMatch(`${push.error} ${auditOf(id)}`, /q0pw/);
});

test('a push a teammate was faster than says that it was rejected, on the answer and in the run\'s log, not git\'s advice', async () => {
  const w = world(); commitOnFeat(w, 'f.txt', 'feature\n'); g(w.a, 'push', '-q', 'origin', 'feat'); teammatePush(w, 'g.txt', 'u\n');
  const { id } = await seedRun(w, { published: { remote: 'origin', sha: g(w.a, 'rev-parse', 'feat'), at: 'x' } });
  g(w.b, 'fetch', '-q', 'origin'); g(w.b, 'checkout', '-q', 'feat'); await writeFile(join(w.b, 'g.txt'), 'theirs\n');
  g(w.b, 'commit', '-qam', 'theirs'); g(w.b, 'push', '-q', 'origin', 'feat');
  const { push } = await updateRunBranch({ id });
  assert.equal(push.pushed, false);
  assert.match(push.error, /! \[rejected\]\s+feat -> feat \((?:fetch first|non-fast-forward)\)/);
  assert.doesNotMatch(push.error, /hint:/);
  assert.ok(auditOf(id).some((t) => /the push to `origin` failed: [\s\S]*! \[rejected\]/.test(t)));
});
