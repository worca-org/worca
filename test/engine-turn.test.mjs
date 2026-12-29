import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { runQwenProcess } from '../src/core/engines/qwen.mjs';
import { runGeminiProcess } from '../src/core/engines/gemini.mjs';
import { runCursorProcess } from '../src/core/engines/cursor.mjs';
import { runGooseProcess } from '../src/core/engines/goose.mjs';
import { runOpencodeProcess } from '../src/core/engines/opencode.mjs';
import { runCopilotProcess } from '../src/core/engines/copilot.mjs';
import { runCodexProcess } from '../src/core/engines/codex.mjs';

useTempHome(after);
process.env.HOME = tmpDir('worca-turn-home-');
process.env.USERPROFILE = process.env.HOME;
process.env.WORCA_SIGKILL_GRACE_MS = '200';

const POSIX = process.platform === 'win32' ? { skip: 'POSIX shell fixtures' } : {};
const SECRET = 'tok-9f8e7d6c5b4a39281706';
const tmp = () => tmpDir('worca-turn-');

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

const ENGINES = {
  qwen: {
    run: runQwenProcess, bin: 'qwen', stored: 'qwen:stored-1', retries: true, chats: true,
    lost: ['*" --resume "*', 'No saved session found with ID stored-1'],
    ok: (t, tools) => [{ type: 'system', subtype: 'init', session_id: 'q-1', model: 'qwen3' },
      ...range(tools, (i) => ({ type: 'assistant', session_id: 'q-1', parent_tool_use_id: null, message: { id: `m${i}`, role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'run_shell_command', input: { command: `echo ${t}` } }] } })),
      { type: 'assistant', session_id: 'q-1', parent_tool_use_id: null, message: { id: 'mm', role: 'assistant', content: [{ type: 'text', text: t }] } },
      { type: 'result', subtype: 'success', session_id: 'q-1', is_error: false, result: t }],
    bad: (t) => [{ type: 'result', subtype: 'error', session_id: 'q-1', is_error: true, error: { message: t } }],
  },
  gemini: {
    run: runGeminiProcess, bin: 'agy', opts: { noGit: true }, stored: 'gemini:stored-1', retries: true,
    lost: ['*" --resume "*', 'conversation not found'],
    ok: (t, tools) => [{ event: 'init', conversation_id: 'g-1', init: { model: 'gemini-4' } },
      ...range(tools, (i) => ({ event: 'step_update', step_update: { step_index: i, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: `echo ${t}` }, output: t } } })),
      { event: 'step_update', step_update: { step_index: 50, state: 'ACTIVE', step_type: 'agent_response', text_delta: t } },
      { event: 'result', result: { conversation_id: 'g-1', status: 'SUCCESS', response: t } }],
    bad: (t) => [{ event: 'result', result: { status: 'ERROR', error: t } }],
  },
  cursor: {
    run: runCursorProcess, bin: 'cursor-agent', opts: { noGit: true }, stored: 'cursor:stored-1', retries: true,
    lost: ['*" --resume "*', 'chat stored-1 not found'],
    ok: (t, tools) => [{ type: 'system', subtype: 'init', session_id: 'c-1', model: 'Auto' },
      ...range(tools, (i) => ({ type: 'tool_call', subtype: 'started', call_id: `t${i}`, tool_call: { shellToolCall: { args: { command: `echo ${t}` } } } })),
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] }, session_id: 'c-1' },
      { type: 'result', subtype: 'success', is_error: false, result: t, session_id: 'c-1' }],
    bad: (t) => [{ type: 'result', subtype: 'error', is_error: true, result: t }],
  },
  goose: {
    run: runGooseProcess, bin: 'goose', stored: 'goose:worca-0123456789abcdef-aaaaaaaaaaaaaaa', retries: true, chats: true,
    lost: ['*" --resume "*', 'Error: No session found with name x'],
    ok: (t, tools) => [
      ...range(tools, (i) => ({ type: 'message', message: { id: `m${i}`, role: 'assistant', created: 1, content: [{ type: 'toolRequest', id: `t${i}`, toolCall: { status: 'success', value: { name: 'shell', arguments: { command: `echo ${t}` } } } }] } })),
      { type: 'message', message: { id: 'mm', role: 'assistant', created: 1, content: [{ type: 'text', text: t }] } }, { type: 'complete', total_tokens: 3 }],
    bad: (t) => [{ type: 'message', message: { id: 'mm', role: 'assistant', created: 1, content: [{ type: 'text', text: `Ran into this error: ${t}.\n\nPlease retry if you think this is a transient or recoverable error.` }] } }, { type: 'complete', total_tokens: 0 }],
  },
  opencode: {
    run: runOpencodeProcess, bin: 'opencode', opts: { model: 'anthropic/x' }, stored: 'opencode:ses_stored1', retries: true, chats: true,
    lost: ['*" -s "*', 'Error: Session not found'],
    ok: (t, tools) => [
      ...range(tools, (i) => ({ type: 'tool_use', sessionID: 'ses_a1', part: { tool: 'bash', callID: `t${i}`, state: { status: 'completed', input: { command: `echo ${t}` }, output: t } } })),
      { type: 'text', sessionID: 'ses_a1', part: { id: 'p2', messageID: 'mm', sessionID: 'ses_a1', type: 'text', text: t } },
      { type: 'step_finish', sessionID: 'ses_a1', part: { id: 'p3', reason: 'stop', messageID: 'mm', sessionID: 'ses_a1', type: 'step-finish', tokens: {}, cost: 0 } }],
    bad: (t) => [{ type: 'error', sessionID: 'ses_a1', error: { name: 'APIError', data: { message: t } } }],
  },
  copilot: {
    run: runCopilotProcess, bin: 'copilot', stored: 'copilot:745aadb8-8bd7-4390-b820-3f2142b0def3', retries: false, chats: true,
    lost: ['*"--resume="*', 'Error: No session, task, or name matched'],
    ok: (t, tools) => [{ type: 'session.tools_updated', data: { model: 'gpt-5.4' }, id: 'a' },
      ...range(tools, (i) => ({ type: 'tool.execution_start', data: { toolCallId: `t${i}`, toolName: 'bash', arguments: { command: `echo ${t}` } }, id: `x${i}` })),
      { type: 'assistant.message', data: { messageId: 'mm', content: t, toolRequests: [] }, id: 'b' }],
    bad: (t) => [{ type: 'session.error', data: { errorType: 'unknown', message: t }, id: 'b' }],
  },
  codex: {
    run: runCodexProcess, bin: 'codex', stored: 'codex:th-stored', retries: false, chats: true,
    lost: ['*" resume "*', 'Error: thread not found: th-stored'],
    ok: (t, tools) => [{ type: 'thread.started', thread_id: 'th-1' },
      ...range(tools, (i) => ({ type: 'item.completed', item: { id: `t${i}`, type: 'command_execution', command: `echo ${t}`, aggregated_output: t, exit_code: 0, status: 'completed' } })),
      { type: 'item.completed', item: { id: 'mm', type: 'agent_message', text: t } }, { type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }],
    bad: (t) => [{ type: 'turn.failed', error: { message: t } }],
  },
};

const FAKE = join(tmpDir('worca-turn-fake-'), 'cli');
writeFileSync(FAKE, '#!/bin/sh\n. "$(dirname "$0")/body"\n', { mode: 0o755 });

function cli(name, { lines = [], err = '', exit = 0, lost = null, hold = 0, sh = '' } = {}) {
  const dir = tmp();
  const bin = join(dir, name);
  const runs = join(dir, 'runs');
  writeFileSync(join(dir, 'out'), lines.map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join(''));
  writeFileSync(join(dir, 'err'), err);
  writeFileSync(join(dir, 'body'), ['if [ "$1" = "--version" ]; then echo 1.18.23; exit 0; fi', `echo run >> '${runs}'`, 'cat > /dev/null', ...(sh ? [sh] : []),
    ...(lost ? [`case " $* " in ${lost[0]}) echo '${lost[1]}' >&2; exit 1;; esac`] : []),
    `cat '${join(dir, 'err')}' >&2`, `cat '${join(dir, 'out')}'`, ...(hold ? [`sleep ${hold}`, `echo end > '${join(dir, 'end')}'`] : []), `exit ${exit}`, ''].join('\n'));
  symlinkSync(FAKE, bin);
  return { bin, runs: () => (existsSync(runs) ? readFileSync(runs, 'utf8').split('\n').filter(Boolean).length : 0), ended: () => existsSync(join(dir, 'end')) };
}

async function turn(e, { opts = {}, onEvent = () => {}, ...fake }) {
  const c = cli(e.bin, fake);
  const events = [];
  const r = await e.run({ cwd: tmp(), prompt: 'P', bin: c.bin, ...e.opts, ...opts, onEvent: (ev) => { events.push(ev); onEvent(ev); } })
    .then((out) => ({ out }), (err) => ({ err }));
  return { ...r, events, runs: c.runs(), ended: c.ended() };
}

test('every engine: a secret is redacted from the events, the reply, the stderr lines and the thrown error', POSIX, async () => {
  for (const [name, e] of Object.entries(ENGINES)) {
    const opts = { redactValues: [SECRET] };
    const [good, bad] = await Promise.all([turn(e, { opts, lines: e.ok(`the key is ${SECRET}`, 1), err: `notice ${SECRET}\n` }),
      turn(e, { opts, lines: e.bad(`cannot use ${SECRET}`), err: `trace ${SECRET}\n`, exit: 1 })]);
    assert.equal(good.out?.text, 'the key is [redacted]', String(good.err));
    assert.ok(good.events.some((ev) => ev.type === 'stderr' && ev.text === 'notice [redacted]'));
    assert.ok(good.events.some((ev) => ev.type === 'tool' && JSON.stringify(ev).includes('echo the key is [redacted]')));
    assert.ok(!JSON.stringify(good.events).includes(SECRET));
    assert.equal(good.events.filter((ev) => ev.type === 'session' && !ev.init).length, 1, 'the session is named once for the harness');
    assert.match(bad.err?.message, /cannot use \[redacted\]|trace \[redacted\]/);
    assert.ok(!`${bad.err.message}${bad.err.stack}${JSON.stringify(bad.events)}`.includes(SECRET));
  }
});

test('every engine: the call past maxTurns ends the turn; a stop does too, and wins over the cap', POSIX, async () => {
  for (const [name, e] of Object.entries(ENGINES)) {
    const ctrl = new AbortController();
    const [capped, during, before] = await Promise.all([
      turn(e, { opts: { maxTurns: 2 }, lines: e.ok('hello', 3), hold: 5 }),
      turn(e, { opts: { signal: ctrl.signal, maxTurns: 1 }, lines: e.ok('hello', 2), hold: 5, onEvent: (ev) => { if (ev.type === 'tool') ctrl.abort(); } }),
      turn(e, { opts: { signal: AbortSignal.abort(), mcpConfigPath: join(tmp(), 'none.json') }, lines: e.ok('hello', 0) }),
    ]);
    assert.equal(capped.err?.turnCap, true, String(capped.err));
    assert.equal(capped.ended, false, 'the process is stopped, not waited for');
    assert.equal(during.err?.name, 'AbortError', String(during.err));
    assert.equal(before.err?.name, 'AbortError', 'an aborted turn prepares nothing');
    assert.equal(before.runs, 0, 'and starts nothing');
  }
});

test('every engine: a stored session the CLI no longer knows is started again once, said out loud, or fails the turn', POSIX, async () => {
  for (const [name, e] of Object.entries(ENGINES)) {
    const opts = { resumeSessionId: e.stored };
    const [lost, twice, later, chat] = await Promise.all([
      turn(e, { opts, lines: e.ok('fresh', 0), lost: e.lost }),
      turn(e, { opts, lost: ['*', e.lost[1]] }),
      turn(e, { opts, lines: e.ok('hello', 1).slice(0, 1), err: `${e.lost[1]}\n`, exit: 1 }),
      e.chats ? turn(e, { opts: { ...opts, askLockdown: true }, lines: e.ok('fresh', 0), lost: e.lost }) : null,
    ]);
    const said = lost.events.filter((ev) => ev.sessionGone === true);
    if (e.retries) {
      assert.equal(lost.out?.text, 'fresh', String(lost.err));
      assert.deepEqual([lost.runs, said.length], [2, 1]);
    } else {
      assert.ok(lost.err?.message.includes(e.lost[1]), String(lost.err));
      assert.deepEqual([lost.runs, said.length], [1, 0]);
    }
    assert.ok(twice.err);
    assert.equal(twice.runs, e.retries ? 2 : 1, 'the second refusal is the turn\'s error');
    assert.ok(later.err?.message.includes(e.lost[1]), String(later.err));
    assert.equal(later.runs, 1, 'a process that named the session fails for a reason of its own');
    if (chat) {
      assert.ok(chat.err?.message.includes(e.lost[1]), String(chat.err));
      assert.equal(chat.runs, 1, 'a chat handles a lost session itself');
    }
  }
});
