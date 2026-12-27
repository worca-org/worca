import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { writeFile, readFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { buildAskSpawnOptions, ASK_DENY_RULES, SANDBOX_NOTE } from '../src/core/ask/spawn.mjs';
import { buildClaudeArgs, runClaude } from '../src/core/claude-runner.mjs';
import { agentHome } from '../src/core/engines/spawn.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

const FAKE_HOME = '/Users/zed/.worca-cc';
const base = () => ({
  thread: { id: 'ask_00000001', sessionId: null },
  turn: { prompt: 'hello', systemPrompt: 'SYS', model: 'claude-opus-5-5', effort: 'high', modelEnv: undefined },
  limits: { maxTurns: 40, maxBudgetUsd: 2 },
  mcpConfigPath: join(FAKE_HOME, 'tmp', 'ask', 'mcp-askm_00000001.json'),
  scratchDir: join(FAKE_HOME, 'tmp', 'ask'),
});

let prevMock, prevOrch;
beforeEach(() => { prevMock = process.env.WORCA_MOCK; prevOrch = process.env.ORCH_MOCK; delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK; });
afterEach(() => {
  if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock;
  if (prevOrch === undefined) delete process.env.ORCH_MOCK; else process.env.ORCH_MOCK = prevOrch;
});

test('a chat may read its own folders and none of the protected paths, and a resumed or uncapped chat carries no flag it was not given', () => {
  const args = buildClaudeArgs(buildAskSpawnOptions({ ...base(), limits: { maxTurns: 40, maxBudgetUsd: null } }));
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.deepEqual(settings.permissions.deny, [...ASK_DENY_RULES]);
  assert.deepEqual([...settings.permissions.allow].sort(), ['att', 'out', 'wt'].map((d) => `Read(//**/.worca-cc/ask/ask_00000001/${d}/**)`));
  for (const flag of ['--resume', '--max-budget-usd', '--add-dir']) assert.ok(!args.includes(flag), flag);
});

test('the started Claude of a chat gets only the chat tools and the limits, and none of the variables of the server', POSIX_SHIM, async () => {
  const dir = tmpDir('worca-ask-spawn-');
  const envOut = join(dir, 'env.txt');
  const argvOut = join(dir, 'argv.txt');
  const bin = join(dir, 'fake-claude.sh');
  await writeFile(bin, `#!/bin/sh\nenv > ${JSON.stringify(envOut)}\nfor a in "$@"; do printf '%s\\0' "$a" >> ${JSON.stringify(argvOut)}; done\nexit 0\n`, 'utf8');
  await chmod(bin, 0o755);
  const prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = '/tmp/must-not-leak';
  process.env.WORCA_ASK_PROBE = 'leak';
  try {
    const o = buildAskSpawnOptions({ ...base(), scratchDir: dir, mcpConfigPath: join(dir, 'mcp.json'),
      turn: { ...base().turn, modelEnv: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0', ANTHROPIC_BASE_URL: 'http://proxy' } } });
    await runClaude({ ...o, bin });
  } finally {
    if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
    delete process.env.WORCA_ASK_PROBE;
  }
  const argv = (await readFile(argvOut, 'utf8')).split('\0'); argv.pop();
  const env = (await readFile(envOut, 'utf8')).split('\n').filter(Boolean);
  await checkRows([
    { name: 'the flags', run: () => {
      for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--include-partial-messages']) assert.ok(argv.includes(flag), flag);
      assert.equal(argv[argv.indexOf('--tools') + 1], 'Task,Read,Grep,Glob');
      assert.equal(argv[argv.indexOf('--setting-sources') + 1], 'project');
      assert.equal(argv[argv.indexOf('--max-turns') + 1], '40');
      assert.equal(argv[argv.indexOf('--max-budget-usd') + 1], '2');
      assert.equal(argv[argv.indexOf('--append-subagent-system-prompt') + 1], SANDBOX_NOTE);
      assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'dontAsk');
      assert.equal(argv[argv.indexOf('--allowedTools') + 1], 'Task,Read,Grep,Glob,mcp__worca');
      assert.equal(argv[argv.indexOf('--mcp-config') + 1], join(dir, 'mcp.json'));
    } },
    { name: 'the environment', run: () => {
      assert.ok(env.includes('CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1'), 'survives buildSpawnEnv + prepareModelEnv and wins over a caller value');
      assert.ok(env.includes('ANTHROPIC_BASE_URL=http://proxy'), 'caller routing env still merged');
      const worcaLeaks = env.filter((l) => l.startsWith('WORCA_') && !l.startsWith('WORCA_HOST_PID=') && !l.startsWith('WORCA_TEST_CONCURRENCY=')
        && l !== `WORCA_HOME=${agentHome()}`);
      assert.equal(worcaLeaks.length, 0, `WORCA_* scrubbed (host-guard PID excepted): ${worcaLeaks}`);
      assert.ok(!env.includes('WORCA_HOME=/tmp/must-not-leak'), 'the host home never reaches the child');
      assert.ok(env.includes(`WORCA_HOST_PID=${process.pid}`), 'the host-guard PID deliberately rides scrubbed spawns (host-guard.mjs)');
      assert.ok(env.some((l) => l.startsWith('PATH=')) && env.some((l) => l.startsWith('HOME=')), 'base vars kept');
    } },
    { name: 'the sign-in of another engine: for a chat of this machine, never for one that runs as the agent user', run: () => {
      const signIn = (engine, relayed) => buildAskSpawnOptions({ ...base(), engine, relayed, env: { CODEX_API_KEY: 'k1', COPILOT_GITHUB_TOKEN: 'k2', AWS_SECRET_ACCESS_KEY: 'k3' } })
        .envAllowlist.filter((k) => /_(KEY|TOKEN)$/.test(k));
      assert.deepEqual([['codex', false], ['codex', true], ['copilot', false], ['copilot', true]].map((x) => signIn(...x)), [['CODEX_API_KEY'], [], ['COPILOT_GITHUB_TOKEN'], []]);
    } },
  ]);
});
