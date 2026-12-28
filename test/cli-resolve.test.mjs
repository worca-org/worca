import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import {
  resolveCliBin, resolveCliCommand, explainUnspawnableCli, parseShim, cliReady, cliNotInstalled, GENERIC_CLI, _testing,
} from '../src/core/cli-resolve.mjs';
import { COPILOT_CLI, CODEX_CLI, GEMINI_CLI, CLAUDE_CLI } from '../src/core/engines/cli-specs.mjs';
import { tmpDir } from './helpers/tmp.mjs';

afterEach(() => _testing.reset());

const NPM = 'C:\\Users\\u\\AppData\\Roaming\\npm';
const WIN = { platform: 'win32', pathEnv: `C:\\Windows;${NPM}`, arch: 'x64', execPath: 'C:\\node\\node.exe' };
const has = (...paths) => (p) => paths.includes(p);
const SHIM = join(NPM, 'copilot.cmd');
const COPILOT_NESTED = join(NPM, 'node_modules', '@github', 'copilot', 'node_modules', '@github', 'copilot-win32-x64', 'copilot.exe');
const COPILOT_HOISTED = join(NPM, 'node_modules', '@github', 'copilot-win32-x64', 'copilot.exe');

const NODE_SHIM = (target) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n` +
  `IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\n` +
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;
const EXE_SHIM = (target) => `@ECHO off\r\nSET dp0=%~dp0\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%dp0%\\${target}"   %*\r\n`;
const LEGACY_SHIM = (target) => `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\${target}" %*\r\n) ELSE (\r\n  @SETLOCAL\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\${target}" %*\r\n)\r\n`;
const PS1_NODE = (target) => `#!/usr/bin/env pwsh\n$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\nif (Test-Path "$basedir/node$exe") {\n  & "$basedir/node$exe"  "$basedir/${target}" $args\n} else {\n  & "node$exe"  "$basedir/${target}" $args\n}\n`;
const PS1_EXE = (target) => `#!/usr/bin/env pwsh\n$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\n& "$basedir/${target}" $args\n`;

test('a. off win32: as-is, and the filesystem is never touched', () => {
  let calls = 0;
  const exists = () => { calls++; return true; };
  const r = resolveCliBin('copilot', COPILOT_CLI, { platform: 'linux', exists });
  assert.deepEqual(r, { bin: 'copilot', prefixArgs: [], source: 'as-is', note: null, shim: null });
  assert.equal(explainUnspawnableCli('copilot', COPILOT_CLI, { platform: 'darwin', exists }), null);
  assert.equal(calls, 0);
});

test('b. only the npm shim, native copilot.exe nested under it: source npm with a note naming the label', () => {
  const r = resolveCliBin('copilot', COPILOT_CLI, { ...WIN, exists: has(SHIM, COPILOT_NESTED), isNativeExe: has(COPILOT_NESTED) });
  assert.equal(r.source, 'npm');
  assert.equal(r.bin, COPILOT_NESTED);
  assert.deepEqual(r.prefixArgs, []);
  assert.match(r.note, /GitHub Copilot CLI binary/);
  assert.equal(explainUnspawnableCli('copilot', COPILOT_CLI, { ...WIN, exists: has(SHIM, COPILOT_NESTED), isNativeExe: has(COPILOT_NESTED) }), null);
});

test('c. hoisted layout; the host arch is tried first; an unresolvable first shim loses to a later candidate while `shim` names the first', () => {
  assert.equal(resolveCliBin('copilot', COPILOT_CLI, { ...WIN, exists: has(SHIM, COPILOT_HOISTED), isNativeExe: () => true }).bin, COPILOT_HOISTED);
  const arm = join(NPM, 'node_modules', '@github', 'copilot', 'node_modules', '@github', 'copilot-win32-arm64', 'copilot.exe');
  const both = resolveCliBin('copilot', COPILOT_CLI, { ...WIN, arch: 'arm64', exists: has(SHIM, COPILOT_NESTED, arm), isNativeExe: () => true });
  assert.equal(both.bin, arm);
  const other = 'D:\\other';
  const shim2 = join(other, 'copilot.cmd');
  const cand2 = join(other, 'node_modules', '@github', 'copilot-win32-x64', 'copilot.exe');
  const r = resolveCliBin('copilot', COPILOT_CLI, { ...WIN, pathEnv: `${NPM};${other}`, exists: has(SHIM, shim2, cand2), isNativeExe: () => true, readFile: () => '' });
  assert.equal(r.bin, cand2);
  assert.equal(r.shim, SHIM);
});

test('d. codex vendor layout expands {triple} for x64 and arm64', () => {
  const vendor = (arch, triple) => join(NPM, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${arch}`, 'vendor', triple, 'codex', 'codex.exe');
  const shim = join(NPM, 'codex.cmd');
  const x64 = resolveCliBin('codex', CODEX_CLI, { ...WIN, exists: has(shim, vendor('x64', 'x86_64-pc-windows-msvc')), isNativeExe: () => true });
  assert.equal(x64.bin, vendor('x64', 'x86_64-pc-windows-msvc'));
  const arm = resolveCliBin('codex', CODEX_CLI, { ...WIN, arch: 'arm64', exists: has(shim, vendor('arm64', 'aarch64-pc-windows-msvc')), isNativeExe: () => true });
  assert.equal(arm.bin, vendor('arm64', 'aarch64-pc-windows-msvc'));
});

test('e. PATH order: a usable shim earlier on PATH beats a .exe later; within one folder the .exe wins', () => {
  const exe = join('D:\\bin', 'copilot.exe');
  const r = resolveCliBin('copilot', COPILOT_CLI, { ...WIN, pathEnv: `${NPM};D:\\bin`, exists: has(SHIM, COPILOT_NESTED, exe), isNativeExe: () => true });
  assert.equal(r.source, 'npm');
  assert.equal(r.bin, COPILOT_NESTED);
  const same = resolveCliBin('copilot', COPILOT_CLI, { ...WIN, exists: has(SHIM, COPILOT_NESTED, join(NPM, 'copilot.exe')), isNativeExe: () => true });
  assert.deepEqual([same.source, same.bin], ['exe', 'copilot']);
});

test('e2. a folder with only an unresolvable shim (placeholder, unknown interpreter) does not win over a later .exe', () => {
  const exists = has(SHIM, COPILOT_NESTED, join('D:\\bin', 'copilot.exe'));
  const o = { ...WIN, pathEnv: `${NPM};D:\\bin`, exists, isNativeExe: () => false };
  for (const readFile of [() => '', () => NODE_SHIM('x.sh').replace('SET "_prog=node"', 'SET "_prog=sh"')]) {
    const r = resolveCliBin('copilot', COPILOT_CLI, { ...o, readFile });
    assert.deepEqual([r.source, r.bin], ['exe', 'copilot']);
    assert.equal(explainUnspawnableCli('copilot', COPILOT_CLI, { ...o, readFile }), null);
  }
});

test('e3. a later folder whose shim names a node script wins over an earlier unresolvable one', () => {
  const later = join('D:\\n', 'copilot.cmd');
  const script = join('D:\\n', 'x', 'c.js');
  const readFile = (p) => (p === later ? NODE_SHIM('x\\c.js') : '');
  const r = resolveCliBin('copilot', COPILOT_CLI, { ...WIN, pathEnv: `${NPM};D:\\n`, exists: has(SHIM, later, script), readFile });
  assert.equal(r.source, 'node');
  assert.deepEqual(r.prefixArgs, [script]);
});

const VSCODE = 'C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\bin';
const LAUNCHER_DIR = 'c:\\Users\\u\\AppData\\Roaming\\Code\\User\\globalStorage\\github.copilot-chat\\Copilot-Shim';
const LAUNCHER = join(LAUNCHER_DIR, 'copilot.exe');
const STANDALONE = join('D:\\bin', 'copilot.exe');
const at = (dirs, ...files) => ({ ...WIN, pathEnv: dirs.join(';'), exists: has(...files), isNativeExe: () => true });

test('v1. the issue PATH (npm, then copilot-shim) and the reverse order both run the npm binary', () => {
  for (const dirs of [[NPM, VSCODE, LAUNCHER_DIR], [LAUNCHER_DIR, NPM], [`"${LAUNCHER_DIR}\\"`, NPM]]) {
    const quoted = join(`${LAUNCHER_DIR}\\`, 'copilot.exe');
    const r = resolveCliBin('copilot', COPILOT_CLI, at(dirs, SHIM, COPILOT_NESTED, LAUNCHER, quoted));
    assert.deepEqual([r.source, r.bin], ['npm', COPILOT_NESTED], dirs.join(';'));
  }
});

test('v2. copilot-shim before a standalone .exe: the full path, since the bare name would start the launcher', () => {
  const o = at([LAUNCHER_DIR, 'D:\\bin'], LAUNCHER, STANDALONE);
  const r = resolveCliBin('copilot', COPILOT_CLI, o);
  assert.deepEqual([r.source, r.bin, r.prefixArgs], ['exe', STANDALONE, []]);
  assert.ok(r.note.includes(STANDALONE));
  assert.deepEqual(cliReady('copilot', COPILOT_CLI, o), { ready: true, bin: STANDALONE, hint: null });
  assert.equal(explainUnspawnableCli('copilot', COPILOT_CLI, o), null);
  assert.equal(resolveCliBin('copilot', COPILOT_CLI, at(['D:\\bin', LAUNCHER_DIR], LAUNCHER, STANDALONE)).bin, 'copilot');
});

test('v3. the launcher is used when it is the only usable Copilot', () => {
  for (const o of [
    at([LAUNCHER_DIR], LAUNCHER),
    { ...at([LAUNCHER_DIR, NPM], LAUNCHER, SHIM), readFile: () => '' },
  ]) {
    const r = resolveCliBin('copilot', COPILOT_CLI, o);
    assert.deepEqual([r.source, r.bin], ['exe', 'copilot']);
    assert.deepEqual(cliReady('copilot', COPILOT_CLI, o), { ready: true, bin: 'copilot', hint: null });
    assert.equal(explainUnspawnableCli('copilot', COPILOT_CLI, o), null);
  }
});

test('v4. an explicit path to the launcher stays as given; other CLIs have no last-resort folder', () => {
  const o = at([NPM], SHIM, COPILOT_NESTED, LAUNCHER);
  assert.equal(resolveCliBin(LAUNCHER, COPILOT_CLI, o).bin, LAUNCHER);
  const codex = at([LAUNCHER_DIR, 'D:\\bin'], join(LAUNCHER_DIR, 'codex.exe'), join('D:\\bin', 'codex.exe'));
  assert.equal(resolveCliBin('codex', CODEX_CLI, codex).bin, 'codex');
});

test('v5. a copilot.com earlier on PATH would take the bare name: the full path of the chosen .exe', () => {
  const r = resolveCliBin('copilot', COPILOT_CLI, at(['D:\\com', 'D:\\bin'], join('D:\\com', 'copilot.com'), STANDALONE));
  assert.equal(r.bin, STANDALONE);
});

test('v6. memo: neither a launcher fallback nor a bare-name .exe is served once PATH would pick another file', () => {
  const root = tmpDir('worca-cc-launcher-');
  const [shimDir, npm, bin] = ['copilot-shim', 'npm', 'bin'].map((d) => join(root, d));
  for (const d of [shimDir, join(npm, 'x'), bin]) mkdirSync(d, { recursive: true });
  _testing.set({ readFile: () => NODE_SHIM('x\\c.js') });
  const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const savedPath = process.env.PATH;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    process.env.PATH = `${shimDir};${npm};${bin}`;
    const resolve = () => resolveCliBin('copilot', COPILOT_CLI);
    writeFileSync(join(shimDir, 'copilot.exe'), '');
    assert.equal(resolve().bin, 'copilot');
    writeFileSync(join(bin, 'copilot.exe'), '');
    assert.equal(resolve().bin, join(bin, 'copilot.exe'));
    rmSync(join(shimDir, 'copilot.exe'));
    assert.equal(resolve().bin, 'copilot');
    writeFileSync(join(shimDir, 'copilot.exe'), '');
    assert.equal(resolve().bin, join(bin, 'copilot.exe'));
    rmSync(join(shimDir, 'copilot.exe'));
    assert.equal(resolve().bin, 'copilot');
    rmSync(join(bin, 'copilot.exe'));
    writeFileSync(join(npm, 'copilot.cmd'), '');
    writeFileSync(join(npm, 'x', 'c.js'), '');
    assert.equal(resolve().source, 'node');
  } finally {
    Object.defineProperty(process, 'platform', savedPlatform); process.env.PATH = savedPath;
    rmSync(root, { recursive: true, force: true });
  }
});

test('f. a pure-JS shim resolves to node + the entry script; node.exe next to the shim wins, else PATH, else execPath', () => {
  const shim = join(NPM, 'gemini.cmd');
  const script = join(NPM, 'node_modules', '@google', 'gemini-cli', 'bundle', 'gemini.js');
  const readFile = () => NODE_SHIM('node_modules\\@google\\gemini-cli\\bundle\\gemini.js');
  const base = { ...WIN, readFile };
  const viaExecPath = resolveCliBin('gemini', GEMINI_CLI, { ...base, exists: has(shim, script) });
  assert.equal(viaExecPath.source, 'node');
  assert.equal(viaExecPath.bin, 'C:\\node\\node.exe');
  assert.deepEqual(viaExecPath.prefixArgs, [script]);
  assert.match(viaExecPath.note, /as node /);
  const pathNode = join('C:\\Windows', 'node.exe');
  assert.equal(resolveCliBin('gemini', GEMINI_CLI, { ...base, exists: has(shim, script, pathNode) }).bin, pathNode);
  const local = join(NPM, 'node.exe');
  assert.equal(resolveCliBin('gemini', GEMINI_CLI, { ...base, exists: has(shim, script, pathNode, local) }).bin, local);
});

test('g/h. an explicit .exe is unchanged; an explicit .cmd resolves next to itself with an empty PATH', () => {
  assert.equal(resolveCliBin('C:\\x\\copilot.exe', COPILOT_CLI, { ...WIN, exists: () => false }).source, 'exe');
  const r = resolveCliBin(SHIM, COPILOT_CLI, { ...WIN, pathEnv: '', exists: has(SHIM, COPILOT_NESTED), isNativeExe: has(COPILOT_NESTED) });
  assert.equal(r.bin, COPILOT_NESTED);
});

test('i. resolveCliCommand: the prefix comes first, user args follow untouched', () => {
  const shim = join(NPM, 'gemini.cmd');
  const script = join(NPM, 'x', 'g.js');
  const userArgs = ['-p', 'a & b | "c" %PATH%', '--flag'];
  const { file, args } = resolveCliCommand('gemini', userArgs, GEMINI_CLI,
    { ...WIN, exists: has(shim, script), readFile: () => NODE_SHIM('x\\g.js') });
  assert.equal(file, 'C:\\node\\node.exe');
  assert.deepEqual(args, [script, ...userArgs]);
});

test('j/k. a placeholder candidate stays as-is with an explanation naming the path; a resolvable bin explains nothing', () => {
  const o = { ...WIN, exists: has(SHIM, COPILOT_NESTED), isNativeExe: () => false, readFile: () => '' };
  assert.equal(resolveCliBin('copilot', COPILOT_CLI, o).source, 'as-is');
  const msg = explainUnspawnableCli('copilot', COPILOT_CLI, o);
  assert.match(msg, /placeholder/);
  assert.ok(msg.includes(COPILOT_NESTED));
  assert.ok(msg.includes('WORCA_COPILOT_BIN'));
  assert.ok(msg.startsWith(`"copilot" resolves to a script shim (${SHIM}), the npm install of GitHub Copilot CLI. `));
});

test('l. a shim run by another interpreter stays as-is; the hint names the env var', () => {
  const shim = join(NPM, 'gemini.cmd');
  const target = join(NPM, 'x', 'g.sh');
  const text = NODE_SHIM('x\\g.sh').replace('SET "_prog=node"', 'SET "_prog=sh"');
  const o = { ...WIN, exists: has(shim, target), readFile: () => text };
  assert.equal(resolveCliBin('gemini', GEMINI_CLI, o).source, 'as-is');
  const msg = explainUnspawnableCli('gemini', GEMINI_CLI, o);
  assert.match(msg, /WORCA_AGY_BIN/);
  assert.match(msg, /No native binary was found/);
});

test('m. memo: a second uninjected call does no probing; a PATH change re-probes; an unresolved bin is not remembered', () => {
  const dir = tmpDir('worca-cc-memo-');
  const empty = tmpDir('worca-cc-memo-empty-');
  mkdirSync(join(dir, 'x'));
  writeFileSync(join(dir, 'zzmemo.cmd'), '');
  writeFileSync(join(dir, 'x', 'z.js'), '');
  let reads = 0;
  _testing.set({ readFile: () => { reads++; return NODE_SHIM('x\\z.js'); } });
  const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const savedPath = process.env.PATH;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    process.env.PATH = empty;
    assert.equal(resolveCliBin('zzmemo', GENERIC_CLI).source, 'as-is');
    process.env.PATH = dir;
    assert.equal(resolveCliBin('zzmemo', GENERIC_CLI).source, 'node');
    assert.equal(reads, 1);
    assert.equal(resolveCliBin('zzmemo', GENERIC_CLI).source, 'node');
    assert.equal(reads, 1);
    process.env.PATH = empty;
    assert.equal(resolveCliBin('zzmemo', GENERIC_CLI).source, 'as-is');
  } finally {
    Object.defineProperty(process, 'platform', savedPlatform); process.env.PATH = savedPath;
    rmSync(dir, { recursive: true, force: true }); rmSync(empty, { recursive: true, force: true });
  }
});

test('n. exists / readFile throwing is "absent" — as-is, no hint when no shim was found', () => {
  const boom = () => { throw new Error('boom'); };
  assert.equal(resolveCliBin('copilot', COPILOT_CLI, { ...WIN, exists: boom }).source, 'as-is');
  assert.equal(explainUnspawnableCli('copilot', COPILOT_CLI, { ...WIN, exists: boom }), null);
  const shim = join(NPM, 'gemini.cmd');
  assert.equal(resolveCliBin('gemini', GEMINI_CLI, { ...WIN, exists: has(shim), readFile: boom }).source, 'as-is');
});

test('o. parseShim table', () => {
  assert.deepEqual(parseShim(NODE_SHIM('node_modules\\@github\\copilot\\npm-loader.js'), '.cmd'),
    { kind: 'node', target: 'node_modules\\@github\\copilot\\npm-loader.js' });
  assert.deepEqual(parseShim(EXE_SHIM('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'), '.cmd'),
    { kind: 'exe', target: 'node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe' });
  assert.deepEqual(parseShim(LEGACY_SHIM('node_modules\\pkg\\cli.js'), '.cmd'), { kind: 'node', target: 'node_modules\\pkg\\cli.js' });
  assert.deepEqual(parseShim(PS1_NODE('node_modules/pkg/cli.js'), '.ps1'), { kind: 'node', target: 'node_modules/pkg/cli.js' });
  assert.deepEqual(parseShim(PS1_EXE('node_modules/pkg/bin/x.exe'), '.ps1'), { kind: 'exe', target: 'node_modules/pkg/bin/x.exe' });
  assert.equal(parseShim('@echo off\r\n', '.cmd'), null);
  assert.equal(parseShim('garbage', '.ps1'), null);
  assert.equal(parseShim(NODE_SHIM('node_modules\\%VAR%\\cli.js'), '.cmd'), null);
  assert.deepEqual(parseShim(NODE_SHIM('a\\b.js').replace('SET "_prog=node"', 'SET "_prog=sh"'), '.cmd'), { kind: 'other', prog: 'sh' });
});

test('cliReady: shim hint, resolvable shim, explicit path and PATH walk', () => {
  const o = (extra) => ({ platform: 'win32', pathEnv: `C:\\Windows;${NPM}`, ...extra });
  const unspawnable = cliReady('copilot', COPILOT_CLI, o({ exists: has(SHIM), readFile: () => '' }));
  assert.equal(unspawnable.ready, false);
  assert.match(unspawnable.hint, /script shim/);
  const ok = cliReady('copilot', COPILOT_CLI, o({ exists: has(SHIM, COPILOT_NESTED), isNativeExe: () => true }));
  assert.deepEqual(ok, { ready: true, bin: COPILOT_NESTED, hint: null });
  assert.equal(cliReady('C:\\x\\tool.cmd', GENERIC_CLI, o({ exists: has('C:\\x\\tool.cmd'), readFile: () => '' })).ready, false);
  assert.equal(cliReady('nothing', GENERIC_CLI, o({ exists: () => false })).ready, false);
});

test('p. memo: a resolution whose target vanished is dropped and probed again', () => {
  const dir = tmpDir('worca-cc-stale-');
  mkdirSync(join(dir, 'x'));
  writeFileSync(join(dir, 'zzstale.cmd'), '');
  writeFileSync(join(dir, 'x', 'z.js'), '');
  let reads = 0;
  _testing.set({ readFile: () => { reads++; return NODE_SHIM('x\\z.js'); } });
  const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const savedPath = process.env.PATH;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    process.env.PATH = dir;
    assert.equal(resolveCliBin('zzstale', GENERIC_CLI).source, 'node');
    rmSync(join(dir, 'x', 'z.js'));
    assert.equal(resolveCliBin('zzstale', GENERIC_CLI).source, 'as-is');
    assert.equal(reads, 2);
  } finally {
    Object.defineProperty(process, 'platform', savedPlatform); process.env.PATH = savedPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cliNotInstalled: a missing binary in words, naming its env var; null when it is there or none is named', () => {
  const dir = tmpDir('cli-not-installed-');
  try {
    const missing = join(dir, 'claude');
    assert.equal(cliNotInstalled(missing, CLAUDE_CLI, 'Claude Code'),
      `Claude Code is not installed: ${missing} was not found. Install it, or set WORCA_CLAUDE_BIN to its path.`);
    assert.equal(cliNotInstalled(missing, GENERIC_CLI, 'Some CLI'), `Some CLI is not installed: ${missing} was not found. Install it.`, 'no env var to name');
    assert.equal(cliNotInstalled(process.execPath, CLAUDE_CLI, 'Claude Code'), null, 'a binary that exists');
    assert.equal(cliNotInstalled('', CLAUDE_CLI, 'Claude Code'), null);
    assert.equal(cliNotInstalled(null, CLAUDE_CLI, 'Claude Code'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cliReady on POSIX: a folder or a file that is not executable is not ready', { skip: process.platform === 'win32' }, async () => {
  const { chmodSync } = await import('node:fs');
  const dir = tmpDir('worca-cc-ready-');
  const folder = join(dir, 'claude-dir');
  const plain = join(dir, 'claude-plain');
  const prog = join(dir, 'claude-prog');
  mkdirSync(folder);
  writeFileSync(plain, '#!/bin/sh\n');
  writeFileSync(prog, '#!/bin/sh\n');
  chmodSync(plain, 0o644);
  chmodSync(prog, 0o755);
  assert.equal(cliReady(folder, GENERIC_CLI, { platform: 'linux' }).ready, false);
  assert.equal(cliReady(plain, GENERIC_CLI, { platform: 'linux' }).ready, false);
  assert.equal(cliReady(prog, GENERIC_CLI, { platform: 'linux' }).ready, true);
  assert.equal(cliReady('claude', GENERIC_CLI, { platform: 'linux', pathEnv: dir, exists: (p) => p === join(dir, 'claude') }).ready, true);
  assert.equal(cliReady('claude-plain', GENERIC_CLI, { platform: 'linux', pathEnv: dir }).ready, false);
  assert.equal(cliReady('claude-prog', GENERIC_CLI, { platform: 'linux', pathEnv: dir }).ready, true);
});
