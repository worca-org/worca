import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { writeGuardrailSet } from '../src/core/guardrail-store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

function gitDir() {
  const dir = tmpDir('worca-cc-guard-');
  execSync('git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  return dir;
}

const SET_SETTINGS = {
  honorProjectSettings: true, envScrub: true, envAllowlist: ['NPM_TOKEN'],
  protectedPaths: ['.env*'], deny: [],
};

function spyClaudeOpts(orch, engine) {
  const seen = [];
  engine.spyCtx(orch, seen);
  return seen;
}

test('the SELECTED set is the run policy: guardrailsId resolves into claudeOpts on every node + audits run.json', async () => {
  for (const engine of ENGINES) {
  const prevMode = process.env.WORCA_RUN_ROOT;
  process.env.WORCA_RUN_ROOT = 'detached';
  try {
    const dir = gitDir();
    const set = await writeGuardrailSet({ name: 'Run Policy', settings: { ...SET_SETTINGS } });
    const orch = engine.create({
      projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, branch: { source: 'main' },
      guardrailsId: set.id,
    });
    const seen = spyClaudeOpts(orch, engine);
    const res = await orch.run();
    assert.equal(res.status, 'done', JSON.stringify(res));
    assert.ok(seen.length >= 3, `several nodes ran: ${seen.map((s) => s.key).join(',')}`);
    for (const { key, claudeOpts: c } of seen) {
      assert.ok(c.permissionRules?.deny?.includes('Read(.env*)'), `${key}: Read leg present`);
      assert.ok(c.permissionRules?.deny?.includes('Edit(.env*)'), `${key}: Edit leg present`);
      assert.ok(!c.permissionRules?.deny?.includes('Write(.env*)'), `${key}: no Write leg`);
      assert.equal(c.envScrub, true, `${key}: envScrub threaded`);
      assert.deepEqual(c.envAllowlist, ['NPM_TOKEN'],
        `${key}: the SET's allowlist IS the run allowlist (it is the policy — nothing to relax against)`);
    }
    assert.deepEqual([...orch.guardrailHonorByKey.values()], [true]);
    const manifest = JSON.parse(await readFile(join(orch.getState().pipelineDir, 'run.json'), 'utf8'));
    assert.equal(manifest.guardrails.guardrailsId, set.id);
  } finally {
    if (prevMode === undefined) delete process.env.WORCA_RUN_ROOT;
    else process.env.WORCA_RUN_ROOT = prevMode;
  }
}
});

test('RESUME re-reads the selected set BY ID (latest definition), rehydrated from resume_point', async () => {
  for (const engine of ENGINES) {
  const dir = gitDir();
  const set = await writeGuardrailSet({
    name: 'Overlay',
    settings: { honorProjectSettings: true, envScrub: true, envAllowlist: ['NPM_TOKEN'], protectedPaths: [], deny: [] },
  });

  let hangOnce = true;
  let orchRef = null;
  const mkRunners = (captured) => ({
    producer: async (ctx) => {
      captured.push({ nodeId: ctx.nodeId, claudeOpts: ctx.claudeOpts || {} });
      if (hangOnce) {
        hangOnce = false;
        queueMicrotask(() => orchRef.pause());
        return new Promise((_r, rej) => {
          const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
          if (ctx.signal.aborted) onAbort(); else ctx.signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      return { status: 'ok', summary: 'ok' };
    },
    verifier: async (ctx) => {
      captured.push({ nodeId: ctx.nodeId, claudeOpts: ctx.claudeOpts || {} });
      return { status: 'ok', issues: [], review: { issues: [] }, summary: '' };
    },
  });

  const run1 = [];
  const orch1 = engine.create({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, runners: mkRunners(run1),
    guardrailsId: set.id,
  });
  orchRef = orch1;
  assert.equal((await orch1.run()).status, 'paused');
  assert.equal(run1[0]?.claudeOpts.envScrub, true, 'pre-pause segment enforced the selection');

  const saved = readPipelineForResume(orch1.state.id);
  assert.equal(saved.row.status, 'paused');
  assert.equal(saved.row.guardrails_id, set.id, 'selection persisted in the pipelines column');
  assert.equal(JSON.parse(saved.row.resume_point).guardrailsId, set.id, 'and in the resume point');

  await writeGuardrailSet({ id: set.id, name: 'Overlay', settings: { ...set.settings, deny: ['Bash(nc:*)'] } });

  const run2 = [];
  const orch2 = engine.create({
    projectDir: dir, auto: true, claude: { mock: true }, runners: mkRunners(run2), resume: saved,
  });
  orchRef = orch2;
  assert.equal((await orch2.resume()).status, 'done');
  assert.ok(run2.length >= 1, 'nodes ran after resume');
  const first = run2[0].claudeOpts;
  assert.equal(first.envScrub, true, 'FRESH instance re-resolved the selection from resume_point');
  assert.ok(first.permissionRules?.deny?.includes('Bash(nc:*)'), 'post-pause nodes carry the EDITED set');
}
});
