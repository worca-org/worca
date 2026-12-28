import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, writeFile } from 'node:fs/promises';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { seedQuickFix } from './helpers/engines.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { memoryRoot, writeMemory, readMemory, GLOBAL_SCOPE, projectScope, listSnapshots } from '../src/core/memory-store.mjs';
import { projectKey } from '../src/core/store.mjs';
import { listProposals, proposalsDir } from '../src/core/memory-proposals.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let sandboxHome; const prevEnv = {};
const HERMETIC_ROOT = tmpDir('worca-mem-proot-');
before(async () => {
  sandboxHome = tmpDir('worca-mem-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_PROJECTS_ROOT', 'WORCA_RUN_ROOT']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_PROJECTS_ROOT = HERMETIC_ROOT;
  delete process.env.WORCA_RUN_ROOT;
  await seedQuickFix();
});
after(async () => {
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
  rmSync(HERMETIC_ROOT, { recursive: true, force: true });
});

const CAPS = { hardBytesPerFile: 32768 };
const NOW = '2026-09-09T10:00:00.000Z';

async function assertNoProposals(orch, msg = 'nothing waits under .proposals') {
  assert.equal(existsSync(join(proposalsDir(memoryRoot()), `${orch.pipeline.id}.json`)), false, msg);
  assert.deepEqual(await listProposals(memoryRoot(), { runId: orch.pipeline.id }), [], msg);
}
async function assertStoredByRun(orch, scope, name) {
  const e = await readMemory(memoryRoot(), scope, name);
  assert.ok(e, `${name} is in the store`);
  assert.equal(e.meta.source, `run:${orch.pipeline.id}`, `${name} carries the run's source`);
  return e;
}

async function pausedRun({ seed = true, onPause, onStep, more = {} } = {}) {
  const dir = gitDir('mem');
  if (seed) await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'testing', 'How the suite runs.\n', { source: 'user', now: NOW, caps: CAPS });
  let orchRef = null; let hangOnce = true;
  const mkRunners = () => ({
    producer: async (ctx) => {
      if (hangOnce && ctx.node.key === 'implementer') {
        hangOnce = false;
        if (onPause) await onPause(ctx);
        queueMicrotask(() => orchRef.pause());
        return new Promise((_r, rej) => {
          const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
          if (ctx.signal.aborted) onAbort(); else ctx.signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      if (onStep) await onStep(ctx);
      return runAgentExecution(ctx);
    },
  });
  const orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_quick-fix', prompt: 'demo task', claude: { mock: true }, auto: true, runners: mkRunners(), ...more,
  });
  orchRef = orch;
  assert.equal((await orch.run()).status, 'paused');
  return { dir, orch, mkRunners, setRef: (o) => { orchRef = o; } };
}

test('resume: a file written by an interrupted execution is synced BEFORE the remount', { timeout: 120000 }, async () => {
  const { orch } = await pausedRun();
  const mount = orch.getState().memoryMount;
  await writeFile(join(mount, 'project', 'interrupted.md'), 'Written mid-execution.\n');
  await orch._mountMemory({ resume: true });
  await assertStoredByRun(orch, projectScope(orch.members[0].projectKey), 'interrupted');
  await assertNoProposals(orch);
  assert.deepEqual(orch.memoryChanges.at(-1).added, [{ scope: 'project', name: 'interrupted' }]);
  assert.equal(await readFile(join(mount, 'project', 'interrupted.md'), 'utf8'), 'Written mid-execution.\n', 'the agent still finds its note');
});

test('an agent edits one note and empties another: the store takes the edit and drops the other before the next step, nothing waits, the snapshot holds both earlier texts', { timeout: 120000 }, async () => {
  await rm(memoryRoot(), { recursive: true, force: true });
  const dir = gitDir('mem');
  const scope = projectScope(projectKey(dir));
  await writeMemory(memoryRoot(), scope, 'keep-a', 'Old text of A.\n', { source: 'user', now: NOW, caps: CAPS });
  await writeMemory(memoryRoot(), scope, 'drop-b', 'Old text of B.\n', { source: 'user', now: NOW, caps: CAPS });
  let wrote = false; let atNext = null;
  const hook = async (ctx) => {
    if (wrote && atNext === null) atNext = { key: ctx.node.key, a: await readMemory(memoryRoot(), scope, 'keep-a'), b: await readMemory(memoryRoot(), scope, 'drop-b') };
    if (!wrote && ctx.node.key === 'implementer') {
      wrote = true;
      const p = join(ctx.memoryMount, 'project', 'keep-a.md');
      await writeFile(p, (await readFile(p, 'utf8')).replaceAll('Old text of A.', 'New text of A.'));
      await writeFile(join(ctx.memoryMount, 'project', 'drop-b.md'), '');
    }
    return runAgentExecution(ctx);
  };
  const orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_quick-fix', prompt: 'demo task', claude: { mock: true }, auto: true, runners: { producer: hook, verifier: hook } });
  assert.equal((await orch.run()).status, 'done');
  assert.ok(atNext, 'a step ran after the write');
  assert.match(atNext.a?.body || '', /New text of A\./, `${atNext.key}: the store held the edit when the next step started`);
  assert.equal(atNext.b, null, `${atNext.key}: and the emptied note was gone`);
  assert.equal((await assertStoredByRun(orch, scope, 'keep-a')).body.trim(), 'New text of A.');
  assert.equal(await readMemory(memoryRoot(), scope, 'drop-b'), null);
  await assertNoProposals(orch);
  const ch = orch.memoryChanges.find((c) => c.agentKey === 'implementer');
  assert.deepEqual([ch.added, ch.modified, ch.deleted], [[], [{ scope: 'project', name: 'keep-a' }], [{ scope: 'project', name: 'drop-b' }]]);
  const snap = (await listSnapshots(memoryRoot(), scope)).find((s) => s.id.includes(`-run-${orch.pipeline.id}`));
  assert.ok(snap, 'the sync snapshotted the scope before its first write');
  assert.deepEqual(snap.files, ['drop-b.md', 'keep-a.md']);
  assert.match(await readFile(join(snap.dir, 'keep-a.md'), 'utf8'), /Old text of A\./, 'History › Restore brings back the replaced text');
  assert.match(await readFile(join(snap.dir, 'drop-b.md'), 'utf8'), /Old text of B\./, 'and the removed one');
});

