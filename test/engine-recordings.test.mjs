import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createClaudeNormalizer } from '../src/core/engines/claude-events.mjs';
import { createCodexNormalizer } from '../src/core/engines/codex.mjs';
import { createCopilotNormalizer } from '../src/core/engines/copilot.mjs';
import { createCursorNormalizer } from '../src/core/engines/cursor.mjs';
import { isNormalized } from '../src/core/engines/events.mjs';
import { createGeminiNormalizer } from '../src/core/engines/gemini.mjs';
import { createGooseNormalizer } from '../src/core/engines/goose.mjs';
import { listEngines } from '../src/core/engines/index.mjs';
import { createOpencodeNormalizer } from '../src/core/engines/opencode.mjs';
import { createQwenNormalizer } from '../src/core/engines/qwen.mjs';
import { limitResetAt } from '../src/core/recoverable-error.mjs';
import { checkRows } from './helpers/rows.mjs';

const recording = (path) => readFileSync(new URL(`./fixtures/${path}.jsonl`, import.meta.url), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

function claudeReader() {
  const normalize = createClaudeNormalizer();
  return { push: (raw) => normalize({ type: raw.type, raw }), finish: () => ({}) };
}

function replay(reader, frames) {
  const events = [...frames.flatMap((frame) => reader.push(frame) ?? []), ...(reader.end?.() ?? [])];
  const final = reader.finish() ?? {};
  const result = events.findLast((e) => e.type === 'result') ?? {};
  const usage = result.usage ?? final.usage;
  return {
    unknown: events.filter((e) => !isNormalized(e)),
    session: events.find((e) => e.type === 'session')?.sessionId ?? final.sessionId,
    tools: events.filter((e) => e.type === 'tool').flatMap((e) => e.calls.map(({ name, input }) => [name, input.command ?? input.file_path ?? input.text ?? input.description ?? null])),
    failed: events.filter((e) => e.type === 'toolResult').flatMap((e) => e.results.map((r) => r.isError)),
    text: final.text ?? result.text,
    tokens: usage ? [usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens ?? 0, usage.cache_creation_input_tokens ?? 0] : null,
    cost: result.costUsd ?? final.costUsd ?? null,
  };
}

const agyStep = (step_index, state, tool_name, parameters, rest) => ({ event: 'step_update', step_update: { step_index, state, step_type: 'tool', tool_name, tool_info: { name: tool_name, parameters, ...rest } } });
const AGY = [
  { event: 'init', conversation_id: 'abc-123', init: { model: 'gemini-4-neon-high' } },
  { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Let me check.' } },
  agyStep(2, 'ACTIVE', 'read_file', { Path: 'package.json' }), agyStep(2, 'DONE', 'read_file', { Path: 'package.json' }, { output: 'ok' }),
  agyStep(3, 'ACTIVE', 'run_command', { CommandLine: 'git push' }), agyStep(3, 'ERROR', 'run_command', {}, { error: { type: 'TOOL_ERROR', message: 'Permission denied' } }),
  agyStep(4, 'ACTIVE', 'call_mcp_tool', { ServerName: 'pg', ToolName: 'query' }), agyStep(4, 'ERROR', 'call_mcp_tool', {}, { error: 'denied' }),
  { event: 'result', result: { status: 'SUCCESS', response: 'Let me check.', usage: { input_tokens: 278, cache_read_tokens: 30214, output_tokens: 50, thinking_tokens: 20, total_tokens: 328 } } },
];

const RECORDED = [
  ['claude, a sub-agent', claudeReader(), recording('ask/task-subagent'), { session: '00000000-0000-4000-8000-000000000001', tools: [['Agent', 'count runs'], ['mcp__worca__list_runs', null]], failed: [false, false],
    text: '1', tokens: [20, 343, 22686, 465], cost: 0.013721500000000001 }],
  ['codex', createCodexNormalizer({ unpriced: true }), recording('codex/exec-command'), { session: 'codex:00000000-0000-4000-8000-000000000001', tools: [['Bash', "/bin/zsh -lc 'cat a.txt'"]], failed: [false],
    text: 'I’ll read the file and return only its contents.\nhello', tokens: [6557, 139, 28544, 0], cost: null }],
  ['copilot', createCopilotNormalizer(), recording('copilot/tools'), { session: '8a87a015-d4f8-409b-827a-5dde6914b26e', tools: [['Bash', 'cat a.txt'], ['Read', '/repo/a.txt'], ['Bash', 'exit 3'], ['mcp__probe__echo_env', null]],
    failed: [false, false, true, false], text: 'Looking.\nDone: hello', tokens: null, cost: null }],
  ['cursor', createCursorNormalizer(), recording('cursor/shell-and-write'), { session: 'cursor:00000000-0000-4000-8000-0000000000c1', tools: [['Bash', 'cat a.txt'], ['Write', 'b.txt']], failed: [false, false],
    text: 'Reading a.txt first.\nDone: b.txt holds hello.', tokens: null, cost: null }],
  ['gemini', createGeminiNormalizer({ cwd: '/proj' }), AGY, { session: 'gemini:abc-123', tools: [['Read', '/proj/package.json'], ['Bash', 'git push'], ['mcp__pg__query', null]], failed: [false, true, true],
    text: 'Let me check.', tokens: [278, 50, 30214, 0], cost: null }],
  ['goose', createGooseNormalizer({ sessionName: 'worca-1' }), recording('goose/shell-streamed-text'), { session: 'goose:worca-1', tools: [['Bash', "cat a.txt | tr '\\n' ' '"]], failed: [false],
    text: 'The contents of a.txt are: "hello world"', tokens: [2516, 92, 0, 0], cost: 0.0009848 }],
  ['opencode 1', createOpencodeNormalizer(), recording('opencode/shell-and-write'), { session: 'opencode:ses_ee2d0a8afffeylFcD9eRqk9ykh', tools: [['Bash', 'echo hello-from-shell'], ['Write', '/tmp/oc-spike/proj/note.txt']], failed: [false, false],
    text: 'DONE', tokens: [8005, 147, 7872, 0], cost: 0 }],
  ['opencode 2', createOpencodeNormalizer(), recording('opencode/v2-bash-and-text'), { session: 'opencode:ses_e072c9ea4ffehflU3w08DSuwbV', tools: [['Bash', 'echo hello-from-opencode-2']], failed: [false],
    text: 'DONE', tokens: [8, 6, 0, 0], cost: 0 }],
  ['qwen', createQwenNormalizer(), recording('qwen/shell-write-mcp-failed-read'), { session: 'qwen:770028c8-8abc-4f25-966c-6cec32225a06',
    tools: [['Bash', 'cat a.txt'], ['Write', '/tmp/spike/proj/b.txt'], ['tool_search', null], ['mcp__spike__echo', 'ping'], ['Read', '/tmp/spike/proj/missing.txt']], failed: [false, false, false, false, true],
    text: 'DONE', tokens: [125068, 344, 79180, 0], cost: null }],
];

test('a usage limit of Claude ends at the time Claude names, in milliseconds', () => {
  const normalize = createClaudeNormalizer();
  const at = 1_790_000_000;
  const raw = (rate_limit_info) => normalize({ type: 'rate_limit_event', raw: { type: 'rate_limit_event', rate_limit_info } });
  assert.deepEqual([raw({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: at }), raw({ unifiedWindows: { seven_day: { utilization: 0.9, resetsAt: at } } })].map(([e]) => e.windows),
    [[{ window: 'five_hour', utilization: 0.4, resetsAt: at * 1000 }], [{ window: 'seven_day', utilization: 0.9, resetsAt: at * 1000 }]]);
});

test('the recorded output of each engine gives the same kinds of events: session, text, tools in Claude\'s names, results, usage, final reply', () => checkRows(
  RECORDED.map(([name, reader, frames, want]) => ({ name, run: () => assert.deepEqual(replay(reader, frames), { unknown: [], ...want }) }))));

const failure = (reader, path) => { recording(path).forEach((frame) => reader.push(frame)); reader.end?.(); const final = reader.finish(); return { ...final, message: final.error }; };
const HOUR = 3_600_000;
const EVERY_ENGINE = [['429 insufficient_quota', 'quota'], ['503 Service Unavailable', 'network'], ['request timed out', 'network'], ['429 Too Many Requests', 'rate_limit'], ['something odd', null]];
const OWN_FAILURES = {
  claude: [["You've hit your session limit · resets 6pm (Europe/Sofia)", 'usage_limit', 3 * HOUR], ['API Error: 529 Overloaded', 'rate_limit'], ['Your credit balance is too low', 'quota'],
    ['API Error: Connection closed mid-response.', 'network'], ['API Error: 401 authentication_error', 'auth'], ['API Error: 403 No access to this model: claude-opus-5-5', 'model']],
  codex: [["You've hit your usage limit. Try again at 6pm", 'usage_limit', 6 * HOUR], ['stream error: unexpected EOF', 'network'], [failure(createCodexNormalizer(), 'codex/signed-out'), 'auth'],
    ['403 The model `gpt-9` does not exist or you do not have access to it', 'model']],
  copilot: [['You have exceeded your premium request allowance', 'usage_limit'], ['getaddrinfo ENOTFOUND api.githubcopilot.com', 'network'], [failure(createCopilotNormalizer(), 'copilot/auth-error'), 'auth']],
  cursor: [[failure(createCursorNormalizer(), 'cursor/error-result'), 'usage_limit', 5 * HOUR], ['Authentication required. Please run cursor-agent login', 'auth']],
  gemini: [['Individual quota reached. Resets in 3h0m7s', 'usage_limit', 3 * HOUR + 7000], ['RESOURCE_EXHAUSTED: Servers are overloaded', 'rate_limit'], ["Your organization's prepaid balance is insufficient", 'quota'],
    ['Not logged in; run agy login', 'auth'], ['invalid model selection (--model "foo"): model foo is not recognized as a known model', 'model']],
  goose: [['Ran into this error: Rate limit exceeded', 'rate_limit'], ['Ran into this error: Credits exhausted', 'quota'], ['error sending request for url', 'network'],
    [failure(createGooseNormalizer({ sessionName: 's' }), 'goose/provider-error-auth'), 'auth'], [failure(createGooseNormalizer({ sessionName: 's' }), 'goose/provider-error-model'), null]],
  opencode: [['You have reached your usage limit, resets at 5pm', 'usage_limit', 5 * HOUR], [failure(createOpencodeNormalizer(), 'opencode/error-auth'), 'auth'], [failure(createOpencodeNormalizer(), 'opencode/v2-error-no-route'), null],
    [{ type: 'provider.quota', message: 'x' }, 'quota'], [{ type: 'provider.rate-limit', message: 'x' }, 'rate_limit'], [{ type: 'provider.transport', message: 'x' }, 'network']],
  qwen: [['You have reached the daily limit', 'usage_limit'], ['RESOURCE_EXHAUSTED', 'rate_limit'], [failure(createQwenNormalizer(), 'qwen/signed-out'), 'auth'], [failure(createQwenNormalizer(), 'qwen/api-key-invalid'), 'auth']],
};

test('each engine\'s own failure texts land in the class that pauses, waits, tries again or fails', () => {
  const now = Date.UTC(2026, 6, 1, 12);
  return checkRows(listEngines().filter(({ name }) => name !== 'mock').flatMap(({ name, classifyError }) => [...EVERY_ENGINE, ...OWN_FAILURES[name]].map(([err, want, resetsIn]) => ({
    name: `${name}: ${err.message ?? err}`.slice(0, 90),
    run: () => assert.deepEqual([classifyError(err), resetsIn && limitResetAt(err, { now, tz: 'UTC' }) - now], [want, resetsIn]),
  }))));
});
