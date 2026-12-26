import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as acorn from 'acorn';
import { runClaude, engineOptions } from '../src/core/claude-runner.mjs';
import { runClaudeProcess } from '../src/core/engines/claude.mjs';
import { runCodexProcess, CODEX_DEFAULT_MODEL } from '../src/core/engines/codex.mjs';
import { runCopilotProcess } from '../src/core/engines/copilot.mjs';
import { runCursorProcess } from '../src/core/engines/cursor.mjs';
import { runGeminiProcess } from '../src/core/engines/gemini.mjs';
import { runGooseProcess } from '../src/core/engines/goose.mjs';
import { runOpencodeProcess } from '../src/core/engines/opencode.mjs';
import { runQwenProcess } from '../src/core/engines/qwen.mjs';
import { fakeCodex } from './helpers/fake-codex.mjs';
import { fakeGemini } from './helpers/fake-gemini-family.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

useTempHome(after);
const POSIX = process.platform === 'win32' ? { skip: 'POSIX fake bin' } : {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-runner-options-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const OTHER_ENGINES = [runCodexProcess, runCopilotProcess, runCursorProcess, runGeminiProcess, runGooseProcess, runOpencodeProcess, runQwenProcess];

function namesRead(run) {
  const [param] = acorn.parseExpressionAt(`(${run})`, 0, { ecmaVersion: 'latest' }).params;
  return (param.left ?? param).properties.map((p) => p.key.name);
}
const reaches = (name) => Object.hasOwn(engineOptions({ [name]: 1 }), name);

test('every option of the Claude engine reaches it, a new one included', () => {
  assert.deepEqual(namesRead(runClaudeProcess).filter((n) => !reaches(n)), []);
  assert.deepEqual(engineOptions({ prompt: 'p', aNewOption: 1, mock: true, engine: 'codex', workspaceWriteTargets: ['/w'] }), { prompt: 'p', aNewOption: 1 });
});

test('a name another engine reads is an option callers set, or runClaude holds it back', () => {
  const claude = namesRead(runClaudeProcess);
  const theirs = [...new Set(OTHER_ENGINES.flatMap(namesRead))].filter((n) => !claude.includes(n)).sort();
  assert.deepEqual(theirs.filter(reaches), ['askLockdown', 'images', 'mcpjsonProjectDir', 'noGit', 'sandbox', 'serverAliasSeed', 'writableDirs'],
    'an engine reads a new name: add it here when callers set it, or to ENGINE_DIRECT_ONLY in claude-runner.mjs when only direct calls of an engine do');
  assert.deepEqual(theirs.filter((n) => !reaches(n)),
    ['allowCommands', 'chatHome', 'cliDefault', 'homeDir', 'onUsageLimit', 'platform', 'probe', 'scratchBase', 'unsandboxedCommands', 'usageDir']);
});

test('runClaude on Gemini: allowCommands and unsandboxedCommands widen nothing', POSIX, async () => {
  const dir = tmp();
  const fake = fakeGemini(tmp(), 'ok');
  const allow = async (extra) => {
    await withEnv({ WORCA_MOCK: undefined }, () => runClaude({ engine: 'gemini', cwd: dir, bin: fake.bin, prompt: 'hi', noGit: true, ...extra }));
    return JSON.parse(fake.record().settings).permissions.allow;
  };
  const plain = await allow({});
  assert.ok(plain.includes('command(git)'));
  assert.deepEqual(await allow({ allowCommands: ['rm'], unsandboxedCommands: ['npm'] }), plain);
});

test('runClaude on Codex: usageDir does not move the usage records', POSIX, async () => {
  const dir = tmp();
  const elsewhere = join(dir, 'usage');
  await withEnv({ WORCA_MOCK: undefined }, () => runClaude({ engine: 'codex', cwd: dir, bin: fakeCodex(dir, 'ok').bin, prompt: 'hi', usageDir: elsewhere }));
  assert.equal(existsSync(elsewhere), false);
});

test('runClaude on Codex does not hand cliDefault on today: a run set to "Let Codex decide" names the default model', POSIX, async () => {
  const dir = tmp();
  const fake = fakeCodex(dir, 'ok');
  await withEnv({ WORCA_MOCK: undefined }, () => runClaude({ engine: 'codex', cwd: dir, bin: fake.bin, prompt: 'hi', cliDefault: true }));
  const args = fake.args();
  assert.equal(args[args.indexOf('-m') + 1], CODEX_DEFAULT_MODEL);
});
