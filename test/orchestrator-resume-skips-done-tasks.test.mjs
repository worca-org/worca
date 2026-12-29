import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, readFile, rm, writeFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { readPipelineForResume, listTasks } from '../src/core/artifacts.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-skipdone-home-');
  for (const k of ['HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true });
});

const GRAPH = {
  id: 'wf_resume_skips_done',
  name: 'Resume skips done tasks',
  domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_dec', kind: 'agent', key: 'decomposer', x: 200, y: 0, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 400, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_dec', port: 'plan' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w3', from: { node: 'n_dec', port: 'tasks' }, to: { node: 'n_impl', port: 'task' } },
    { id: 'w4', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_end', port: 'result' } },
  ],
};

const abortable = (ctx) => new Promise((_r, rej) => {
  const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
  if (ctx.signal?.aborted) onAbort(); else ctx.signal?.addEventListener('abort', onAbort, { once: true });
});

async function pausedInPhaseTwo(edits = {}) {
  await writeGraphWorkflow(GRAPH);
  const dir = gitDir('skipdone');
  execSync('git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base && printf v0 > app.txt && git add app.txt && git -c user.email=t@t -c user.name=t commit -q -m app', { cwd: dir, shell: '/bin/sh' });
  const first = createOrchestrator({
    projectDir: dir, workflowId: GRAPH.id, prompt: 'demo', claude: { mock: true }, auto: false,
    runners: {
      producer: async (ctx) => {
        if (!ctx.slice) return runAgentExecution(ctx);
        const mine = edits[ctx.slice.id] || {};
        if (mine.delayMs) await new Promise((r) => setTimeout(r, mine.delayMs));
        for (const [file, text] of Object.entries(mine.files || {})) await writeFile(join(first.workDir, file), text);
        if (ctx.slice.id !== 'p2t1') return { status: 'ok', summary: `did ${ctx.slice.id}` };
        if (mine.finishes) { first.pause(); return { status: 'ok', summary: 'did p2t1' }; }
        queueMicrotask(() => first.pause());
        return abortable(ctx);
      },
    },
  });
  const res = await first.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  const done = first.getState().steps.filter((s) => s.kind === 'task' && s.status === 'done').map((s) => s.taskId).sort();
  assert.deepEqual(done, ['p1t1', 'p1t2', ...(edits.p2t1?.finishes ? ['p2t1'] : [])], 'phase 1 finished before the pause');
  const saved = readPipelineForResume(first.state.id);
  return { dir, first, saved };
}

async function resume(dir, saved, edits = {}) {
  const ran = [];
  const second = createOrchestrator({
    projectDir: dir, claude: { mock: true }, auto: false, resume: saved,
    runners: {
      producer: async (ctx) => {
        if (!ctx.slice) return runAgentExecution(ctx);
        ran.push(ctx.slice.id);
        for (const [file, text] of Object.entries(edits[ctx.slice.id] || {})) await writeFile(join(second.workDir, file), text);
        return { status: 'ok', summary: `did ${ctx.slice.id}` };
      },
    },
  });
  const r = await second.resume();
  assert.equal(r.status, 'done', JSON.stringify(r));
  return { ran: ran.sort() };
}

test('resume runs only the task the pause cut off, not the finished ones, and a finished one whose text was changed since', { timeout: 60000 }, async () => {
  const changed = await pausedInPhaseTwo();
  const { file } = JSON.parse(await readFile(join(changed.first.pipeline.dir, 'decomposition.json'), 'utf8')).phases[0].tasks.find((t) => t.id === 'p1t1');
  await appendFile(join(changed.first.pipeline.dir, file), 'Also for guests.\n');
  assert.deepEqual((await resume(changed.dir, changed.saved)).ran, ['p1t1', 'p2t1']);

  const { dir, first, saved } = await pausedInPhaseTwo();
  const { ran } = await resume(dir, saved);
  assert.deepEqual(ran, ['p2t1']);
  const tasks = listTasks(first.state.id);
  assert.deepEqual(tasks.map((t) => [t.id, t.status]).sort(), [['p1t1', 'done'], ['p1t2', 'done'], ['p2t1', 'done']]);
});

const PHASE_ONE_EDITS = {
  p1t1: { delayMs: 300, files: { 'app.txt': 'v1', 'one.txt': 'one' } },
  p1t2: { files: { 'two.txt': 'two' } },
};

test('resume re-runs every finished task whose edits `git reset --hard` + `git clean` took away', { timeout: 60000 }, async () => {
  const { dir, first, saved } = await pausedInPhaseTwo(PHASE_ONE_EDITS);
  execSync('git reset -q --hard && git clean -qfd', { cwd: first.workDir, shell: '/bin/sh' });
  const { ran } = await resume(dir, saved);
  assert.deepEqual(ran, ['p1t1', 'p1t2', 'p2t1']);
});
