// test/workflow-test-judge-models.test.mjs — D87, D105: Claude models only, and the suggestion is one the workflow does not write with.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { _resetForTests } from '../src/core/db.mjs';
import { connectionLabel } from '../src/shared/connections.mjs';
import { claudeModels, paysFor, suggestJudgeModel, withJudgeModel, checkJudgeModel } from '../src/core/workflow-tests/judge-models.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const homes = [];
beforeEach(async () => { const d = tmpDir('worca-cc-wftjm-'); homes.push(d); _resetForTests(); process.env.WORCA_HOME = d; });
after(async () => { _resetForTests(); delete process.env.WORCA_HOME; await Promise.all(homes.map((d) => rm(d, { recursive: true, force: true }))); });

// Rows as listModels() composes them: `harnesses` is what runsOn reads first (connections.mjs harnessesOf).
const CATALOG = [
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', harnesses: ['claude'] },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', harnesses: ['claude'] },
  { id: 'claude-opus-4-8[1m]', label: 'Opus 4.8 (1M)', harnesses: ['claude'] },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', harnesses: ['claude'] },
];
const models = CATALOG.map(({ id, label }) => ({ id, label }));

test('suggestJudgeModel: Opus first, not a model the workflow writes with, no (1M) twin; all used: the first, not suggested', () => {
  assert.deepEqual(suggestJudgeModel(models, new Set(['claude-sonnet-5-5'])), { id: 'claude-opus-5-5', label: 'Opus 5.5', suggested: true, follows: true });
  assert.deepEqual(suggestJudgeModel(models, new Set(['claude-opus-5-5', 'claude-sonnet-5-5'])), { id: 'claude-haiku-4-5', label: 'Haiku 4.5', suggested: true, follows: true });
  assert.deepEqual(suggestJudgeModel(models, new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5'])),
    { id: 'claude-opus-5-5', label: 'Opus 5.5', suggested: false, follows: true });
  assert.equal(suggestJudgeModel([], new Set()), null);
});

test('withJudgeModel stores no suggestion; a picked model must be in the list', async () => {
  const catalog = async () => CATALOG;
  assert.deepEqual(await withJudgeModel('wf_x', { criteria: [{ text: 'Names a metric' }] }, null, { catalog }),
    { criteria: [{ text: 'Names a metric' }] }, 'no pin: the example follows the Deep thinking role');
  assert.deepEqual(await withJudgeModel('wf_x', { name: 'E' }, null, { catalog }), { name: 'E' }, 'no criteria, no model');
  assert.deepEqual(await withJudgeModel('wf_x', { name: 'E' }, { criteria: [{ id: 'k_1', text: 'Names a metric' }], judge: { model: 'claude-haiku-4-5' } }, { catalog }),
    { name: 'E' }, 'a kept model stays');
  await assert.rejects(checkJudgeModel('gpt-9', { catalog }), { code: 'BAD_REQUEST', message: 'pick one of the AI models in the list to check your criteria' });
  assert.equal(claudeModels([{ id: 'gpt-5', label: 'GPT-5', harnesses: ['codex'] }, ...CATALOG], { envOf: () => undefined, processEnv: {}, userEnv: {}, userSettings: {} }).length, 4);
});

const quiet = { envOf: () => undefined, processEnv: {}, userEnv: {}, userSettings: {} };   // nothing routes: the runner's own environment never leaks in
test('P4-Q17: each model says who pays for a check with it', () => {
  assert.deepEqual(claudeModels([{ id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-opus-5-5-gw', label: 'Opus 5.5 (gateway)', env: { ANTHROPIC_BASE_URL: 'https://gw.example' } }], quiet),
  [{ id: 'claude-opus-5-5', label: 'Opus 5.5', pays: 'Claude sign-in', ready: true }, { id: 'claude-opus-5-5-gw', label: 'Opus 5.5 (gateway)', pays: 'Custom endpoint', ready: true }]);
});

test('N3: a cloud or broker that routes the model is named, never "Claude sign-in"', () => {
  const row = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }];
  const pays = (o) => claudeModels(row, { ...quiet, ...o })[0].pays;
  assert.equal(pays({ envOf: () => ({ CLAUDE_CODE_USE_VERTEX: '1' }) }), 'Google Vertex AI', 'the model env routes it');
  assert.equal(pays({ processEnv: { CLAUDE_CODE_USE_BEDROCK: '1' } }), 'Amazon Bedrock, set where Worca runs');
  assert.equal(pays({ userEnv: { CLAUDE_CODE_USE_VERTEX: 'true' } }), 'Google Vertex AI, set in your Claude Code settings');
  assert.equal(pays({ processEnv: { ANTHROPIC_API_KEY: 'x' } }), 'An API key set where Worca runs');
  assert.equal(pays({ processEnv: { WORCA_BROKER_URL: 'http://127.0.0.1:9' } }), "Worca's credential broker");
  assert.equal(pays({ envOf: () => ({ ANTHROPIC_BASE_URL: 'https://gw.example', CLAUDE_CODE_USE_VERTEX: '0' }), processEnv: { CLAUDE_CODE_USE_VERTEX: '1' } }),
    'Custom endpoint', 'the model env sends it to an endpoint and turns the cloud off ("0"), so the ambient Vertex switch does not apply');
});

const quiet2 = quiet;
const pays2 = (o) => claudeModels([{ id: 'claude-opus-5-5', label: 'Opus 5.5' }], { ...quiet2, ...o })[0].pays;

test('Fix round 1: a key in the model own env is named, never "Claude sign-in"', () => {
  assert.equal(pays2({ envOf: () => ({ ANTHROPIC_API_KEY: 'k' }) }), "An API key in this model's settings");
  assert.equal(pays2({ envOf: () => ({ ANTHROPIC_AUTH_TOKEN: 'k' }) }), "An API key in this model's settings");
});

test('Fix round 1: other routing Worca can see, in P4-Q17 order', () => {
  assert.equal(pays2({ processEnv: { ANTHROPIC_BASE_URL: 'https://gw.example' } }), 'Custom endpoint, set where Worca runs');
  assert.equal(pays2({ userEnv: { ANTHROPIC_BASE_URL: 'https://gw.example' } }), 'Custom endpoint, set in your Claude Code settings');
  assert.equal(pays2({ userSettings: { apiKeyHelper: 'x' } }), 'An API key helper in your Claude Code settings');
  assert.equal(pays2({ userSettings: { awsAuthRefresh: 'x' } }), 'Amazon Bedrock, set in your Claude Code settings');
  assert.equal(pays2({ userSettings: { awsCredentialExport: 'x' } }), 'Amazon Bedrock, set in your Claude Code settings');
  assert.equal(pays2({ processEnv: { CLAUDE_CODE_OAUTH_TOKEN: 't' } }), 'A Claude sign-in token set where Worca runs');
  assert.equal(pays2({ userEnv: { CLAUDE_CODE_OAUTH_TOKEN: 't' } }), 'A Claude sign-in token set in your Claude Code settings');
  assert.equal(pays2({ processEnv: { ANTHROPIC_BASE_URL: 'https://gw.example' }, userSettings: { apiKeyHelper: 'x' } }), 'Custom endpoint, set where Worca runs', 'where Worca runs comes before the settings');
  assert.equal(pays2({}), 'Claude sign-in');
});

test('Fix round 1+2: hidden built-ins are never listed, suggested or stored automatically; a saved hidden model still validates', async () => {
  const cat = CATALOG.map((m) => (m.id === 'claude-opus-5-5' ? { ...m, hidden: true } : m));
  const catalog = async () => cat;
  assert.ok(!claudeModels(cat, quiet2).some((m) => m.id === 'claude-opus-5-5'));
  assert.equal(suggestJudgeModel(claudeModels(cat, quiet2)).id, 'claude-sonnet-5-5', 'the hidden Opus is not suggested by the family order');
  await checkJudgeModel('claude-opus-5-5', { catalog });   // a saved hidden model validates
  assert.deepEqual(await withJudgeModel('wf_x', { judge: { model: 'claude-opus-5-5' } }, null, { catalog }), { judge: { model: 'claude-opus-5-5' } });
  await assert.rejects(checkJudgeModel('gpt-9', { catalog }), { code: 'BAD_REQUEST' });
});

test('Fix round 2: the connection is named before a key in the model env', () => {
  const bridged = { id: 'claude-opus-5-5', label: 'Opus 5.5', connection: { kind: 'provider', provider: 'openai', api: null, codex: false, prefer: 'claude' } };
  const env = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'loopback', CLAUDE_CODE_USE_VERTEX: '0' };
  const bridgedLabel = connectionLabel(bridged);
  assert.notEqual(bridgedLabel, 'Claude sign-in');
  assert.equal(paysFor(bridged, { modelEnv: env, processEnv: {}, userEnv: {}, userSettings: {} }), bridgedLabel);
  assert.equal(paysFor({ id: 'x', label: 'X' }, { modelEnv: { ANTHROPIC_BASE_URL: 'https://gw.example', ANTHROPIC_AUTH_TOKEN: 'k' }, processEnv: {}, userEnv: {}, userSettings: {} }), 'Custom endpoint');
});

test('your Claude Code settings go over the model env (except over the bridge), so a cloud they switch on is named', () => {
  assert.equal(pays2({ envOf: () => ({ CLAUDE_CODE_USE_VERTEX: '0' }), userEnv: { CLAUDE_CODE_USE_VERTEX: '1' } }), 'Google Vertex AI, set in your Claude Code settings');
  assert.equal(paysFor({ id: 'x', label: 'X' }, { modelEnv: { ANTHROPIC_BASE_URL: 'https://gw.example', CLAUDE_CODE_USE_VERTEX: '0' }, processEnv: {}, userEnv: { CLAUDE_CODE_USE_VERTEX: '1' }, userSettings: {} }),
    'Google Vertex AI, set in your Claude Code settings', 'a gateway row: the settings switch the cloud back on');
  const bridged = { id: 'claude-opus-5-5', label: 'Opus 5.5', connection: { kind: 'provider', provider: 'openai', api: null, codex: false, prefer: 'claude' } };
  const bridgeEnv = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/m/claude-opus-5-5', ANTHROPIC_AUTH_TOKEN: 'loopback', CLAUDE_CODE_USE_VERTEX: '0' };
  assert.equal(paysFor(bridged, { modelEnv: bridgeEnv, processEnv: {}, userEnv: { CLAUDE_CODE_USE_VERTEX: '1' }, userSettings: {} }), connectionLabel(bridged), 'the bridge keeps its routing');
});

test('Fix round 2: a cloud switch set where Worca runs or in your settings beats a model-env key, unless the model env sets it', () => {
  const key = { ANTHROPIC_API_KEY: 'k' };
  assert.equal(pays2({ envOf: () => key, processEnv: { CLAUDE_CODE_USE_VERTEX: '1' } }), 'Google Vertex AI, set where Worca runs');
  assert.equal(pays2({ envOf: () => key, userEnv: { CLAUDE_CODE_USE_BEDROCK: '1' } }), 'Amazon Bedrock, set in your Claude Code settings');
  assert.equal(pays2({ envOf: () => ({ ...key, CLAUDE_CODE_USE_VERTEX: '0' }), processEnv: { CLAUDE_CODE_USE_VERTEX: '1' } }), "An API key in this model's settings");
});

test('Fix round 1: "on" follows the CLI (1, true, yes, on)', () => {
  assert.equal(pays2({ processEnv: { CLAUDE_CODE_USE_VERTEX: 'yes' } }), 'Google Vertex AI, set where Worca runs');
  assert.equal(pays2({ processEnv: { CLAUDE_CODE_USE_VERTEX: 'banana' } }), 'Claude sign-in');
});

// ── Step 10: the judge follows the Deep thinking role ──────────────────────────────────────
const R = (id, extra = {}) => ({ id, label: id, ready: true, ...extra });
test('the Deep role\'s model is suggested first', () => {
  const ms = [R('claude-opus-5-5'), R('claude-sonnet-5-5'), R('claude-haiku-4-5')];
  assert.equal(suggestJudgeModel(ms, new Set(), { deep: 'claude-haiku-4-5' }).id, 'claude-haiku-4-5');
  assert.equal(suggestJudgeModel(ms, new Set(), { deep: 'claude-haiku-4-5' }).follows, true);
});
test('a Deep writer is skipped for the next ready model', () => {
  const ms = [R('claude-opus-5-5'), R('claude-sonnet-5-5')];
  assert.equal(suggestJudgeModel(ms, new Set(['claude-opus-5-5']), { deep: 'claude-opus-5-5' }).id, 'claude-sonnet-5-5');
});
test('a needs-sign-in row is never suggested; nothing ready gives null', () => {
  const ms = [R('claude-opus-5-5', { ready: false }), R('claude-sonnet-5-5')];
  assert.equal(suggestJudgeModel(ms, new Set(), { deep: 'claude-opus-5-5' }).id, 'claude-sonnet-5-5');
  assert.equal(suggestJudgeModel([R('a', { ready: false })], new Set()), null);
  assert.equal(claudeModels([{ id: 'claude-x', label: 'X', needsSignIn: true }], quiet)[0].ready, false);
});
test('a Copilot-only install (bridged ready rows, Claude signed out) gets a Copilot model, never Opus', () => {
  const bridged = { id: 'copilot-claude-opus-5-5', label: 'Opus (Copilot)', harnesses: ['claude'], connection: { kind: 'provider', provider: 'copilot', api: null, codex: false, prefer: 'claude' } };
  const rows = claudeModels([{ id: 'claude-opus-5-5', label: 'Opus 5.5', harnesses: ['claude'] }, bridged], { ...quiet, claudeAuth: 'signed-out' });
  assert.deepEqual(rows.map((m) => [m.id, m.ready]), [['claude-opus-5-5', false], ['copilot-claude-opus-5-5', true]]);
  assert.equal(suggestJudgeModel(rows, new Set(), { deep: 'claude-opus-5-5' }).id, 'copilot-claude-opus-5-5');
});
test('an endpoint row stays ready signed out', () => {
  const rows = claudeModels([{ id: 'gw-opus', label: 'GW', env: { ANTHROPIC_BASE_URL: 'https://gw.example' } }], { ...quiet, envOf: (id) => (id === 'gw-opus' ? { ANTHROPIC_BASE_URL: 'https://gw.example' } : undefined), claudeAuth: 'signed-out' });
  assert.equal(rows[0].ready, true);
});
test('a Deep role on a hidden built-in is followed; judgeModelOfExample: stored wins, criteria + no judge follows, none → null', async () => {
  const { followedJudge, judgeModelOfExample, _resetFollowedJudgeForTests } = await import('../src/core/workflow-tests/judge-models.mjs');
  const { setModelRoles } = await import('../src/core/settings.mjs');
  const { _setRoleAuthForTests, _resetRoleAuthForTests } = await import('../src/core/config.mjs');
  const { mkdtempSync } = await import('node:fs');
  const prev = { HOME: process.env.HOME, ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
  process.env.HOME = tmpDir('worca-cc-wftjm-home-'); process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try {
    _setRoleAuthForTests('signed-in'); _resetFollowedJudgeForTests();
    await setModelRoles({ claude: { deep: { model: 'claude-haiku-4-5' } } });
    const cat = CATALOG.map((m) => (m.id === 'claude-haiku-4-5' ? { ...m, hidden: true } : m));
    assert.equal(followedJudge('wf_h', { catalog: cat, writers: new Set(), fresh: true }).model, 'claude-haiku-4-5');
    _resetFollowedJudgeForTests();
    followedJudge('wf_j', { catalog: CATALOG, writers: new Set(), fresh: true });
    assert.equal(judgeModelOfExample({ workflowId: 'wf_j', judge: { model: 'claude-opus-5-5' }, criteria: [] }), 'claude-opus-5-5');
    assert.equal(judgeModelOfExample({ workflowId: 'wf_j', judge: null, criteria: [{ text: 'Names a metric' }] }), 'claude-haiku-4-5');
    assert.equal(judgeModelOfExample({ workflowId: 'wf_j', judge: null, criteria: [] }), null);
    // An example whose checks are on record keeps their model while it is listed and ready (no drift on a new writer
    // or a role change); a kept model that left the list falls back to the followed one.
    const ex = { id: 7, workflowId: 'wf_j', judge: null, criteria: [{ text: 'Names a metric' }] };
    assert.equal(judgeModelOfExample(ex, { last: () => 'claude-opus-5-5' }), 'claude-opus-5-5');
    assert.equal(judgeModelOfExample(ex, { last: () => 'claude-gone-1' }), 'claude-haiku-4-5');
    assert.equal(judgeModelOfExample(ex, { last: () => null }), 'claude-haiku-4-5');
  } finally {
    _resetRoleAuthForTests(); _resetFollowedJudgeForTests();
    for (const [k, v] of [['HOME', prev.HOME], ['WORCA_TEST_ALLOW_HOME_FALLBACK', prev.ALLOW]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
test('followedJudge: memoised 10 s per workflow and sign-in state, `fresh` reads again; the view reads fresh; a set role that is not ready refuses not-ready', async () => {
  const { followedJudge, judgeModelsView, _resetFollowedJudgeForTests } = await import('../src/core/workflow-tests/judge-models.mjs');
  const { setModelRoles } = await import('../src/core/settings.mjs');
  const { _setRoleAuthForTests, _resetRoleAuthForTests } = await import('../src/core/config.mjs');
  const { roleUnsetMessage } = await import('../src/core/model-roles.mjs');
  const { mkdtempSync } = await import('node:fs');
  const prev = { HOME: process.env.HOME, ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
  process.env.HOME = tmpDir('worca-cc-wftjm-home-'); process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  const realNow = Date.now;
  const deep = (model) => setModelRoles({ claude: { deep: { model } } });
  const at = (wf, o = {}) => followedJudge(wf, { catalog: CATALOG, writers: new Set(), ...o });
  try {
    _setRoleAuthForTests('signed-in'); _resetFollowedJudgeForTests();
    await deep('claude-haiku-4-5');
    assert.equal(at('wf_m').model, 'claude-haiku-4-5');
    await deep('claude-sonnet-5-5');
    assert.equal(at('wf_m').model, 'claude-haiku-4-5', 'within 10 s the memo answers');
    assert.equal(at('wf_m', { fresh: true }).model, 'claude-sonnet-5-5', '`fresh` reads again');
    await deep('claude-opus-5-5');
    Date.now = () => realNow() + 9_000;
    assert.equal(at('wf_m').model, 'claude-sonnet-5-5', 'still inside the 10 s');
    Date.now = () => realNow() + 10_500;
    assert.equal(at('wf_m').model, 'claude-opus-5-5', 'after 10 s it reads again');
    Date.now = realNow;
    // The view always reads fresh, so a role change shows at once (and the checker then reads that same answer).
    _resetFollowedJudgeForTests();
    await deep('claude-haiku-4-5');
    assert.equal(at('wf_v').model, 'claude-haiku-4-5');
    await deep('claude-sonnet-5-5');
    const v = await judgeModelsView('wf_v', { catalog: async () => CATALOG });
    assert.deepEqual([v.suggested.id, v.suggested.follows, v.refusal], ['claude-sonnet-5-5', true, null]);
    assert.equal(at('wf_v').model, 'claude-sonnet-5-5', 'the view left its fresh answer in the memo');
    // The sign-in state is part of the key: signed out, the set Deep role's model needs the sign-in and nothing else is ready.
    _setRoleAuthForTests('signed-out');
    const out = at('wf_v');   // its signed-in answer (Sonnet) is still in the memo: another key
    assert.equal(out.model, null);
    assert.equal(out.refusal.message, roleUnsetMessage({ job: 'workflowTestJudge', role: 'deep', engine: 'claude', reason: 'not-ready', model: 'claude-sonnet-5-5' }));
    assert.match(out.refusal.message, /needs a sign-in/);
  } finally {
    Date.now = realNow;
    _resetRoleAuthForTests(); _resetFollowedJudgeForTests();
    for (const [k, v] of [['HOME', prev.HOME], ['WORCA_TEST_ALLOW_HOME_FALLBACK', prev.ALLOW]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('lastJudgeModel: the latest answered check of the example, failed calls skipped', async () => {
  const cs = await import('../src/core/workflow-tests/criteria-store.mjs');
  const { getDb } = await import('../src/core/db.mjs');
  getDb();
  const put = (model, error = null) => cs.insertJudgement({ workflowId: 'wf_l', exampleId: 3, fp: 'fp1', model, purpose: 'try', tryId: 1,
    j: { met: true, reason: 'ok', error } });
  assert.equal(cs.lastJudgeModel('wf_l', 3), null);
  put('claude-opus-5-5');
  put('claude-sonnet-5-5', 'limit');
  assert.equal(cs.lastJudgeModel('wf_l', 3), 'claude-opus-5-5', 'a failed call never moves the kept judge');
  put('claude-haiku-4-5');
  assert.equal(cs.lastJudgeModel('wf_l', 3), 'claude-haiku-4-5');
  assert.equal(cs.lastJudgeModel('wf_l', 4), null, 'another example has none');
});

// ── Default harness: the judge runs on the default harness, never a hard-wired Claude ───────────────
const OC = [
  { id: 'oc-big', label: 'OC Big', harnesses: ['opencode'] },
  { id: 'oc-small', label: 'OC Small', harnesses: ['opencode'] },
];
const MIXED = [...CATALOG, ...OC];
const homeEnv = { HOME: process.env.HOME, ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
after(() => { for (const [k, v] of [['HOME', homeEnv.HOME], ['WORCA_TEST_ALLOW_HOME_FALLBACK', homeEnv.ALLOW]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
async function defaultHarness(runEngine, enginesOff = []) {
  // settings live under HOME: a throwaway one, so the person's own settings file is never written
  process.env.HOME = tmpDir('worca-cc-wftjm-home-'); process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  const { writeSettingsKeys } = await import('../src/core/settings.mjs');
  const { _resetFollowedJudgeForTests } = await import('../src/core/workflow-tests/judge-models.mjs');
  await writeSettingsKeys({ runEngine, enginesOff });
  _resetFollowedJudgeForTests();
}
const call = { model: 'm', system: 'sys', prompt: 'p' };
const spyHelper = () => { const calls = []; return { calls, helperCall: async (a) => { calls.push(a); return { text: 'ok', costUsd: 0.01, costKind: 'billed' }; } }; };
const deps = (extra) => ({ scratch: () => '/w', userSignIn: () => false, timeoutMs: 5000, ...extra });

test('modelCall: the default is Claude (I5): engine claude with the interview options', async () => {
  const { modelCall } = await import('../src/core/workflow-tests/judge.mjs');
  const s = spyHelper();
  await modelCall(call, deps({ helperCall: s.helperCall }));
  assert.equal(s.calls[0].engine, 'claude');
  assert.ok(s.calls[0].claudeOptions, 'Claude keeps interviewCallOptions');
});

test('modelCall: a non-Claude default gets engine = that harness, profile none and the system prompt; never "claude"', async () => {
  const { modelCall } = await import('../src/core/workflow-tests/judge.mjs');
  await defaultHarness('opencode');
  const s = spyHelper();
  const r = await modelCall(call, deps({ helperCall: s.helperCall }));
  assert.equal(r.text, 'ok');
  const a = s.calls[0];
  assert.equal(a.engine, 'opencode');
  assert.notEqual(a.engine, 'claude');
  assert.equal(a.profile, 'none');
  assert.equal(a.systemPrompt, 'sys');
  assert.equal(a.claudeOptions, undefined);
  assert.equal(a.job, 'workflow-test checks');
});

test('modelCall: an off default is refused with the refusal words, nothing spawned; judgeCriterion reports it as a failed check', async () => {
  const { modelCall, judgeCriterion } = await import('../src/core/workflow-tests/judge.mjs');
  await defaultHarness('opencode', ['opencode']);   // mixed layers: refused, never moved to Claude (I2, I3)
  const s = spyHelper();
  await assert.rejects(modelCall(call, deps({ helperCall: s.helperCall })), { message: 'OpenCode is off. Turn it on in Models › Jobs.' });
  const j = await judgeCriterion({ criterion: 'c', subject: 'a result', model: 'm' }, deps({ helperCall: s.helperCall, mock: () => false, budget: () => ({ blocked: false }) }));
  assert.deepEqual([j.error, j.detail], ['failed', 'OpenCode is off. Turn it on in Models › Jobs.']);
  assert.equal(s.calls.length, 0);
});

test('helperCall: the "can\'t run" words take a job label (Requirements by default)', async () => {
  const { helperCall } = await import('../src/core/helper-call/index.mjs');
  const { notReadyWords } = await import('../src/core/helper-call/profiles.mjs');
  const base = { model: 'm', cwd: '/w', prompt: 'p', timeoutMs: 5000, profile: 'none' };
  const d = { run: async () => ({ text: '' }), gate: async () => null };
  await assert.rejects(helperCall({ ...base, engine: 'cursor', job: 'workflow-test checks' }, d), { message: "Cursor can't run workflow-test checks. Change the model." });
  await assert.rejects(helperCall({ ...base, engine: 'cursor' }, d), { message: "Cursor can't run Requirements. Change the model." });
  assert.equal(notReadyWords('cursor', '', { job: 'workflow-test checks' }).sentence, "Cursor can't run workflow-test checks. Change the model.");
  assert.equal(notReadyWords('cursor', '').sentence, "Cursor can't run Requirements. Change the model.");
});

test('judge models on a non-Claude default: that harness\' models, each with its connection, not the Claude routing readout', async () => {
  const { followedJudge, judgeModelsView, checkJudgeModel } = await import('../src/core/workflow-tests/judge-models.mjs');
  await defaultHarness('opencode');
  const f = followedJudge('wf_oc', { catalog: MIXED, writers: new Set(), fresh: true });
  assert.equal(f.model, 'oc-big');
  assert.deepEqual([...f.readyIds].sort(), ['oc-big', 'oc-small']);
  const v = await judgeModelsView('wf_oc', { catalog: async () => MIXED });
  assert.deepEqual(v.models.map((m) => [m.id, m.pays]), OC.map((m) => [m.id, connectionLabel(m)]));
  assert.ok(v.models.every((m) => m.pays !== 'Claude sign-in' || connectionLabel(m) === 'Claude sign-in'));
  await checkJudgeModel('oc-small', { catalog: async () => MIXED });
  await assert.rejects(checkJudgeModel('claude-opus-5-5', { catalog: async () => MIXED }), { code: 'BAD_REQUEST' });
});

test('judge models: an off default gives no model and the refusal words (never Claude\'s models)', async () => {
  const { followedJudge, judgeModelsView, checkJudgeModel } = await import('../src/core/workflow-tests/judge-models.mjs');
  await defaultHarness('opencode', ['opencode']);
  const f = followedJudge('wf_off', { catalog: MIXED, writers: new Set(), fresh: true });
  assert.deepEqual([f.model, f.suggested, f.refusal.message], [null, null, 'OpenCode is off. Turn it on in Models › Jobs.']);
  const v = await judgeModelsView('wf_off', { catalog: async () => MIXED });
  assert.deepEqual([v.models, v.refusal.message], [[], 'OpenCode is off. Turn it on in Models › Jobs.']);
  await assert.rejects(checkJudgeModel('oc-big', { catalog: async () => MIXED }), { message: 'OpenCode is off. Turn it on in Models › Jobs.' });
});

test('followedJudge memo: a change of the default harness is not answered from the old harness\' memo', async () => {
  const { followedJudge } = await import('../src/core/workflow-tests/judge-models.mjs');
  await defaultHarness('claude');
  assert.match(followedJudge('wf_k', { catalog: MIXED, writers: new Set() }).model, /^claude-/);
  await defaultHarness('opencode');   // resets the memo; the key must also carry the harness
  assert.equal(followedJudge('wf_k', { catalog: MIXED, writers: new Set() }).model, 'oc-big');
});
