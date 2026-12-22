// test/engine-turn.test.mjs — what one turn keeps true on every engine but Claude, whichever adapter runs it: no secret
// leaves it, the turn cap and a stop end it, a session the CLI lost is started again once, and a turn that fails before
// its process still cleans up. Each engine's own stream, rules and argv are in its test/<engine>-adapter.test.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, existsSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { addGlobalModel } from '../src/core/settings.mjs';
import { turnCapOf } from '../src/core/engines/turn.mjs';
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

/**
 * The seven engines. `ok(text, tools)` is the stream of a turn that made `tools` shell calls (each echoing `text`) and
 * answered `text`; `bad(text)` the stream of one that failed with `text`. `stored` is a session id of the engine, `lost`
 * the argv pattern of a resume and what the CLI prints when it does not know the session. `retries`: a run starts such
 * a session again. `chats`: the engine can be locked down for a chat.
 */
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

/** The one program every fake is a link to: it runs the `body` beside the link. macOS checks a program it never saw
 *  before it starts it, about a quarter of a second each, one after another. */
const FAKE = join(tmpDir('worca-turn-fake-'), 'cli');
writeFileSync(FAKE, '#!/bin/sh\n. "$(dirname "$0")/body"\n', { mode: 0o755 });

/** A CLI that prints `err` on stderr, then `lines` on stdout. `lost`: [argv pattern, stderr line] of a call it refuses;
 *  `sh`: a shell line it runs first. */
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

/** One turn of an engine on the fake: {out} or {err}, its events, the number of processes it started, and whether one
 *  that holds came to its own end. */
async function turn(e, { opts = {}, onEvent = () => {}, ...fake }) {
  const c = cli(e.bin, fake);
  const events = [];
  const r = await e.run({ cwd: tmp(), prompt: 'P', bin: c.bin, ...e.opts, ...opts, onEvent: (ev) => { events.push(ev); onEvent(ev); } })
    .then((out) => ({ out }), (err) => ({ err }));
  return { ...r, events, runs: c.runs(), ended: c.ended() };
}

/** The files left under Worca's own tmp folder. */
const leftovers = () => {
  const root = join(worcaHome(), 'tmp');
  return existsSync(root) ? readdirSync(root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => join(d.parentPath, d.name)) : [];
};

for (const [name, e] of Object.entries(ENGINES)) {
  test(`${name}: a secret is redacted from the events, the reply, the stderr lines and the thrown error`, POSIX, async () => {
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
  });

  test(`${name}: a secret that the cut of a long stderr splits is redacted from the thrown error`, POSIX, async () => {
    // The error carries stderr's last 2000 characters: the cut falls inside the secret, and its tail matches no value.
    const { err } = await turn(e, { opts: { redactValues: [SECRET] }, err: `bad ${SECRET}${'y'.repeat(1990)}\n`, exit: 1 });
    assert.match(err?.message, /exited with code 1: … /);
    assert.ok(!err.message.includes(SECRET.slice(-8)), err.message.slice(0, 160));
  });

  test(`${name}: the call past maxTurns ends the turn; a stop does too, and wins over the cap`, POSIX, async () => {
    const ctrl = new AbortController();
    const [capped, during, before] = await Promise.all([
      turn(e, { opts: { maxTurns: 2 }, lines: e.ok('hello', 3), hold: 5 }),
      turn(e, { opts: { signal: ctrl.signal, maxTurns: 1 }, lines: e.ok('hello', 2), hold: 5, onEvent: (ev) => { if (ev.type === 'tool') ctrl.abort(); } }),
      turn(e, { opts: { signal: AbortSignal.abort(), mcpConfigPath: join(tmp(), 'none.json') }, lines: e.ok('hello', 0) }),
    ]);
    assert.equal(capped.err?.turnCap, true, String(capped.err));
    assert.match(capped.err.message, /: stopped after 2 (?:tool calls|turns) \(the turn cap\)$/);
    assert.equal(capped.ended, false, 'the process is stopped, not waited for');
    assert.equal(during.err?.name, 'AbortError', String(during.err));
    assert.equal(before.err?.name, 'AbortError', 'an aborted turn prepares nothing');
    assert.equal(before.runs, 0, 'and starts nothing');
  });

  test(`${name}: a stored session the CLI no longer knows ${e.retries ? 'is started again once, said out loud' : 'fails the turn: nothing is started again'}`, POSIX, async () => {
    const opts = { resumeSessionId: e.stored };
    const [lost, twice, later, chat] = await Promise.all([
      turn(e, { opts, lines: e.ok('fresh', 0), lost: e.lost }),
      turn(e, { opts, lost: ['*', e.lost[1]] }),   // a CLI that refuses every call
      turn(e, { opts, lines: e.ok('hello', 1).slice(0, 1), err: `${e.lost[1]}\n`, exit: 1 }),   // one that did go on with the session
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
    assert.match(twice.err?.message, /exited with code 1/);
    assert.equal(twice.runs, e.retries ? 2 : 1, 'the second refusal is the turn\'s error');
    assert.ok(later.err?.message.includes(e.lost[1]), String(later.err));
    assert.equal(later.runs, 1, 'a process that named the session fails for a reason of its own');
    if (chat) {
      assert.ok(chat.err?.message.includes(e.lost[1]), String(chat.err));
      assert.equal(chat.runs, 1, 'a chat handles a lost session itself');
    }
  });

  test(`${name}: a turn that fails before its process starts nothing, leaves no file, and redacts its error`, POSIX, async () => {
    const before = leftovers();
    const { err, runs } = await turn(e, { opts: { redactValues: [SECRET], mcpConfigPath: join(tmp(), SECRET, 'mcp.json') }, lines: e.ok('hello', 0) });
    assert.match(err?.message, /cannot read the MCP config .*\[redacted\]/);
    assert.ok(!`${err.message}${err.stack}`.includes(SECRET));
    assert.equal(runs, 0);
    assert.deepEqual(leftovers(), before);
  });

  test(`${name}: a CLI that is not there is a network failure, and its path leaves redacted`, async () => {
    const err = await e.run({ cwd: tmp(), prompt: 'P', ...e.opts, bin: join(tmp(), SECRET, e.bin), redactValues: [SECRET] }).then(() => null, (x) => x);
    assert.match(err?.message, /ENOENT/);
    assert.equal(err.errorClass, 'network');
    assert.ok(!`${err.message}${err.stack}`.includes(SECRET));
  });
}

test('a turn in a sandbox that cannot be prepared closes its relay route and leaves no file', async (t) => {
  // A temp folder of its own: another test file makes such folders in the shared one.
  const own = tmp();
  const env = Object.fromEntries(['TMPDIR', 'TEMP', 'TMP'].map((k) => [k, process.env[k]]));
  t.after(() => { for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  for (const k of Object.keys(env)) process.env[k] = own;
  const roleDirs = () => readdirSync(tmpdir()).filter((n) => n.startsWith('worca-codex-role-'));
  const before = [leftovers(), roleDirs()];
  for (const [name, model] of [['cursor', 'auto'], ['copilot', 'gpt-5.4'], ['codex', 'gpt-5.5']]) {
    const opened = [];
    const execEnv = { remote: true, label: 'sandbox', envFor: () => ({}), openEngineRoute: () => { opened.push('r1'); return { id: 'r1', env: {}, args: [], secrets: [] }; },
      closeEngineRoute: (id) => { opened.splice(opened.indexOf(id), 1); }, ensureCli: async (cli) => { throw new Error(`no ${cli} at ${SECRET}`); } };
    const e = ENGINES[name];
    const err = await e.run({ cwd: tmp(), prompt: 'P', ...e.opts, bin: e.bin, model, allowedTools: ['Bash', 'Agent'], redactValues: [SECRET], execEnv }).then(() => null, (x) => x);
    assert.equal(err?.message, `no ${e.bin} at [redacted]`);
    assert.deepEqual(opened, [], name);
  }
  assert.deepEqual([leftovers(), roleDirs()], before);
});

test('codex: the key of a model\'s own endpoint leaves the turn redacted, as a registry secret does', POSIX, async () => {
  const upstream = { provider: 'openai', api: 'openai-responses', model: 'm1', baseUrl: 'https://gw.example/v1', apiKey: SECRET };
  // The settings are read and written in this file's own HOME.
  const { out, events } = await withEnv({ WORCA_TEST_ALLOW_HOME_FALLBACK: '1' }, async () => {
    await addGlobalModel({ id: 'cx-own', engine: 'codex', upstream });
    return turn(ENGINES.codex, { opts: { model: 'cx-own' }, lines: ENGINES.codex.ok(`the key is ${SECRET}`, 1) });
  });
  assert.equal(out?.text, 'the key is [redacted]');
  assert.ok(!JSON.stringify(events).includes(SECRET));
});

test('qwen: system settings worca cannot merge fail the turn: the scratch folder goes, and the error is redacted', POSIX, async () => {
  const dir = tmp();
  const file = join(dir, `${SECRET}.json`);
  writeFileSync(file, 'not json');
  await withEnv({ QWEN_CODE_SYSTEM_SETTINGS_PATH: file }, async () => {
    const { err, runs } = await turn(ENGINES.qwen, { opts: { redactValues: [SECRET], permissionRules: { deny: ['WebFetch'] } }, lines: ENGINES.qwen.ok('hello', 0) });
    assert.match(err?.message, /system settings .*\[redacted\]\.json are not plain JSON/);
    assert.ok(!`${err.message}${err.stack}`.includes(SECRET));
    assert.equal(runs, 0);
  });
  const root = join(worcaHome(), 'tmp', 'qwen');
  assert.deepEqual(existsSync(root) ? readdirSync(root) : [], []);
});

test('the turn cap is a whole number above 0; anything else is no cap', () => {
  assert.deepEqual([3, 0, -1, 1.5, '3', Infinity, null, undefined].map(turnCapOf), [3, ...Array(7).fill(null)]);
});

test('a failure\'s own code in the stream gives its class, whatever stderr and the words say', POSIX, async () => {
  const coded = {
    copilot: { type: 'session.error', data: { errorType: 'authentication', message: 'no' }, id: 'b' },
    opencode: { type: 'error', sessionID: 'ses_a1', error: { name: 'APIError', data: { message: 'no', statusCode: 401 } } },
  };
  await Promise.all(Object.entries(coded).flatMap(([name, line]) => [1, 0].map(async (exit) => {
    const { err } = await turn(ENGINES[name], { lines: [line], err: 'starting up\n', exit });
    assert.equal(err?.errorClass, 'auth', `${name}, exit ${exit}: ${err}`);
  })));
});

test('a sub-agent\'s tool calls do not count against the turn cap', POSIX, async () => {
  const [init, call, ...rest] = ENGINES.qwen.ok('hello', 1);
  const { out, err } = await turn(ENGINES.qwen, { opts: { maxTurns: 1 }, lines: [init, call, { ...call, parent_tool_use_id: 'a1', message: { ...call.message, id: 's1' } }, ...rest] });
  assert.equal(out?.text, 'hello', String(err));
});

test('a scratch folder that cannot be removed does not fail the turn', POSIX, async () => {
  const note = join(tmp(), 'scratch');
  const lock = `d=$(dirname "$QWEN_CODE_SYSTEM_SETTINGS_PATH"); echo "$d" > '${note}'; mkdir "$d/kept"; touch "$d/kept/f"; chmod 500 "$d/kept"`;
  const { out, err } = await turn(ENGINES.qwen, { opts: { permissionRules: { deny: ['WebFetch'] } }, lines: ENGINES.qwen.ok('hello', 0), sh: lock });
  const scratch = readFileSync(note, 'utf8').trim();
  chmodSync(join(scratch, 'kept'), 0o700);
  rmSync(scratch, { recursive: true });
  assert.equal(out?.text, 'hello', String(err));
});

test('opencode: a known harmless stderr line is shown, but never explains or classifies a failure', POSIX, async () => {
  const noise = 'level=ERROR message="share subscriber failed" error="401 Unauthorized"';
  const { err, events } = await turn(ENGINES.opencode, { lines: ENGINES.opencode.bad('boom'), err: `${noise}\n`, exit: 1 });
  assert.match(err?.message, /exited with code 1: boom$/);
  assert.equal(err.errorClass, null);
  assert.ok(events.some((ev) => ev.type === 'stderr' && ev.text === noise));
});

test('copilot: a chat whose worca tools did not start says so, even past the turn cap', POSIX, async () => {
  const dir = tmp();
  const mcpConfigPath = join(dir, 'mcp.json');
  writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: { worca: { command: 'worca-mcp' } } }));
  const down = { type: 'session.mcp_servers_loaded', data: { servers: [{ name: 'worca', status: 'failed', error: 'exited' }] }, id: 'm' };
  const { err } = await turn(ENGINES.copilot, { opts: { askLockdown: true, mcpConfigPath, maxTurns: 1 }, lines: [...ENGINES.copilot.ok('hello', 3), down] });
  assert.match(err?.message, /worca's tools did not start on Copilot/);
  assert.equal(err.turnCap, undefined);
});
