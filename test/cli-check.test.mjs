import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import * as cliCheck from '../src/core/cli-check.mjs';
import { storeReadiness, cachedReadiness, resetEngineReadiness } from '../src/core/engines/ready-cache.mjs';
import {
  cliChecksApply, cliTarget, findingFromSpawnError, startTest, checkCli, cliFinding, cliFindings, setCliFinding, usesOf, withoutConfiguredPaths, withCommandNames,
} from '../src/core/cli-check.mjs';

const POSIX = { skip: process.platform === 'win32' };
const dir = mkdtempSync(join(tmpdir(), 'cli-check-'));
const script = (name, body, mode = 0o755) => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, mode);
  return p;
};
const baseEnv = (extra = {}) => ({ PATH: `${dir}:/usr/bin:/bin`, HOME: dir, ...extra });
const err = (code) => Object.assign(new Error(code), { code });

test('works: prints the Claude Code banner -> no finding', POSIX, async () => {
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

test('~ literal -> var-no-file; bare name off PATH -> var-not-on-path; bare on PATH -> null', POSIX, async () => {
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: '~/bin/claude' }) })).reason, 'var-no-file');
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: 'nope-claude' }) })).reason, 'var-not-on-path');
  script('on-path-claude', 'echo "Claude Code 2"');
  assert.equal(await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: 'on-path-claude' }) }), null);
});

test('another program -> var-wrong-program with the variable, wrong-program without', POSIX, async () => {
  const bin = script('hello', 'echo "hello 1.0"');
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) })).reason, 'var-wrong-program');
  script('claude', 'echo "hello 1.0"');
  const f = await startTest('claude', { env: baseEnv() });
  assert.equal(f.reason, 'wrong-program');
  rmSync(join(dir, 'claude'));
});

test('a folder and a 0644 file -> not-executable', POSIX, async () => {
  const folder = join(dir, 'afolder');
  mkdirSync(folder);
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: folder }) })).reason, 'not-executable');
  const plain = script('plain', 'echo hi', 0o644);
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: plain }) })).reason, 'not-executable');
});

test('node missing (both env stderr forms) -> node-missing with restart', POSIX, async () => {
  for (const msg of ['env: node: No such file or directory', "env: 'node': No such file or directory", 'env: \u2018node\u2019: No such file or directory']) {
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

test('a sleeper is silent after the deadline and its group is gone', POSIX, async () => {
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
  assert.equal(findingFromSpawnError('claude', err('EPIPE'), { env, cwd: dir }).reason, 'other');
});

test('findingFromSpawnError: ENOEXEC -> not-executable; another code -> other without detail; a cwd that cannot be entered -> null; no code -> null', () => {
  const env = baseEnv();
  assert.equal(findingFromSpawnError('claude', err('ENOEXEC'), { env }).reason, 'not-executable');
  assert.deepEqual(findingFromSpawnError('claude', err('EPERM'), { env }), { engine: 'claude', state: 'cli', reason: 'other' });
  assert.equal(findingFromSpawnError('claude', err('EPERM'), { env, cwd: dir }).reason, 'other');
  assert.equal(findingFromSpawnError('claude', err('EPERM'), { env, cwd: join(dir, 'no-such-folder') }), null);
  assert.equal(findingFromSpawnError('claude', {}, { env }), null);
});

test('withCommandNames: a configured path becomes the command name, line breaks and other text stay', () => {
  const env = { WORCA_CLAUDE_BIN: '/opt/my tools/claude', WORCA_CODEX_BIN: 'codex2' };
  const text = 'failed: /opt/my tools/claude\n  again /opt/my tools/claude codex2';
  const out = withCommandNames(text, env);
  assert.equal(out, 'failed: claude\n  again claude codex2');
  assert.equal(withCommandNames(out, env), out);
  assert.equal(withCommandNames(null, env), null);
});

test('cli-check no longer exports inFlightCheck', () => {
  assert.equal('inFlightCheck' in cliCheck, false);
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

const fineBin = (name) => script(name, 'echo "2.1.0 (Claude Code)"');

test('checkCli: after 60 s the earlier answer comes back at once and a new test runs in the background', POSIX, async () => {
  const t0 = 1_000_000;
  setCliFinding('claude', undefined);
  const bin = join(dir, 'ttl-later', 'claude');
  const env = baseEnv({ WORCA_CLAUDE_BIN: bin });
  const c = { n: 0, spawnImpl: (...x) => { c.n++; return realSpawn(...x); } };
  const first = await checkCli('claude', { env, spawnImpl: c.spawnImpl, now: t0 });
  assert.equal(first.reason, 'var-no-file');
  mkdirSync(join(dir, 'ttl-later'), { recursive: true });
  writeFileSync(bin, '#!/bin/sh\necho "2.1.0 (Claude Code)"\n');
  chmodSync(bin, 0o755);
  assert.equal(await checkCli('claude', { env, spawnImpl: c.spawnImpl, now: t0 + 59_999 }), first);
  assert.equal(c.n, 1);
  assert.equal(await checkCli('claude', { env, spawnImpl: c.spawnImpl, now: t0 + 60_000 }), first);
  assert.equal(c.n, 2);
  const t = Date.now();
  while (cliFinding('claude') && Date.now() - t < 5000) await new Promise((r) => setTimeout(r, 25));
  assert.equal(cliFinding('claude'), null);
  setCliFinding('claude', undefined);
});

test('a background answer that differs clears the readiness cache; the same answer keeps it', POSIX, async () => {
  const t0 = 2_000_000;
  const settle = async () => { await new Promise((r) => setTimeout(r, 300)); };
  setCliFinding('claude', undefined);
  const ok = fineBin('bg-ok');
  const env = baseEnv({ WORCA_CLAUDE_BIN: ok });
  assert.equal(await checkCli('claude', { env, now: t0 }), null);
  storeReadiness([{ name: 'claude', ready: true }], t0 + 60_000);
  await checkCli('claude', { env, now: t0 + 60_000 });
  await settle();
  assert.ok(cachedReadiness(t0 + 60_000), 'same answer keeps the cache');
  setCliFinding('claude', undefined);
  assert.equal(await checkCli('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: join(dir, 'bg-gone', 'claude') }), now: t0 }).then((f) => f.reason), 'var-no-file');
  storeReadiness([{ name: 'claude', ready: false }], t0 + 60_000);
  await checkCli('claude', { env, now: t0 + 60_000 });
  await settle();
  assert.equal(cachedReadiness(t0 + 60_000), null);
  resetEngineReadiness();
  setCliFinding('claude', undefined);
});

test('a first check without an earlier answer waits for the test', async () => {
  setCliFinding('claude', undefined);
  const f = await checkCli('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: join(dir, 'first-gone', 'claude') }), now: 9_000_000 });
  assert.equal(f.reason, 'var-no-file');
  setCliFinding('claude', undefined);
});

test('a background test that throws keeps the earlier answer and leaves no unhandled rejection', async () => {
  const earlier = { engine: 'claude', state: 'cli', reason: 'other' };
  setCliFinding('claude', earlier, 1_000);
  const seen = [];
  const on = (e) => seen.push(e);
  process.on('unhandledRejection', on);
  try {
    const got = await checkCli('claude', { env: baseEnv(), now: 1_000 + 60_000, spawnImpl: () => { throw new Error('boom'); } });
    assert.equal(got, earlier);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(seen, []);
  } finally { process.off('unhandledRejection', on); setCliFinding('claude', undefined); }
});

test('a forced check that joins a background refresh resolves the new finding', async () => {
  const t0 = 3_000_000;
  const earlier = { engine: 'claude', state: 'cli', reason: 'other' };
  setCliFinding('claude', earlier, t0);
  const env = baseEnv({ WORCA_CLAUDE_BIN: join(dir, 'join-gone', 'claude') });
  try {
    assert.equal(await checkCli('claude', { env, now: t0 + 60_000 }), earlier);
    const forced = await checkCli('claude', { env, force: true, now: t0 + 60_001 });
    assert.equal(forced?.reason, 'var-no-file');
  } finally { setCliFinding('claude', undefined); resetEngineReadiness(); }
});

test('a crash detail holds no address, URL or path, also spaced and quoted ones', async () => {
  const base = 'http://10.9.8.7:4000/x';
  const lines = [
    `refused by ${base} today`,
    'connect ECONNREFUSED 10.9.8.7:4000 today',
    'refused by https://proxy.example/v1 today',
    'failed at /Users/someone/lib/x.js today',
    'failed at /opt/My Apps/tool/run.js today',
    "failed at '/opt/My Apps/tool' today",
    'failed at "C:\\Program Files\\x\\y.exe" today',
    'connect ECONNREFUSED ::1:4000',
    'refused [::1]:4000 today',
    'refused fe80::1 today',
    'refused proxy.corp.example:8080 today',
    'refused localhost:4000 today',
    'failed at C:\\Program Files (x86)\\Foo\\x.exe',
    'failed at /Users/a  b/c/e.js',
    'failed at /opt/My App',
    'failed at /opt/node+v20/bin/node',
    'failed at /Users/josé/lib/x.js',
    'failed at ./lib/x.js today',
    'failed at lib/x.js today',
  ];
  const banned = [base, '10.9.8.7', 'proxy.example', 'someone', 'x.js', 'y.exe', 'tool', 'My Apps', 'Program Files', '/Users', '/opt', '::1', 'fe80', 'corp.example', 'localhost', 'x86', 'Foo', 'josé', 'App', 'v20', 'lib/'];
  let i = 0;
  for (const line of lines) {
    const bin = script(`crash-${i++}`, `cat <<'EOT' >&2\n${line}\nEOT\nexit 3`);
    const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin, ANTHROPIC_BASE_URL: base }) });
    assert.equal(f.reason, 'other');
    for (const b of banned) assert.ok(!(f.detail ?? '').includes(b), `${line} -> ${f.detail}`);
  }
});

test('a crash with nothing left after cleaning has no detail and reads It stopped.', POSIX, async () => {
  const { noticeLine } = await import('../src/shared/cli-finding.mjs');
  const bin = script('crash-path-only', 'echo "/Users/someone/lib/x.js" >&2; exit 3');
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) });
  assert.ok(!('detail' in f));
  assert.match(noticeLine(f), /It stopped\./);
});

test('folder that is a file or cannot be entered -> null for ENOENT and EACCES', POSIX, () => {
  const env = baseEnv();
  const file = join(dir, 'a-file');
  writeFileSync(file, 'x');
  for (const c of ['ENOENT', 'EACCES']) assert.equal(findingFromSpawnError('claude', err(c), { env, cwd: file }), null);
  if (process.getuid?.() !== 0) {
    const locked = join(dir, 'locked');
    mkdirSync(locked, { mode: 0o000 });
    try {
      for (const c of ['ENOENT', 'EACCES']) assert.equal(findingFromSpawnError('claude', err(c), { env, cwd: locked }), null);
    } finally { chmodSync(locked, 0o755); }
  }
});

test('ENOENT with an existing file: env node -> node-missing; another missing interpreter -> other with the fixed detail, no path', POSIX, async () => {
  const shebang = (name, line) => { const p = join(dir, name); writeFileSync(p, `${line}\nexit 0\n`); chmodSync(p, 0o755); return p; };
  const cases = [
    ['sb-env-node', '#!/usr/bin/env node', 'node-missing'],
    ['sb-abs-node', '#!/no/such/node', 'node-missing'],
    ['sb-ruby', '#!/no/such/ruby', 'other'],
  ];
  for (const [name, line, reason] of cases) {
    const bin = shebang(name, line);
    const viaVar = findingFromSpawnError('claude', Object.assign(err('ENOENT'), { path: bin }), { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) });
    assert.equal(viaVar.reason, reason, name);
    if (reason === 'node-missing') assert.equal(viaVar.fix, 'restart');
    else assert.equal(viaVar.detail, 'the program its first line names is missing');
    assert.ok(!JSON.stringify(viaVar).includes(dir), name);
  }
  const pathBin = join(dir, 'claude');
  writeFileSync(pathBin, '#!/no/such/ruby\n');
  chmodSync(pathBin, 0o755);
  const viaPath = findingFromSpawnError('claude', Object.assign(err('ENOENT'), { path: 'claude' }), { env: baseEnv() });
  assert.equal(viaPath.reason, 'other');
  assert.ok(!JSON.stringify(viaPath).includes(dir));
  rmSync(pathBin);
  for (const [name, line, reason] of [['sb-real-node', '#!/no/such/node', 'node-missing'], ['sb-real-ruby', '#!/no/such/ruby', 'other']]) {
    const bin = shebang(name, line);
    const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) });
    assert.equal(f.reason, reason, name);
    assert.ok(!JSON.stringify(f).includes(dir), name);
  }
  assert.equal(findingFromSpawnError('claude', err('ENOENT'), { env: baseEnv({ WORCA_CLAUDE_BIN: join(dir, 'nope', 'claude') }) }).reason, 'var-no-file');
});

const aliveCli = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const deadSoon = async (pid, ms = 3000) => { const t = Date.now(); while (aliveCli(pid) && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 25)); return !aliveCli(pid); };

test('ENOENT with an existing file without #! -> other without detail', () => {
  const bin = join(dir, 'no-shebang');
  writeFileSync(bin, 'plain text\n');
  chmodSync(bin, 0o755);
  const f = findingFromSpawnError('claude', Object.assign(err('ENOENT'), { path: bin }), { env: baseEnv({ WORCA_CLAUDE_BIN: bin }) });
  assert.deepEqual(f, { engine: 'claude', state: 'cli', reason: 'other' });
});

test('without force, a running start test does not hold back an earlier answer; force joins it', async () => {
  const slow = script('slow-codex', 'sleep 1.5');
  const env = baseEnv({ WORCA_CODEX_BIN: slow });
  const earlier = { engine: 'codex', state: 'cli', reason: 'other' };
  setCliFinding('codex', earlier);
  const flight = checkCli('codex', { force: true, env });
  try {
    const quick = await Promise.race([checkCli('codex', {}), new Promise((r) => setTimeout(() => r('late'), 300))]);
    assert.equal(quick, earlier);
    assert.equal(checkCli('codex', { force: true }), flight);
  } finally { await flight; setCliFinding('codex', undefined); }
});

test('cliChecksApply works out the remote mode from the env when none is passed', () => {
  assert.equal(cliChecksApply({ env: { WORCA_ALLOWED_HOSTS: 'worca.example.com' } }), false);
  assert.equal(cliChecksApply({ env: { WORCA_ALLOWED_HOSTS: 'localhost' } }), true);
  assert.equal(cliChecksApply({ env: {} }), true);
  assert.equal(cliChecksApply({ env: { WORCA_ALLOWED_HOSTS: 'worca.example.com' }, remoteMode: false }), true);
});

test('usesOf does not list ANTHROPIC_BASE_URL set to Claude\'s own address', () => {
  assert.deepEqual(usesOf('claude', { ANTHROPIC_BASE_URL: 'https://api.anthropic.com/v1' }), []);
  assert.deepEqual(usesOf('claude', { ANTHROPIC_BASE_URL: 'http://api.anthropic.com' }), ['ANTHROPIC_BASE_URL']);
});

test('checkAddress gives no finding for Claude\'s own address', async () => {
  const { checkAddress } = await import('../src/core/cli-check.mjs');
  const { probeTargetForModel } = await import('../src/core/upstream-probe.mjs');
  const deps = { findBridgedEntry: () => null, resolveModelEnv: () => undefined, providerConfig: () => ({}), copilotApiHost: () => '',
    brokerEnabled: () => false, slotOfBaseUrl: () => null, cachedBrokerInfo: () => null, userEnv: () => ({}) };
  let probed = 0;
  const found = await checkAddress('m', {
    target: (m) => probeTargetForModel(m, { env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }, deps }),
    probe: async () => { probed++; return false; },
  });
  assert.equal(found, null);
  assert.equal(probed, 0);
});

test('a Worca that exits ends its running start test', POSIX, async () => {
  const pidFile = join(dir, 'exit-start.pid');
  const bin = script('exit-start', `echo $$ > ${pidFile}; exec sleep 30`);
  const host = `import { startTest } from ${JSON.stringify(new URL('../src/core/cli-check.mjs', import.meta.url).href)};
    import { existsSync } from 'node:fs';
    startTest('codex', { env: { PATH: '/usr/bin:/bin', HOME: ${JSON.stringify(dir)}, WORCA_CODEX_BIN: ${JSON.stringify(bin)} } });
    const t = setInterval(() => { if (existsSync(${JSON.stringify(pidFile)})) { clearInterval(t); setTimeout(() => process.exit(0), 100); } }, 20);`;
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', host], { encoding: 'utf8', timeout: 15000 });
  const { readFileSync } = await import('node:fs');
  const pid = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(pid > 1, r.stderr);
  try { assert.ok(await deadSoon(pid), `start test ${pid} was killed`); } finally { try { process.kill(pid, 'SIGKILL'); } catch {} }
});

const crashDetail = async (name, body, env) => {
  const bin = script(name, body);
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin, ...env }) });
  assert.equal(f.reason, 'other');
  return f.detail ?? '';
};

test('a crash line shows a secret env value as its variable name', async () => {
  const detail = await crashDetail('crash-secret', 'echo "bad $MY_API_TOKEN and $ANTHROPIC_CUSTOM_HEADERS and $WORCA_FOO today" >&2\nexit 3',
    { MY_API_TOKEN: 'abcdef123', ANTHROPIC_CUSTOM_HEADERS: 'x-k: zzzzzz', WORCA_FOO: 'qwerty9' });
  for (const name of ['MY_API_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'WORCA_FOO']) assert.ok(detail.includes(name), detail);
  for (const value of ['abcdef123', 'zzzzzz', 'qwerty9']) assert.ok(!detail.includes(value), 'a value leaked');
});

test('a value shorter than 6 characters or under another name is kept', async () => {
  const detail = await crashDetail('crash-kept', 'echo "bad $MY_API_TOKEN and $OTHER_THING today" >&2\nexit 3',
    { MY_API_TOKEN: 'abc12', OTHER_THING: 'plainvalue' });
  assert.ok(detail.includes('abc12') && detail.includes('plainvalue'), detail);
});

test('user:password@ before a host is removed, with and without a scheme', async () => {
  const withScheme = await crashDetail('crash-userinfo-a', 'echo "refused by ftp://someone:hunter22@files today" >&2\nexit 3');
  const bare = await crashDetail('crash-userinfo-b', 'echo "refused by someone:hunter22@files today" >&2\nexit 3');
  for (const d of [withScheme, bare]) assert.ok(!d.includes('hunter22') && !d.includes('someone'), d);
});

test('the CLI output kept is bounded', async () => {
  const detail = await crashDetail('crash-cap', 'i=0\nwhile [ $i -lt 20000 ]; do echo; i=$((i+1)); done >&2\necho "boom happened" >&2\nexit 3');
  assert.ok(!detail.includes('boom happened'), detail);
});

test('a first line longer than 2,000 characters is cut before redaction', async () => {
  const detail = await crashDetail('crash-long', 'i=0\nl=""\nwhile [ $i -lt 2100 ]; do l="${l}a"; i=$((i+1)); done\necho "$l $MY_API_TOKEN" >&2\nexit 3',
    { MY_API_TOKEN: 'abcdef123' });
  assert.ok(!detail.includes('abcdef123') && !detail.includes('MY_API_TOKEN'), 'the cut line never reaches the value');
});

const crashOf = async (chunk) => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null, signalCode: null });
  const started = performance.now();
  const pending = startTest('claude', { env: baseEnv(), spawnImpl: () => child });
  child.stderr.emit('data', chunk);
  child.emit('close', 1);
  const finding = await pending;
  return { finding, ms: performance.now() - started };
};

test('a crash line of 1 MB gives its detail in under 50 ms', async () => {
  const { finding, ms } = await crashOf(`${'xyz '.repeat(250_000)}word`);
  assert.ok(ms < 50, `took ${ms} ms`);
  assert.equal(typeof finding.detail, 'string');
  assert.ok(finding.detail.length <= 200);
});

test('a credential across the cut of the first line leaves no part of it in the detail', async () => {
  const lead = `/${'a'.repeat(1958)}/f `;
  const body = 'Zq8Xk2Lm9Pw4Rt7Vb3Nc6Yd1Hs5Jf0Ab4Cd';
  for (let before = 40; before >= -2; before--) {
    const pad = 'w '.repeat(Math.max(0, 2000 - lead.length - before) / 2);
    const text = `${lead}${pad}ghp_${body}${' tail'.repeat(10)}`;
    const { finding } = await crashOf(text);
    const detail = finding.detail ?? '';
    for (let i = 0; i + 6 <= body.length; i++) assert.ok(!detail.includes(body.slice(i, i + 6)), `leak at ${before}: ${detail.slice(-60)}`);
  }
});

import { otherSideProjects, sideWarnings, bootWarnings, localSideContext } from '../src/core/cli-check.mjs';
import { noticeLine } from '../src/shared/cli-finding.mjs';
import { addProject } from '../src/core/projects.mjs';
import { _resetForTests } from '../src/core/db.mjs';

const winDrive = async () => ({ worcaIn: 'wsl', drives: [dir] });
const noSide = async () => null;

test('a failing CLI on the Windows drive is the Windows version', POSIX, async () => {
  const bin = script('fail-claude', 'echo boom >&2; exit 3');
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }), side: winDrive });
  assert.deepEqual(f, { engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'wsl', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' });
  assert.equal((await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }), side: noSide })).reason, 'other');
});

test('a CLI on the Windows drive that starts is not reported', POSIX, async () => {
  const bin = script('fine-claude', 'echo "Claude Code 2"');
  assert.equal(await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }), side: winDrive }), null);
});

test('not-found stays missing; a throwing side or locate keeps the finding', async () => {
  const f = await startTest('claude', { env: { PATH: '/nonexistent', HOME: dir }, side: winDrive });
  assert.equal(f.state, 'missing');
  const bin = script('fail2-claude', 'exit 3');
  const env = baseEnv({ WORCA_CLAUDE_BIN: bin });
  assert.equal((await startTest('claude', { env, side: async () => { throw new Error('x'); } })).reason, 'other');
  assert.equal((await startTest('claude', { env, side: winDrive, locate: () => { throw new Error('x'); } })).reason, 'other');
});

test('a bare name on PATH is located before it is classified', POSIX, async () => {
  script('bare-claude', 'exit 3');
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: 'bare-claude' }), side: winDrive });
  assert.equal(f.reason, 'other-side');
  assert.equal(f.variable, 'WORCA_CLAUDE_BIN');
  assert.equal(f.fix, 'restart');
});

test('without a variable an other-side finding has no variable and no restart', POSIX, async () => {
  const own = mkdtempSync(join(tmpdir(), 'cli-check-own-'));
  const bin = join(own, 'claude');
  writeFileSync(bin, '#!/bin/sh\nexit 3\n');
  chmodSync(bin, 0o755);
  const f = await startTest('claude', { env: { PATH: `${own}:/usr/bin:/bin`, HOME: dir }, side: async () => ({ worcaIn: 'wsl', drives: [own] }) });
  assert.deepEqual(f, { engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'wsl' });
});

test('otherSideProjects: names only, store order, null when none or on a throwing list', POSIX, async () => {
  const saved = process.env.WORCA_HOME;
  const other = mkdtempSync(join(tmpdir(), 'cli-check-other-'));
  _resetForTests();
  process.env.WORCA_HOME = mkdtempSync(join(tmpdir(), 'cli-check-home-'));
  try {
    for (const p of [join(dir, 'a'), join(other, 'b'), join(dir, 'c')]) mkdirSync(p, { recursive: true });
    await addProject({ name: 'a', path: join(dir, 'a') });
    await addProject({ name: 'b', path: join(other, 'b') });
    await addProject({ name: 'c', path: join(dir, 'c') });
    assert.deepEqual(await otherSideProjects({ env: { PATH: '/bin' }, context: winDrive }), { worcaIn: 'wsl', projects: ['a', 'c'] });
  } finally {
    _resetForTests();
    process.env.WORCA_HOME = saved;
  }
  assert.equal(await otherSideProjects({ env: { PATH: '/bin' }, list: async () => [{ name: 'b', path: '/home/x/b' }], context: winDrive }), null);
  assert.equal(await otherSideProjects({ env: { PATH: '/bin' }, list: async () => { throw new Error('x'); }, context: winDrive }), null);
});

test('otherSideProjects names a project whose folder links to a drive', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cli-check-link-'));
  const target = join(dir, 'linked-shop');
  mkdirSync(target, { recursive: true });
  symlinkSync(target, join(home, 'shop'));
  mkdirSync(join(home, 'plain'));
  const list = async () => [{ name: 'shop', path: join(home, 'shop') }, { name: 'plain', path: join(home, 'plain') }];
  assert.deepEqual(await otherSideProjects({ env: { PATH: '/bin' }, list, context: winDrive }), { worcaIn: 'wsl', projects: ['shop'] });
});

test('otherSideProjects leaves out a project whose folder is gone', async () => {
  const list = async () => [{ name: 'gone', path: join(dir, 'gone'), exists: false }, { name: 'here', path: join(dir, 'here'), exists: true }];
  assert.deepEqual(await otherSideProjects({ env: { PATH: '/bin' }, list, context: winDrive }), { worcaIn: 'wsl', projects: ['here'] });
  assert.equal(await otherSideProjects({ env: { PATH: '/bin' }, list: async () => [{ name: 'gone', path: join(dir, 'gone'), exists: false }], context: winDrive }), null);
  const saved = process.env.WORCA_HOME;
  _resetForTests();
  process.env.WORCA_HOME = mkdtempSync(join(tmpdir(), 'cli-check-home-'));
  try {
    const p = join(dir, 'removed');
    mkdirSync(p, { recursive: true });
    await addProject({ name: 'removed', path: p });
    assert.deepEqual(await otherSideProjects({ env: { PATH: '/bin' }, context: winDrive }), { worcaIn: 'wsl', projects: ['removed'] });
    rmSync(p, { recursive: true });
    assert.equal(await otherSideProjects({ env: { PATH: '/bin' }, context: winDrive }), null);
  } finally {
    _resetForTests();
    process.env.WORCA_HOME = saved;
  }
});

test('a variable to a missing file on the Windows drive stays var-no-file with its variable and restart', async () => {
  const env = baseEnv({ WORCA_CLAUDE_BIN: join(dir, 'gone-side', 'claude') });
  const f = await startTest('claude', { env, side: winDrive });
  assert.deepEqual([f.reason, f.variable, f.fix], ['var-no-file', 'WORCA_CLAUDE_BIN', 'restart']);
  assert.match(noticeLine(f, { label: 'Claude Code', command: 'claude' }), /WORCA_CLAUDE_BIN/);
  assert.doesNotMatch(noticeLine(f, { label: 'Claude Code', command: 'claude' }), /Windows version/);
});

test('another program on the Windows drive stays var-wrong-program', POSIX, async () => {
  const bin = script('hello-claude', 'echo hello');
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }), side: winDrive });
  assert.deepEqual([f.reason, f.variable, f.fix], ['var-wrong-program', 'WORCA_CLAUDE_BIN', 'restart']);
});

test('a name that is not on the PATH stays var-not-on-path even when locate points at the drive', async () => {
  const there = script('fail-claude', 'exit 3');
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: 'nope-claude' }), side: winDrive, locate: () => there });
  assert.deepEqual([f.reason, f.variable, f.fix], ['var-not-on-path', 'WORCA_CLAUDE_BIN', 'restart']);
});

test('a located file that does not exist on the drive keeps the finding', async () => {
  const bin = script('fail3-claude', 'exit 3');
  const f = await startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN: bin }), side: winDrive, locate: () => join(dir, 'no-such-claude') });
  assert.equal(f.reason, 'other');
});

test('localSideContext and otherSideProjects work out the remote mode from the env when none is passed', async () => {
  const env = { WORCA_ALLOWED_HOSTS: 'worca.example.com', PATH: '/bin' };
  const list = async () => [{ name: 'a', path: `${dir}/a` }];
  assert.equal(await localSideContext({ env, context: winDrive }), null);
  assert.equal(await otherSideProjects({ env, list, context: winDrive }), null);
  assert.deepEqual(await localSideContext({ env, remoteMode: false, context: winDrive }), { worcaIn: 'wsl', drives: [dir] });
});

test('otherSideProjects is null in a container or in mock mode', async () => {
  const list = async () => [{ name: 'a', path: `${dir}/a` }];
  assert.equal(await otherSideProjects({ env: { WORCA_MOCK: '1' }, list, context: winDrive }), null);
  assert.equal(await otherSideProjects({ env: { WORCA_CONTAINER: '1' }, list, context: winDrive }), null);
  assert.equal(await localSideContext({ env: { WORCA_MOCK: '1' }, context: winDrive }), null);
});

test('sideWarnings is empty without a finding; bootWarnings lists the CLI lines, then the projects line', () => {
  assert.deepEqual(sideWarnings(null), []);
  const rows = [{ engine: 'claude', finding: { engine: 'claude', state: 'missing', reason: 'not-found' } }];
  const lines = bootWarnings({ rows, side: { worcaIn: 'wsl', projects: ['a'] } });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /wasn't found/);
  assert.match(lines[1], /^Projects are on the Windows drive/);
  assert.deepEqual(bootWarnings({ rows: [], side: null }), []);
});

test('the terminal line for a variable-led other-side names the variable and says restart, with no install words', () => {
  const finding = { engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'wsl', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };
  assert.equal(
    bootWarnings({ rows: [{ engine: 'claude', finding }], side: null })[0],
    "Claude Code can't run: WORCA_CLAUDE_BIN leads to the Windows version, and Worca runs in WSL. Correct it, then restart Worca.",
  );
});

test('on Windows, a variable to a CLI inside WSL that is a Linux link is the WSL version; a missing file stays var-no-file', async () => {
  const inWindows = async () => ({ worcaIn: 'windows', drives: [] });
  const bin = '\\\\wsl.localhost\\Ubuntu\\usr\\bin\\claude';
  const lstat = (code) => () => { throw err(code); };
  const run = (WORCA_CLAUDE_BIN, code) => startTest('claude', { env: baseEnv({ WORCA_CLAUDE_BIN }), side: inWindows, lstat: lstat(code) });
  assert.deepEqual(await run(bin, 'EISDIR'), { engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'windows', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' });
  assert.equal((await run(bin, 'ENOENT')).reason, 'var-no-file');
  assert.equal((await run(join(dir, 'gone-link', 'claude'), 'EISDIR')).reason, 'var-no-file');
});
