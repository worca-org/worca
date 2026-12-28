import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { useTempHome } from './helpers/temp-home.mjs';
import { NO_REAL_CLAUDE_SIGN_IN_CHECK } from './helpers/no-real-claude-sign-in.mjs';
import { getDb } from '../src/core/db.mjs';
import { createAskTurn } from '../src/core/ask/turn.mjs';
import { createThread, appendMessage, getMessage, getThread, updateThread, deleteThread, addThreadTotals, setThreadTitle } from '../src/core/ask/store.mjs';

useTempHome(after);

const RESULT = (over = {}) => ({
  type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.05,
  usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  modelUsage: {}, duration_ms: 40, num_turns: 1, session_id: 'sess-1', permission_denials: [], ...over,
});
const push = (onEvent, raw) => onEvent({ type: raw.type, raw });
const say = (onEvent, id, text) => {
  push(onEvent, { type: 'assistant', message: { id, content: [{ type: 'text', text }] }, parent_tool_use_id: null });
};
const waitAbort = (signal) => new Promise((r) => {
  if (signal.aborted) return r();
  signal.addEventListener('abort', r, { once: true });
});

const clearAskLedger = () => getDb().exec('DELETE FROM ask_cost_ledger');

function seed() {
  const thread = createThread();
  const user = appendMessage(thread.id, { role: 'user', text: 'hello there' });
  const asst = appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
  return { thread, user, asst };
}

function makeTurn({ thread, user, asst }, over = {}, deps = {}) {
  const frames = [];
  const outOfTurn = [];
  const turn = createAskTurn({
    threadId: thread.id, assistantMessageId: asst.id, userMessageId: user.id,
    prompt: 'PROMPT-1', systemPrompt: 'SYS', restoredPrompt: 'RESTORED-1',
    model: 'claude-opus-5-5', effort: 'high',
    resumeSessionId: null, firstTurn: false, firstText: 'hello there', deterministicTitle: null,
    mock: null, attachmentNames: {},
    ...over,
    deps: {
      onFrame: (f) => frames.push(f),
      onOutOfTurn: (f) => outOfTurn.push(f),
      generateTitle: async () => '',
      ...NO_REAL_CLAUDE_SIGN_IN_CHECK,
      ...deps,
    },
  });
  return { turn, frames, outOfTurn };
}

test('happy path: frames ordered, session stored immediately, row + totals persisted before ask-done', async () => {
  const s = seed();
  let rowStatusAtDoneFrame = null;
  let sessionAtEvent = null;
  const { turn, frames, outOfTurn } = makeTurn(s, { firstTurn: true }, {
    generateTitle: async () => { setThreadTitle(s.thread.id, 'My own name'); return 'A generated name'; },
    runClaudeImpl: async (opts) => {
      opts.onEvent({ type: 'session', sessionId: 'sess-1' });
      sessionAtEvent = getThread(s.thread.id).sessionId;
      say(opts.onEvent, 'msg_1', 'partial answer');
      push(opts.onEvent, RESULT());
      return { text: 'partial answer', exitCode: 0 };
    },
  });
  const baseOnFrame = turn.deps.onFrame;
  turn.deps.onFrame = (f) => {
    baseOnFrame(f);
    if (f.type === 'ask-done') rowStatusAtDoneFrame = getMessage(s.asst.id).status;
  };
  const out = await turn.run();
  assert.equal(out.status, 'done');
  assert.equal(sessionAtEvent, 'sess-1', 'session id stored the moment it arrives');
  assert.equal(frames[0].type, 'ask-start');
  assert.equal(frames[0].userMessageId, s.user.id);
  assert.equal(frames.at(-1).type, 'ask-done');
  assert.equal(rowStatusAtDoneFrame, 'done', 'persist-before-broadcast');
  const row = getMessage(s.asst.id);
  assert.equal(row.status, 'done');
  assert.equal(row.text, 'partial answer');
  assert.equal(row.costUsd, 0.05);
  await turn.titlePromise;
  assert.equal(getThread(s.thread.id).title, 'My own name', 'a generated name never replaces the one a person gave meanwhile');
  assert.deepEqual(outOfTurn.filter((f) => f.type === 'ask-title'), []);
  const totals = getThread(s.thread.id).totals;
  assert.equal(totals.turns, 1);
  assert.equal(totals.costUsd, 0.05);
  const done = frames.at(-1);
  assert.equal(done.status, 'done');
  assert.deepEqual(done.threadTotals, totals);
});

test('a resumed turn books what it added to the session\'s running total, not the total', async () => {
  const thread = createThread();
  const booked = [];
  const turnOn = async (resumeSessionId, results) => {
    const user = appendMessage(thread.id, { role: 'user', text: 'q' });
    const asst = appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
    const { turn, frames } = makeTurn({ thread, user, asst }, { resumeSessionId }, {
      recordAskCost: (row) => booked.push(row.amountUsd),
      runClaudeImpl: async (opts) => {
        opts.onEvent({ type: 'session', sessionId: results[0].session_id });
        say(opts.onEvent, 'msg_1', 'answer');
        for (const r of results) push(opts.onEvent, RESULT(r));
        return { text: 'answer', exitCode: 0 };
      },
    });
    await turn.run();
    return { row: getMessage(asst.id), done: frames.find((f) => f.type === 'ask-done') };
  };
  const t1 = await turnOn(null, [{ total_cost_usd: 0.05 }]);
  assert.equal(t1.row.costUsd, 0.05, 'a fresh session: the whole total is the first turn');
  assert.deepEqual(getThread(thread.id).totals.sessionCost, { sessionId: 'sess-1', usd: 0.05 });
  const t2 = await turnOn('sess-1', [{ total_cost_usd: 0.08 }]);
  assert.equal(t2.row.costUsd, 0.03, 'the resumed turn: 0.08 − 0.05');
  assert.equal(t2.done.costUsd, 0.03);
  assert.equal(t2.done.threadTotals.costUsd, 0.08, 'the chat total equals the session total, never 0.13');
  const t3 = await turnOn('sess-1', [{ total_cost_usd: 0.1 }, { total_cost_usd: 0.12 }]);
  assert.equal(t3.row.costUsd, 0.04, 'a re-woken process adds its share, never the running total twice');
  const t4 = await turnOn(null, [{ session_id: 'sess-2', total_cost_usd: 0.02 }]);
  assert.equal(t4.row.costUsd, 0.02, 'a replaced session (resume fallback) starts from nothing');
  assert.deepEqual(booked, [0.05, 0.03, 0.04, 0.02], 'the budget ledger books the same figures');
  const totals = getThread(thread.id).totals;
  assert.equal(totals.costUsd, 0.14);
  assert.deepEqual(totals.sessionCost, { sessionId: 'sess-2', usd: 0.02 });
});

test('--max-budget-usd on a resumed session is the per-turn cap plus the session\'s booked total', async () => {
  const flagFor = async (resumeSessionId, { dead = false } = {}) => {
    const thread = createThread();
    addThreadTotals(thread.id, { costUsd: 0.55, usage: null, sessionCost: { sessionId: 'sess-1', usd: 0.55 } });
    const user = appendMessage(thread.id, { role: 'user', text: 'q' });
    const asst = appendMessage(thread.id, { role: 'assistant', text: '', status: 'streaming' });
    const flags = [];
    const { turn } = makeTurn({ thread, user, asst }, { resumeSessionId }, {
      askLimits: () => ({ maxTurns: 7, maxBudgetUsd: 0.5 }),
      runClaudeImpl: async (opts) => {
        flags.push(opts.maxBudgetUsd);
        if (dead && flags.length === 1) {
          push(opts.onEvent, RESULT({ subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, errors: [`No conversation found with session ID: ${resumeSessionId}`] }));
          throw new Error(`claude exited with code 1: No conversation found with session ID: ${resumeSessionId}`);
        }
        opts.onEvent({ type: 'session', sessionId: 'fresh-sid' });
        say(opts.onEvent, 'msg_1', 'answer');
        push(opts.onEvent, RESULT({ session_id: 'fresh-sid', total_cost_usd: 0.01 }));
        return { text: 'answer', exitCode: 0 };
      },
    });
    await turn.run();
    return flags;
  };
  assert.deepEqual(await flagFor('sess-1'), [1.05], 'the resumed session restores 0.55: the turn still gets its 0.5');
  assert.deepEqual(await flagFor('sess-1', { dead: true }), [1.05, 0.5], 'the resume-fallback retry runs a fresh session: the raw cap');
  assert.deepEqual(await flagFor('sess-other'), [0.5], 'a session the baseline does not belong to: the raw cap');
  assert.deepEqual(await flagFor(null), [0.5], 'a new session: the raw cap');
});

test('a lost session is tried once more from the stored history; when that fails too, the session is dropped and the reply is an error', async () => {
  await checkRows([
    { name: 'the second try starts a new session from the history', run: async () => {
      const s = seed();
      const calls = [];
      const { turn, frames } = makeTurn(s, { resumeSessionId: 'dead-sid' }, {
        runClaudeImpl: async (opts) => {
          calls.push({ resume: opts.resumeSessionId, prompt: opts.prompt });
          if (calls.length === 1) {
            push(opts.onEvent, RESULT({ subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, errors: ['No conversation found with session ID: dead-sid'] }));
            throw new Error('claude exited with code 1: No conversation found with session ID: dead-sid');
          }
          opts.onEvent({ type: 'session', sessionId: 'fresh-sid' });
          say(opts.onEvent, 'msg_2', 'restored answer');
          push(opts.onEvent, RESULT({ session_id: 'fresh-sid' }));
          return { text: 'restored answer', exitCode: 0 };
        },
      });
      const out = await turn.run();
      assert.equal(out.status, 'done');
      assert.equal(calls.length, 2);
      assert.equal(calls[0].resume, 'dead-sid');
      assert.equal(calls[0].prompt, 'PROMPT-1');
      assert.equal(calls[1].resume, undefined, 'retry drops --resume');
      assert.equal(calls[1].prompt, 'RESTORED-1', 'retry uses the prebuilt restored prompt');
      assert.equal(getThread(s.thread.id).sessionId, 'fresh-sid');
      const blocks = getMessage(s.asst.id).blocks;
      assert.ok(blocks.some((b) => b.kind === 'notice'));
      assert.equal(frames.at(-1).type, 'ask-done');
    } },
    { name: 'retry also fails: session cleared, ask-error with the runner message + errorClass', run: async () => {
      const s = seed();
      updateThread(s.thread.id, { sessionId: 'dead-sid' });
      let n = 0;
      const { turn, frames } = makeTurn(s, { resumeSessionId: 'dead-sid' }, {
        runClaudeImpl: async (opts) => {
          n += 1;
          if (n === 1) throw new Error('claude exited with code 1: no stderr');
          throw Object.assign(new Error('claude exited with code 1: auth'), { errorClass: 'auth' });
        },
      });
      await turn.run();
      assert.equal(n, 2);
      assert.equal(getThread(s.thread.id).sessionId, null);
      const last = frames.at(-1);
      assert.equal(last.type, 'ask-error');
      assert.equal(last.errorClass, 'auth');
      assert.equal(last.code, undefined, 'a generic auth failure is not the CLI sign-in');
    } },
  ]);
});

test('done turn appends one ask_cost_ledger row that survives thread deletion', async () => {
  clearAskLedger();
  const s = seed();
  const { turn } = makeTurn(s, {}, {
    runClaudeImpl: async ({ onEvent }) => {
      say(onEvent, 'm1', 'answer');
      push(onEvent, RESULT({ usage: { input_tokens: 10, output_tokens: 20,
        cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } }));
      return { text: '', exitCode: 0 };
    },
  });
  const baseOnFrame = turn.deps.onFrame;
  let ledgerAtDoneFrame = null;
  turn.deps.onFrame = (f) => { baseOnFrame(f);
    if (f.type === 'ask-done') ledgerAtDoneFrame = getDb().prepare('SELECT COUNT(*) AS n FROM ask_cost_ledger').get().n; };
  await turn.run();
  const rows = getDb().prepare('SELECT * FROM ask_cost_ledger ORDER BY id').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].thread_id, s.thread.id);
  assert.equal(rows[0].message_id, s.asst.id);
  assert.equal(rows[0].amount_usd, 0.05);
  assert.equal(rows[0].tokens, 37, '10 + 20 + 3 + 4 — cache fields count (D11)');
  assert.equal(rows[0].model, 'claude-opus-5-5');
  assert.equal(typeof rows[0].ts, 'number');
  assert.equal(ledgerAtDoneFrame, 1, 'row committed before the ask-done broadcast (D12 reads fresh data)');
  deleteThread(s.thread.id);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM ask_cost_ledger').get().n, 1,
    'FK-free: the row survives the thread delete (D1)');
});

test('ledger: a turn with no result writes no row; an error turn that saw a result still records the spend', async () => {
  await checkRows([
    { name: 'a turn that ends before a result leaves no ledger row', run: async () => {
      clearAskLedger();
      const s = seed();
      const { turn } = makeTurn(s, {}, {
        runClaudeImpl: async ({ signal, onEvent }) => {
          say(onEvent, 'm1', 'partial');
          await waitAbort(signal);
          const err = new Error('aborted'); err.name = 'AbortError'; throw err;
        },
      });
      const p = turn.run();
      setImmediate(() => { turn.stop(); });
      await p;
      assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM ask_cost_ledger').get().n, 0,
        'costUsd null (no result frame) writes nothing (D2)');
    } },
    { name: 'error turn that saw a result still records the spend (money was spent)', run: async () => {
      clearAskLedger();
      const s = seed();
      const { turn } = makeTurn(s, {}, {
        runClaudeImpl: async ({ onEvent }) => {
          say(onEvent, 'm1', 'partial');
          push(onEvent, RESULT());
          throw Object.assign(new Error('claude exited with code 1: boom'), { errorClass: 'api' });
        },
      });
      const out = await turn.run();
      assert.equal(out.status, 'error');
      const rows = getDb().prepare('SELECT amount_usd FROM ask_cost_ledger').all();
      assert.equal(rows.length, 1, 'an error turn with a result frame is still spend (D2/D3)');
      assert.equal(rows[0].amount_usd, 0.05);
    } },
    { name: 'what a tool of the reply spent on a model of its own is booked with the reply, a failed tool too', run: async () => {
      clearAskLedger();
      const s = seed();
      const propose = (onEvent, id, content) => {
        push(onEvent, { type: 'assistant', parent_tool_use_id: null, message: { id: `m_${id}`, content: [{ type: 'tool_use', id, name: 'mcp__worca__propose_workflow', input: { task: 't' } }] } });
        push(onEvent, { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(content) }] } });
      };
      const { turn } = makeTurn(s, {}, {
        runClaudeImpl: async ({ onEvent }) => {
          propose(onEvent, 'toolu_1', { ok: false, error: 'no shape', costUsd: 0.2 });
          await new Promise((r) => setImmediate(r));
          push(onEvent, RESULT());
          return { text: '', exitCode: 0 };
        },
      });
      await turn.run();
      assert.deepEqual([getMessage(s.asst.id).costUsd, getThread(s.thread.id).totals.costUsd, getDb().prepare('SELECT amount_usd FROM ask_cost_ledger').all().map((r) => r.amount_usd)], [0.25, 0.25, [0.25]]);
    } },
  ]);
});

test('every spawn of a relayed turn runs as the agent user, the retry after a lost session too', async () => {
  const asAgent = [];
  const { turn } = makeTurn(seed(), { resumeSessionId: 'dead-sid' }, {
    agentRelay: () => ({ url: 'http://127.0.0.1:1/api/ask/relay', token: 't', dispose: () => {} }),
    runClaudeImpl: async (opts) => {
      asAgent.push(opts.asAgent);
      if (asAgent.length === 1) throw new Error('claude exited with code 1: No conversation found with session ID: dead-sid');
      push(opts.onEvent, RESULT());
      return { text: '', exitCode: 0 };
    },
  });
  await turn.run();
  assert.deepEqual(asAgent, [true, true]);
});

test('a pre-made relay MCP config (a file or a link) is never written into, and the turn never spawns', { skip: process.platform === 'win32' ? 'POSIX links' : false }, async () => {
  const { worcaHome } = await import('../src/core/projects.mjs');
  const { mkdirSync, writeFileSync, symlinkSync } = await import('node:fs');
  const scratch = join(worcaHome(), 'tmp', 'ask');
  mkdirSync(scratch, { recursive: true });
  for (const plant of ['file', 'link']) {
    const s = seed();
    const target = join(scratch, `mcp-${s.asst.id}.json`);
    const aimed = join(scratch, `aimed-${s.asst.id}.json`);
    writeFileSync(aimed, 'PLANTED');
    if (plant === 'file') writeFileSync(target, 'PLANTED'); else symlinkSync(aimed, target);
    let spawned = false; const claimed = [];
    const { turn } = makeTurn(s, {}, {
      claimAgentFile: (p) => claimed.push(p),
      agentRelay: () => ({ url: 'http://127.0.0.1:1/api/ask/relay', token: 'RELAY-TOKEN', dispose: () => {} }),
      runClaudeImpl: async () => { spawned = true; throw new Error('never'); },
    });
    await turn.run();
    assert.equal(readFileSync(aimed, 'utf8'), 'PLANTED', `${plant}: the token never lands in it`);
    assert.equal(spawned, false, `${plant}: no spawn`);
    assert.deepEqual(claimed, [], `${plant}: nothing claimed`);
    assert.equal(getMessage(s.asst.id).status, 'error');
  }
});

const MCP = (extra = []) => ({
  servers: {
    sentry_billing: { type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: 'Bearer ${MCPSECRET_2EB4507A}' } },
    ...Object.fromEntries(extra.map((n) => [n, { type: 'http', url: `https://${n}.example.com/mcp` }])),
  },
  env: { MCPSECRET_2EB4507A: 'sntrys_live_secret_value', MCP_TIMEOUT: '15000' },
  secretValues: ['sntrys_live_secret_value'],
  grants: ['mcp__sentry_billing', ...extra.map((n) => `mcp__${n}`)],
  disallowedTools: [],
  copies: [{ name: 'sentry_billing', setId: 'billing', setName: 'Billing', untested: true },
    ...extra.map((n) => ({ name: n, setId: 'shop', setName: 'Shop', untested: false }))],
  skipped: [], skippedTools: [], sets: [],
});

test('the persisted answer is redacted whole with the turn\'s registry values', async () => {
  const s = seed();
  const mcp = { ...MCP(), env: { MCPSECRET_2EB4507A: 'plainvalue9f3k2x7q' }, secretValues: ['plainvalue9f3k2x7q'] };
  await makeTurn(s, { mcp }, {
    runClaudeImpl: async (opts) => {
      say(opts.onEvent, 'msg_1', 'we found plainvalue9f3k2x7q in the reply');
      push(opts.onEvent, RESULT());
      return { text: '', exitCode: 0 };
    },
  }).turn.run();
  const text = getMessage(s.asst.id).text;
  assert.ok(!text.includes('plainvalue9f3k2x7q'), 'the runner redacts per event; the persisted text is redacted whole here');
});

test('agent mode: the bridge URL rides the mcp json, the token only spawnEnv; disposed when the turn ends', async () => {
  const s = seed();
  let raw = null; let spawnEnv = null; const asked = []; let disposed = 0;
  const { turn } = makeTurn(s, { agentMode: true }, {
    commandBridge: (o) => { asked.push(o); return { url: 'http://127.0.0.1:4317/api/ask/commands', token: 'TOKEN-574-xyz', dispose: () => { disposed += 1; } }; },
    runClaudeImpl: async (opts) => {
      raw = readFileSync(opts.mcpConfigPath, 'utf8');
      spawnEnv = opts.spawnEnv;
      throw Object.assign(new Error('claude exited with code 1: boom'), { errorClass: 'api' });
    },
  });
  await turn.run();
  assert.deepEqual(asked, [{ threadId: s.thread.id }]);
  assert.equal(JSON.parse(JSON.parse(raw).mcpServers.worca.env.WORCA_ASK_COMMANDS).url, 'http://127.0.0.1:4317/api/ask/commands');
  assert.ok(!raw.includes('TOKEN-574-xyz'), 'the token never lands on disk');
  assert.equal(spawnEnv.ASK_COMMAND_TOKEN, 'TOKEN-574-xyz');
  assert.equal(disposed, 1);
});
