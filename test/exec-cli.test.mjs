// test/exec-cli.test.mjs — execCli: the one execFile engine CLI probes go through.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, rmSync } from 'node:fs';
import { execCli, cliRefusal, cliCause, probeCli, _testing } from '../src/core/engines/exec-cli.mjs';
import { _testing as resolverTesting } from '../src/core/cli-resolve.mjs';
import { GEMINI_CLI } from '../src/core/engines/cli-specs.mjs';
import { codexPreflight, codexAskSupport } from '../src/core/engines/codex.mjs';
import { copilotPreflight, copilotAskSupport } from '../src/core/engines/copilot.mjs';
import { cursorPreflight } from '../src/core/engines/cursor.mjs';
import { geminiPreflight, agyModels } from '../src/core/engines/gemini.mjs';
import { goosePreflight, gooseAskSupport } from '../src/core/engines/goose.mjs';
import { opencodePreflight, opencodeAskSupport, opencodeModelIds } from '../src/core/engines/opencode.mjs';
import { qwenPreflight, qwenAskSupport } from '../src/core/engines/qwen.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const savedPath = process.env.PATH;
afterEach(() => {
  _testing.reset(); resolverTesting.reset();
  Object.defineProperty(process, 'platform', savedPlatform);
  process.env.PATH = savedPath;
});

const run = (bin = 'gemini', args = [], options = {}) => new Promise((resolve) => execCli(GEMINI_CLI, bin, args, options, resolve));
const enoent = (f, a, o, cb) => cb(Object.assign(new Error('x'), { code: 'ENOENT' }), '', '');

test('off win32 the bin and args go to execFile as given, with windowsHide', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  const calls = [];
  _testing.set({ execFile: (file, args, options, cb) => { calls.push([file, args, options]); cb(null, 'ok', ''); } });
  await run('gemini', ['--version'], { timeout: 5 });
  assert.deepEqual(calls, [['gemini', ['--version'], { windowsHide: true, timeout: 5 }]]);
});

test('cliCause: not there (ENOENT) is missing; there but not runnable is cli', () => {
  assert.equal(cliCause({ code: 'ENOENT' }), 'missing');
  for (const code of ['EACCES', 'EINVAL', 127, undefined]) assert.equal(cliCause({ code }), 'cli', String(code));
  assert.equal(cliCause(null), 'cli');
});

test('an ENOENT is tagged with the resolver explanation, and cliRefusal replaces the install tail with it', async () => {
  _testing.set({ execFile: enoent, explain: (bin, spec) => `hint for ${spec.id}:${bin}` });
  const err = await run();
  assert.equal(err.cliHint, 'hint for gemini:gemini');
  const text = cliRefusal({ bin: 'gemini', err, install: 'npm i -g @google/gemini-cli' });
  assert.equal(text, 'cannot run gemini (ENOENT): hint for gemini:gemini');
  assert.ok(!text.includes('npm i -g'));
});

test('no shim found: cliRefusal keeps the site\'s install tail verbatim', async () => {
  _testing.set({ execFile: enoent, explain: () => null });
  const err = await run();
  assert.equal(cliRefusal({ bin: 'gemini', err, install: 'install it' }), 'cannot run gemini (ENOENT): install it');
});

test('a synchronous throw from execFile reaches the callback, tagged', async () => {
  _testing.set({ execFile: () => { throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' }); }, explain: () => 'why' });
  const err = await run();
  assert.equal(err.code, 'EINVAL');
  assert.equal(err.cliHint, 'why');
});

test('win32 pure-JS shim: execFile receives node + the entry script + the args', async () => {
  const shimText = [
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', ')',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\g.js" %*',
  ].join('\r\n');
  resolverTesting.set({ readFile: () => shimText });
  const seen = [];
  _testing.set({ execFile: (f, a, o, cb) => { seen.push([f, a, o.windowsHide]); cb(null, '', ''); } });
  const dir = tmpDir('worca-cc-execcli-');
  try {
    writeFileSync(join(dir, 'gemini.cmd'), '');
    writeFileSync(join(dir, 'g.js'), '');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    process.env.PATH = dir;
    await run('gemini', ['--version']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0][1], [join(dir, 'g.js'), '--version']);
  assert.equal(seen[0][2], true);
});

/** Every probe's CLI ends this way: an exec error (its message "it said so"), or 0. */
const ends = (err, stdout = '', stderr = '') => _testing.set({ explain: () => null,
  execFile: (f, a, o, cb) => cb(err && Object.assign(new Error('it said so'), err), stdout, stderr) });

test('probeCli: a CLI that cannot be run is a refusal with its cause; any other end is its exit code and what it printed', async () => {
  const probe = () => probeCli(GEMINI_CLI, 'agy', ['--version'], {});
  const refusal = (code) => `cannot run agy (${code}): install Antigravity CLI (\`agy\`), or point WORCA_AGY_BIN at it`;
  ends({ code: 'ENOENT' });
  assert.deepEqual(await probe(), { refusal: refusal('ENOENT'), cause: 'missing' });
  for (const code of ['EACCES', 'EINVAL']) { ends({ code }); assert.deepEqual(await probe(), { refusal: refusal(code), cause: 'cli' }); }
  ends(null, 'agy 1.5.30', 'a note');
  assert.deepEqual(await probe(), { code: 0, message: '', stdout: 'agy 1.5.30', stderr: 'a note' });
  ends({ code: 3 }, '', 'no');
  assert.deepEqual(await probe(), { code: 3, message: 'it said so', stdout: '', stderr: 'no' });
  ends({ code: null, killed: true });
  assert.deepEqual(await probe(), { code: null, message: 'it said so', stdout: '', stderr: '' }, 'a check cut short has no exit code');
  ends({ code: 'ENOENT' });
  _testing.set({ explain: () => 'a shim it cannot start' });
  assert.equal((await probe()).refusal, 'cannot run agy (ENOENT): a shim it cannot start', 'the resolver knows better than the install words');
});

// What a person reads when a CLI is not there or does not answer, on every engine: how to get it, and the variable that
// names another one. `stalled`: the check got no exit code. `exits`: what an exit code no engine knows means.
const INSTALL = {
  codex: 'install codex, or point WORCA_CODEX_BIN at it',
  copilot: 'install the GitHub Copilot CLI (npm i -g @github/copilot), or point WORCA_COPILOT_BIN at it',
  cursor: 'install the Cursor CLI (cursor-agent), or point WORCA_CURSOR_BIN at it',
  gemini: 'install Antigravity CLI (`agy`), or point WORCA_AGY_BIN at it',
  goose: 'install the Goose CLI (brew install block-goose-cli), or point WORCA_GOOSE_BIN at it',
  opencode: 'install OpenCode (opencode.ai), or point WORCA_OPENCODE_BIN at it',
  qwen: 'install Qwen Code (npm i -g @qwen-code/qwen-code), or point WORCA_QWEN_BIN at it',
};
const CHECKS = [
  ['codex', codexPreflight, { warning: 'could not check the codex sign-in (it said so)' }, { warning: 'could not tell whether THEBIN is signed in (`codex login status` said nothing recognizable)' }],
  ['copilot', copilotPreflight, { warning: 'could not check THEBIN (it said so)' }, { warning: 'THEBIN --version exited with code 3' }],
  ['cursor', cursorPreflight, { warning: 'could not check the Cursor sign-in (it said so)' }, { warning: 'could not tell whether THEBIN is signed in (`THEBIN status` said nothing recognizable)' }],
  ['gemini', geminiPreflight, { warning: 'could not check Antigravity sign-in (it said so)' }, { warning: 'could not check Antigravity sign-in (`THEBIN login --status` exited 3: exit 3)' }],
  ['goose', goosePreflight, { warning: 'could not check THEBIN (it said so)' }, { refusal: `cannot run THEBIN (3): ${INSTALL.goose}`, cause: 'cli' }],
  ['opencode', opencodePreflight, { warning: 'could not check THEBIN (it said so)' }, { refusal: `cannot run THEBIN (3): ${INSTALL.opencode}`, cause: 'cli' }],
  ['qwen', qwenPreflight, { warning: 'could not run THEBIN --version (it said so)' }, { warning: 'THEBIN --version exited with code 3' }],
];
const CHAT_CHECKS = [
  ['codex', codexAskSupport, 'could not ask THEBIN which features it has (it said so)', /^this codex cannot switch off shell_tool, /],
  ['copilot', copilotAskSupport, 'could not ask THEBIN which flags it has (it said so)', /^this copilot has no --available-tools, /],
  ['goose', gooseAskSupport, 'could not ask THEBIN its version (it said so)', /^could not ask THEBIN its version \(it said so\)$/],
  ['opencode', opencodeAskSupport, 'could not ask THEBIN its version (it said so)', /^could not ask THEBIN its version \(it said so\)$/],
  ['qwen', qwenAskSupport, 'could not ask THEBIN its version (it said so)', /^this THEBIN is of an unknown version; a chat needs Qwen Code /],
];

test('the run-start check of every engine: how to install a CLI that is not there, and what a check without an answer means', async () => {
  for (const [name, check, stalled, exits] of CHECKS) {
    for (const [code, cause] of [['ENOENT', 'missing'], ['EACCES', 'cli'], ['EINVAL', 'cli']]) {
      ends({ code });
      assert.deepEqual(await check({ bin: 'THEBIN', env: {} }), { refusal: `cannot run THEBIN (${code}): ${INSTALL[name]}`, cause }, name);
    }
    ends({ code: null, killed: true });
    assert.deepEqual(await check({ bin: 'THEBIN', env: {} }), stalled, name);
    ends({ code: 3 });
    assert.deepEqual(await check({ bin: 'THEBIN', env: {} }), exits, name);
  }
});

test('the chat check of every engine: the same install words, and a check without an answer refuses the chat', async () => {
  for (const [name, check, stalled, exits] of CHAT_CHECKS) {
    ends({ code: 'ENOENT' });
    assert.deepEqual(await check({ bin: 'THEBIN' }), { refusal: `cannot run THEBIN (ENOENT): ${INSTALL[name]}` }, name);
    ends({ code: null, killed: true });
    assert.deepEqual(await check({ bin: 'THEBIN' }), { refusal: stalled }, name);
    ends({ code: 3 });
    const answer = await check({ bin: 'THEBIN' });
    assert.deepEqual(Object.keys(answer), ['refusal'], name);
    assert.match(answer.refusal, exits, name);
  }
});

test('reading a CLI\'s models fails with the same install words', async () => {
  ends({ code: 'ENOENT' });
  await assert.rejects(agyModels({ bin: 'THEBIN' }), { message: `cannot run THEBIN (ENOENT): ${INSTALL.gemini}` });
  await assert.rejects(opencodeModelIds({ bin: 'THEBIN' }), { message: `cannot run THEBIN (ENOENT): ${INSTALL.opencode}` });
});
