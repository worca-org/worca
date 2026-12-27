import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { execFileSync, execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

function gitDir() {
  const dir = tmpDir('worca-cc-errpause-');
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  return dir;
}
const okProducer = async () => ({ status: 'ok', summary: 'ok' });
const okVerifier = async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' });
const runners = () => ({ producer: okProducer, verifier: okVerifier });

test('setup throw BEFORE the worktree exists (run root) -> paused with no checkout; resume replays the setup INTO a worktree', async () => {
  const dir = gitDir();
  const orch1 = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, runners: runners() });
  orch1._setupRunRoot = async () => { throw new Error('worktree add failed: disk full'); };
  const r1 = await orch1.run();
  assert.equal(r1.status, 'paused', JSON.stringify(r1));
  assert.equal(r1.reason, 'error');
  assert.equal(orch1.getState().branch, null, 'no checkout was ever created');
  const saved = readPipelineForResume(orch1.state.id);
  assert.equal(saved.resumePoint.setupIncomplete, true);

  const seen = [];
  const orch2 = createOrchestrator({
    projectDir: dir, auto: true, claude: { mock: true }, resume: saved,
    runners: { producer: async (ctx) => { seen.push(ctx.projectDir); return okProducer(); }, verifier: okVerifier },
  });
  const r2 = await orch2.resume();
  assert.equal(r2.status, 'done', JSON.stringify(r2));
  const wt = orch2.getState().branch?.worktreeDir;
  assert.ok(wt && wt !== dir, 'the replay created a real checkout');
  assert.ok(seen.length && seen.every((cwd) => cwd === wt), `every agent ran INSIDE the replayed worktree, never the real dir: ${seen}`);
  const done = readPipelineForResume(orch1.state.id);
  assert.equal(done.row.status, 'done');
});

test('a run paused before its set-up resumes with what it was told at its start: the source, the branch, the round, each project of a workspace', async () => {
  const git = (dir, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const repo = () => {
    const dir = gitDir();
    git(dir, 'switch', '-q', '-c', 'dev2'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'on dev2'); git(dir, 'switch', '-q', '-');
    return { dir, dev2: git(dir, 'rev-parse', 'dev2') };
  };
  const resumed = async (opts, { failed = 0 } = {}) => {
    const first = createOrchestrator({ prompt: 'write the docs', auto: true, claude: { mock: true }, runners: runners(), ...opts });
    first._takeRunSlot = async () => { first.pause(); first._checkPause(); };
    assert.equal((await first.run()).status, 'paused');
    const { branch: told, workspace, ...rest } = opts;
    for (let left = failed; ; left -= 1) {
      const saved = readPipelineForResume(first.state.id);
      const orch = createOrchestrator({ ...rest, ...(workspace ? { workspace: { ...workspace, projects: workspace.projects.map(({ branch, ...p }) => p) } } : {}),
        auto: true, claude: { mock: true }, runners: runners(), resume: saved });
      if (left > 0) orch._tryGitEnv = () => { throw new Error('no space left on the disk'); };
      let seen = null;
      orch.on('state', (s) => { if (!seen && Object.values(s.branches || {}).some((b) => b.worktreeDir)) seen = structuredClone(s.branches); });
      const r = await orch.resume();
      assert.equal(r.status, left > 0 ? 'paused' : 'done', JSON.stringify(r));
      if (left <= 0) return { records: seen, branch: JSON.parse(readPipelineForResume(first.state.id).row.branch) };
    }
  };
  const roundOf = { pipelineId: 'aaaa0001', round: 2, request: 'Fix the checks', by: 'watch', kinds: ['checks'] };
  const project = async (branch, opts) => { const { dir, dev2 } = repo(); if (branch.roundOf) git(dir, 'branch', branch.feature, 'dev2'); const { records, branch: saved } = await resumed({ projectDir: dir, branch }, opts); return { dir, dev2, br: records[projectKey(dir)], saved }; };
  await checkRows([
    { name: 'a source, a branch, and a set-up that failed on the first resume', run: async () => {
      const { br, dev2 } = await project({ source: 'dev2', feature: 'feat/told' }, { failed: 1 });
      assert.deepEqual([br.source, br.feature, br.startHead], ['dev2', 'feat/told', dev2]);
    } },
    { name: 'on its source branch', run: async () => {
      const { br, saved } = await project({ source: 'dev2', sameAsSource: true });
      assert.deepEqual([br.source, br.sameAsSource, br.feature === 'dev2', !!saved.mergeBack], ['dev2', true, false, true]);
    } },
    { name: 'a fix round, and a set-up that failed on the first resume', run: async () => {
      const { br, saved } = await project({ source: 'dev2', feature: 'feat/pr', roundOf, resolves: { runId: 'aaaa0001', member: null } }, { failed: 1 });
      assert.deepEqual([br.feature, br.reusedExisting, br.roundOf, br.resolves], ['feat/pr', true, roundOf, { runId: 'aaaa0001', member: null }]);
      assert.deepEqual([saved.roundOf, saved.start], [roundOf, undefined]);
    } },
    { name: 'a workspace: one project has its own pair', run: async () => {
      const own = repo(); const other = repo();
      git(own.dir, 'branch', 'dev3', 'dev2');
      const branch = { source: 'dev2', feature: 'feat/ws' };
      const projects = [own, other].map(({ dir }) => ({ projectDir: dir, projectKey: projectKey(dir), projectName: dir === own.dir ? 'own' : 'other', branch: dir === own.dir ? { source: 'dev3', feature: 'feat/mine' } : branch }))
        .sort((a, b) => (a.projectKey < b.projectKey ? -1 : 1));
      const { records } = await resumed({ projectDir: projects[0].projectDir, workspace: { id: 'wks-told-0000aaaa', key: 'wks-told-0000aaaa', name: 'Told', description: '', projects }, branch });
      const of = (r) => { const b = records[projectKey(r.dir)]; return [b.source, b.feature]; };
      assert.deepEqual([of(own), of(other)], [['dev3', 'feat/mine-own'], ['dev2', 'feat/ws-other']]);
    } },
  ]);
});

test('a throw AFTER the engine finished (post-processing) pauses on the FINAL snapshot; resume redoes only the post-processing', async () => {
  const dir = gitDir();
  let producerCalls = 0;
  const mk = () => ({ producer: async () => { producerCalls++; return okProducer(); }, verifier: okVerifier });
  const orch1 = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, runners: mk() });
  const realBookend = orch1._bookend.bind(orch1);
  orch1._bookend = (name, status) => { if (name === 'done') throw new Error('ledger write failed'); return realBookend(name, status); };
  const r1 = await orch1.run();
  assert.equal(r1.status, 'paused', JSON.stringify(r1));
  assert.equal(r1.reason, 'error');
  assert.ok(producerCalls > 0, 'the graph ran to completion before the failure');
  const saved = readPipelineForResume(orch1.state.id);
  assert.equal(saved.row.status, 'paused');
  assert.ok(saved.resumePoint.snapshot, 'the FINAL scheduler snapshot is the point (D14)');
  assert.ok(saved.resumePoint.snapshot.ended, 'End was reached in that snapshot');
  assert.ok(!saved.resumePoint.snapshot.execs.some((e) => e.status === 'start' || e.status === 'paused' || e.status === 'error'),
    'nothing is left to re-invoke');
  const before = producerCalls;
  const orch2 = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: mk(), resume: saved });
  const r2 = await orch2.resume();
  assert.equal(r2.status, 'done', JSON.stringify(r2));
  assert.equal(producerCalls, before, 'no agent re-ran: the graph was already complete');
  assert.equal(orch2.getState().endReached, true, 'the restored `ended` re-sets endReached (no quiescence warning)');
  assert.equal(readPipelineForResume(orch1.state.id).row.status, 'done');
});

test('resume: a paused run whose checkout was deleted ENDS as an error — it is never re-parked', async () => {
  const dir = gitDir();
  const orch1 = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, runners: runners() });
  orch1._buildWorktreeGraph = async () => { throw new Error('graphify exploded'); };
  const r1 = await orch1.run();
  assert.equal(r1.status, 'paused', JSON.stringify(r1));
  const wt = orch1.getState().branch.worktreeDir;
  assert.ok(wt && existsSync(wt));
  rmSync(wt, { recursive: true, force: true });
  const saved = readPipelineForResume(orch1.state.id);
  assert.equal(saved.row.status, 'paused');

  const orch2 = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: runners(), resume: saved });
  const r2 = await orch2.resume();
  assert.equal(r2.status, 'error', JSON.stringify(r2));
  const row = getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(orch1.state.id);
  assert.equal(row.status, 'error', 'the row is terminal — a second resume is refused, not repeated');
});
