// test/helper-run-harness.test.mjs — the run harness's helper jobs on the default-harness resolver: the run title spawns with
// helperLaunch(engine)'s options (opencode: askLockdown; codex: today's read-only spawn, I4), a run on an engine with no
// helper lockdown (Cursor) skips its helper jobs with a reason instead of moving to Claude, and the Away decider (a helper that
// reads the repository) is refused on an engine that cannot (OpenCode), spawning nothing.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { getDb, prepare } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { resetEngineReadiness } from '../src/core/engines/ready-cache.mjs';
import { runNightAnalysis } from '../src/core/night/analysis.mjs';

useTempHome(after);
const dir = tmpDir('worca-helper-run-harness-');
after(() => rmSync(dir, { recursive: true, force: true }));
const prevUrl = process.env.WORCA_BROKER_URL;
beforeEach(() => {
  delete process.env.WORCA_BROKER_URL;
  resetEngineReadiness();
  getDb();
  try { prepare('DELETE FROM project_config WHERE project_key = ?').run(projectKey(dir)); } catch { /* none yet */ }
});
after(() => { if (prevUrl === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = prevUrl; });

const orch = (claude = {}) => createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', claude: { mock: true, ...claude } });
const logs = (o) => { const out = []; o._log = (source, level, text) => out.push({ source, level, text }); return out; };

test('title opts on an opencode run carry the chat lockdown (askLockdown, read-only, scrubbed env), never claude', async () => {
  const t = await orch({ engine: 'opencode' })._titleGenOpts();
  assert.equal(t.engine, 'opencode');
  assert.equal(t.askLockdown, true);
  assert.equal(t.sandbox, 'read-only');
  assert.equal(t.envScrub, true);
});

test('title opts on a codex run keep today\'s options: no askLockdown (I4)', async () => {
  const t = await orch({ engine: 'codex' })._titleGenOpts();
  assert.equal(t.engine, 'codex');
  assert.equal(t.sandbox, 'read-only');
  assert.equal(t.askLockdown, undefined);
});

test('title opts on a claude run add nothing: engine claude, no lockdown keys (I5)', async () => {
  const t = await orch()._titleGenOpts();
  assert.equal(t.engine, 'claude');
  assert.equal(t.askLockdown, undefined);
  assert.equal(t.sandbox, undefined);
});

test('a Cursor run has no helper engine: its title is skipped with the reason, not moved to Claude', async () => {
  const o = orch({ engine: 'cursor' });
  const out = logs(o);
  assert.equal(o._helperEngine(), null);
  const r = o._helperRefused('Run title');
  assert.equal(r.code, 'engine-cannot');
  assert.equal(r.engine, 'cursor');
  assert.match(out.find((l) => /Run title skipped/.test(l.text)).text, /Cursor cannot run helper jobs/);
});

test('the Away decider is refused on an engine that cannot read the repository (opencode), through its refusal path', async () => {
  const o = orch({ engine: 'opencode' });
  logs(o);
  const pair = await o._nightDeciderPair({});
  assert.equal(pair.refusal?.code, 'engine-cannot');
  assert.match(pair.refusal.message, /OpenCode cannot run helper jobs that read the repository/);
});

test('the Away decider on a Cursor run is refused too (no helper engine)', async () => {
  const o = orch({ engine: 'cursor' });
  logs(o);
  const pair = await o._nightDeciderPair({});
  assert.equal(pair.refusal?.code, 'engine-cannot');
});

test('the Away decider on codex is not refused (the onClaude split is unchanged)', async () => {
  const o = orch({ engine: 'codex' });
  logs(o);
  const pair = await o._nightDeciderPair({});
  assert.equal(pair.refusal, undefined);
});

test('the Away decider refused on an off helper engine keeps the engine-off code', async () => {
  writeProjectSettings({ projectDir: dir }, { 'engines.off': ['codex'] });
  const o = orch({ engine: 'codex' });
  logs(o);
  const pair = await o._nightDeciderPair({});
  assert.equal(pair.refusal?.code, 'engine-off');
});

test('runNightAnalysis itself spawns nothing for an engine that cannot read the repository', async () => {
  let spawned = 0;
  await assert.rejects(
    runNightAnalysis({ questions: [{ id: 'q', question: '?', options: ['a', 'b'] }], cwd: dir, engine: 'opencode', mock: false, run: async () => { spawned++; return {}; } }),
    (e) => e.notStarted === true && e.code === 'engine-cannot',
  );
  assert.equal(spawned, 0);
});
