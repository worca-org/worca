// test/engine-off-run.test.mjs — a harness switched off (`engines.off`) never runs a model step: the run's start and resume
// gates refuse a default or a step pin on it (Claude included), the usage-limit switch offers leave it out, and a helper
// job that would run on an off Claude is skipped with a log line (I2: an off engine never spawns; nothing is swapped).
import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { mockSpawnLog } from '../src/core/claude-runner.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { getDb, prepare } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { writeSettingsKeys } from '../src/core/settings.mjs';
import { isPause } from '../src/core/run-harness.mjs';
import { formatResumeHints } from '../src/cli/render.mjs';
import { renderDone } from '../src/core/chat/renderers.mjs';
import { resetEngineReadiness } from '../src/core/engines/ready-cache.mjs';

const home = useTempHome(after);
const dir = tmpDir('worca-engine-off-run-');
after(() => rmSync(dir, { recursive: true, force: true }));
const scope = { projectDir: dir };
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
const prevUrl = process.env.WORCA_BROKER_URL;
beforeEach(() => {
  delete process.env.WORCA_BROKER_URL;
  resetEngineReadiness();
  getDb();
  try { prepare('DELETE FROM project_config WHERE project_key = ?').run(projectKey(dir)); } catch { /* none yet */ }
});
afterEach(() => { if (prevUrl === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = prevUrl; });

const orch = (claude = {}, extra = {}) => createOrchestrator({ projectDir: dir, guardrailsId: 'permissive', claude: { mock: true, ...claude }, ...extra });
const withNodes = (o, nodes) => { o.resolved = { nodeCtx: nodes }; return o; };
const logs = (o) => { const out = []; o._log = (source, level, text) => out.push({ source, level, text }); return out; };

test('an off default harness: the refusal names it, in the run refusal shape', () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const o = orch({ engine: 'codex' });
  const r = o._engineOffRefusal(o._harnessPlan());
  assert.deepEqual({ ...r, message: undefined }, { code: 'engine-off', engine: 'codex', purpose: 'run', why: 'it is off', message: undefined });
  assert.equal(r.message, 'OpenAI Codex is off. Turn it on in Models › Jobs.');
});

test('nothing off: no refusal, whatever the harness plan holds (I5)', () => {
  const o = withNodes(orch({ engine: 'codex' }), [{ key: 'plan', engine: 'cursor' }]);
  assert.equal(o._engineOffRefusal(o._harnessPlan()), null);
  assert.equal(orch()._engineOffRefusal(orch()._harnessPlan()), null);
});

test('a step pinned to an off harness is refused, never swapped; _stepEngine stays the pure pin (I2)', () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const o = withNodes(orch(), [{ key: 'plan', meta: { displayName: 'Plan' }, engine: 'codex' }]);
  assert.equal(o._stepEngine(o._checkNodes()[0]), 'codex');
  const r = o._engineOffRefusal(o._harnessPlan());
  assert.equal(r.engine, 'codex');
  assert.equal(r.code, 'engine-off');
});

test('a role pin to an off harness is refused too', () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const o = withNodes(orch(), [{ key: 'review', engine: 'claude', roles: { sec: { engine: 'codex', model: 'gpt-5.5' } } }]);
  const r = o._engineOffRefusal(o._harnessPlan());
  assert.equal(r?.engine, 'codex');
});

test('Claude off: a Claude default and a Claude pin are refused (Claude is not special-cased)', () => {
  writeProjectSettings(scope, { 'run.engine': 'opencode', 'engines.off': ['claude'] });
  assert.equal(orch({ engine: 'claude' })._engineOffRefusal({ engines: ['claude'], steps: {} }).engine, 'claude');
  const o = withNodes(orch({ engine: 'opencode' }), [{ key: 'plan', engine: 'claude' }]);
  const r = o._engineOffRefusal(o._harnessPlan());
  assert.equal(r.engine, 'claude');
  assert.equal(r.message, 'Claude Code is off. Turn it on in Models › Jobs.');
});

test('the start gate throws an engine-refused error for an off harness, Claude included, before any step gate', () => {
  writeProjectSettings(scope, { 'run.engine': 'opencode', 'engines.off': ['claude'] });
  const o = orch({ engine: 'claude' });
  assert.throws(() => o._engineGate([]), (err) => err.engineRefused === true && err.engine === 'claude' && err.code === 'engine-off' && /Claude Code is off/.test(err.message));
});

test('engineStartRefusal answers the off refusal at once: not overridable, code and words on it', async () => {
  writeProjectSettings(scope, { 'run.engine': 'opencode', 'engines.off': ['claude'] });
  const r = await orch({ engine: 'claude' }).engineStartRefusal();
  assert.equal(r.code, 'engine-off');
  assert.equal(r.engine, 'claude');
  assert.equal(r.purpose, 'run');
  assert.equal(r.overridable, false);
  assert.deepEqual(r.engines, ['claude']);
  assert.match(r.error, /Claude Code is off/);
  assert.equal(r.message, r.error);
});

test('engineStartRefusal is null when nothing is off', async () => {
  assert.equal(await orch({ engine: 'claude' }).engineStartRefusal(), null);
});

test('a resume refuses an off harness in a frozen step, before any spawn', async () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const o = orch();
  o._engineGateNodes = async () => [{ key: 'plan', engine: 'codex' }];
  await assert.rejects(o._engineResumeGate({ guardrailsId: 'permissive' }), (err) => err.engineRefused === true && err.code === 'engine-off' && err.engine === 'codex');
});

test('engineResumeRefusal reports the off harness of a frozen step', async () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const o = orch({}, { resume: { resumePoint: { guardrailsId: 'permissive' } } });
  o._engineGateNodes = async () => [{ key: 'plan', engine: 'codex' }];
  const r = await o.engineResumeRefusal();
  assert.equal(r?.code, 'engine-off');
  assert.equal(r.engine, 'codex');
});

test('a run on an off default harness spawns nothing', async () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const before = mockSpawnLog.length;
  const o = orch({ engine: 'codex' });
  const res = await o.run('a task').catch((err) => ({ status: 'error', error: err.message }));
  assert.notEqual(res.status, 'done');
  assert.match(String(res.error || res.message || ''), /OpenAI Codex is off/);
  assert.equal(mockSpawnLog.length, before);
});

test('CLI resume hints leave out an off harness', () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const hints = (s) => formatResumeHints({ reason: 'usage_limit', limitEngine: 'claude' }, 'p1', { scope: s }).join('\n');
  assert.doesNotMatch(hints(scope), /--engine codex/);
  assert.match(hints(scope), /--engine cursor/);
  assert.match(hints({ projectDir: tmpDir('worca-engine-off-other-') }), /--engine codex/);
});

test('chat pause notice leaves out an off harness', () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const text = (meta) => JSON.stringify(renderDone({ runId: 'r-1234', ...meta }, { status: 'paused', reason: 'usage_limit', limitEngine: 'claude' }));
  assert.doesNotMatch(text({ projectDir: dir }), /Codex/);
  assert.match(text({ projectDir: dir }), /Cursor/);
});

test('a workspace run judges Off at the user layer, never at its first member\'s project list (I2)', () => withPrivateHome(async () => {
  const reset = async () => { await writeSettingsKeys({ enginesOff: undefined }).catch(() => {}); };
  try {
    await writeSettingsKeys({ enginesOff: ['codex'] });
    writeProjectSettings(scope, { 'engines.off': ['gemini'] });
    const ws = orch({ engine: 'codex' });
    ws.isWorkspace = true;
    assert.equal(ws._engineOffRefusal({ engines: ['codex'], steps: {} })?.engine, 'codex', 'the user list refuses codex although the member lists gemini');
    assert.equal(ws._engineOffRefusal({ engines: ['gemini'], steps: {} }), null, 'the member\'s own list does not reach the workspace');
    const single = orch({ engine: 'codex' });
    assert.equal(single._engineOffRefusal({ engines: ['codex'], steps: {} }), null, 'a single-project run still reads its own project layer');
    assert.equal(single._engineOffRefusal({ engines: ['gemini'], steps: {} })?.engine, 'gemini');
    assert.deepEqual(ws._offScope(), { workspace: true });
  } finally { await reset(); }
}));

test('the Auto classifier reads Off at the run\'s scope: a workspace run never at its first member\'s project list (I2)', async () => {
  writeProjectSettings(scope, { 'engines.off': ['gemini'] });
  const seen = async (o) => {
    let input = null;
    o.pipeline = { dir };
    o._autoWorkspaceInput = () => ({});   // the member list is not what this case reads
    await o._autoRound({ registry: {}, models: [], fingerprint: '', extras: [], taskText: 't', round: 1, classify: async (i) => { input = i; throw new Error('stop'); } }).catch((e) => { if (e.message !== 'stop') throw e; });
    return input;
  };
  const ws = orch({ engine: 'codex' });
  ws.isWorkspace = true;
  assert.deepEqual((await seen(ws)).scope, { workspace: true });
  assert.deepEqual((await seen(orch({ engine: 'codex' }))).scope, scope, 'a single-project run keeps its project layer');
});

test('a harness turned Off after the run started pauses the step that is pinned to it, spawns nothing (I2, step time)', () => {
  const nc = { kind: 'agent', key: 'plan', nodeId: 'n1', meta: { displayName: 'Plan' }, engine: 'codex' };
  const o = orch();
  const out = logs(o);
  const before = mockSpawnLog.length;
  assert.doesNotThrow(() => o._engineOffGate(nc, { nodeId: 'n1', executionId: 'e1' }), 'on at the start: the step goes ahead');
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  assert.throws(() => o._engineOffGate(nc, { nodeId: 'n1', executionId: 'e1' }), (err) => isPause(err));
  assert.ok(out.some((l) => l.level === 'error' && /Plan: OpenAI Codex is off\. Turn it on in Models/.test(l.text)), JSON.stringify(out));
  assert.equal(mockSpawnLog.length, before);
});

test('the step-time gate leaves a step on a harness that is still on, and a script, alone', () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  const o = orch();
  assert.doesNotThrow(() => o._engineOffGate({ kind: 'agent', key: 'a', nodeId: 'n', engine: 'cursor' }, {}));
  assert.doesNotThrow(() => o._engineOffGate({ kind: 'script', key: 's', nodeId: 'n', engine: 'codex' }, {}));
});

test('helper job on an off harness is skipped with one run-log line', () => {
  writeProjectSettings(scope, { 'run.engine': 'claude', 'engines.off': ['codex'] });
  const o = orch({ engine: 'codex' });
  const out = logs(o);
  assert.equal(o._helperRefused('Run title').engine, 'codex');
  o._helperRefused('Run title');
  const lines = out.filter((l) => /Run title skipped/.test(l.text));
  assert.equal(lines.length, 1, 'said once per run');
  assert.match(lines[0].text, /OpenAI Codex is off/);
  assert.equal(lines[0].level, 'warn');
});

test('helper job: nothing refused when its engine is on', () => {
  writeProjectSettings(scope, { 'engines.off': ['codex'] });
  assert.equal(orch({ engine: 'claude' })._helperRefused('Run title'), null);
  assert.equal(orch({ engine: 'opencode' })._helperRefused('Run title'), null, 'OpenCode runs its own helper jobs');
});

test('the Away decider returns a refusal, spawning nothing, when its helper engine is off', async () => {
  writeProjectSettings(scope, { 'run.engine': 'claude', 'engines.off': ['codex'] });
  const o = orch({ engine: 'codex' });
  logs(o);
  const pair = await o._nightDeciderPair({});
  assert.equal(pair.refusal?.code, 'engine-off');
  assert.match(pair.refusal.message, /OpenAI Codex is off/);
});

const CLI = resolve(fileURLToPath(import.meta.url), '..', '..', 'src', 'cli', 'worca-cc.mjs');
test('CLI start on an off harness: the words on stderr, a non-zero exit, nothing run', () => {
  const proj = tmpDir('worca-engine-off-cli-');
  try {
    execSync('git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: proj });
    mkdirSync(join(home, '.worca-cc'), { recursive: true });
    writeFileSync(join(home, '.worca-cc', 'settings.json'), JSON.stringify({ enginesOff: ['codex'] }));
    const r = spawnSync(process.execPath, [CLI, '--project', proj, '--prompt', 'x', '--mock', '--yes', '--engine', 'codex', '--guardrails', 'permissive'], {
      encoding: 'utf8', timeout: 120_000, env: { ...process.env, WORCA_HOME: home, HOME: home, USERPROFILE: home, WORCA_MOCK: '' },
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /worca: OpenAI Codex is off\. Turn it on in Models › Jobs\./);
    assert.doesNotMatch(r.stdout, /orchestrator, project/);
  } finally { rmSync(proj, { recursive: true, force: true }); rmSync(join(home, '.worca-cc', 'settings.json'), { force: true }); }
});
