// test/settings-enginesoff.test.mjs — the `enginesOff` setting (engines.off) and its write rule: enginesProblem (pure), the
// project write, Setup apply, Ask change_setting, and the askEngine "follow the default harness" null.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { enginesProblem, SETTING_CHECKS, assertAskEngineInput, writeEngineSettings, readSettings, writeSettingsKeys } from '../src/core/settings.mjs';
import { writeProjectSettings, resolveSetting, settingEntry } from '../src/core/settings-cascade.mjs';
import { RUN_ENGINES } from '../src/core/model-env.mjs';
import { createSettingsRegistry } from '../src/core/ask/settings-registry.mjs';
import { planSetupApply } from '../src/core/setup/apply.mjs';
import { getDb, prepare } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';

useTempHome(after);
const dir = tmpDir('worca-enginesoff-');
after(() => rmSync(dir, { recursive: true, force: true }));
/** A private HOME for a test that writes the USER settings file: `npm test` shares one HOME between files that run at once,
 *  so a user-level enginesOff written there would show up in another file's run. */
async function withPrivateHome(fn) {
  const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
  const priv = tmpDir('worca-private-home-');
  process.env.HOME = priv; process.env.USERPROFILE = priv; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try { return await fn(); } finally {
    for (const [k, v] of [['HOME', prev.HOME], ['USERPROFILE', prev.USERPROFILE], ['WORCA_TEST_ALLOW_HOME_FALLBACK', prev.ALLOW]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(priv, { recursive: true, force: true });
  }
}
const other = RUN_ENGINES.find((e) => e !== 'claude');
const extraOf = () => { getDb(); return JSON.parse(prepare('SELECT extra FROM project_config WHERE project_key = ?').get(projectKey(dir)).extra); };

test('enginesProblem: ok, off not a subset, default in off, everything off (broker locks count)', () => {
  assert.equal(enginesProblem({ runEngine: 'claude', enginesOff: [other], locked: [] }), null);
  assert.equal(enginesProblem({ runEngine: null, enginesOff: [], locked: [] }), null);
  assert.equal(enginesProblem({ runEngine: undefined, enginesOff: undefined }), null, 'unset is I5: default claude, nothing off');
  assert.match(enginesProblem({ runEngine: 'claude', enginesOff: ['nope'] }), /nope/);
  assert.match(enginesProblem({ runEngine: 'claude', enginesOff: 'codex' }), /list/i);
  assert.match(enginesProblem({ runEngine: 'claude', enginesOff: [other, other] }), /twice|duplicate|once/i);
  assert.match(enginesProblem({ runEngine: other, enginesOff: [other] }), /default/i);
  assert.match(enginesProblem({ runEngine: null, enginesOff: ['claude'] }), /default/i, 'an unset default is claude');
  const rest = RUN_ENGINES.filter((e) => e !== 'claude');
  assert.equal(enginesProblem({ runEngine: 'claude', enginesOff: rest.slice(1), locked: [rest[0]] }), null, 'claude stays: not everything is off');
});

test('enginesProblem: off plus broker-locked covering every harness is refused', () => {
  const others = RUN_ENGINES.filter((e) => e !== other);
  // the default (other) is on in `off` terms but the broker locks it; everything else is off
  assert.match(enginesProblem({ runEngine: other, enginesOff: others, locked: [other] }), /every harness/i);
  assert.equal(enginesProblem({ runEngine: other, enginesOff: others, locked: [] }), null, 'the default itself still runs');
  // a default that is off is the first refusal, never moved to another harness
  assert.match(enginesProblem({ runEngine: 'claude', enginesOff: ['claude'], locked: others }), /default/i);
});

test('SETTING_CHECKS.enginesOff: a duplicate-free list of run engines', () => {
  assert.equal(SETTING_CHECKS.enginesOff([]), true);
  assert.equal(SETTING_CHECKS.enginesOff([other]), true);
  assert.equal(SETTING_CHECKS.enginesOff([other, other]), false);
  assert.equal(SETTING_CHECKS.enginesOff(['nope']), false);
  assert.equal(SETTING_CHECKS.enginesOff(other), false);
});

test('engines.off cascade: unset resolves to [] from the default (I5); a project value is the first layer', () => {
  assert.equal(settingEntry('engines.off').id, 'engines.off');
  const r = resolveSetting('engines.off', { projectDir: dir });
  assert.deepEqual(r.value, []);
  assert.equal(r.source, 'default');
  writeProjectSettings({ projectDir: dir }, { 'engines.off': [other] });
  assert.deepEqual(extraOf().settings, { enginesOff: [other] });
  assert.deepEqual(resolveSetting('engines.off', { projectDir: dir }).value, [other]);
  assert.equal(resolveSetting('engines.off', { projectDir: dir }).source, 'project');
  writeProjectSettings({ projectDir: dir }, { 'engines.off': null });
  assert.equal('settings' in extraOf(), false);
  assert.deepEqual(resolveSetting('engines.off', { projectDir: dir }).value, []);
});

test('writeProjectSettings refuses a bad list, the default turned off, and writes nothing', () => {
  assert.throws(() => writeProjectSettings({ projectDir: dir }, { 'engines.off': ['nope'] }), (e) => e.status === 400);
  assert.throws(() => writeProjectSettings({ projectDir: dir }, { 'engines.off': ['claude'] }), (e) => e.status === 400 && /default/i.test(e.message));
  assert.throws(() => writeProjectSettings({ projectDir: dir }, { 'engines.off': [other], 'run.engine': other }), (e) => e.status === 400 && /default/i.test(e.message));
  assert.equal('settings' in extraOf(), false, 'nothing was written');
  // the union of current and patch: off is stored, then moving the default onto it is refused
  writeProjectSettings({ projectDir: dir }, { 'engines.off': [other] });
  assert.throws(() => writeProjectSettings({ projectDir: dir }, { 'run.engine': other }), (e) => e.status === 400 && /default/i.test(e.message));
  assert.deepEqual(extraOf().settings, { enginesOff: [other] });
  // a broker lock the caller passes counts toward "everything is off"
  const locked = RUN_ENGINES.filter((e) => e !== 'claude' && e !== other);
  assert.throws(() => writeProjectSettings({ projectDir: dir }, { 'engines.off': ['claude', other], 'run.engine': locked[0] ?? other }, { locked }), (e) => e.status === 400);
  writeProjectSettings({ projectDir: dir }, { 'engines.off': null });
});

test('askEngine: null (follow the default harness) is accepted and is the cascade default', () => {
  assert.equal(assertAskEngineInput(null), null);
  assert.equal(assertAskEngineInput(undefined), null);
  assert.equal(assertAskEngineInput(''), null);
  assert.equal(settingEntry('askEngine').default, null);
  assert.equal(resolveSetting('askEngine').value, null);
});

test('Setup apply: work.enginesOff goes through enginesProblem over the stored default and the same body', async () => {
  const deps = { readSettings: () => ({ runEngine: other }) };
  const ok = await planSetupApply({ work: { enginesOff: ['claude'] } }, deps);
  assert.deepEqual(ok.values.enginesOff, ['claude']);
  await assert.rejects(planSetupApply({ work: { enginesOff: [other] } }, deps), (e) => e.field === 'work.enginesOff' && /default/i.test(e.message));
  await assert.rejects(planSetupApply({ work: { enginesOff: ['claude'], runEngine: 'claude' } }, deps), (e) => e.field === 'work.runEngine' && /default/i.test(e.message));
  await assert.rejects(planSetupApply({ work: { enginesOff: ['nope'] } }, deps), (e) => e.field === 'work.enginesOff');
  // the default harness is held to the same rule, over the stored list or the one this apply writes (M8)
  const offStored = { readSettings: () => ({ runEngine: 'claude', enginesOff: [other] }) };
  await assert.rejects(planSetupApply({ work: { runEngine: other } }, offStored), (e) => e.field === 'work.runEngine' && /default/i.test(e.message));
  assert.equal((await planSetupApply({ work: { runEngine: other, enginesOff: [] } }, offStored)).values.runEngine, other);
});

test('Ask change_setting engines.off: refused by enginesProblem over the stored default; a valid list passes', async () => {
  const s = { runEngine: other };
  const reg = createSettingsRegistry({ readSettings: () => s, roles: () => [], listModels: async () => [] });
  const bad = await reg.check({ id: 'engines.off', value: [other] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /default/i);
  const ok = await reg.check({ id: 'engines.off', value: ['claude'] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, ['claude']);
  assert.equal((await reg.check({ id: 'engines.off', value: ['nope'] })).ok, false);
  assert.equal((await reg.check({ id: 'engines.off', value: null })).ok, true);
});

test('writeEngineSettings: both keys in one write, the rule checked on the settings as they are NOW (M9)', () => withPrivateHome(async () => {
  const settingsNow = () => { const { runEngine, enginesOff } = readSettings(); return { runEngine, enginesOff }; };
  await writeSettingsKeys({ runEngine: undefined, enginesOff: undefined });
  await writeEngineSettings({ hasRunEngine: true, runEngine: other, hasEnginesOff: true, enginesOff: ['claude'] });
  assert.deepEqual(settingsNow(), { runEngine: other, enginesOff: ['claude'] }, '"Use only" is one write');
  // the stale interleaving: tab A passed against off=[], tab B then stored off=[other]; A's write now meets the stored list
  await writeSettingsKeys({ runEngine: 'claude', enginesOff: [other] });
  await assert.rejects(writeEngineSettings({ hasRunEngine: true, runEngine: other }), /default harness/);
  assert.deepEqual(settingsNow(), { runEngine: 'claude', enginesOff: [other] }, 'a refusal writes nothing');
  await assert.rejects(writeEngineSettings({ hasEnginesOff: true, enginesOff: ['claude'] }), /default harness/);
  assert.deepEqual(settingsNow(), { runEngine: 'claude', enginesOff: [other] });
  await writeEngineSettings({ hasEnginesOff: true, enginesOff: [] });
  assert.deepEqual(settingsNow(), { runEngine: 'claude', enginesOff: undefined }, 'an empty list clears the key');
  await writeSettingsKeys({ runEngine: undefined, enginesOff: undefined });
}));
