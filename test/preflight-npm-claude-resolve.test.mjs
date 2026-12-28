import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, chmodSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { NPM_CLAUDE_EXE_SEGMENTS, _testing } from '../src/core/preflight.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

let prevMock, prevOrch, prevPath, platformDesc, dir;
beforeEach(() => {
  prevMock = process.env.WORCA_MOCK; prevOrch = process.env.ORCH_MOCK; prevPath = process.env.PATH;
  delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK;
  platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');
  dir = tmpDir('worca-cc-npmshim-');
});
afterEach(() => {
  if (prevMock !== undefined) process.env.WORCA_MOCK = prevMock;
  if (prevOrch !== undefined) process.env.ORCH_MOCK = prevOrch;
  process.env.PATH = prevPath;
  Object.defineProperty(process, 'platform', platformDesc);
  _testing.reset();
  rmSync(dir, { recursive: true, force: true });
});

function layoutNpmInstall(bin) {
  writeFileSync(join(dir, `${bin}.cmd`), '@echo off\r\n');
  const exe = join(dir, ...NPM_CLAUDE_EXE_SEGMENTS);
  mkdirSync(join(exe, '..'), { recursive: true });
  writeFileSync(exe,
    '#!/bin/sh\n' +
    `printf '%s\\0' "$@" > ${JSON.stringify(join(dir, 'argv.txt'))}\n` +
    `printf '%s\\n' '{"type":"result","result":"ok"}'\nexit 0\n`);
  chmodSync(exe, 0o755);
  return exe;
}

test('runClaude on a faked win32 host spawns the npm package\'s claude.exe instead of failing on the .cmd shim', POSIX_SHIM, async () => {
  const bin = 'worca-fake-claude-npm';
  const exe = layoutNpmInstall(bin);
  process.env.PATH = dir;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  _testing.set({ isNativeExe: (p) => p === exe });
  const events = [];
  const out = await runClaude({ bin, prompt: 'hi', cwd: dir, onEvent: (e) => events.push(e) });
  assert.equal(out.exitCode, 0);
  assert.ok(existsSync(join(dir, 'argv.txt')), 'the resolved binary ran');
  const argv = readFileSync(join(dir, 'argv.txt'), 'utf8').split('\0').filter(Boolean);
  assert.deepEqual(argv.slice(0, 2), ['-p', 'hi']);
});
