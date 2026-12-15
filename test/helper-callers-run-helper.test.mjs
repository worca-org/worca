// test/helper-callers-run-helper.test.mjs — the title, overview, PR description and PR comment triage helper jobs spread
// helperLaunch(engine): a run on a locked-down harness gets its lockdown options and never spawns `claude`; an engine that is
// off or cannot run helper jobs is refused with a reason before anything spawns. Fake runners only: no CLI is spawned.
import { test, after } from 'node:test';
import { rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { persistResults, persistDiffPatch } from '../src/core/results.mjs';
import { HelperRefused } from '../src/core/helper-call/run-helper.mjs';
import { JobModelRefusal } from '../src/core/model-roles.mjs';
import { auxTextCall, generateTitle, helperFloor } from '../src/core/title.mjs';
import { generateOverview } from '../src/core/overview-agent.mjs';
import { generatePrDescription } from '../src/core/pr-description.mjs';
import { triagePrComment } from '../src/core/pr-comment-triage.mjs';

useTempHome(after);
const scratch = tmpDir('worca-helper-callers-');
after(() => rmSync(scratch, { recursive: true, force: true }));

const LOCKED = ['goose', 'opencode', 'qwen'];
// OpenCode's adapter refuses a call with no model, so its pick names one; the others run with "let the tool decide".
const pickOf = (engine) => async () => ({ model: engine === 'claude' ? 'claude-haiku-5-5' : engine === 'opencode' ? 'opencode/big-pickle' : null, effort: undefined, refusal: null });
const noModel = async () => ({ model: null, effort: undefined, refusal: null, source: 'tool-decides' });

/** A finished run whose harness is `engine`, with an artifact dir the overview / description read. */
async function runOn(engine) {
  const seeded = await seedPipeline(join(scratch, `proj-${engine}-${Math.random().toString(36).slice(2, 8)}`));
  await mkdir(seeded.dir, { recursive: true });
  await persistResults(seeded.dir, { summary: { filesNew: 1 } });
  await persistDiffPatch(seeded.dir, 'diff --git a/x b/x\n+hi');
  getDb().prepare('UPDATE pipelines SET outcome = ? WHERE id = ?').run(JSON.stringify({ runEngine: engine }), seeded.id);
  return seeded;
}

const recorder = (text) => { const calls = []; return { calls, run: async (o) => { calls.push(o); return { text }; } }; };
const OVERVIEW_JSON = '{"narrative":"x","diffFindings":[],"diffCheckTruncated":false}';

test('title auxTextCall: a locked-down harness gets askLockdown + envScrub from helperLaunch, Claude gets neither', async () => {
  for (const engine of LOCKED) {
    const r = recorder('A title');
    await auxTextCall({ systemPrompt: 's', prompt: 'p', model: 'm', engine }, { run: r.run });
    assert.equal(r.calls.length, 1, engine);
    assert.equal(r.calls[0].engine, engine);
    assert.equal(r.calls[0].sandbox, 'read-only');
    assert.equal(r.calls[0].askLockdown, true, `${engine} is locked down`);
    assert.equal(r.calls[0].envScrub, true, `${engine} env is scrubbed`);
  }
  const claude = recorder('A title');
  await auxTextCall({ systemPrompt: 's', prompt: 'p', model: 'claude-haiku-5-5', engine: null }, { run: claude.run, mock: true });
  assert.equal(claude.calls[0].engine, undefined);
  assert.equal(claude.calls[0].askLockdown, undefined);
});

test('title auxTextCall: Codex and Copilot keep today\'s spawn options (I4)', async () => {
  for (const engine of ['codex', 'copilot']) {
    const r = recorder('A title');
    await auxTextCall({ systemPrompt: 's', prompt: 'p', model: 'm', engine }, { run: r.run });
    assert.equal(r.calls[0].engine, engine);
    assert.equal(r.calls[0].sandbox, 'read-only');
    assert.equal(r.calls[0].askLockdown, undefined, `${engine} is not locked down by Worca`);
  }
});

test('title auxTextCall: an engine that is off, or cannot run helper jobs, spawns nothing (Claude included)', async () => {
  const { key } = await runOn('claude');
  const scope = { projectKey: key };
  writeProjectSettings(scope, { 'run.engine': 'codex', 'engines.off': ['claude', 'qwen'] });
  try {
    for (const engine of ['qwen', null]) {
      const r = recorder('A title');
      await assert.rejects(auxTextCall({ systemPrompt: 's', prompt: 'p', model: 'm', engine }, { run: r.run, scope }),
        (err) => err instanceof HelperRefused && err.refusal.code === 'engine-off', String(engine));
      assert.equal(r.calls.length, 0, `${engine ?? 'claude'} never spawned`);
    }
    const r = recorder('A title');
    assert.equal(await generateTitle('Add a thing', { engine: 'cursor', run: r.run, cwd: scratch }), '', 'a refused title is empty');
    assert.equal(r.calls.length, 0);
    const errors = [];
    assert.equal(await generateTitle('Add a thing', { engine: 'qwen', scope, run: r.run, cwd: scratch, onError: (i) => errors.push(i.error) }), '');
    assert.equal(r.calls.length, 0);
    assert.ok(errors[0] instanceof HelperRefused, 'the caller\'s onError gets the reason');
  } finally { writeProjectSettings(scope, { 'engines.off': [], 'run.engine': null }); }
});

test('overview: a run on a locked-down harness runs it locked down and never on claude', async () => {
  for (const engine of LOCKED) {
    const { id, key } = await runOn(engine);
    const r = recorder(OVERVIEW_JSON);
    await generateOverview(key, id, { runClaudeImpl: r.run, pickModel: pickOf(engine) });
    assert.equal(r.calls.length, 1, engine);
    const o = r.calls[0];
    assert.equal(o.engine, engine);
    assert.equal(o.sandbox, 'read-only');
    assert.equal(o.askLockdown, true);
    assert.equal(o.envScrub, true);
    assert.equal(o.modelEnv, undefined);
    assert.notEqual(o.engine, 'claude');
  }
});

test('overview: Codex keeps today\'s options; Claude runs with none of the helper spread', async () => {
  const codex = await runOn('codex');
  const rc = recorder(OVERVIEW_JSON);
  await generateOverview(codex.key, codex.id, { runClaudeImpl: rc.run, pickModel: pickOf('codex') });
  assert.equal(rc.calls[0].engine, 'codex');
  assert.equal(rc.calls[0].sandbox, 'read-only');
  assert.equal(rc.calls[0].askLockdown, undefined);

  const claude = await runOn('claude');
  const r = recorder(OVERVIEW_JSON);
  await generateOverview(claude.key, claude.id, { runClaudeImpl: r.run, pickModel: pickOf('claude') });
  assert.equal(r.calls[0].engine, undefined);
  assert.deepEqual(r.calls[0].tools, []);
  assert.equal(r.calls[0].strictMcpConfig, true);
});

test('overview: a Cursor run and a run whose harness is off are refused with a reason; nothing spawns', async () => {
  const cursor = await runOn('cursor');
  const r = recorder(OVERVIEW_JSON);
  await assert.rejects(generateOverview(cursor.key, cursor.id, { runClaudeImpl: r.run, pickModel: pickOf('cursor') }),
    (err) => err instanceof HelperRefused && err.refusal.code === 'engine-cannot' && err.refusal.engine === 'cursor');

  const off = await runOn('opencode');
  writeProjectSettings({ projectKey: off.key }, { 'engines.off': ['opencode'] });
  try {
    await assert.rejects(generateOverview(off.key, off.id, { runClaudeImpl: r.run, pickModel: pickOf('opencode') }),
      (err) => err instanceof HelperRefused && err.refusal.code === 'engine-off' && /OpenCode is off/.test(err.message));
  } finally { writeProjectSettings({ projectKey: off.key }, { 'engines.off': [] }); }
  assert.equal(r.calls.length, 0);
});

test('PR description: a run on a locked-down harness runs it locked down and never on claude', async () => {
  for (const engine of LOCKED) {
    const { id, key } = await runOn(engine);
    const r = recorder('## Summary\nDid x.\n\n## Changes\n- x\n\n## Testing\n- t');
    await generatePrDescription(key, id, { runClaudeImpl: r.run, pickModel: pickOf(engine) });
    assert.equal(r.calls.length, 1, engine);
    const o = r.calls[0];
    assert.equal(o.engine, engine);
    assert.equal(o.sandbox, 'read-only');
    assert.equal(o.askLockdown, true);
    assert.equal(o.envScrub, true);
    assert.equal(o.modelEnv, undefined);
    assert.deepEqual(o.tools, []);
  }
});

test('PR description: an off or Cursor harness is refused with a reason; nothing spawns', async () => {
  const r = recorder('## Summary\nx');
  const cursor = await runOn('cursor');
  await assert.rejects(generatePrDescription(cursor.key, cursor.id, { runClaudeImpl: r.run, pickModel: pickOf('cursor') }),
    (err) => err instanceof HelperRefused && err.refusal.engine === 'cursor');
  const off = await runOn('claude');
  writeProjectSettings({ projectKey: off.key }, { 'run.engine': 'codex', 'engines.off': ['claude'] });
  try {
    await assert.rejects(generatePrDescription(off.key, off.id, { runClaudeImpl: r.run, pickModel: pickOf('claude') }),
      (err) => err instanceof HelperRefused && err.refusal.code === 'engine-off');
  } finally { writeProjectSettings({ projectKey: off.key }, { 'engines.off': [], 'run.engine': null }); }
  assert.equal(r.calls.length, 0);
});

test('PR triage: a locked-down harness gets its lockdown options and never claude', async () => {
  for (const engine of LOCKED) {
    const r = recorder('OTHER');
    await triagePrComment({ body: 'please rename x', engine, cwd: scratch, runClaudeImpl: r.run, pickModel: pickOf(engine) });
    assert.equal(r.calls.length, 1, engine);
    const o = r.calls[0];
    assert.equal(o.engine, engine);
    assert.equal(o.sandbox, 'read-only');
    assert.equal(o.askLockdown, true);
    assert.equal(o.envScrub, true);
    assert.equal(o.settingSources, undefined);
  }
});

test('PR triage: Claude keeps its project setting sources; an off or Cursor harness is refused, nothing spawns', async () => {
  const claude = recorder('OTHER');
  await triagePrComment({ body: 'x', cwd: scratch, runClaudeImpl: claude.run, pickModel: pickOf('claude') });
  assert.deepEqual(claude.calls[0].settingSources, ['project']);
  assert.equal(claude.calls[0].engine, undefined);

  const r = recorder('OTHER');
  await assert.rejects(triagePrComment({ body: 'x', engine: 'cursor', cwd: scratch, runClaudeImpl: r.run, pickModel: pickOf('cursor') }),
    (err) => err instanceof HelperRefused && err.refusal.engine === 'cursor');
  const { key } = await runOn('claude');
  writeProjectSettings({ projectKey: key }, { 'engines.off': ['qwen'] });
  try {
    await assert.rejects(triagePrComment({ body: 'x', engine: 'qwen', projectKey: key, cwd: scratch, runClaudeImpl: r.run, pickModel: pickOf('qwen') }),
      (err) => err instanceof HelperRefused && err.refusal.code === 'engine-off');
  } finally { writeProjectSettings({ projectKey: key }, { 'engines.off': [] }); }
  assert.equal(r.calls.length, 0);
});

test('the job model floors on the descriptor\'s model on an engine with no Worca default (Copilot)', async () => {
  const { id, key } = await runOn('copilot');
  const seen = [];
  const r = recorder(OVERVIEW_JSON);
  await generateOverview(key, id, { runClaudeImpl: r.run,
    pickModel: async (job, ctx) => { seen.push(ctx); return { model: 'x', effort: undefined, refusal: null }; } });
  assert.equal(seen[0].engine, 'copilot');
  assert.equal(seen[0].floor, 'gpt-5-mini');
});

test('OpenCode with no model for the job (no role, no Chat pick) is refused before a spawn: overview, PR description, triage (M7)', async () => {
  const r = recorder('x');
  const run = await runOn('opencode');
  const words = (err) => err instanceof JobModelRefusal && err.status === 409 && /OpenCode has no model for this job/.test(err.message);
  await assert.rejects(generateOverview(run.key, run.id, { runClaudeImpl: r.run, pickModel: noModel }), words);
  await assert.rejects(generatePrDescription(run.key, run.id, { runClaudeImpl: r.run, pickModel: noModel }), words);
  await assert.rejects(triagePrComment({ body: 'rename x', engine: 'opencode', cwd: scratch, runClaudeImpl: r.run, pickModel: noModel }), words);
  assert.equal(r.calls.length, 0, 'nothing spawned');
  // a harness whose adapter runs with "let the tool decide" still does
  const g = recorder('OTHER');
  await triagePrComment({ body: 'rename x', engine: 'qwen', cwd: scratch, runClaudeImpl: g.run, pickModel: noModel });
  assert.equal(g.calls.length, 1);
});

test('helperFloor: a harness that takes the chat\'s own model floors on the Chat pick for that engine, else none', () => {
  assert.equal(helperFloor('claude'), null);
  assert.equal(helperFloor('opencode'), null, 'no Chat pick set');
});
