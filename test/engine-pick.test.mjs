// test/engine-pick.test.mjs — the one resolver that picks a harness (src/core/engines/pick.mjs): an explicit pick, the
// default, an off or broker-locked pick, what each purpose can run, and the invariants I1 (never another engine than the
// pick or the default), I3 (an off default is refused, never moved) and I5 (unset resolves to Claude, nothing off).
import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { RUN_ENGINES } from '../src/core/model-env.mjs';
import { ENGINES } from '../src/shared/engine-switch.mjs';
import { DESIGN_ENGINE_NAMES } from '../src/shared/design-names.mjs';
import { CHAT_ENGINES } from '../src/core/engines/chat.mjs';
import { brokerEngineRefusal } from '../src/core/broker-client.mjs';
import { getDb, prepare } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { offEngines, effectiveEngines, pickEngine, CAN, refusalWords } from '../src/core/engines/pick.mjs';

useTempHome(after);
const dir = tmpDir('worca-pick-');
after(() => rmSync(dir, { recursive: true, force: true }));
const scope = { projectDir: dir };
const prevUrl = process.env.WORCA_BROKER_URL;
const reset = () => { getDb(); try { prepare('DELETE FROM project_config WHERE project_key = ?').run(projectKey(dir)); } catch { /* none yet */ } };
beforeEach(() => { delete process.env.WORCA_BROKER_URL; reset(); });
afterEach(() => { if (prevUrl === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = prevUrl; });
// A layer mix the write rule would refuse: stored straight in the project row.
const storeProject = (settings) => { writeProjectSettings(scope, { 'engines.off': [] }); getDb(); const k = projectKey(dir); const extra = JSON.parse(prepare('SELECT extra FROM project_config WHERE project_key = ?').get(k).extra); extra.settings = { ...extra.settings, ...settings }; prepare('UPDATE project_config SET extra = ? WHERE project_key = ?').run(JSON.stringify(extra), k); };

test('unset: nothing is off, every run engine is effective, the default is Claude (I5)', () => {
  assert.deepEqual(offEngines(scope), []);
  assert.deepEqual(effectiveEngines(scope), RUN_ENGINES);
  assert.deepEqual(pickEngine(null, { purpose: 'run', scope }), { engine: 'claude' });
  assert.deepEqual(pickEngine(undefined, { purpose: 'chat', scope }), { engine: 'claude' });
});

test('an explicit pick that is on is returned as is (I1)', () => {
  assert.deepEqual(pickEngine('codex', { purpose: 'run', scope }), { engine: 'codex' });
  assert.deepEqual(pickEngine('opencode', { purpose: 'chat', scope }), { engine: 'opencode' });
});

test('the default is the resolved run engine', () => {
  writeProjectSettings(scope, { 'run.engine': 'codex' });
  assert.deepEqual(pickEngine(null, { purpose: 'run', scope }), { engine: 'codex' });
});

test('an off pick is refused engine-off, and is not an effective engine', () => {
  writeProjectSettings(scope, { 'engines.off': ['codex', 'qwen'] });
  assert.deepEqual(offEngines(scope), ['codex', 'qwen']);
  assert.ok(!effectiveEngines(scope).includes('codex'));
  assert.ok(effectiveEngines(scope).includes('claude'));
  const r = pickEngine('codex', { purpose: 'run', scope });
  assert.equal(r.engine, undefined);
  assert.equal(r.refusal.code, 'engine-off');
  assert.equal(r.refusal.engine, 'codex');
  assert.equal(r.refusal.purpose, 'run');
  assert.match(r.refusal.why, /off/i);
  assert.deepEqual(pickEngine('claude', { purpose: 'run', scope }), { engine: 'claude' }, 'an engine that is on is still picked');
});

test('Claude can be off too: a pick of it is refused', () => {
  writeProjectSettings(scope, { 'run.engine': 'opencode', 'engines.off': ['claude'] });
  assert.equal(pickEngine('claude', { purpose: 'run', scope }).refusal.code, 'engine-off');
  assert.deepEqual(pickEngine(null, { purpose: 'run', scope }), { engine: 'opencode' });
});

test('a broker-locked pick is refused engine-off with the broker sentence; the default Claude still runs', () => {
  process.env.WORCA_BROKER_URL = 'http://broker.internal:8080';
  assert.deepEqual(effectiveEngines(scope), ['claude']);
  const r = pickEngine('codex', { purpose: 'run', scope });
  assert.equal(r.refusal.code, 'engine-off');
  assert.equal(r.refusal.why, brokerEngineRefusal('codex'));
  assert.deepEqual(pickEngine(null, { purpose: 'run', scope }), { engine: 'claude' });
});

test('a mixed-layer off default is refused, never moved to another harness (I3, I1)', () => {
  storeProject({ runEngine: 'codex', enginesOff: ['codex'] });
  const r = pickEngine(null, { purpose: 'run', scope });
  assert.equal(r.engine, undefined);
  assert.equal(r.refusal.code, 'engine-off');
  assert.equal(r.refusal.engine, 'codex');
});

test('a default that cannot do the purpose is engine-cannot, not another engine', () => {
  writeProjectSettings(scope, { 'run.engine': 'opencode' });
  const r = pickEngine(null, { purpose: 'agentGen', scope });
  assert.equal(r.refusal.code, 'engine-cannot');
  assert.equal(r.refusal.engine, 'opencode');
  assert.equal(r.refusal.purpose, 'agentGen');
});

test('CAN per purpose', () => {
  for (const e of RUN_ENGINES) {
    assert.equal(CAN.run(e), true, `run ${e}`);
    assert.equal(CAN.scan(e), true, `scan ${e}`);
    assert.equal(CAN.chat(e), CHAT_ENGINES.includes(e), `chat ${e}`);
    assert.equal(CAN.repoHelper(e), ENGINES[e].helpers === true, `repoHelper ${e}`);
    assert.equal(CAN.helper(e), CHAT_ENGINES.includes(e), `helper ${e}`);
    assert.equal(CAN.design(e), DESIGN_ENGINE_NAMES.includes(e), `design ${e}`);
    assert.equal(CAN.requirements(e), CHAT_ENGINES.includes(e), `requirements ${e}`);
    assert.equal(CAN.agentGen(e), ['claude', 'codex', 'copilot'].includes(e), `agentGen ${e}`);
  }
  assert.equal(ENGINES.cursor.sandbox, true, 'cursor has the E2B flag, which is not a local write sandbox');
  assert.equal(CAN.agentGen('cursor'), false);
  assert.equal(CAN.design('goose'), false);
  assert.equal(CAN.chat('cursor'), false);
  assert.equal(CAN.run('nope'), false);
});

test('a pick that cannot do the purpose is engine-cannot', () => {
  const r = pickEngine('cursor', { purpose: 'chat', scope });
  assert.equal(r.refusal.code, 'engine-cannot');
  assert.equal(r.refusal.engine, 'cursor');
  assert.equal(r.refusal.purpose, 'chat');
  assert.equal(pickEngine('goose', { purpose: 'design', scope }).refusal.code, 'engine-cannot');
  assert.equal(pickEngine('opencode', { purpose: 'repoHelper', scope }).refusal.code, 'engine-cannot');
  assert.deepEqual(pickEngine('codex', { purpose: 'agentGen', scope }), { engine: 'codex' });
});

test('off outranks cannot: an off engine that also cannot is engine-off', () => {
  writeProjectSettings(scope, { 'engines.off': ['goose'] });
  assert.equal(pickEngine('goose', { purpose: 'design', scope }).refusal.code, 'engine-off');
});

test('ready(e) === false is engine-cannot "not ready"; true or no answer passes', () => {
  const r = pickEngine('codex', { purpose: 'run', scope, ready: (e) => e !== 'codex' });
  assert.equal(r.refusal.code, 'engine-cannot');
  assert.match(r.refusal.why, /not ready/);
  assert.deepEqual(pickEngine('codex', { purpose: 'run', scope, ready: () => true }), { engine: 'codex' });
  assert.deepEqual(pickEngine('codex', { purpose: 'run', scope, ready: () => undefined }), { engine: 'codex' });
  assert.equal(pickEngine(null, { purpose: 'run', scope, ready: () => false }).refusal.engine, 'claude');
});

test('an unknown purpose or engine is refused, never answered with Claude', () => {
  assert.equal(pickEngine('nope', { purpose: 'run', scope }).refusal.code, 'engine-cannot');
  assert.throws(() => pickEngine('codex', { purpose: 'bogus', scope }), /purpose/);
});

test('refusalWords', () => {
  writeProjectSettings(scope, { 'engines.off': ['qwen'] });
  assert.equal(refusalWords(pickEngine('qwen', { purpose: 'run', scope }).refusal), 'Qwen Code is off. Turn it on in Models › Jobs.');
  assert.equal(refusalWords(pickEngine('opencode', { purpose: 'agentGen', scope }).refusal),
    'OpenCode cannot run agent generation: it has no write-capable run adapter.');
  assert.equal(refusalWords(pickEngine('goose', { purpose: 'design', scope }).refusal), 'Goose cannot run Design: Design does not build on it.');
  assert.equal(refusalWords(pickEngine('codex', { purpose: 'run', scope, ready: () => false }).refusal), 'OpenAI Codex is not ready.');
  process.env.WORCA_BROKER_URL = 'http://broker.internal:8080';
  assert.match(refusalWords(pickEngine('codex', { purpose: 'run', scope }).refusal), /credential broker is on/);
});
