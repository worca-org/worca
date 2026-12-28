import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, lstatSync, renameSync, symlinkSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { addProject, getProjectByPath, worcaHome } from '../src/core/projects.mjs';
import { workModeForStart } from '../src/core/project-kind.mjs';
import { gitAvailable } from '../src/core/git-available.mjs';
import { getDb } from '../src/core/db.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { GRAPH_LEAN_WORKFLOW, writeGraphWorkflow } from '../src/core/workflows.mjs';
import { createOrchestratorFor } from '../src/core/engine-select.mjs';
import { _testing as gitInfoT } from '../src/core/git-info.mjs';
import { _testing as gitSyncT } from '../src/core/git-sync.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const plainFolder = () => {
  const dir = tmpDir('worca-folder-run-'); dirs.push(dir);
  writeFileSync(join(dir, 'notes.txt'), 'hello\n'); mkdirSync(join(dir, 'docs')); writeFileSync(join(dir, 'docs', 'a.md'), '# A\n');
  return dir;
};
const spyGit = (o) => {
  const calls = []; const real = o._git.bind(o);
  o._git = (a, x) => { calls.push(a); return real(a, x); };
  gitInfoT.setRunner((cmd, args, x) => { if (cmd === 'git') calls.push(['git-info', ...args]); return gitInfoT.defaultRun(cmd, args, x); });
  gitSyncT.setRunner((args, x) => { calls.push(['git-sync', ...args]); return gitSyncT.defaultRun(args, x); });
  return calls;
};
after(() => { gitInfoT.reset(); gitSyncT.reset(); });
const branchOf = (id) => JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch);
async function folderRun(dir) {
  if (!getProjectByPath(dir)) await addProject({ name: basename(dir), path: dir });
  const workMode = workModeForStart({ projectDir: dir }, { getProjectByPath, gitAvailable });
  const orch = createOrchestrator({ projectDir: dir, prompt: 'Add a feature', auto: true, claude: { mock: true }, workMode });
  const gitCalls = spyGit(orch);
  return { orch, gitCalls, workMode, res: await orch.run() };
}

test('a mock run on a Folder project: done on a copy, zero git calls, changes listed, the folder untouched, the copy kept', async () => {
  const dir = plainFolder();
  const { orch, gitCalls, workMode, res } = await folderRun(dir);
  assert.equal(workMode, 'folder'); assert.equal(res.status, 'done'); assert.deepEqual(gitCalls, []);
  assert.equal(existsSync(join(dir, '.git')), false);
  assert.equal(existsSync(join(dir, 'src', 'feature.mjs')), false, 'only Apply writes the folder');
  const pdir = orch.pipeline.dir;
  const changes = JSON.parse(readFileSync(join(pdir, 'changes.json'), 'utf8'));
  assert.deepEqual(changes.files.map((f) => [f.path, f.change]), [['src/feature.mjs', 'added']]);
  assert.match(readFileSync(join(pdir, 'changes.patch'), 'utf8'), /^diff --git a\/src\/feature\.mjs b\/src\/feature\.mjs$/m);
  const br = branchOf(orch.state.id);
  assert.ok(existsSync(join(br.copyDir, 'src', 'feature.mjs')), 'the copy waits for Apply');
  assert.equal(existsSync(join(br.copyDir, '.claude', 'rules', 'worca')), false, 'worca\'s mounts leave with teardown');
  const manifest = JSON.parse(readFileSync(join(worcaHome(), 'runs', orch.state.id, 'run.json'), 'utf8'));
  assert.equal(manifest.retain.reason, 'folder-apply');
});

test('POSIX: an agent that swaps its copy folder (or repos/) for a link never gets the link target\'s files into changes.patch, changes.json or a later node; the target is never written or emptied', { skip: process.platform === 'win32' }, async () => {
  const snap = (d) => readdirSync(d, { recursive: true }).map(String).sort()
    .map((r) => [r, lstatSync(join(d, r)).isFile() ? readFileSync(join(d, r), 'utf8') : null]);
  const plant = (d) => {
    mkdirSync(join(d, '.claude', 'rules', 'worca'), { recursive: true });
    writeFileSync(join(d, 'secret.txt'), 'CANARY-SECRET\n'); writeFileSync(join(d, 'notes.txt'), 'CANARY-SECRET\n');
    writeFileSync(join(d, '.claude', 'rules', 'worca', 'mine.md'), 'keep\n');
  };
  const { nodes, wires } = GRAPH_LEAN_WORKFLOW;
  const done = wires.find((w) => w.to.node === 'n_discard');
  await writeGraphWorkflow({ id: 'wf_review-last', name: 'Review last', domain: 'coding', nodes: nodes.filter((n) => n.id !== 'n_discard'),
    wires: [...wires.filter((w) => w !== done && w.id !== 'w_discard'), { ...done, to: { node: 'n_end', port: 'result' } }] });
  for (const when of ['producer', 'verifier']) for (const shape of ['cwd', 'repos']) {
    const label = `${when}/${shape}`;
    const canary = tmpDir('worca-folder-canary-'); dirs.push(canary);
    const dir = plainFolder();
    const seen = [];
    let orch; let before = null;
    const swap = (ctx) => {
      const at = shape === 'cwd' ? orch.runCwd : dirname(orch.runCwd);
      plant(shape === 'cwd' ? canary : join(canary, basename(orch.runCwd)));
      before = snap(canary);
      renameSync(at, `${at}-moved`); symlinkSync(canary, at);
      mkdirSync(join(ctx.memoryMount, 'project'), { recursive: true });
      writeFileSync(join(ctx.memoryMount, 'project', `lesson-${when}-${shape}.md`), 'Run the suite first.\n');
    };
    orch = ENGINES[0].create({ projectDir: dir, workflowId: when === 'verifier' ? 'wf_review-last' : 'wf_default', prompt: 'x', auto: true, claude: { mock: true }, workMode: 'folder',
      runners: { producer: async (ctx) => {
        if (before) return { status: 'ok' };
        writeFileSync(join(orch.runCwd, 'notes.txt'), 'edited\n');
        if (when === 'producer') swap(ctx);
        return { status: 'ok' };
      }, verifier: async (ctx) => {
        const p = join(orch.pipeline.dir, 'changes.patch');
        seen.push(existsSync(p) ? readFileSync(p, 'utf8') : '');
        if (when === 'verifier' && !before) swap(ctx);
        return { status: 'ok', issues: [], review: { issues: [] }, summary: '' };
      } } });
    const res = await orch.run();
    assert.ok(before, `${label}: the swap happened`);
    if (when === 'producer') {
      assert.equal(res.status, 'paused', label);
      assert.deepEqual(seen, [], `${label}: no node starts on the link`);
      const r = await createOrchestratorFor({ projectDir: dir, auto: true, claude: { mock: true }, resume: readPipelineForResume(orch.state.id) });
      const out = await r.resume().catch((e) => ({ status: 'threw', error: e?.message }));
      assert.notEqual(out.status, 'done', `${label}: resume`);
      assert.deepEqual(seen, [], `${label}: no node starts on the link after a resume`);
    } else {
      assert.equal(res.status, 'done', label);
      assert.ok(seen.length > 0, `${label}: the verifier ran`);
      assert.equal(existsSync(join(worcaHome(), 'runs', orch.state.id)), false, `${label}: the run root goes, the link with it`);
    }
    for (const text of seen) assert.doesNotMatch(text, /CANARY-SECRET|secret\.txt/, `${label}: what the verifier read`);
    for (const f of ['changes.patch', 'changes.json']) {
      const p = join(orch.pipeline.dir, f);
      assert.doesNotMatch(existsSync(p) ? readFileSync(p, 'utf8') : '', /CANARY-SECRET|secret\.txt/, `${label}: ${f}`);
    }
    assert.deepEqual(snap(canary), before, `${label}: nothing is written into or removed from the link target`);
  }
});

test('a copy whose changes could not be listed is kept, never removed with the run root', async () => {
  const dir = plainFolder();
  const orch = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, workMode: 'folder' });
  orch._refreshFolderChanges = async () => null;
  assert.equal((await orch.run()).status, 'done');
  const br = branchOf(orch.state.id);
  assert.ok(existsSync(join(br.copyDir, 'src', 'feature.mjs')), 'the agent\'s work survives teardown');
  assert.equal(JSON.parse(readFileSync(join(worcaHome(), 'runs', orch.state.id, 'run.json'), 'utf8')).retain.reason, 'folder-apply');
});

test('a run whose copy is lost stops: no step ever works in the real folder', async () => {
  const dir = plainFolder(); const at = [];
  const orch = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, workMode: 'folder',
    runners: { producer: async (ctx) => { at.push(ctx.projectDir); orch.runCwd = null; orch.workDir = dir; return { status: 'ok' }; } } });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(at.length, 1); assert.notEqual(at[0], dir);
});
