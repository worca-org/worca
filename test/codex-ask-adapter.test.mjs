import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODEX_DEFAULT_MODEL, runCodexProcess, estimateCodexCostUsd } from '../src/core/engines/codex.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { fakeCodex } from './helpers/fake-codex.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = process.platform === 'win32' ? { skip: 'POSIX fake bin' } : {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-codex-ask-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('runCodexProcess: a pipeline spawn attaches its stdio servers, fills ${VAR} refs from the spawn env, redacts the secrets, skips remote ones', POSIX, async () => {
  const dir = tmp();
  const fake = fakeCodex(dir, 'answer tok-SECRET');
  const cfg = join(dir, 'mcp.json');
  writeFileSync(cfg, JSON.stringify({ mcpServers: {
    pg: { type: 'stdio', command: process.execPath, args: ['/launch.mjs', '--copy', 'pg'], env: { MCPCHILD_PGPASS: '${MCPSECRET_PG}', PLAIN: 'x' } },
    web: { type: 'http', url: 'https://mcp.example/' },
  } }));
  const events = [];
  const res = await runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', mcpConfigPath: cfg, spawnEnv: { MCPSECRET_PG: 'tok-SECRET' },
    redactValues: ['tok-SECRET'], onEvent: (e) => events.push(e), usageDir: dir });
  const args = fake.args();
  assert.ok(args.includes('mcp_servers.pg.required=true'));
  assert.equal(args.some((a) => a.startsWith('mcp_servers.web.')), false, 'codex takes stdio servers only');
  assert.ok(events.some((e) => e.type === 'stderr' && /\bweb$/.test(e.text)), 'the server left out is named');
  assert.equal(args.join(' ').includes('tok-SECRET'), false, 'values never ride argv');
  assert.equal(fake.env().MCPCHILD_PGPASS, 'tok-SECRET', 'the reference is filled from the spawn env');
  assert.equal(fake.env().MCPSECRET_PG, undefined, 'the secret reaches codex only through the reference');
  assert.equal(res.text.includes('tok-SECRET'), false, 'the reply is redacted');
  assert.equal(JSON.stringify(events).includes('tok-SECRET'), false, 'so is every event');
});

const CAPPED = '00000000-0000-4000-8000-0000000000ae';
const tokenCount = (input, output, cached = 0) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count',
  info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0 } } } });
function codexHomeWithRollout(lines) {
  const home = tmp();
  const d = join(home, 'sessions', '2026', '10', '08');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, `rollout-2026-10-08T10-00-00-${CAPPED}.jsonl`), [JSON.stringify({ type: 'session_meta' }), ...lines].join('\n') + '\n');
  return home;
}
async function withCodexHome(home, fn) {
  const prev = process.env.CODEX_HOME; process.env.CODEX_HOME = home;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prev; }
}
const cmd = (id) => [
  { type: 'item.started', item: { id, type: 'command_execution', command: 'ls', aggregated_output: '', exit_code: null, status: 'in_progress' } },
  { type: 'item.completed', item: { id, type: 'command_execution', command: 'ls', aggregated_output: '', exit_code: 0, status: 'completed' } },
];

useTempHome(after, 'worca-codex-limits-');

test('runCodexProcess: a capped turn books what it spent (from the session file) and stores it for the next resume', POSIX, async () => {
  const home = codexHomeWithRollout([tokenCount(5000, 100)]);
  const lines = [{ type: 'thread.started', thread_id: CAPPED }, { type: 'turn.started' }, ...cmd('i1'), ...cmd('i2')];
  const dir = tmp();
  const fake = fakeCodex(dir, null, { lines });
  const events = [];
  await withCodexHome(home, () => assert.rejects(runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', maxTurns: 1, usageDir: dir, onEvent: (e) => events.push(e) }),
    (e) => e.turnCap === true));
  const result = events.find((e) => e.type === 'result');
  assert.ok(result, 'the stopped turn is booked');
  assert.equal(result.isError, true);
  assert.equal(result.usage.input_tokens, 5000);
  assert.equal(result.costUsd, estimateCodexCostUsd(CODEX_DEFAULT_MODEL, { input: 5000, cached: 0, output: 100 }));
  assert.equal(JSON.parse(readFileSync(join(dir, `${CAPPED}.json`), 'utf8')).input, 5000, 'the next resume is charged only its own turn');
  await withCodexHome(codexHomeWithRollout([tokenCount(5000, 100), tokenCount(8000, 160)]), () => assert.rejects(
    runCodexProcess({ cwd: dir, bin: fake.bin, prompt: 'P', maxTurns: 1, usageDir: dir, resumeSessionId: `codex:${CAPPED}` }), (e) => e.turnCap === true));
  assert.equal(JSON.parse(readFileSync(join(dir, `${CAPPED}.json`), 'utf8')).input, 8000, 'what a resumed turn spent before it was cut off is not charged again');
});
