// test/auto-classify-helper.test.mjs — the Auto classifier's spawn options come from helperLaunch (run-helper.mjs):
// goose/opencode/qwen run locked down and never get the repo look, codex/copilot keep today's options, an off
// engine is refused before anything spawns. Fake `run` only: no CLI is spawned.
import { test, after } from 'node:test';
import { rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { classifyTask } from '../src/core/auto/classify.mjs';
import { HelperRefused } from '../src/core/helper-call/run-helper.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';

useTempHome(after);
const dir = tmpDir('worca-classify-helper-');
after(() => rmSync(dir, { recursive: true, force: true }));
const scope = { projectDir: dir };

const REG = loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false });
const GOOD = { name: 'Plan and build', taskKind: 'prompt', reasoning: 'r', stages: [{ agent: 'planner' }, { agent: 'implementer' }, { agent: 'reviewer' }] };
const REPLY = `\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\`\n`;
const fakeRun = () => {
  const calls = [];
  return { calls, run: async (o) => { calls.push(o); return { text: REPLY, exitCode: 0 }; } };
};
const input = (engine, over = {}) => ({ taskText: 'Build the thing', models: [], registry: REG, model: 'm', engine, cwd: process.cwd(), ...over });

test('a look on an engine that cannot read the repo is forced off: no file tools, no turn cap, no Repository section', async () => {
  for (const e of ['goose', 'opencode', 'qwen']) {
    const { run, calls } = fakeRun();
    await classifyTask(input(e, { repoLook: true }), { run });
    const o = calls[0];
    assert.equal(o.engine, e, e);
    assert.equal(o.mcpConfigPath, undefined, e);
    assert.equal('maxTurns' in o, false, e);
    assert.deepEqual(o.tools, [], e);
    assert.equal(o.systemPrompt.includes('## Repository'), false, e);
  }
});

test('goose, opencode and qwen run the classifier locked down: read-only, askLockdown, scrubbed env', async () => {
  for (const e of ['goose', 'opencode', 'qwen']) {
    const { run, calls } = fakeRun();
    await classifyTask(input(e), { run });
    const o = calls[0];
    assert.equal(o.sandbox, 'read-only', e);
    assert.equal(o.askLockdown, true, e);
    assert.equal(o.envScrub, true, e);
    assert.equal(o.modelEnv, undefined, e);
  }
});

test('codex and copilot keep today\'s spawn options: no lockdown unless the chat asked, the look stays on', async () => {
  for (const e of ['codex', 'copilot']) {
    const plain = fakeRun();
    await classifyTask(input(e), { run: plain.run });
    assert.equal(plain.calls[0].engine, e, e);
    assert.equal(plain.calls[0].sandbox, 'read-only', e);
    assert.equal('askLockdown' in plain.calls[0], false, e);
    assert.equal(plain.calls[0].envScrub, undefined, e);

    const look = fakeRun();
    await classifyTask(input(e, { repoLook: true }), { run: look.run });
    assert.equal(look.calls[0].maxTurns, 10, e);
    assert.deepEqual(look.calls[0].tools, ['Read', 'Grep', 'Glob'], e);
    assert.ok(look.calls[0].systemPrompt.includes('## Repository'), e);
    assert.ok(look.calls[0].mcpConfigPath, e);
  }
});

test('a chat\'s own askLockdown still locks codex down', async () => {
  const { run, calls } = fakeRun();
  await classifyTask(input('codex', { askLockdown: true }), { run });
  assert.equal(calls[0].askLockdown, true);
  assert.equal(calls[0].envScrub, true);
});

test('Claude spawns with no engine options', async () => {
  const { run, calls } = fakeRun();
  await classifyTask(input('claude'), { run });
  assert.equal('engine' in calls[0], false);
  assert.equal('sandbox' in calls[0], false);
});

test('an off engine is refused before anything spawns (I2), Claude included', async () => {
  writeProjectSettings(scope, { 'run.engine': 'codex', 'engines.off': ['qwen', 'claude'] });
  try {
    for (const e of ['qwen', 'claude']) {
      const { run, calls } = fakeRun();
      await assert.rejects(() => classifyTask(input(e, { scope }), { run }), (err) => err instanceof HelperRefused && err.refusal.code === 'engine-off' && err.refusal.engine === e, e);
      assert.equal(calls.length, 0, e);
    }
  } finally {
    writeProjectSettings(scope, { 'engines.off': [], 'run.engine': 'claude' });
  }
});

test('an engine that cannot run helper jobs (Cursor) is refused, not moved to another harness (I1)', async () => {
  const { run, calls } = fakeRun();
  await assert.rejects(() => classifyTask(input('cursor'), { run }), (err) => err instanceof HelperRefused && err.refusal.code === 'engine-cannot');
  assert.equal(calls.length, 0);
});

test('an input with no engine takes the default harness; a chat that names Claude stays on Claude (I1)', async () => {
  writeProjectSettings(scope, { 'run.engine': 'opencode', 'engines.off': [] });
  try {
    const none = fakeRun();
    await classifyTask(input(undefined, { scope }), { run: none.run });
    assert.equal(none.calls[0].engine, 'opencode', 'blank = the default harness: callers that mean Claude must say so');
    const claude = fakeRun();
    await classifyTask(input('claude', { scope }), { run: claude.run });
    assert.equal('engine' in claude.calls[0], false);
  } finally {
    writeProjectSettings(scope, { 'engines.off': [], 'run.engine': 'claude' });
  }
});
