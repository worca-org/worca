import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildClaudeArgs, runClaude } from '../src/core/claude-runner.mjs';
import { probeClaudeCapabilities, CLAUDE_THINKING_DISPLAY_MIN } from '../src/core/preflight.mjs';
import { _runOptsForTests as runOpts } from '../src/core/phases.mjs';
import { hostSpawnOpts } from '../src/core/engines/session-dispatch.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

const home = useTempHome(after);
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const BASE = { prompt: 'p', permissionMode: 'acceptEdits' };
const NODE = { role: 'r', prompt: 'p', systemPrompt: 's', allowedTools: [] };

test('argv: --thinking-display <value> for a known value; absent or unknown ⇒ byte-identical', () => {
  const a = buildClaudeArgs({ ...BASE, thinkingDisplay: 'summarized' });
  assert.deepEqual(a.slice(a.indexOf('--thinking-display'), a.indexOf('--thinking-display') + 2), ['--thinking-display', 'summarized']);
  assert.equal(a.filter((x) => x === '--thinking-display').length, 1);
  for (const v of [undefined, null, '', 'verbose', true]) assert.deepEqual(buildClaudeArgs({ ...BASE, thinkingDisplay: v }), buildClaudeArgs(BASE), String(v));
});

test('runClaude hands thinkingDisplay on: the flag reaches the spawned Claude Code', { skip: process.platform === 'win32' ? 'POSIX fake claude' : false }, async () => {
  const dir = tmpDir('worca-thinking-display-'); dirs.push(dir);
  const argvFile = join(dir, 'argv.txt');
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a" >> '${argvFile}'; done\n`);
  chmodSync(bin, 0o755);
  await withEnv({ WORCA_MOCK: undefined }, () => runClaude({ ...BASE, cwd: dir, bin, thinkingDisplay: 'summarized' }));
  const argv = readFileSync(argvFile, 'utf8').split('\0');
  assert.equal(argv[argv.indexOf('--thinking-display') + 1], 'summarized');
});

test('probe: thinkingDisplay from 2.1.142 on, by version; an older or unreadable CLI is no', { skip: process.platform === 'win32' ? 'POSIX fake claude' : false }, async () => {
  assert.equal(CLAUDE_THINKING_DISPLAY_MIN, '2.1.142');
  const dir = tmpDir('worca-thinking-display-'); dirs.push(dir);
  const fake = (name, out) => { const bin = join(dir, name); writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--version" ] || exit 0\necho '${out}'\n`); chmodSync(bin, 0o755); return bin; };
  assert.equal((await probeClaudeCapabilities(fake('old', '2.1.141 (Claude Code)'))).thinkingDisplay, false);
  assert.equal((await probeClaudeCapabilities(fake('min', '2.1.142 (Claude Code)'))).thinkingDisplay, true);
  assert.equal((await probeClaudeCapabilities(fake('new', '2.1.311 (Claude Code)'))).thinkingDisplay, true);
  assert.equal((await probeClaudeCapabilities(fake('none', ''))).thinkingDisplay, false);
});

test('a pipeline spawn carries the run\'s thinkingDisplay; a ctx without it carries none', () => {
  const base = { claudeOpts: {}, projectDir: home };
  assert.equal('thinkingDisplay' in runOpts(base, NODE), false);
  assert.equal(runOpts({ ...base, thinkingDisplay: 'summarized' }, NODE).thinkingDisplay, 'summarized');
});

test('a session host keeps its members\' thinkingDisplay (their reasoning reaches its stream)', () => {
  const defs = { 'worca-x-n_a-1-a1': { description: 'd', prompt: 'SYS' } };
  assert.equal(hostSpawnOpts({ cwd: '/w', thinkingDisplay: 'summarized' }, { definitions: defs, dispatchText: 'D' }).thinkingDisplay, 'summarized');
  assert.equal(hostSpawnOpts({ cwd: '/w' }, { definitions: defs, dispatchText: 'D' }).thinkingDisplay, undefined);
});
