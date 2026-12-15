// test/run-helper.test.mjs — runHelper / helperLaunch (src/core/helper-call/run-helper.mjs): a helper text job on the
// picked harness. Fake `run` only: no CLI is spawned.
import { test, after } from 'node:test';
import { rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { JobModelRefusal } from '../src/core/model-roles.mjs';
import { helperLaunch, helperModel, runHelper, HelperRefused } from '../src/core/helper-call/run-helper.mjs';
import { chatDescriptor, CHAT_ENGINES } from '../src/core/engines/chat.mjs';
import { helperEngineFor, HELPER_ENGINES, RUN_ENGINES } from '../src/core/model-env.mjs';

useTempHome(after);
const dir = tmpDir('worca-run-helper-');
after(() => rmSync(dir, { recursive: true, force: true }));
const scope = { projectDir: dir };

const owners = (id) => (/^claude-/.test(id) ? ['claude'] : /^gpt-/.test(id) ? ['codex'] : null);
const seams = { owners, claudeAuth: 'signed-in' };

test('helperLaunch: Claude keeps each caller\'s own options', () => {
  assert.deepEqual(helperLaunch('claude'), {});
});

test('helperLaunch: Codex and Copilot keep today\'s spawn options (I4)', () => {
  assert.deepEqual(helperLaunch('codex'), { engine: 'codex', sandbox: 'read-only' });
  assert.deepEqual(helperLaunch('copilot'), { engine: 'copilot', sandbox: 'read-only' });
});

test('helperLaunch: Goose, OpenCode and Qwen run locked down', () => {
  for (const e of ['goose', 'opencode', 'qwen']) {
    assert.deepEqual(helperLaunch(e), { engine: e, sandbox: 'read-only', askLockdown: true, envScrub: true }, e);
  }
});

test('helperLaunch: Cursor, an unknown engine and an off engine are refused with a refusal', () => {
  for (const e of ['cursor', 'gemini', 'nope']) {
    assert.throws(() => helperLaunch(e), (err) => err instanceof HelperRefused && err.refusal.code === 'engine-cannot' && err.refusal.engine === e && err.refusal.purpose === 'helper', e);
  }
  writeProjectSettings(scope, { 'engines.off': ['qwen'] });
  try {
    assert.throws(() => helperLaunch('qwen', { scope }), (err) => err instanceof HelperRefused && err.refusal.code === 'engine-off');
    assert.deepEqual(helperLaunch('goose', { scope }).engine, 'goose', 'an engine that is on still launches');
  } finally { writeProjectSettings(scope, { 'engines.off': [] }); }
});

test('helperEngineFor: the engine itself when Chat runs on it, else null (a refusal, never Claude)', () => {
  for (const e of RUN_ENGINES) assert.equal(helperEngineFor(e), CHAT_ENGINES.includes(e) ? e : null, e);
  assert.equal(helperEngineFor('cursor'), null);
  assert.equal(helperEngineFor(undefined), null);
  assert.deepEqual(HELPER_ENGINES, CHAT_ENGINES);
});

test('a HelperRefused is a JobModelRefusal: the routes that answer 409 for one answer it too, with its own code', () => {
  const err = new HelperRefused({ code: 'engine-off', engine: 'codex', purpose: 'helper', why: 'it is off' });
  assert.ok(err instanceof JobModelRefusal);
  assert.deepEqual([err.status, err.code, err.engine, err.message], [409, 'engine-off', 'codex', 'OpenAI Codex is off. Turn it on in Models › Jobs.']);
});

test('helperModel floor: the job\'s role, else the descriptor\'s model, else the Chat pick, else refused', () => {
  // The job's role wins on Claude.
  assert.equal(helperModel('claude', 'chatSuggestion', { ...seams, roles: { claude: { quick: { model: 'claude-haiku-4-5' } } } }).model, 'claude-haiku-4-5');
  // The descriptor's own model where it names one (Codex's role default comes first, Copilot's is the floor).
  assert.match(helperModel('codex', 'chatSuggestion', { ...seams, roles: {} }).model, /^gpt-/);
  assert.equal(helperModel('copilot', 'chatSuggestion', { ...seams, roles: {} }).model, chatDescriptor('copilot').suggestionModel);
  // The chat's own model for an engine whose descriptor says so; none given means refused.
  assert.equal(helperModel('opencode', 'chatSuggestion', { ...seams, roles: {}, chatModel: 'opencode/big-pickle' }).model, 'opencode/big-pickle');
  assert.throws(() => helperModel('goose', 'chatSuggestion', { ...seams, roles: {} }), (err) => err instanceof HelperRefused && err.refusal.code === 'engine-cannot' && err.refusal.engine === 'goose');
});

test('helperModel: "Let <tool> decide" on the role is a call with no model flag, not a refusal', async () => {
  const roles = { claude: { quick: { cliDecides: true } } };
  assert.deepEqual(helperModel('claude', 'chatSuggestion', { ...seams, roles }), { model: undefined, effort: undefined });
  const calls = [];
  await runHelper('claude', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', cwd: '/w', roles, ...seams, run: async (o) => { calls.push(o); return { text: 'x' }; } });
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].model, 'no --model');
});

test('runHelper: a locked-down engine passes the lockdown to the spawn and gets its model', async () => {
  const calls = [];
  const run = async (o) => { calls.push(o); return { text: 'hello' }; };
  const out = await runHelper('qwen', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', model: 'qwen3-coder', cwd: '/w', run });
  assert.equal(out, 'hello');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].engine, 'qwen');
  assert.equal(calls[0].sandbox, 'read-only');
  assert.equal(calls[0].askLockdown, true);
  assert.equal(calls[0].envScrub, true);
  assert.equal(calls[0].model, 'qwen3-coder');
  assert.equal(calls[0].cwd, '/w');
});

test('runHelper: Codex gets no lockdown flag (I4) and Claude spawns as a Claude aux call', async () => {
  const calls = [];
  const run = async (o) => { calls.push(o); return { text: 't' }; };
  await runHelper('codex', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', model: 'gpt-5.6-luna', run });
  assert.equal(calls[0].engine, 'codex');
  assert.equal(calls[0].askLockdown, undefined);
  await runHelper('claude', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', model: 'claude-haiku-5-5', run });
  assert.equal(calls[1].engine, undefined);
  assert.equal(calls[1].spawnKind, 'aux');
});

test('runHelper: no model given takes the floor; a refused floor spawns nothing', async () => {
  const calls = [];
  const run = async (o) => { calls.push(o); return { text: 't' }; };
  await runHelper('opencode', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', chatModel: 'opencode/big-pickle', run, ...seams, roles: {} });
  assert.equal(calls[0].model, 'opencode/big-pickle');
  await assert.rejects(runHelper('goose', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', run, ...seams, roles: {} }), HelperRefused);
  assert.equal(calls.length, 1);
});

test('runHelper: a refused engine spawns nothing', async () => {
  let spawned = 0;
  const run = async () => { spawned++; return { text: 't' }; };
  await assert.rejects(runHelper('cursor', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', model: 'm', run }), HelperRefused);
  assert.equal(spawned, 0);
});

test('runHelper: the whole text arrives as one delta; no text, no delta', async () => {
  const deltas = [];
  const run = async () => ({ text: 'whole reply' });
  const out = await runHelper('qwen', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', model: 'qwen3-coder', run, onDelta: (d) => deltas.push(d) });
  assert.equal(out, 'whole reply');
  assert.deepEqual(deltas, ['whole reply']);
  const none = [];
  await runHelper('qwen', { job: 'chatSuggestion', systemPrompt: 's', prompt: 'p', model: 'qwen3-coder', run: async () => ({ text: '' }), onDelta: (d) => none.push(d) });
  assert.deepEqual(none, []);
});
