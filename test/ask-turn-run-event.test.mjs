import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createAskTurn } from '../src/core/ask/turn.mjs';
import { createThread, appendMessage, getMessage } from '../src/core/ask/store.mjs';
import { RUN_EVENT_LIMITS, RUN_EVENT_PARENT_REFUSED } from '../src/core/ask/run-events.mjs';

useTempHome(after);

const RESULT = (over = {}) => ({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.05,
  usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  modelUsage: {}, duration_ms: 40, num_turns: 1, session_id: 'sess-1', permission_denials: [], ...over });
const push = (onEvent, raw) => onEvent({ type: raw.type, raw });
const callTool = (onEvent, n, name, input, content) => {
  push(onEvent, { type: 'assistant', parent_tool_use_id: null, message: { id: `msg_${n}`, content: [{ type: 'tool_use', id: `toolu_${n}`, name, input }] } });
  push(onEvent, { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content }] } });
};

async function runWith({ deps = {}, calls = [], ...over } = {}) {
  const thread = createThread();
  const user = appendMessage(thread.id, { role: 'user', text: 'hello there' });
  const asst = appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
  let spawn = null;
  const turn = createAskTurn({
    threadId: thread.id, assistantMessageId: asst.id, userMessageId: user.id,
    prompt: 'P', systemPrompt: 'SYS', restoredPrompt: 'R', model: 'claude-opus-5-5', effort: 'high',
    resumeSessionId: null, firstTurn: false, firstText: 'hello there', deterministicTitle: null, mock: null, attachmentNames: {},
    ...over,
    deps: {
      onFrame: () => {}, onOutOfTurn: () => {}, generateTitle: async () => '', failedBecauseSignedOut: async () => false,
      askLimits: () => ({ maxTurns: 400, maxBudgetUsd: null }),
      ...deps,
      runClaudeImpl: async (opts) => {
        spawn = opts;
        calls.forEach((c, i) => callTool(opts.onEvent, i + 1, ...c));
        for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
        push(opts.onEvent, RESULT());
        return { text: '', exitCode: 0 };
      },
    },
  });
  await turn.run();
  return { spawn, blocks: (getMessage(asst.id).blocks || []).filter((b) => b.kind === 'card' || b.kind === 'notice') };
}

const asked = (kind) => JSON.stringify({ ok: true, requested: { kind, runId: 'aaaa0001' } });
const WOKEN = { turnOrigin: 'run-event', limitsCap: RUN_EVENT_LIMITS };

test('a reply that a run woke never pauses, resumes or stops a run, and says so', async () => {
  const seen = [];
  const { blocks } = await runWith({ ...WOKEN, deps: { chatAction: async (req) => { seen.push(req); return { ok: true, block: { state: 'applied', card: { type: 'receipt' } } }; } },
    calls: [['mcp__worca__pause_run', { runId: 'aaaa0001' }, asked('pause')]] });
  assert.deepEqual(seen, [], 'never applied');
  assert.deepEqual(blocks.map((b) => b.kind), ['notice']);
  for (const name of RUN_EVENT_PARENT_REFUSED) {
    const r = await runWith({ ...WOKEN, deps: { chatAction: async (req) => { seen.push(req); return { ok: true, block: { state: 'applied', card: { type: 'receipt' } } }; } },
      calls: [[`mcp__worca__${name}`, { runId: 'aaaa0001' }, asked(name)]] });
    assert.deepEqual(r.blocks.map((b) => b.kind), ['notice'], name);
  }
  assert.deepEqual(seen, [], 'none of the four reached chatAction');
  const stop = await runWith({ ...WOKEN, deps: { chatAction: async (req) => { seen.push(req); return { ok: true, block: { state: 'proposed', card: { type: 'run-stop' } } }; } },
    calls: [['mcp__worca__propose_stop_run', { runId: 'aaaa0001' }, asked('stop')]] });
  assert.deepEqual(stop.blocks.map((b) => [b.kind, b.state]), [['card', 'proposed']], 'a card the turn proposes still lands');
});
