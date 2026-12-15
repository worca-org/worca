// test/requirements-engine-refusal.test.mjs — Requirements never falls back to Claude: an off, broker-locked, unready or
// unable harness is refused with its sentence (defaultChoice, briefDefault, featureModel, the reader of a document).
import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { createAskModels } from '../src/core/ask/models.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { getDb, prepare } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { defaultChoice, briefDefault, featureModel, checkChoice } from '../src/core/requirements/feature-model.mjs';
import { briefModel } from '../src/core/requirements/brief-job.mjs';

useTempHome(after);
const dir = tmpDir('worca-req-refusal-');
after(() => rmSync(dir, { recursive: true, force: true }));
const project = { projectDir: dir };
const scope = { projectKey: projectKey(dir) };
const prevUrl = process.env.WORCA_BROKER_URL;
beforeEach(() => {
  delete process.env.WORCA_BROKER_URL;
  getDb();
  try { prepare('DELETE FROM project_config WHERE project_key = ?').run(projectKey(dir)); } catch { /* none yet */ }
});
afterEach(() => { if (prevUrl === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = prevUrl; });
// The write rule refuses an off default, so turning Claude off moves the stored default to Codex first.
const off = (...engines) => writeProjectSettings(project, { ...(engines.includes('claude') ? { 'run.engine': 'codex' } : {}), 'engines.off': engines });

const RAW = [
  { id: 'claude-opus-x', label: 'Opus', efforts: ['medium', 'high'], engine: 'claude' },
  { id: 'gpt-everyday', label: 'GPT', efforts: ['low', 'medium'], engine: 'codex' },
];
const ask = () => createAskModels({ listModels: async () => RAW, askPrefs: () => ({ engine: 'claude', slots: {} }),
  codexAvailable: () => true, copilotAvailable: () => true });
const READY = async () => [{ name: 'claude', ready: true }, { name: 'codex', ready: true }, { name: 'copilot', ready: true }, { name: 'gemini', ready: true }];
const deps = (engine, over = {}) => {
  const a = ask();
  return { resolveEngine: () => ({ engine }), engines: () => ['claude', 'codex', 'copilot', 'gemini'], readiness: READY,
    roleModel: () => null, catalog: a.askCatalog, validate: a.validateModelEffort,
    interviewModel: async () => ({ model: 'claude-opus-x', effort: 'medium' }), ...over };
};

test('defaultChoice: an off default is refused with the off sentence, never moved to Claude (I3)', async () => {
  off('codex');
  const r = await defaultChoice(scope, deps('codex'));
  assert.equal(r.choice, null);
  assert.equal(r.fallbackReason, 'OpenAI Codex is off. Turn it on in Models › Jobs.');
  assert.equal(r.refusal.code, 'engine-off');
  assert.equal(r.refusal.engine, 'codex');
});

test('defaultChoice: not ready, not installed, broker and Cursor are refused with the notReadyWords sentence', async () => {
  const signed = await defaultChoice(scope, deps('codex', { readiness: async () => [{ name: 'codex', ready: false, reason: 'not signed in' }] }));
  assert.deepEqual([signed.choice, signed.fallbackReason], [null, "OpenAI Codex isn't signed in. Sign in, or change the model."]);
  const cop = await defaultChoice(scope, deps('copilot', { readiness: async () => [{ name: 'copilot', ready: false, reason: 'not installed' }] }));
  assert.equal(cop.fallbackReason, "GitHub Copilot isn't installed. Install it, or change the model.");
  process.env.WORCA_BROKER_URL = 'http://broker.internal:8080';
  const br = await defaultChoice(scope, deps('codex'));
  assert.equal(br.choice, null);
  assert.equal(br.fallbackReason, 'OpenAI Codex is off while the credential broker is on. Change the model.');
  delete process.env.WORCA_BROKER_URL;
  const cur = await defaultChoice(scope, deps('cursor'));
  assert.deepEqual([cur.choice, cur.fallbackReason], [null, "Cursor can't run Requirements. Change the model."]);
});

test('defaultChoice: a ready default is picked as before; Claude on and ready needs no readiness read', async () => {
  const ok = await defaultChoice(scope, deps('claude', { readiness: () => { throw new Error('not read'); } }));
  assert.deepEqual(ok, { choice: { engine: 'claude', model: 'claude-opus-x', effort: 'medium' }, fallbackReason: null });
  assert.equal((await defaultChoice(scope, deps('codex'))).choice.engine, 'codex');
});

test('defaultChoice: Claude as the default is refused while Claude is off', async () => {
  off('claude');
  const r = await defaultChoice(scope, deps('claude'));
  assert.equal(r.choice, null);
  assert.match(r.fallbackReason, /is off\. Turn it on in Models › Jobs\.$/);
});

test('briefDefault: an off engine is refused; a harness that cannot read the repo is refused, not moved to Claude', async () => {
  off('codex');
  assert.equal((await briefDefault(scope, deps('codex'))).fallbackReason, 'OpenAI Codex is off. Turn it on in Models › Jobs.');
  off();
  const no = await briefDefault(scope, deps('gemini'));
  assert.equal(no.choice, null);
  assert.equal(no.fallbackReason, "Antigravity (AGY) can't run Requirements. Change the model.");
  assert.equal(no.refusal.purpose, 'requirements', 'Antigravity (AGY) cannot run Requirements at all');
  const ok = await briefDefault(scope, deps('codex'));
  assert.equal(ok.choice.engine, 'codex');
  assert.equal(ok.fallbackReason, null);
});

test('briefModel: a scope whose default is refused throws the sentence (code NOT_READY), never answers Claude', async () => {
  off('codex');
  // briefModel reads the scope from the key: the project layer is written for `dir`, the scope here names the same key
  await assert.rejects(() => briefModel(deps('codex'), { scopeType: 'project', scopeKey: scope.projectKey }),
    (e) => e.code === 'NOT_READY' && e.message === 'OpenAI Codex is off. Turn it on in Models › Jobs.');
  assert.deepEqual(await briefModel(deps('claude'), { choice: { engine: 'claude', model: 'm', effort: null } }), { engine: 'claude', model: 'm', effort: null });
});

test('featureModel: a feature with no model (before 9c) runs on Claude only while Claude is on', async () => {
  const f = { model: null, scopeType: 'project', scopeKey: scope.projectKey };
  assert.equal((await featureModel(f, deps('claude'))).engine, 'claude');
  off('claude');
  await assert.rejects(() => featureModel(f, deps('claude')), (e) => e.code === 'NOT_READY' && /is off\. Turn it on in Models › Jobs\.$/.test(e.message));
});

test('featureModel: a stored pick on an off engine is refused, and one that is on still runs', async () => {
  const f = { model: { engine: 'codex', model: 'gpt-everyday', effort: null }, scopeType: 'project', scopeKey: scope.projectKey };
  assert.equal((await featureModel(f, deps('claude'))).engine, 'codex');
  off('codex');
  await assert.rejects(() => featureModel(f, deps('claude')), (e) => e.code === 'NOT_READY' && e.message === 'OpenAI Codex is off. Turn it on in Models › Jobs.');
});

test('checkChoice: a hand pick of an off harness is refused with the off sentence; an on one passes', async () => {
  const pick = { engine: 'codex', model: 'gpt-everyday', effort: null };
  assert.equal((await checkChoice(pick, deps('claude'))).ok, true);
  off('codex');
  assert.deepEqual(await checkChoice(pick, { ...deps('claude'), scope }), { ok: false, error: 'OpenAI Codex is off. Turn it on in Models › Jobs.' });
});
