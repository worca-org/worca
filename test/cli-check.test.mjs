import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cliChecksApply, cliTarget, findingFromSpawnError, startTest, checkCli, cliFinding, cliFindings, setCliFinding, usesOf, withoutConfiguredPaths,
} from '../src/core/cli-check.mjs';

const dir = mkdtempSync(join(tmpdir(), 'cli-check-'));
const script = (name, body, mode = 0o755) => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, mode);
  return p;
};
const baseEnv = (extra = {}) => ({ PATH: `${dir}:/usr/bin:/bin`, HOME: dir, ...extra });
const err = (code) => Object.assign(new Error(code), { code });

test('works: prints the Claude Code banner -> no finding', async () => {
  const bin = script('ok-claude', 'echo "2.1.0 (Claude Code)"');
  assert.equal(await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) }), null);
});

test('default name not on PATH -> not-found, missing state', async () => {
  const f = await startTest('claude', { env: { PATH: '/nonexistent', HOME: dir } });
  assert.deepEqual({ reason: f.reason, state: f.state, engine: f.engine }, { reason: 'not-found', state: 'missing', engine: 'claude' });
});

test('variable to a missing file -> var-no-file, restart, names the variable only', async () => {
  const bin = join(dir, 'gone', 'claude');
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) });
  assert.equal(f.reason, 'var-no-file');
  assert.equal(f.variable, 'WORCA_CLAUDE_BIN');
  assert.equal(f.fix, 'restart');
  assert.ok(!JSON.stringify(f).includes(dir));
});

test('~ literal -> var-no-file; bare name off PATH -> var-not-on-path; bare on PATH -> null', async () => {
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: '~/bin/claude' }) })).reason, 'var-no-file');
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: 'nope-claude' }) })).reason, 'var-not-on-path');
  script('on-path-claude', 'echo "Claude Code 2"');
  assert.equal(await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: 'on-path-claude' }) }), null);
});

test('another program -> var-wrong-program with the variable, wrong-program without', async () => {
  const bin = script('hello', 'echo "hello 1.0"');
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) })).reason, 'var-wrong-program');
  script('claude', 'echo "hello 1.0"');
  const f = await startTest('claude', { env: baseEnv() });
  assert.equal(f.reason, 'wrong-program');
  rmSync(join(dir, 'claude'));
});

test('a folder and a 0644 file -> not-executable', async () => {
  const folder = join(dir, 'afolder');
  mkdirSync(folder);
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: folder }) })).reason, 'not-executable');
  const plain = script('plain', 'echo hi', 0o644);
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: plain }) })).reason, 'not-executable');
});

test('node missing (both env stderr forms) -> node-missing with restart', async () => {
  for (const msg of ["env: node: No such file or directory", "env: 'node': No such file or directory"]) {
    const bin = script('nonode', `echo "${msg}" >&2; exit 127`);
    const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) });
    assert.equal(f.reason, 'node-missing');
    assert.equal(f.fix, 'restart');
  }
});

test('a crash is other: key redacted, no path in detail', async () => {
  const bin = script('crash', `echo "boom sk-ant-api03-abcdefghijklmnopqrstuvwx at ${dir}/lib/x.js" >&2; exit 3`);
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) });
  assert.equal(f.reason, 'other');
  assert.ok(!f.detail.includes('sk-ant-api03'));
  assert.ok(!f.detail.includes(dir));
});

test('a sleeper is silent after the deadline and its group is gone', async () => {
  const pidFile = join(dir, 'sleeper.pid');
  const bin = script('sleeper', `sleep 30 & echo $! > ${pidFile}; wait`);
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }), timeoutMs: 400 });
  assert.equal(f, null);
  const { readFileSync } = await import('node:fs');
  const pid = Number(readFileSync(pidFile, 'utf8'));
  await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(pid, 0));
});

test('ORCH_CLAUDE_BIN is named when only it is set; WORCA_ wins when both are', () => {
  assert.equal(cliTarget('claude', { ORCH_CLAUDE_BIN: 'x' }).variable, 'ORCH_CLAUDE_BIN');
  assert.equal(cliTarget('claude', { ORCH_CLAUDE_BIN: 'x', WORCA_CLAUDE_BIN: 'y' }).variable, 'WORCA_CLAUDE_BIN');
  assert.equal(cliTarget('claude', {}).variable, null);
  assert.equal(cliTarget('gemini', { WORCA_GEMINI_BIN: 'g' }).variable, 'WORCA_GEMINI_BIN');
  assert.equal(cliTarget('copilot', {}).command, 'copilot');
});

test('findingFromSpawnError: missing cwd -> null; EACCES/EISDIR/EINVAL -> not-executable', () => {
  const env = baseEnv();
  assert.equal(findingFromSpawnError('claude', err('ENOENT'), { env, cwd: join(dir, 'no-such-folder') }), null);
  assert.equal(findingFromSpawnError('claude', err('ENOENT'), { env, cwd: dir }).reason, 'not-found');
  for (const c of ['EACCES', 'EISDIR', 'EINVAL']) assert.equal(findingFromSpawnError('claude', err(c), { env, cwd: dir }).reason, 'not-executable');
  assert.equal(findingFromSpawnError('claude', err('EPIPE'), { env, cwd: dir }), null);
});

test('startFailure reads the variable from process.env, so a scrubbed child env still names it', async () => {
  const { startFailure } = await import('../src/core/engines/spawn.mjs');
  const prev = process.env.WORCA_CLAUDE_BIN;
  process.env.WORCA_CLAUDE_BIN = join(dir, 'nope', 'claude');
  try {
    const out = startFailure(err('ENOENT'), 'Failed to spawn', { engine: 'claude', cwd: dir });
    assert.equal(out.cliFinding.state, 'cli');
    assert.equal(out.cliFinding.variable, 'WORCA_CLAUDE_BIN');
  } finally {
    if (prev === undefined) delete process.env.WORCA_CLAUDE_BIN; else process.env.WORCA_CLAUDE_BIN = prev;
  }
});

test('cliChecksApply is false for mock, container, hosted and an identity header', () => {
  assert.equal(cliChecksApply({ env: {} }), true);
  assert.equal(cliChecksApply({ env: { WORCA_MOCK: '1' } }), false);
  assert.equal(cliChecksApply({ env: { WORCA_CONTAINER: '1' } }), false);
  assert.equal(cliChecksApply({ env: {}, remoteMode: true }), false);
  assert.equal(cliChecksApply({ env: { WORCA_IDENTITY_HEADER: 'x-user' } }), false);
});

test('checkCli stores the finding and is single-flight; force re-runs', async () => {
  setCliFinding('claude', undefined);
  let spawns = 0;
  const env = baseEnv({ WORCA_CLAUDE_BIN: join(dir, 'gone', 'claude') });
  const spawnImpl = (...x) => { spawns++; return realSpawn(...x); };
  const [a, b] = await Promise.all([checkCli('claude', { env, spawnImpl }), checkCli('claude', { env, spawnImpl })]);
  assert.equal(spawns, 1);
  assert.equal(a.reason, 'var-no-file');
  assert.equal(b.reason, 'var-no-file');
  assert.equal(cliFinding('claude').reason, 'var-no-file');
  assert.equal(cliFindings().length, 1);
  setCliFinding('claude', null);
  assert.equal(cliFinding('claude'), null);
});

test('usesOf returns names only', () => {
  assert.deepEqual(usesOf('claude', { WORCA_CLAUDE_BIN: '/secret/claude', ANTHROPIC_BASE_URL: 'http://h' }), ['WORCA_CLAUDE_BIN', 'ANTHROPIC_BASE_URL']);
  assert.deepEqual(usesOf('claude', {}), []);
});

import { spawn as realSpawn } from 'node:child_process';

test('cliWarnings: one terminal line per missing or cli finding, no variable value', async () => {
  const { cliWarnings } = await import('../src/core/cli-check.mjs');
  const lines = cliWarnings([
    { engine: 'claude', finding: { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' } },
    { engine: 'codex', finding: null },
    { engine: 'copilot', finding: { engine: 'copilot', state: 'signin', reason: 'signed-out' } },
    { engine: 'goose', finding: { engine: 'goose', state: 'missing', reason: 'not-found' } },
  ]);
  assert.deepEqual(lines, [
    "Claude Code can't run: WORCA_CLAUDE_BIN leads to a file that doesn't exist. Correct the path, then restart Worca.",
    "Goose wasn't found: goose isn't on the PATH Worca started with. Install it, or start Worca from a terminal where goose works.",
  ]);
});

test('addressFinding: only for an ambient target; checkAddress: reachable gives null, never rejects', async () => {
  const { addressFinding, checkAddress } = await import('../src/core/cli-check.mjs');
  assert.equal(addressFinding({ via: 'default', origin: 'x' }), null);
  assert.deepEqual(addressFinding({ via: 'ambient', variable: 'ANTHROPIC_BASE_URL', file: '~/.claude/settings.json', origin: 'https://h' }),
    { engine: 'claude', state: 'network', reason: 'address', variable: 'ANTHROPIC_BASE_URL', file: '~/.claude/settings.json' });
  const target = () => ({ via: 'ambient', variable: 'ANTHROPIC_BASE_URL', origin: 'https://h' });
  assert.equal(await checkAddress('m', { target, probe: async () => true }), null);
  assert.equal((await checkAddress('m', { target, probe: async () => false })).reason, 'address');
  assert.equal(await checkAddress('m', { target: () => ({ via: 'default' }), probe: async () => false }), null);
  assert.equal(await checkAddress('m', { target, probe: async () => { throw new Error('x'); } }), null);
});

test('withoutConfiguredPaths: a configured value becomes the bare command, a leftover path goes, null stays null', () => {
  const value = '/srv/My Tools/claude-bin';
  const env = { WORCA_CLAUDE_BIN: value };
  const out = withoutConfiguredPaths(`cannot run ${value} (EACCES) near /home/x/y/z`, env);
  assert.ok(!out.includes(value) && !out.includes('My Tools') && !out.includes('/home/x'));
  assert.match(out, /cannot run claude \(EACCES\)/);
  assert.equal(withoutConfiguredPaths(null, env), null);
  assert.equal(withoutConfiguredPaths(undefined, env), null);
  assert.equal(withoutConfiguredPaths('run claude, then /login', {}), 'run claude, then /login');
  const hints = ['install the GitHub Copilot CLI (npm i -g @github/copilot)', 'npm i -g @qwen-code/qwen-code', '(irm https://claude.ai/install.ps1 | iex) and/or'];
  for (const hint of hints) assert.equal(withoutConfiguredPaths(hint, {}), hint);
});

test('a crash repeating a configured path with spaces gives a detail without it', async () => {
  const spaced = join(dir, 'My Tools');
  mkdirSync(spaced, { recursive: true });
  const bin = join(spaced, 'crash-spaced');
  writeFileSync(bin, `#!/bin/sh\necho "failed at ${bin} now" >&2\nexit 3\n`);
  chmodSync(bin, 0o755);
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) });
  assert.equal(f.reason, 'other');
  assert.ok(!f.detail.includes(bin));
  assert.ok(!f.detail.includes('My Tools'));
});
