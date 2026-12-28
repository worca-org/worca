import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile, chmod, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

process.env.WORCA_HOST_GUARD = '0';
import { planClaudeInvocation, runClaude } from '../src/core/claude-runner.mjs';
import { withEnv } from './helpers/with-env.mjs';

const tmp = [];
async function tmpDir() { const d = await mkdtemp(join(tmpdir(), 'worca-cc-argv-')); tmp.push(d); return d; }
after(async () => { await Promise.all(tmp.map((d) => rm(d, { recursive: true, force: true }))); });

let prevMock, prevOrch, prevHooks;
beforeEach(() => {
  prevMock = process.env.WORCA_MOCK; prevOrch = process.env.ORCH_MOCK; prevHooks = process.env.WORCA_SUBAGENT_HOOKS;
  delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK; delete process.env.WORCA_SUBAGENT_HOOKS;
});
afterEach(() => {
  for (const [k, v] of [['WORCA_MOCK', prevMock], ['ORCH_MOCK', prevOrch], ['WORCA_SUBAGENT_HOOKS', prevHooks]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

const RULES = { deny: ['Bash(curl:*)'], allow: [], ask: [] };

test('every settings option reaches Claude Code alike, on a short command line and on a staged one', async () => {
  const settingsOf = (opts, limit) => {
    const plan = planClaudeInvocation({ prompt: 'p', permissionMode: 'acceptEdits', permissionRules: RULES, ...opts }, { bin: 'claude', dir: '/stage', limit });
    const at = plan.args[plan.args.indexOf('--settings') + 1];
    return plan.files.find((f) => f.path === at)?.content ?? at;
  };
  const file = join(tmpdir(), 'one.pdf');
  await withEnv({ WORCA_HOST_GUARD: undefined }, () => {
    for (const [opts, carried] of [
      [{ hostGuard: true }, 'host-guard'],
      [{ extraSettings: { autoMemoryEnabled: false } }, 'autoMemoryEnabled'],
      [{ memoryLoadLog: '/loads.jsonl' }, '/loads.jsonl'],
      [{ readGuard: file }, 'one.pdf'],
      [{ readGuard: file, readGuardLog: '/reads.jsonl' }, '/reads.jsonl'],
      [{ tryGuard: { logFile: '/calls.ndjson' } }, 'try-guard'],
      [{ signInSettings: { apiKeyHelper: 'my-helper' } }, 'my-helper'],
      [{ safetySettings: { deny: ['Bash(carried)'] } }, 'Bash(carried)'],
      [{ mainThreadGuard: { hooks: { PreToolUse: [{ matcher: 'HostOnly', hooks: [] }] } } }, 'HostOnly'],
      [{ writeGuard: { allowedDirs: [tmpdir()] } }, 'write-guard'],
      [{ permissionRules: { deny: ['Bash(refused)'] } }, 'Bash(refused)'],
    ]) {
      const short = settingsOf(opts, 1e6);
      assert.ok(short.includes(carried), `${Object.keys(opts)}: ${short}`);
      assert.equal(settingsOf(opts, 1), short, `${Object.keys(opts)}: staged`);
    }
  });
});

async function fakeBin(dir) {
  const bin = join(dir, 'fake-claude.sh');
  await writeFile(bin,
    '#!/bin/sh\n' +
    `prev=""; for a in "$@"; do printf '%s\\0' "$a" >> ${JSON.stringify(join(dir, 'argv.txt'))}; ` +
    `if [ "$prev" = "--append-system-prompt-file" ]; then cp "$a" ${JSON.stringify(join(dir, 'sp.txt'))}; echo "$a" > ${JSON.stringify(join(dir, 'sp-path.txt'))}; fi; prev="$a"; done\n` +
    `cat > ${JSON.stringify(join(dir, 'stdin.txt'))}\n` +
    `printf '%s\\n' '{"type":"result","result":"ok"}'\nexit 0\n`, 'utf8');
  await chmod(bin, 0o755);
  return bin;
}

test('runClaude end to end: over the limit the CLI receives the prompt on stdin and the files, then the staging dir is gone', POSIX_SHIM, async () => {
  const dir = await tmpDir();
  const bin = await fakeBin(dir);
  const prompt = 'task prompt\nline two — ünïcödé';
  await runClaude({ cwd: dir, bin, prompt, systemPrompt: 'agent body', permissionRules: RULES, argvInlineLimit: 50 });
  const argv = (await readFile(join(dir, 'argv.txt'), 'utf8')).split('\0').filter(Boolean);
  assert.equal(argv[0], '-p');
  assert.equal(argv[1], '--output-format', 'no prompt positional');
  assert.ok(!argv.includes(prompt) && !argv.includes('agent body'));
  assert.equal(await readFile(join(dir, 'stdin.txt'), 'utf8'), prompt, 'exact prompt bytes on stdin');
  assert.equal(await readFile(join(dir, 'sp.txt'), 'utf8'), 'agent body');
  const spPath = (await readFile(join(dir, 'sp-path.txt'), 'utf8')).trim();
  assert.ok(!existsSync(spPath), `staging dir cleaned up after close: ${spPath}`);
});

