import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, existsSync, readdirSync, chmodSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanShellText, readShellFile, testShellFile, shellFileFor, shellCheckApplies, shellFinding, shellTestEnv } from '../src/core/shell-file-check.mjs';
import { noticeLine } from '../src/shared/cli-finding.mjs';

const skip = process.platform === 'win32' || !existsSync('/bin/bash');

function setup(rc, { fakeBin = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'wsf-'));
  writeFileSync(join(home, '.bashrc'), rc);
  const bin = join(home, 'bin');
  mkdirSync(bin);
  if (fakeBin) {
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, 'git'), 0o755);
  }
  const env = { ...process.env, SHELL: '/bin/bash', HOME: home, PATH: `${bin}:${process.env.PATH}` };
  return { home, env };
}

test('scan: function forms, alias, comments, unrelated', () => {
  assert.deepEqual(scanShellText('git() {\n :\n}'), ['git']);
  assert.deepEqual(scanShellText('git () { :; }\nfunction node { :; }\nalias npm=foo\nalias gh="x"'), ['git', 'node', 'npm', 'gh']);
  assert.deepEqual(scanShellText('# git() { :; }\n  # alias npm=x\nmygit() { :; }\n_git() { :; }'), []);
});

test('shellFileFor: fish and unset give no file', () => {
  assert.equal(shellFileFor({ SHELL: '/usr/bin/fish' }), null);
  assert.equal(shellFileFor({}), null);
  assert.equal(shellFileFor({ SHELL: '/bin/bash', HOME: '/x' }, { platform: 'win32' }), null);
});

test('readShellFile spawns nothing and never returns a path', { skip }, () => {
  const { env, home } = setup('git() { false; }\n');
  const r = readShellFile({ env });
  assert.deepEqual(r, { file: '~/.bashrc', replaces: ['git'], tested: false, fails: [] });
  assert.ok(!JSON.stringify(r).includes(home));
  assert.equal(readShellFile({ env: { ...env, HOME: mkdtempSync(join(tmpdir(), 'wsf-')) } }), null);
});

test('a failing function is reported and named by file', { skip }, async () => {
  const { env } = setup('git() { return 3; }\n');
  const r = await testShellFile({ env });
  assert.equal(r.tested, true);
  assert.deepEqual(r.fails, ['git']);
  assert.match(noticeLine(shellFinding(r)), /~\/\.bashrc/);
});

test('a function calling a _helper fails; a working wrapper is silent', { skip }, async () => {
  const bad = await testShellFile({ env: setup('_wrap() { command "$@"; }\ngit() { _wrap git "$@"; }\n').env });
  assert.deepEqual(bad.fails, ['git']);
  const good = await testShellFile({ env: setup('git() { command git "$@"; }\n').env });
  assert.equal(good.tested, true);
  assert.deepEqual(good.fails, []);
  assert.equal(shellFinding(good), null);
});

test('an alias to a missing command fails', { skip }, async () => {
  const r = await testShellFile({ env: setup('alias git=no_such_cmd_xyz\n').env });
  assert.deepEqual(r.fails, ['git']);
});

test('a function in a sourced file: no finding, no spawn', { skip }, async () => {
  const { env } = setup('source ~/other.sh\n');
  let calls = 0;
  assert.equal(await testShellFile({ env, spawnImpl: () => { calls++; throw new Error('no'); } }), null);
  assert.equal(calls, 0);
});

test('a slow file is silent within the limit, group and folder gone', { skip }, async () => {
  const { env, home } = setup("git() { false; }\nsh -c 'echo $$ > \"$HOME/bg.pid\"; exec sleep 47.33' &\nsleep 47.32\n");
  const before = new Set(readdirSync(tmpdir()).filter((n) => n.startsWith('worca-shell-')));
  const t0 = Date.now();
  const r = await testShellFile({ env, timeoutMs: 1500 });
  assert.ok(Date.now() - t0 < 4000);
  assert.equal(spawnSync('pgrep', ['-f', 'sleep 47.3']).stdout.toString().trim(), '');
  assert.equal(r.tested, false);
  assert.deepEqual(r.fails, []);
  const pid = Number(readFileSync(join(home, 'bg.pid'), 'utf8'));
  let alive = true;
  for (let i = 0; i < 50 && alive; i += 1) {
    try { process.kill(pid, 0); await new Promise((res) => setTimeout(res, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false);
  assert.deepEqual(readdirSync(tmpdir()).filter((n) => n.startsWith('worca-shell-') && !before.has(n)), []);
  rmSync(home, { recursive: true, force: true });
});

test('an aborted shell file test stops its shell group and removes its folder', { skip }, async () => {
  const { env, home } = setup("git() { false; }\nsh -c 'echo $$ > \"$HOME/bg.pid\"; exec sleep 47.35' &\nsleep 47.34\n");
  const before = new Set(readdirSync(tmpdir()).filter((n) => n.startsWith('worca-shell-')));
  const ctrl = new AbortController();
  const t0 = Date.now();
  const pending = testShellFile({ env, timeoutMs: 20000, signal: ctrl.signal });
  for (let i = 0; i < 100 && !existsSync(join(home, 'bg.pid')); i += 1) await new Promise((res) => setTimeout(res, 50));
  ctrl.abort();
  await pending;
  assert.ok(Date.now() - t0 < 6000);
  assert.equal(spawnSync('pgrep', ['-f', 'sleep 47.3']).stdout.toString().trim(), '');
  const pid = Number(readFileSync(join(home, 'bg.pid'), 'utf8'));
  let alive = true;
  for (let i = 0; i < 50 && alive; i += 1) {
    try { process.kill(pid, 0); await new Promise((res) => setTimeout(res, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false);
  assert.deepEqual(readdirSync(tmpdir()).filter((n) => n.startsWith('worca-shell-') && !before.has(n)), []);
  rmSync(home, { recursive: true, force: true });
});

test('an already aborted signal starts no shell and makes no folder', { skip }, async () => {
  const { env, home } = setup('git() { false; }\n');
  const before = new Set(readdirSync(tmpdir()).filter((n) => n.startsWith('worca-shell-')));
  let calls = 0;
  const ctrl = new AbortController();
  ctrl.abort();
  assert.equal(await testShellFile({ env, signal: ctrl.signal, spawnImpl: () => { calls++; throw new Error('no'); } }), null);
  assert.equal(calls, 0);
  assert.deepEqual(readdirSync(tmpdir()).filter((n) => n.startsWith('worca-shell-') && !before.has(n)), []);
  rmSync(home, { recursive: true, force: true });
});

test('argv holds only the fixed scripts; stdio is ignored; single flight', { skip }, async () => {
  const { env } = setup('git() { command git "$@"; }\n');
  const seen = [];
  const { spawn } = await import('node:child_process');
  const spy = (file, args, o) => { seen.push({ file, args, stdio: o.stdio }); return spawn(file, args, o); };
  const [a, b] = await Promise.all([testShellFile({ env, spawnImpl: spy }), testShellFile({ env, spawnImpl: spy })]);
  assert.equal(a, b);
  assert.ok(seen.length >= 3);
  for (const s of seen) assert.equal(s.stdio, 'ignore');
  assert.deepEqual(seen[0].args.slice(0, 2), ['-c', '-l']);
  assert.ok(seen.some((s) => s.file === 'git' && s.args.join() === '--version'));
});

test('a wrapper relying on the rc file PATH is silent', { skip }, async () => {
  const { env, home } = setup(`export PATH="${tmpdir()}/wsf-none:$PATH"\ngit() { command git "$@"; }\n`);
  const r = await testShellFile({ env });
  assert.deepEqual(r.fails, []);
  rmSync(home, { recursive: true, force: true });
});

test('shellCheckApplies is false under agent isolation, mock and shared install', () => {
  assert.equal(shellCheckApplies({ env: {}, agentOf: () => null }), true);
  assert.equal(shellCheckApplies({ env: {}, agentOf: () => ({ user: 'a' }) }), false);
  assert.equal(shellCheckApplies({ env: {}, agentOf: () => { throw new Error('x'); } }), false);
  assert.equal(shellCheckApplies({ env: { WORCA_MOCK: '1' }, agentOf: () => null }), false);
  assert.equal(shellCheckApplies({ env: { WORCA_IDENTITY_HEADER: 'x' }, agentOf: () => null }), false);
});

test('shellCheckApplies works out the remote mode from the env when none is passed', () => {
  const local = { PATH: '/usr/bin' };
  const remote = { ...local, WORCA_ALLOWED_HOSTS: 'worca.example.com' };
  assert.equal(shellCheckApplies({ env: local, agentOf: () => null }), true);
  assert.equal(shellCheckApplies({ env: remote, agentOf: () => null }), false);
});

test('shellTestEnv is the spawn env: the broker secret is gone', () => {
  const had = process.env.WORCA_BROKER_SECRET;
  process.env.WORCA_BROKER_SECRET = 'x';
  try {
    assert.ok(!('WORCA_BROKER_SECRET' in shellTestEnv()));
  } finally { if (had === undefined) delete process.env.WORCA_BROKER_SECRET; else process.env.WORCA_BROKER_SECRET = had; }
});

const skipZsh = process.platform === 'win32' || !existsSync('/bin/zsh');

function setupZsh(rc) {
  const home = mkdtempSync(join(tmpdir(), 'wsf-'));
  writeFileSync(join(home, '.zshrc'), rc);
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'git'), 0o755);
  const env = { ...process.env, SHELL: '/bin/zsh', HOME: home, PATH: `${bin}:${process.env.PATH}` };
  return { home, env };
}

test('zsh: a function that needs shwordsplit and nonomatch passes', { skip: skipZsh }, async () => {
  const { env, home } = setupZsh([
    'setopt shwordsplit',
    'setopt nonomatch',
    'git() {',
    '  local v="a b"',
    '  local n=0 x',
    '  for x in $v; do n=$((n + 1)); done',
    '  [ "$n" = 2 ] || return 5',
    '  echo /no/such/dir/*.zz >/dev/null || return 6',
    '  command git "$@"',
    '}',
    '',
  ].join('\n'));
  const r = await testShellFile({ env });
  assert.equal(r.tested, true);
  assert.deepEqual(r.fails, []);
  rmSync(home, { recursive: true, force: true });
});

test('bash: a function written with extglob passes', { skip }, async () => {
  const { env, home } = setup('shopt -s extglob\ngit() {\n  case a in +(a|b)) command git "$@";; *) return 4;; esac\n}\n');
  const r = await testShellFile({ env });
  assert.equal(r.tested, true);
  assert.deepEqual(r.fails, []);
  rmSync(home, { recursive: true, force: true });
});

test('options that end or trace the shell are not carried', { skip }, async () => {
  const { env, home } = setup('set -o errexit\nset -o xtrace\ngit() { false; command git "$@"; }\n');
  const r = await testShellFile({ env });
  assert.equal(r.tested, true);
  assert.deepEqual(r.fails, []);
  rmSync(home, { recursive: true, force: true });
});

test('zsh: errexit, nounset and kshoptionprint are not carried', { skip: skipZsh }, async () => {
  const { env, home } = setupZsh('setopt errexit nounset kshoptionprint\ngit() { false; echo $UNSET_NAME; command git "$@"; }\n');
  const r = await testShellFile({ env });
  assert.equal(r.tested, true);
  assert.deepEqual(r.fails, []);
  rmSync(home, { recursive: true, force: true });
});

test('a test that ends normally leaves no process behind', { skip }, async () => {
  const { env, home } = setup("git() { command git \"$@\"; }\nsh -c 'echo $$ > \"$HOME/bg.pid\"; exec sleep 47.41' &\nwhile [ ! -s \"$HOME/bg.pid\" ]; do sleep 0.01; done\n");
  const r = await testShellFile({ env });
  assert.equal(r.tested, true);
  const pid = Number(readFileSync(join(home, 'bg.pid'), 'utf8'));
  let alive = true;
  for (let i = 0; i < 50 && alive; i += 1) {
    try { process.kill(pid, 0); await new Promise((res) => setTimeout(res, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false);
  rmSync(home, { recursive: true, force: true });
});

test('a Worca that exits ends its running shell file test and removes its folder', { skip }, async () => {
  const { env, home } = setup("git() { false; }\nsh -c 'echo $$ > \"$HOME/exit.pid\"; exec sleep 47.34' &\nsleep 47.35\n");
  const pidFile = join(home, 'exit.pid');
  const tmp = mkdtempSync(join(tmpdir(), 'wsf-tmp-'));
  const host = `import { testShellFile } from ${JSON.stringify(new URL('../src/core/shell-file-check.mjs', import.meta.url).href)};
    import { existsSync, readdirSync } from 'node:fs';
    testShellFile({ env: ${JSON.stringify(env)} });
    const left = () => readdirSync(${JSON.stringify(tmp)}).filter((n) => n.startsWith('worca-shell-')).length;
    const t = setInterval(() => { if (existsSync(${JSON.stringify(pidFile)})) { clearInterval(t); setTimeout(() => process.exit(left() === 1 ? 0 : 3), 200); } }, 20);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', host], { encoding: 'utf8', timeout: 15000, env: { ...process.env, TMPDIR: tmp } });
  const pid = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(pid > 1, r.stderr);
  assert.equal(r.status, 0, 'the test folder existed before the exit');
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    for (let i = 0; i < 60 && alive(); i += 1) await new Promise((res) => setTimeout(res, 50));
    assert.equal(alive(), false);
    assert.deepEqual(readdirSync(tmp).filter((n) => n.startsWith('worca-shell-')), []);
  } finally { try { process.kill(pid, 'SIGKILL'); } catch {} rmSync(home, { recursive: true, force: true }); rmSync(tmp, { recursive: true, force: true }); }
});

test('a finished shell file test leaves the exit listener count as it found it', { skip }, async () => {
  const { env, home } = setup('git() { command git "$@"; }\n');
  const before = process.listenerCount('exit');
  const r = await testShellFile({ env });
  assert.equal(r.tested, true);
  assert.equal(process.listenerCount('exit'), before);
  rmSync(home, { recursive: true, force: true });
});
