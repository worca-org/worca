// test/engine-off-scan-design.test.mjs — an off harness (engines.off) is left out of the jobs that have no picker:
// the Workspace scan (a legacy pick with no engine means Claude), Design (a refusal, never a Claude fallback), the
// readiness judged tools, the workflow-test step engines and the Models page test call. I2: an off engine never spawns.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { settingsFile } from '../src/core/settings.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { getDb, prepare } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { scanEngineFor, scanModelsForScan } from '../src/core/workspace-scan-engine.mjs';
import { resolveDesignEngine, designEngineFor, designEngineGate } from '../src/core/design/engines.mjs';
import { DesignRefusal } from '../src/core/design/build.mjs';
import { stepEngines } from '../src/core/workflow-tests/connectors.mjs';
import { getCachedOrEvaluate, _setEvaluateForTest } from '../src/core/repo-readiness/cache.mjs';
import { testModel } from '../src/core/model-test.mjs';

useTempHome(after);
const dir = tmpDir('worca-off-scan-design-');
after(() => {
  rmSync(dir, { recursive: true, force: true });
  _setEvaluateForTest(null);
  rmSync(settingsFile(), { force: true });   // files may share one process and home: leave no harness off behind
});
const scope = { projectDir: dir };
const key = () => projectKey(dir);
// engines.off is written at the user layer (what Settings writes); the default harness at the project layer, since the
// user layer's run.engine is not read under the test runner (settings.mjs homeGuarded).
// The default is written first: the write rule would refuse an off default, and mixed layers are exactly what it cannot see.
const setOff = (off, runEngine) => {
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify({ enginesOff: [] }));
  getDb();
  try { prepare('DELETE FROM project_config WHERE project_key = ?').run(key()); } catch { /* none yet */ }
  if (runEngine) writeProjectSettings(scope, { 'run.engine': runEngine });
  writeFileSync(settingsFile(), JSON.stringify({ enginesOff: off }));
};
beforeEach(() => setOff([]));

test('scan: an off pick is refused with its reason; an engine that is on still runs', () => {
  setOff(['codex']);
  const ctx = { scope, runEngineDefault: () => 'claude' };
  const off = scanEngineFor({ engine: 'codex' }, ctx);
  assert.match(off.error, /OpenAI Codex is off|Codex is off/);
  assert.match(off.error, /Models › Jobs/);
  assert.deepEqual(scanEngineFor({ engine: 'gemini' }, ctx), { engine: 'gemini' });
  assert.match(scanEngineFor({}, { scope, runEngineDefault: () => 'codex' }).error, /off/, 'an off default is refused, never moved');
});

test('scan: a legacy pick with no engine means Claude, and is refused when Claude is off', () => {
  setOff(['claude'], 'codex');
  const legacy = { scanModel: 'm' };
  const ctx = (o) => ({ scope, runEngineDefault: () => 'codex', ...o });
  for (const c of [ctx({ workspace: { scanModels: legacy } }), ctx({ settingsPick: legacy })]) {
    assert.match(scanEngineFor({}, c).error, /Claude Code is off/);
  }
  assert.match(scanEngineFor({ models: legacy }, ctx()).error, /Claude Code is off/);
  assert.deepEqual(scanEngineFor({ engine: 'codex', models: legacy }, ctx()), { engine: 'codex' }, 'an explicit engine on chooses');
  assert.deepEqual(scanEngineFor({}, ctx()), { engine: 'codex' }, 'no pick at all: the default');
});

test('scan: scanModelsForScan answers a refusal for an off engine and asks nothing of its models', async () => {
  setOff(['codex']);
  const deps = { listModels: async () => [], primaryMemberOf: () => dir, workspaceScanModels: () => { throw new Error('read the pick'); } };
  const out = await scanModelsForScan({ body: {}, projectPaths: [dir], engine: 'codex' }, deps);
  assert.match(out.refusal.message, /is off/);
  assert.equal(out.refusal.code, 'engine-off');
});

test('scan: with Claude on a legacy pick still does not choose (today)', () => {
  assert.deepEqual(scanEngineFor({}, { scope, runEngineDefault: () => 'claude', settingsPick: { scanModel: 'm' } }), { engine: 'claude' });
});

test('design: an off default or pick is a DesignRefusal, not a Claude fallback', () => {
  setOff(['claude'], 'codex');
  assert.equal(resolveDesignEngine({ projectKey: key() }), 'codex', 'Claude off while the default is Codex: nothing to refuse');
  assert.throws(() => resolveDesignEngine({ explicit: 'claude', projectKey: key() }),
    (e) => e instanceof DesignRefusal && e.status === 409 && e.code === 'engine-off' && /Claude Code is off/.test(e.message));
  setOff(['codex'], 'codex');   // mixed layers: the default itself is off: refused, never moved
  assert.throws(() => designEngineFor({ projectKey: key(), engine: null }), (e) => e instanceof DesignRefusal && /is off/.test(e.message));
  assert.equal(designEngineFor({ projectKey: key(), engine: 'codex' }).engine, 'codex', 'a stored engine is returned as it is; the gate refuses it');
});

test('design: the gate refuses a stored engine that is off (a Continue never spawns it)', () => {
  setOff(['codex']);
  const gate = (engine) => designEngineGate({ engine, design: { projectKey: key() }, allowed: true, broker: () => null, bridged: () => null, env: {} });
  const r = gate('codex');
  assert.equal(r.ok, false);
  assert.equal(r.overridable, false, 'no consent lifts it');
  assert.equal(r.code, 'engine-refused');
  assert.match(r.error, /is off/);
  assert.equal(gate('claude').ok, true);
});

test('no spawn: the workflow-test step engines leave out an off engine', () => {
  setOff(['codex']);
  const graph = { nodes: [{ kind: 'agent', config: { engine: 'codex', model: 'm' } }, { kind: 'agent', config: { engine: 'gemini', model: 'm' } }] };
  assert.deepEqual(stepEngines(graph, { runEngine: 'claude' }), ['claude', 'gemini']);
  setOff([]);
  assert.deepEqual(stepEngines(graph, { runEngine: 'claude' }), ['claude', 'codex', 'gemini']);
});

test('no spawn: readiness judges no off engine, even one with history', async () => {
  const base = { catalogVersion: 1, repository: { level: 'ready' }, checks: [], files: {}, engines: { claude: { level: 'ready', failing: [] }, codex: { level: 'ready', failing: [] } } };
  _setEvaluateForTest(async () => base);
  const usage = () => ({ runEngine: 'claude', history: { codex: 5 }, settings: { codex: 'used' } });
  const key1 = key();
  setOff(['codex']);
  const hidden = await getCachedOrEvaluate({ dir, projectKey: key1, usage, folder: true, force: true });
  assert.equal(hidden.engines.codex.used, false);
  assert.equal(hidden.engines.codex.level, 'unused');
  assert.equal(hidden.engines.claude.used, true);
  setOff([]);
  const shown = await getCachedOrEvaluate({ dir, projectKey: key1, usage, folder: true, force: true });
  assert.equal(shown.engines.codex.used, true);
});

test('setup test-model call: refused on an off engine, nothing is run', async () => {
  setOff(['codex']);
  let ran = false;
  const res = await testModel('gpt-5.5', { engine: 'codex', run: async () => { ran = true; return { text: 'OK' }; }, signedOut: async () => false });
  assert.equal(ran, false);
  assert.equal(res.ok, false);
  assert.match(res.message, /off/);
  const ok = await testModel('gpt-5.5', { engine: 'gemini', run: async () => ({ text: 'OK' }), signedOut: async () => false });
  assert.equal(ok.ok, true);
});
