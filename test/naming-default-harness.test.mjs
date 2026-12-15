// test/naming-default-harness.test.mjs — Run naming, group naming, command summaries and Pinpoint run on the DEFAULT harness
// (pickEngine, purpose 'helper') through runHelper: on a mock non-Claude default the spawn never names `claude`; an off or
// unable default is skipped with a reason and nothing spawns. Fake `run` only: no CLI is spawned.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { suggestNames, suggestGroupName } from '../src/core/naming.mjs';
import { createCommandSummariser } from '../src/core/ask/command-summary.mjs';
import { runPinpoint, pinpointModel } from '../src/core/pinpoint.mjs';
import { HelperRefused } from '../src/core/helper-call/run-helper.mjs';
import { SMART_NAMING_DEFAULTS } from '../src/core/settings.mjs';

const home = useTempHome(after);
// User settings.json is read only with the home fallback allowed (the test-context guard), as api-pinpoint-model does.
const prev = { allow: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK, home: process.env.HOME, profile: process.env.USERPROFILE };
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.HOME = home; process.env.USERPROFILE = home;
after(() => {
  for (const [k, v] of [['WORCA_TEST_ALLOW_HOME_FALLBACK', prev.allow], ['HOME', prev.home], ['USERPROFILE', prev.profile]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
const writeUser = (obj) => { mkdirSync(join(home, '.worca-cc'), { recursive: true }); writeFileSync(join(home, '.worca-cc', 'settings.json'), JSON.stringify(obj)); };
beforeEach(() => writeUser({}));

const recorder = (text) => { const calls = []; return { calls, run: async (o) => { calls.push(o); return { text }; } }; };
const NAME = '{"title":"Some title","type":"fix","slug":"a-b"}';
const settings = () => ({ ...SMART_NAMING_DEFAULTS, types: [...SMART_NAMING_DEFAULTS.types] });
const base = { prompt: 'Login redirects back after SSO on Safari', projectDir: '/tmp' };
const pick = (model = 'gpt-5.6-luna') => (engine) => ({ model, effort: 'low', engine, ...(model ? {} : { source: 'cli-decides' }) });

test('suggestNames: a non-Claude default is picked, handed to pickModel and spawned (never claude)', async () => {
  writeUser({ runEngine: 'codex' });
  const r = recorder(NAME);
  const asked = [];
  const out = await suggestNames(base, { settings, run: r.run, pickModel: (e) => { asked.push(e); return pick()(e); } });
  assert.equal(out.source, 'model');
  assert.deepEqual(asked, ['codex']);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].engine, 'codex');
  assert.equal(r.calls[0].sandbox, 'read-only');
  assert.equal(r.calls[0].model, 'gpt-5.6-luna');
  assert.equal(r.calls[0].effort, 'low');
});

test('suggestNames: a locked-down default (qwen) spawns with askLockdown and no model when its tool decides', async () => {
  writeUser({ runEngine: 'qwen' });
  const r = recorder(NAME);
  const out = await suggestNames(base, { settings, run: r.run });
  assert.equal(out.source, 'model');
  assert.equal(r.calls[0].engine, 'qwen');
  assert.equal(r.calls[0].askLockdown, true);
  assert.equal(r.calls[0].model, undefined);
});

test('suggestNames: Claude default keeps the Claude spawn (no engine argument)', async () => {
  const r = recorder(NAME);
  const out = await suggestNames(base, { settings, run: r.run, pickModel: pick('claude-haiku-5-5') });
  assert.equal(out.source, 'model');
  assert.equal(r.calls[0].engine, undefined);
  assert.equal(r.calls[0].model, 'claude-haiku-5-5');
});

test('suggestNames: an off default falls back with the reason and spawns nothing', async () => {
  writeUser({ runEngine: 'codex', enginesOff: ['codex'] });
  const r = recorder(NAME);
  const out = await suggestNames(base, { settings, run: r.run, pickModel: pick() });
  assert.equal(out.source, 'fallback');
  assert.match(out.error, /Codex is off/);
  assert.equal(r.calls.length, 0);
});

test('suggestNames: Claude off while it is the default spawns nothing either (I2, I3)', async () => {
  writeUser({ enginesOff: ['claude'] });
  const r = recorder(NAME);
  const out = await suggestNames(base, { settings, run: r.run, pickModel: pick('claude-haiku-5-5') });
  assert.equal(out.source, 'fallback');
  assert.match(out.error, /is off/);
  assert.equal(r.calls.length, 0);
});

test('suggestNames: a default that cannot run helper jobs (cursor) falls back, never moves to Claude', async () => {
  writeUser({ runEngine: 'cursor' });
  const r = recorder(NAME);
  const out = await suggestNames(base, { settings, run: r.run, pickModel: pick() });
  assert.equal(out.source, 'fallback');
  assert.equal(r.calls.length, 0);
});

test('suggestGroupName: runs on the non-Claude default, or skips with the reason when it is off', async () => {
  writeUser({ runEngine: 'opencode' });
  const r = recorder('{"name":"Login fixes"}');
  const none = await suggestGroupName({ chats: [{ title: 'Fix login' }] }, { run: r.run, pickModel: pick(null) });
  assert.equal(none.source, 'fallback', 'OpenCode runs only on a model: none is a refusal, not a spawn');
  assert.match(none.error, /OpenCode cannot run helper jobs: it has no model for this job/);
  assert.equal(r.calls.length, 0);
  const out = await suggestGroupName({ chats: [{ title: 'Fix login' }] }, { run: r.run, pickModel: pick('opencode/big-pickle') });
  assert.equal(out.source, 'model');
  assert.equal(r.calls[0].engine, 'opencode');
  assert.equal(r.calls[0].askLockdown, true);
  writeUser({ runEngine: 'opencode', enginesOff: ['opencode'] });
  const off = recorder('{"name":"Login fixes"}');
  const res = await suggestGroupName({ chats: [{ title: 'Fix login' }] }, { run: off.run, pickModel: pick(null) });
  assert.equal(res.source, 'fallback');
  assert.match(res.error, /OpenCode is off/);
  assert.equal(off.calls.length, 0);
});

test('command summaries: run on the non-Claude default; an off default keeps the raw command', async () => {
  writeUser({ runEngine: 'codex' });
  const r = recorder('Listing the files');
  const asked = [];
  const sm = createCommandSummariser({ pickModel: async (e) => { asked.push(e); return { model: 'gpt-5.6-luna', effort: 'low' }; }, run: r.run });
  assert.equal(await sm.summarise('ls -la'), 'Listing the files');
  assert.deepEqual(asked, ['codex']);
  assert.equal(r.calls[0].engine, 'codex');
  assert.equal(r.calls[0].model, 'gpt-5.6-luna');
  writeUser({ runEngine: 'codex', enginesOff: ['codex'] });
  const off = recorder('Listing the files');
  const sm2 = createCommandSummariser({ pickModel: async () => ({ model: 'gpt-5.6-luna', effort: 'low' }), run: off.run });
  assert.equal(await sm2.summarise('ls -la'), null);
  assert.equal(off.calls.length, 0);
});

test('command summaries: the engine changing between calls re-picks the model', async () => {
  const seen = [];
  const sm = createCommandSummariser({ pickModel: async (e) => { seen.push(e); return { model: 'm', effort: 'low' }; }, run: recorder('Doing a thing').run });
  await sm.summarise('one');
  writeUser({ runEngine: 'codex' });
  await sm.summarise('two');
  assert.deepEqual(seen, ['claude', 'codex']);
});

test('pinpoint: Explain on a non-Claude default is one delta through the engine, never claude', async () => {
  writeUser({ runEngine: 'codex' });
  const r = recorder('It means the limit.');
  const deltas = [];
  const out = await runPinpoint({ action: 'explain', quote: 'rate limits', context: '', surface: 'chat', source: '' },
    { cwd: join(home, 'pin'), model: 'gpt-5.6-luna', effort: 'low', run: r.run, onDelta: (t) => deltas.push(t) });
  assert.equal(out.text, 'It means the limit.');
  assert.deepEqual(deltas, ['It means the limit.']);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].engine, 'codex');
  assert.equal(r.calls[0].model, 'gpt-5.6-luna');
  assert.equal(r.calls[0].includePartialMessages, undefined);
});

test('pinpoint: Alternatives on a non-Claude default parses the cards; an off default throws HelperRefused before any spawn', async () => {
  writeUser({ runEngine: 'qwen' });
  const r = recorder(JSON.stringify({ alternatives: [{ title: 'Other way', detail: 'd', tradeoffs: [] }] }));
  const out = await runPinpoint({ action: 'alternatives', quote: 'x', context: '', surface: 'chat', source: '' }, { cwd: join(home, 'pin'), model: 'm', run: r.run });
  assert.equal(out.alternatives[0].title, 'Other way');
  assert.equal(r.calls[0].engine, 'qwen');
  writeUser({ runEngine: 'qwen', enginesOff: ['qwen'] });
  const off = recorder('x');
  await assert.rejects(runPinpoint({ action: 'explain', quote: 'x', context: '', surface: 'chat', source: '' }, { cwd: join(home, 'pin'), model: 'm', run: off.run }),
    (err) => err instanceof HelperRefused && err.refusal.code === 'engine-off');
  assert.equal(off.calls.length, 0);
});

test('pinpoint: Claude default keeps streaming (includePartialMessages on Explain)', async () => {
  const r = recorder('plain');
  await runPinpoint({ action: 'explain', quote: 'x', context: '', surface: 'chat', source: '' }, { cwd: join(home, 'pin'), run: r.run });
  assert.equal(r.calls[0].includePartialMessages, true);
  assert.equal(r.calls[0].engine, undefined);
});

test('pinpointModel: resolves on the default harness; an off default is refused, never moved to Claude', async () => {
  writeUser({ runEngine: 'codex', modelRoles: { codex: { everyday: { model: 'gpt-5.6-luna', effort: 'low' } } } });
  const p = await pinpointModel({ claudeAuth: 'signed-in', owners: () => ['codex'] });
  assert.equal(p.engine, 'codex');
  assert.equal(p.model, 'gpt-5.6-luna');
  writeUser({ runEngine: 'codex', enginesOff: ['codex'] });
  await assert.rejects(pinpointModel({ claudeAuth: 'signed-in' }), (err) => err instanceof HelperRefused && err.refusal.engine === 'codex');
});

test('a cached pick resolved on another harness is dropped, never sent to the default harness (M5)', async () => {
  writeUser({ runEngine: 'opencode' });
  const stale = () => ({ model: 'claude-haiku-5-5', effort: 'low', engine: 'claude' });
  const names = recorder(NAME);
  await suggestNames(base, { settings, run: names.run, pickModel: stale });
  assert.ok(names.calls.every((c) => c.model !== 'claude-haiku-5-5'), 'suggestNames: the Claude id never reaches opencode');
  const group = recorder('{"name":"Login work"}');
  await suggestGroupName({ chats: [{ title: 'a', firstMessage: 'b' }] }, { run: group.run, pickModel: stale });
  assert.ok(group.calls.every((c) => c.model !== 'claude-haiku-5-5'), 'suggestGroupName: the same');
  writeUser({});
  const same = recorder(NAME);
  await suggestNames(base, { settings, run: same.run, pickModel: stale });
  assert.equal(same.calls[0].model, 'claude-haiku-5-5', 'a pick resolved on this very harness is used as before');
});
