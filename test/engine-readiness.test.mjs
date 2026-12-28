import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { claudeReady } from '../src/core/onboarding.mjs';
import { withoutConfiguredPaths, checkCli, setCliFinding, cliFinding } from '../src/core/cli-check.mjs';
import { engineReadiness } from '../src/core/engines/readiness.mjs';
import { readyEnginesCached, cachedReadiness, resetEngineReadiness } from '../src/core/engines/ready-cache.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

test('a refusal\'s cause rides its row; a warning or a refusal without one adds none', async () => {
  resetEngineReadiness();
  const preflights = { codex: async () => ({ refusal: 'codex is not signed in', cause: 'signin' }),
    copilot: async () => ({ refusal: 'cannot run copilot (ENOENT)', cause: 'missing' }), cursor: async () => ({ refusal: 'odd' }),
    gemini: async () => ({ warning: 'w', cause: 'signin' }), goose: async () => ({}), opencode: async () => ({}), qwen: async () => ({}) };
  const rows = await engineReadiness({ preflights, force: true, mock: false, cliCheck: async () => null, backends: () => [] });
  const of = (n) => rows.find((r) => r.name === n);
  assert.deepEqual(of('codex'), { name: 'codex', label: 'OpenAI Codex', ready: false, reason: 'codex is not signed in', cause: 'signin' });
  assert.equal(of('copilot').cause, 'missing');
  assert.ok(!('cause' in of('cursor')), 'no cause named: none');
  assert.ok(!('cause' in of('gemini')), 'a warning is ready: no cause');
  resetEngineReadiness();
});

test('runs each preflight once per TTL; claude is always ready; a refusal is not ready', async () => {
  resetEngineReadiness();
  let calls = 0;
  const preflights = { codex: async () => { calls++; return {}; }, copilot: async () => { calls++; return { refusal: 'cannot run copilot' }; }, cursor: async () => { calls++; return { refusal: 'cursor-agent is not signed in' }; },
    gemini: async () => { calls++; return {}; },
    goose: async () => { calls++; return { warning: 'could not check goose' }; },
    opencode: async () => { calls++; return { warning: 'no provider credentials' }; },
    qwen: async () => { calls++; return { refusal: 'qwen is not signed in' }; } };
  const a = await engineReadiness({ preflights, now: 1000, mock: false, cliCheck: async () => null, backends: () => [] });
  assert.deepEqual(a, [
    { name: 'claude', label: 'Claude Code', ready: true, reason: null },
    { name: 'codex', label: 'OpenAI Codex', ready: true, reason: null },
    { name: 'copilot', label: 'GitHub Copilot', ready: false, reason: 'cannot run copilot' },
    { name: 'cursor', label: 'Cursor', ready: false, reason: 'cursor-agent is not signed in' },
    { name: 'gemini', label: 'Antigravity (AGY)', ready: true, reason: null },
    { name: 'goose', label: 'Goose', ready: true, reason: 'could not check goose' },
    { name: 'opencode', label: 'OpenCode', ready: true, reason: 'no provider credentials' },
    { name: 'qwen', label: 'Qwen Code', ready: false, reason: 'qwen is not signed in' },
  ]);
  await engineReadiness({ preflights, now: 2000, mock: false, cliCheck: async () => null, backends: () => [] });
  assert.equal(calls, 7, 'cached');
  assert.deepEqual(readyEnginesCached(2000), ['claude', 'codex', 'gemini', 'goose', 'opencode']);
  await engineReadiness({ preflights, now: 2000, force: true, mock: false, cliCheck: async () => null, backends: () => [] });
  assert.equal(calls, 14);
});

test('mock: every engine ready, nothing spawned', async () => {
  resetEngineReadiness();
  const list = await engineReadiness({ preflights: { cursor: async () => { throw new Error('spawned'); } }, mock: true, force: true, backends: () => [] });
  assert.ok(list.every((e) => e.ready));
});

test('a preflight that throws is a warning, still ready', async () => {
  resetEngineReadiness();
  const list = await engineReadiness({ preflights: { codex: async () => ({}), copilot: async () => ({}), cursor: async () => { throw new Error('boom'); }, gemini: async () => ({}), goose: async () => ({}), opencode: async () => ({}), qwen: async () => ({}) }, mock: false, cliCheck: async () => null, force: true, backends: () => [] });
  assert.deepEqual(list.find((e) => e.name === 'cursor'), { name: 'cursor', label: 'Cursor', ready: true, reason: 'boom' });
});

test('claude: an unspawnable Windows npm shim is not ready, with the same hint the Getting started tile shows', async () => {
  const dir = tmpDir('worca-cc-readiness-');
  const saved = { path: process.env.PATH, w: process.env.WORCA_CLAUDE_BIN, o: process.env.ORCH_CLAUDE_BIN, mock: process.env.WORCA_MOCK };
  const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    writeFileSync(join(dir, 'claude.cmd'), '@echo off\r\n');
    delete process.env.WORCA_CLAUDE_BIN; delete process.env.ORCH_CLAUDE_BIN;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    process.env.PATH = dir;
    const idle = Object.fromEntries(['codex', 'copilot', 'cursor', 'gemini', 'goose', 'opencode', 'qwen'].map((n) => [n, async () => ({})]));
    resetEngineReadiness();
    const claude = (await engineReadiness({ preflights: idle, now: 1000, mock: false, cliCheck: async () => null })).find((e) => e.name === 'claude');
    const tile = claudeReady();
    assert.equal(claude.ready, false);
    assert.ok(tile.hint);
    assert.equal(claude.reason, withoutConfiguredPaths(tile.hint));
    assert.match(claude.reason, /https:\/\/claude\.ai\/install\.ps1/);
    const again = (await engineReadiness({ preflights: idle, now: 2000, mock: false, cliCheck: async () => null })).find((e) => e.name === 'claude');
    assert.equal(again.reason, withoutConfiguredPaths(tile.hint));
  } finally {
    Object.defineProperty(process, 'platform', platformDesc);
    process.env.PATH = saved.path;
    if (saved.w !== undefined) process.env.WORCA_CLAUDE_BIN = saved.w;
    if (saved.o !== undefined) process.env.ORCH_CLAUDE_BIN = saved.o;
    resetEngineReadiness();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sandbox sign-in: each engine says whether it can sign in inside a remote sandbox, only when a backend is configured', async () => {
  const preflights = { codex: async () => ({}), copilot: async () => ({}), cursor: async () => ({}), claude: async () => ({}) };
  const backends = () => [{ title: 'E2B', configured: () => true }];
  const env = { CURSOR_API_KEY: 'k', COPILOT_GITHUB_TOKEN: `ghp_${'x'.repeat(36)}` };
  const list = await engineReadiness({ force: true, mock: false, cliCheck: async () => null, preflights, backends, env });
  const by = Object.fromEntries(list.map((e) => [e.name, e.sandbox]));
  assert.deepEqual(by.cursor, { titles: ['E2B'], ready: true, reason: null });
  assert.equal(by.copilot.ready, false); assert.match(by.copilot.reason, /classic token.*fine-grained/);
  assert.equal(by.codex.ready, false); assert.match(by.codex.reason, /CODEX_API_KEY or OPENAI_API_KEY/);
  assert.equal(by.claude.ready, false);
  const none = await engineReadiness({ force: true, mock: false, cliCheck: async () => null, preflights, backends: () => [{ title: 'E2B', configured: () => false }], env });
  assert.equal(none.some((e) => 'sandbox' in e), false, 'no configured backend: the entries are today`s');
});

test('a CLI whose start test fails is not ready: cause cli, path-free reason, the finding rides the row', async () => {
  const finding = { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };
  const list = await engineReadiness({ preflights: { claude: async () => ({}) }, force: true, mock: false, backends: () => [],
    env: {}, cliCheck: async (name) => (name === 'claude' ? finding : null) });
  const claude = list.find((e) => e.name === 'claude');
  assert.equal(claude.ready, false);
  assert.equal(claude.cause, 'cli');
  assert.deepEqual(claude.finding, finding);
  assert.equal(claude.reason, "Claude Code can't run: WORCA_CLAUDE_BIN leads to a file that doesn't exist. Correct the path, then restart Worca.");
});

test('a CLI that was not found is cause missing, not cli', async () => {
  const finding = { engine: 'claude', state: 'missing', reason: 'not-found' };
  const list = await engineReadiness({ preflights: { claude: async () => ({}) }, force: true, mock: false, backends: () => [],
    env: {}, cliCheck: async (name) => (name === 'claude' ? finding : null) });
  assert.equal(list.find((e) => e.name === 'claude').cause, 'missing');
});

test('claude gets { force } and other engines get {}: a forced readiness asks again', async () => {
  resetEngineReadiness();
  const seen = {};
  const preflights = { claude: async (o) => { (seen.claude ||= []).push(o); return {}; }, codex: async (o) => { (seen.codex ||= []).push(o); return {}; } };
  const opts = { preflights, mock: false, cliCheck: async () => null, backends: () => [] };
  await engineReadiness({ ...opts, force: true });
  await engineReadiness({ ...opts, force: true });
  assert.deepEqual(seen.claude, [{ force: true }, { force: true }]);
  assert.deepEqual(seen.codex, [{}, {}]);
  resetEngineReadiness();
});

test('a row with a finding carries the bare command', async () => {
  const finding = { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };
  const list = await engineReadiness({ preflights: { claude: async () => ({}) }, force: true, mock: false, backends: () => [],
    env: { WORCA_CLAUDE_BIN: '/secret/dir/claude' }, cliCheck: async (name) => (name === 'claude' ? finding : null), inUse: () => true });
  const claude = list.find((e) => e.name === 'claude');
  assert.equal(claude.command, 'claude');
  assert.ok(!JSON.stringify(claude).includes('/secret'));
  assert.ok(!('command' in list.find((e) => e.name === 'codex')));
});

test('a row with a finding says whether the engine is in use, after a cached read too', async () => {
  resetEngineReadiness();
  const finding = { engine: 'codex', state: 'missing', reason: 'not-found' };
  const opts = { preflights: { codex: async () => ({}) }, mock: false, backends: () => [], env: {}, now: 1000,
    cliCheck: async (name) => (name === 'codex' ? finding : null) };
  const first = await engineReadiness({ ...opts, force: true, inUse: (n) => n === 'codex' });
  assert.equal(first.find((e) => e.name === 'codex').inUse, true);
  const second = await engineReadiness({ ...opts, inUse: () => false });
  assert.equal(second.find((e) => e.name === 'codex').inUse, false);
  assert.ok(!('inUse' in second.find((e) => e.name === 'claude')));
  resetEngineReadiness();
});

const CLI_VARIABLES = { claude: 'WORCA_CLAUDE_BIN', copilot: 'WORCA_COPILOT_BIN', codex: 'WORCA_CODEX_BIN', opencode: 'WORCA_OPENCODE_BIN',
  gemini: 'WORCA_AGY_BIN', qwen: 'WORCA_QWEN_BIN', goose: 'WORCA_GOOSE_BIN', cursor: 'WORCA_CURSOR_BIN' };

test('no engine row carries a configured path, first call or cached, for every preflight shape', async () => {
  const shapes = {
    refusal: (v) => async () => ({ refusal: `cannot run ${v} (EACCES)` }),
    warning: (v) => async () => ({ warning: `Command failed: ${v} --version` }),
    throws: (v) => async () => { throw new Error(`spawn ${v} ENOENT`); },
  };
  for (const [shape, make] of Object.entries(shapes)) {
    const env = {};
    const preflights = {};
    for (const [engine, variable] of Object.entries(CLI_VARIABLES)) {
      env[variable] = `/srv/My Tools/${engine}-bin`;
      preflights[engine] = make(env[variable]);
    }
    resetEngineReadiness();
    const opts = { preflights, env, mock: false, cliCheck: async () => null, backends: () => [] };
    const first = await engineReadiness({ ...opts, force: true });
    const cached = await engineReadiness(opts);
    for (const rows of [first, cached]) {
      const text = JSON.stringify(rows);
      for (const value of Object.values(env)) assert.ok(!text.includes(value), `${shape}: a configured value`);
      assert.ok(!text.includes('My Tools'), `${shape}: a folder name`);
    }
  }
  resetEngineReadiness();
});

test('enginesInUse is read once per call', async () => {
  const finding = { engine: 'x', state: 'missing', reason: 'not-found' };
  const idle = Object.fromEntries(['claude', 'codex', 'copilot', 'cursor', 'gemini', 'goose', 'opencode', 'qwen'].map((n) => [n, async () => ({})]));
  let reads = 0;
  const usedEngines = () => { reads += 1; return ['codex']; };
  resetEngineReadiness();
  const rows = await engineReadiness({ preflights: idle, force: true, mock: false, backends: () => [], usedEngines,
    cliCheck: async (name) => (name === 'codex' || name === 'copilot' ? { ...finding, engine: name } : null) });
  assert.equal(rows.filter((r) => r.finding).length, 1, 'copilot is not in use: no start test');
  assert.equal(reads, 1);
  assert.deepEqual(rows.filter((r) => r.finding).map((r) => r.inUse), [true]);
  reads = 0;
  resetEngineReadiness();
  await engineReadiness({ preflights: idle, force: true, mock: false, backends: () => [], usedEngines, cliCheck: async () => null });
  assert.equal(reads, 1, 'read once to choose which CLIs get the start test');
  resetEngineReadiness();
});

test('a CLI installed after a finding is ready once both caches pass 60 s', async () => {
  const dir = tmpDir('worca-cc-readiness-ttl-');
  const env = { PATH: dir, HOME: dir };
  const idle = Object.fromEntries(['claude', 'codex', 'copilot', 'cursor', 'gemini', 'goose', 'opencode', 'qwen'].map((n) => [n, async () => ({})]));
  const cliCheck = (e, o) => checkCli(e, { ...o, env });
  const t0 = 5_000_000;
  try {
    setCliFinding('codex', undefined);
    resetEngineReadiness();
    const before = (await engineReadiness({ preflights: idle, now: t0, mock: false, cliCheck, env, backends: () => [], usedEngines: () => ['codex'] })).find((e) => e.name === 'codex');
    assert.equal(before.ready, false);
    writeFileSync(join(dir, 'codex'), '#!/bin/sh\necho "codex 1.0"\n', { mode: 0o755 });
    const read = async () => (await engineReadiness({ preflights: idle, now: t0 + 60_000, mock: false, cliCheck, env, backends: () => [], usedEngines: () => ['codex'] })).find((e) => e.name === 'codex');
    assert.equal((await read()).ready, false, 'the first read after 60 s shows the old finding at once');
    await waitFor(async () => !cliFinding('codex'));
    assert.equal((await read()).ready, true);
  } finally {
    setCliFinding('codex', undefined);
    resetEngineReadiness();
    rmSync(dir, { recursive: true, force: true });
  }
});

const IDLE_ALL = () => Object.fromEntries(['claude', 'codex', 'copilot', 'cursor', 'gemini', 'goose', 'opencode', 'qwen'].map((n) => [n, async () => ({})]));
const wait = (ms, v) => () => new Promise((r) => setTimeout(() => r(v), ms));
const rig = (over = {}) => ({ mock: false, backends: () => [], env: {}, preflights: IDLE_ALL(), ...over });

test('only the CLIs in use get the start test; the others get the preflight only', async () => {
  resetEngineReadiness();
  const seen = [];
  const rows = await engineReadiness(rig({ force: true, usedEngines: () => ['claude'], cliCheck: async (n) => { seen.push(n); return null; },
    preflights: { ...IDLE_ALL(), codex: async () => ({ refusal: 'codex is not signed in', cause: 'signin' }) } }));
  assert.deepEqual(seen, ['claude']);
  assert.equal(rows.find((r) => r.name === 'codex').reason, 'codex is not signed in');
  resetEngineReadiness();
});

test('without force, an earlier answer is used while the boot check still runs', async () => {
  const dir = tmpDir('worca-cc-readiness-boot-');
  const bin = join(dir, 'slow-claude');
  writeFileSync(bin, '#!/bin/sh\nsleep 2\n', { mode: 0o755 });
  const env = { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, WORCA_CLAUDE_BIN: bin };
  const finding = { engine: 'claude', state: 'cli', reason: 'other' };
  const { startBootCheck } = await import('../src/core/cli-check.mjs');
  resetEngineReadiness();
  setCliFinding('claude', finding);
  const boot = startBootCheck(env);
  try {
    const t = Date.now();
    const rows = await engineReadiness(rig({ now: Date.now() + 10 * 60_000, env, usedEngines: () => ['claude'], cliCheck: (n, o) => checkCli(n, { ...o, env }) }));
    assert.ok(Date.now() - t < 1000, 'answered at once');
    assert.deepEqual(rows.find((r) => r.name === 'claude').finding, finding);
  } finally { await boot.catch(() => null); setCliFinding('claude', undefined); resetEngineReadiness(); rmSync(dir, { recursive: true, force: true }); }
});

test('Check again tests that one CLI, also when it is not in use', async () => {
  resetEngineReadiness();
  const { engineCheckAgain } = await import('../src/core/engines/readiness.mjs');
  const calls = [];
  const claudeSeen = [];
  const preflights = { ...IDLE_ALL(), claude: async (o) => { claudeSeen.push(o); return {}; } };
  await engineCheckAgain('codex', { notInstalled: () => false, shellApplies: () => false,
    readiness: (o) => engineReadiness({ ...o, ...rig({ preflights }), usedEngines: () => ['claude'], cliCheck: async (n, o2) => { calls.push([n, o2.force]); return null; } }) });
  assert.deepEqual(calls.sort(), [['claude', false], ['codex', true]]);
  assert.deepEqual(claudeSeen, [{ force: false }]);
  resetEngineReadiness();
});

test('the start test and the sign-in preflight run side by side', async () => {
  resetEngineReadiness();
  const t = Date.now();
  await engineReadiness(rig({ force: true, usedEngines: () => ['claude'], cliCheck: wait(400, null), preflights: { ...IDLE_ALL(), claude: wait(400, {}) } }));
  assert.ok(Date.now() - t < 700, `took ${Date.now() - t} ms`);
  resetEngineReadiness();
});

test('on a shared install (WORCA_ALLOWED_HOSTS outside) no start test runs', async () => {
  resetEngineReadiness();
  const { engineSetupStatus } = await import('../src/core/engines/readiness.mjs');
  let calls = 0;
  const cliCheck = async () => { calls++; return null; };
  const env = { WORCA_ALLOWED_HOSTS: 'worca.example.com' };
  await engineReadiness(rig({ force: true, env, cliCheck, usedEngines: () => ['claude', 'codex'] }));
  const status = await engineSetupStatus('codex', { env, notInstalled: () => true, cliCheck, shellApplies: () => false });
  assert.equal(calls, 0);
  assert.equal(status.finding.reason, 'not-found');
  resetEngineReadiness();
});

test('a background test that finishes during engineReadiness does not leave the stale list cached', async () => {
  const dir = tmpDir('worca-cc-readiness-race-');
  const env = { PATH: dir, HOME: dir };
  const idle = Object.fromEntries(['claude', 'codex', 'copilot', 'cursor', 'gemini', 'goose', 'opencode', 'qwen'].map((n) => [n, async () => ({})]));
  const slowClaude = async () => { await new Promise((r) => setTimeout(r, 50)); return {}; };
  try {
    resetEngineReadiness();
    await engineReadiness({ preflights: { ...idle, claude: slowClaude }, now: 7_000_000, mock: false, env, backends: () => [], usedEngines: () => ['claude'],
      cliCheck: async () => { setTimeout(resetEngineReadiness, 10); return null; } });
    assert.equal(cachedReadiness(7_000_000), null);
  } finally {
    resetEngineReadiness();
    rmSync(dir, { recursive: true, force: true });
  }
});

const countingSignIn = (delayMs) => {
  const calls = [];
  const claude = async (o) => { calls.push(o); await new Promise((r) => setTimeout(r, delayMs)); return {}; };
  return { calls, opts: { preflights: { claude }, mock: false, cliCheck: async () => null, backends: () => [] } };
};

test('two forced checks at once share one sign-in check and get the same answer', async () => {
  resetEngineReadiness();
  const { calls, opts } = countingSignIn(40);
  const [a, b] = await Promise.all([engineReadiness({ ...opts, force: true }), engineReadiness({ ...opts, force: true })]);
  assert.equal(calls.length, 1);
  assert.deepEqual(a, b);
  resetEngineReadiness();
});

test('a forced check after the first settled checks again', async () => {
  resetEngineReadiness();
  const { calls, opts } = countingSignIn(5);
  await engineReadiness({ ...opts, force: true });
  await engineReadiness({ ...opts, force: true });
  assert.equal(calls.length, 2);
  resetEngineReadiness();
});
