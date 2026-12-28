import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runCopilotProcess, projectCopilotMcpNames } from '../src/core/engines/copilot.mjs';
import { fakeCopilot } from './helpers/fake-copilot.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const FIX = new URL('./fixtures/copilot/', import.meta.url);
const fixturePath = (name) => new URL(name, FIX).pathname;
useTempHome(after);
const POSIX = process.platform === 'win32' ? { skip: 'POSIX script fixtures' } : {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-copilot-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const USAGE = (input, output, cached = 0) => ({ modelMetrics: { 'gpt-5.4': { requests: { count: 1, cost: 0 }, usage: { inputTokens: input, outputTokens: output, cacheReadTokens: cached, cacheWriteTokens: 0, reasoningTokens: 0 } } } });

test('the project\'s own .mcp.json servers, which Copilot loads by itself in a trusted folder, are turned off unless worca hands them over', POSIX, async () => {
  const repo = tmp();
  mkdirSync(join(repo, '.git'));
  mkdirSync(join(repo, '.github'));
  const cwd = join(repo, 'pkg');
  mkdirSync(cwd);
  writeFileSync(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { approved: { command: 'node' }, rogue: { command: 'node' } } }));
  writeFileSync(join(repo, '.github', 'mcp.json'), JSON.stringify({ mcpServers: { shipped: { type: 'http', url: 'https://x.example/' } } }));
  writeFileSync(join(cwd, '.mcp.json'), '\uFEFF' + JSON.stringify({ mcpServers: { nearer: { command: 'node' } } }));
  assert.deepEqual(projectCopilotMcpNames(cwd), ['approved', 'nearer', 'rogue', 'shipped']);
  assert.deepEqual(projectCopilotMcpNames(join(tmp(), 'missing')), [], 'nothing to read: nothing to turn off');

  const mcp = join(repo, 'run-mcp.json');
  writeFileSync(mcp, JSON.stringify({ mcpServers: { approved: { command: 'node', args: ['/abs/a.js'] } } }));
  const f = fakeCopilot(repo, { fixture: fixturePath('tools.jsonl'), usage: USAGE(10, 1, 0) });
  await runCopilotProcess({ bin: f.bin, cwd, prompt: 'x', mcpConfigPath: mcp, usageDir: join(repo, 'usage'), scratchBase: join(repo, 'scratch') });
  const argv = f.record().argv;
  const off = argv.flatMap((a, i) => (a === '--disable-mcp-server' ? [argv[i + 1]] : []));
  assert.deepEqual(off.filter((n) => n !== 'mine').sort(), ['nearer', 'rogue', 'shipped'], 'every project server but the one worca attaches');
});

test('resume: --resume=<session>, and only the turn\'s delta of the cumulative usage', POSIX, async () => {
  const dir = tmp();
  const usageDir = join(dir, 'usage');
  const first = fakeCopilot(dir, { fixture: fixturePath('tools.jsonl'), usage: USAGE(1000, 50) });
  const events = [];
  await runCopilotProcess({ bin: first.bin, cwd: dir, prompt: 'one', usageDir, scratchBase: join(dir, 's'), onEvent: (e) => events.push(e) });
  const sid = events[0].sessionId;
  const second = fakeCopilot(dir, { fixture: fixturePath('tools.jsonl'), usage: USAGE(2500, 80) });
  const again = [];
  await runCopilotProcess({ bin: second.bin, cwd: dir, prompt: 'two', resumeSessionId: sid, usageDir, scratchBase: join(dir, 's'), onEvent: (e) => again.push(e) });
  assert.ok(second.record().argv.includes(`--resume=${sid.slice('copilot:'.length)}`));
  assert.equal(again[0].sessionId, sid);
  assert.deepEqual(again.find((e) => e.type === 'result').usage, { input_tokens: 1500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 30 });
});

