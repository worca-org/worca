import { after, test } from 'node:test';
import assert from 'node:assert/strict';

import { createThread, appendMessage, getMessage, getThread } from '../src/core/ask/store.mjs';
import { createAskTurn } from '../src/core/ask/turn.mjs';
import { ASK_ENGINES } from '../src/core/model-env.mjs';
import { useSandboxHome } from './helpers/source-branch-current.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);
useSandboxHome(after);

const REFUSED = async () => ({ refusal: 'this program cannot be locked down' });
const LIMITS = { maxTurns: 2, maxBudgetUsd: null };
const RESULT = { type: 'result', text: 'Answer', isError: false, usage: { input_tokens: 10, output_tokens: 5 }, costUsd: 0.01 };

async function reply(engine, play, { limits = LIMITS, deps = {} } = {}) {
  const thread = createThread();
  const user = appendMessage(thread.id, { role: 'user', text: 'hello' });
  const row = appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
  const starts = [];
  const ready = Object.fromEntries(['AskSupport', 'SelfTest', 'Preflight'].map((step) => [`${engine}${step}`, async () => ({})]));
  const runClaudeImpl = async (o) => {
    starts.push(o);
    o.onEvent({ type: 'session', sessionId: `${engine}:s-1`, init: true });
    o.onEvent({ type: 'session', sessionId: `${engine}:s-1` });
    await play({ ...o, call: (id, name) => o.onEvent({ type: 'tool', parentId: null, calls: [{ name, input: {}, toolUseId: id }] }), stopped: () => o.signal.aborted });
    if (o.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return { text: 'Answer', exitCode: 0 };
  };
  await createAskTurn({
    threadId: thread.id, assistantMessageId: row.id, userMessageId: user.id, prompt: 'P', systemPrompt: 'S', restoredPrompt: 'R',
    model: 'some-provider/some-model', effort: 'low', engine, firstTurn: false, firstText: 'hello',
    deps: { onFrame: () => {}, generateTitle: async () => '', memoryMount: async () => null, askLimits: () => limits, [`${engine}Lockdown`]: () => ['--locked'], ...ready, ...deps, runClaudeImpl },
  }).run();
  return { starts, row: getMessage(row.id), thread: getThread(thread.id) };
}
const answers = ({ onEvent }) => {
  onEvent({ type: 'text', text: 'Answer', parentId: null, from: 'assistant', blocks: ['Answer'], messageId: 'm1' });
  onEvent(RESULT);
};

test('a chat on any engine but Claude starts only when it can be locked down, ends at a foreign tool and keeps the limits', async () => {
  const engines = ASK_ENGINES.filter((e) => e !== 'claude');
  assert.ok(engines.length > 0);
  for (const engine of engines) {
    const good = await reply(engine, answers);
    assert.deepEqual([good.row.status, good.row.text, good.thread.sessionId, good.starts.length], ['done', 'Answer', `${engine}:s-1`, 1]);
    assert.deepEqual([good.starts[0].engine, good.starts[0].askLockdown, good.starts[0].sandbox], [engine, true, 'read-only']);

    for (const [why, over] of [
      ['no lockdown at all', { deps: { [`${engine}Lockdown`]: () => null } }],
      ['the program lacks a switch', { deps: { [`${engine}AskSupport`]: REFUSED } }],
      ['its own test found a foreign tool', { deps: { [`${engine}SelfTest`]: REFUSED } }],
      ['the test itself broke', { deps: { [`${engine}SelfTest`]: async () => { throw new Error('no answer'); } } }],
      ['a cost limit and no price', { limits: { maxTurns: 2, maxBudgetUsd: 1 }, deps: { chatModelRates: () => null } }],
    ]) {
      const { starts, row } = await reply(engine, answers, over);
      assert.deepEqual([starts.length, row.status], [0, 'error'], `${engine}: ${why}`);
    }

    for (const tool of ['Bash', 'Edit', 'mcp__elsewhere__run']) {
      let stopped = false;
      const { row } = await reply(engine, (o) => { o.call('t1', tool); stopped = o.stopped(); answers(o); });
      assert.deepEqual([stopped, row.status], [true, 'error'], `${engine}: ${tool}`);
    }

    let calls = 0;
    const capped = await reply(engine, (o) => {
      while (!o.stopped() && calls < 9) o.call(`t${calls += 1}`, 'mcp__worca__list_runs');
      o.onEvent({ ...RESULT, subtype: 'error_during_execution', isError: true, costUsd: 0.02 });
    });
    assert.deepEqual([calls, capped.row.status, capped.row.costUsd], [LIMITS.maxTurns + 1, 'stopped', 0.02], `${engine}: past the turn limit`);

    const dear = await reply(engine, (o) => { answers({ onEvent: (e) => o.onEvent(e === RESULT ? { ...e, costUsd: 0.75 } : e) }); }, { limits: { maxTurns: 40, maxBudgetUsd: 0.5 }, deps: { chatModelRates: () => ({ input: 1, output: 1 }) } });
    assert.deepEqual([dear.row.status, dear.row.costUsd], ['stopped', 0.75], `${engine}: over the cost limit`);
  }
});
