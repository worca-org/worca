import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { runClaude } from '../src/core/claude-runner.mjs';
import { classifyError } from '../src/core/recoverable-error.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

const tmpDirs = [];
async function makeTmpDir() {
  const dir = tmpDir('worca-cc-runner-err-');
  tmpDirs.push(dir);
  return dir;
}
after(async () => {
  await Promise.all(tmpDirs.map((d) => rm(d, { recursive: true, force: true })));
});

let prevMock, prevOrch;
beforeEach(() => {
  prevMock = process.env.WORCA_MOCK;
  prevOrch = process.env.ORCH_MOCK;
  delete process.env.WORCA_MOCK;
  delete process.env.ORCH_MOCK;
});
afterEach(() => {
  if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock;
  if (prevOrch === undefined) delete process.env.ORCH_MOCK; else process.env.ORCH_MOCK = prevOrch;
});

async function fakeBin(dir, { stdout = '', stderr = '', code = 0 } = {}) {
  const path = join(dir, 'fake-claude.sh');
  const lines = ['#!/bin/sh'];
  for (const l of stdout.split('\n').filter(Boolean)) {
    lines.push(`printf '%s\\n' ${JSON.stringify(l)}`);
  }
  if (stderr) lines.push(`printf '%s\\n' ${JSON.stringify(stderr)} 1>&2`);
  lines.push(`exit ${code}`);
  await writeFile(path, lines.join('\n') + '\n', 'utf8');
  await chmod(path, 0o755);
  return path;
}

test('non-zero exit + empty stderr: surfaces the stdout is_error result text', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeBin(dir, {
    code: 1,
    stdout:
      '{"type":"system","subtype":"init"}\n' +
      '{"type":"result","is_error":true,"result":"Not logged in · Please run /login"}',
  });

  await assert.rejects(
    () => runClaude({ bin, prompt: 'hi', cwd: dir }),
    (err) => {
      assert.match(err.message, /exited with code 1/);
      assert.match(err.message, /Not logged in · Please run \/login/, 'real cause must appear');
      assert.doesNotMatch(err.message, /no stderr/, 'must not fall back to the opaque message');
      return true;
    },
  );
});

test('real stderr still takes precedence when present', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeBin(dir, {
    code: 1,
    stderr: 'boom from stderr',
    stdout: '{"type":"result","is_error":true,"result":"stdout error text"}',
  });
  await assert.rejects(
    () => runClaude({ bin, prompt: 'hi', cwd: dir }),
    /exited with code 1: boom from stderr/,
  );
});

async function fakeShell(dir, body) {
  const path = join(dir, 'fake-claude-sh.sh');
  await writeFile(path, ['#!/bin/sh', ...body].join('\n') + '\n', 'utf8');
  await chmod(path, 0o755);
  return path;
}

const stderrEvents = (events) => events.filter((e) => e.type === 'stderr');

test('stderr lines are emitted as stream:"err" events on a SUCCESSFUL run', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeShell(dir, [
    `printf '%s\\n' 'Overloaded, retrying in 4s' 1>&2`,
    `printf '%s\\n' '{"type":"result","result":"done"}'`,
    'exit 0',
  ]);
  const events = [];
  const out = await runClaude({ bin, prompt: 'hi', cwd: dir, onEvent: (e) => events.push(e) });
  assert.equal(out.exitCode, 0, 'the run still succeeds');
  assert.deepEqual(stderrEvents(events), [
    { type: 'stderr', stream: 'err', text: 'Overloaded, retrying in 4s' },
  ]);
});

test('stderr framing: one event per line, blank lines dropped, an unterminated final line flushed, CR updates framed live', POSIX_SHIM, async () => {
  await checkRows([
    { name: 'each stderr line is its own event, blank lines dropped', run: async () => {
      const dir = await makeTmpDir();
      const bin = await fakeShell(dir, [
        `printf '%s\\n\\n%s\\n' 'first' 'second' 1>&2`,
        'exit 0',
      ]);
      const events = [];
      await runClaude({ bin, prompt: 'hi', cwd: dir, onEvent: (e) => events.push(e) });
      assert.deepEqual(stderrEvents(events).map((e) => e.text), ['first', 'second']);
    } },
    { name: 'a final stderr line with NO trailing newline is still emitted', run: async () => {
      const dir = await makeTmpDir();
      const bin = await fakeShell(dir, [`printf '%s' 'no trailing newline' 1>&2`, 'exit 0']);
      const events = [];
      await runClaude({ bin, prompt: 'hi', cwd: dir, onEvent: (e) => events.push(e) });
      assert.deepEqual(stderrEvents(events).map((e) => e.text), ['no trailing newline']);
    } },
    { name: 'CR-rewriting progress output is framed live, one event per update', run: async () => {
      const dir = await makeTmpDir();
      const bin = await fakeShell(dir, [`printf '10%%\\r20%%\\r30%%\\n' 1>&2`, 'exit 0']);
      const events = [];
      await runClaude({ bin, prompt: 'hi', cwd: dir, onEvent: (e) => events.push(e) });
      assert.deepEqual(stderrEvents(events).map((e) => e.text), ['10%', '20%', '30%']);
    } },
  ]);
});

test('chunk-split lines and multi-byte characters are reassembled, never torn', POSIX_SHIM, async () => {
  await checkRows([
    { name: 'a line split across write boundaries is reassembled, not torn in two', run: async () => {
      const dir = await makeTmpDir();
      const bin = await fakeShell(dir, [
        `printf '%s' 'one half ' 1>&2`,
        'sleep 0.2',
        `printf '%s\\n' 'and the rest' 1>&2`,
        'exit 0',
      ]);
      const events = [];
      await runClaude({ bin, prompt: 'hi', cwd: dir, onEvent: (e) => events.push(e) });
      assert.deepEqual(stderrEvents(events).map((e) => e.text), ['one half and the rest']);
    } },
    { name: 'a multi-byte UTF-8 character split across write boundaries is not torn into U+FFFD', run: async () => {
      const dir = await makeTmpDir();
      const bin = await fakeShell(dir, [
        `printf '\\342\\200' 1>&2`,
        'sleep 0.2',
        `printf '\\246\\n' 1>&2`,
        'exit 0',
      ]);
      const events = [];
      await runClaude({ bin, prompt: 'hi', cwd: dir, onEvent: (e) => events.push(e) });
      assert.deepEqual(stderrEvents(events).map((e) => e.text), ['…']);
    } },
  ]);
});

test('the exit-code stderr detail also survives chunk-split multi-byte characters', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeShell(dir, [
    `printf '\\342\\200' 1>&2`, 'sleep 0.2', `printf '\\246\\n' 1>&2`, 'exit 1',
  ]);
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.match(err.message, /…/);
    assert.doesNotMatch(err.message, /�/);
    return true;
  });
});

test('the non-zero-exit error is marked stream:"err" only when stderr fed it', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const fromStderr = await fakeBin(dir, { code: 1, stderr: 'boom from stderr' });
  await assert.rejects(
    () => runClaude({ bin: fromStderr, prompt: 'hi', cwd: dir }),
    (err) => { assert.equal(err.stream, 'err'); return true; },
  );

  const dir2 = await makeTmpDir();
  const fromStdout = await fakeBin(dir2, {
    code: 1,
    stdout: '{"type":"result","is_error":true,"result":"Not logged in"}',
  });
  await assert.rejects(
    () => runClaude({ bin: fromStdout, prompt: 'hi', cwd: dir2 }),
    (err) => {
      assert.equal(err.stream, undefined, 'a stdout-borne failure is not an stderr line');
      return true;
    },
  );
});

test('stderr chatter after an abort is not logged into a paused run', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeShell(dir, [
    `printf '%s' 'torn half-line' 1>&2`,
    'exec sleep 5',
  ]);
  const ac = new AbortController();
  const events = [];
  const p = runClaude({ bin, prompt: 'hi', cwd: dir, signal: ac.signal, onEvent: (e) => events.push(e) });
  setTimeout(() => ac.abort(), 250);
  await assert.rejects(p, (err) => { assert.equal(err.name, 'AbortError'); return true; });
  assert.deepEqual(stderrEvents(events), [], 'the torn fragment must not surface as a warn line');
});

test('the non-zero-exit detail is tail-capped so err.message stays bounded', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeShell(dir, [
    `i=0; while [ $i -lt 300 ]; do printf 'chatter line %s padded padded padded padded\\n' $i 1>&2; i=$((i+1)); done`,
    `printf '%s\\n' 'FINAL CAUSE: boom' 1>&2`,
    'exit 1',
  ]);
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.ok(err.message.length < 2200, `message stays bounded (got ${err.message.length})`);
    assert.match(err.message, /FINAL CAUSE: boom/, 'the tail — the actual cause — survives');
    assert.equal(err.stream, 'err');
    return true;
  });
});

test('a usage-limit marker that scrolled past the tail cap still classifies', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeShell(dir, [
    `printf '%s\\n' "You've hit your session limit · resets 6pm (Europe/Sofia)" 1>&2`,
    `i=0; while [ $i -lt 300 ]; do printf 'chatter line %s padded padded padded padded\\n' $i 1>&2; i=$((i+1)); done`,
    'exit 1',
  ]);
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.ok(err.message.length < 2200, `message stays bounded (got ${err.message.length})`);
    assert.doesNotMatch(err.message, /session limit/, 'precondition: the marker really scrolled past the cap');
    assert.equal(err.errorClass, 'usage_limit', 'class stamped from the full stream');
    assert.equal(classifyError(err), 'usage_limit', 'the orchestrator route pauses instead of hard-failing');
    return true;
  });
});

test('public runner terminates a lingering CLI on a synthetic subscription-limit frame', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const line = "You've hit your session limit · resets 6pm (Europe/Sofia)";
  const frame = JSON.stringify({
    type: 'assistant',
    isApiErrorMessage: true,
    message: { model: '<synthetic>', content: [{ type: 'text', text: line }] },
    error: 'rate_limit',
  });
  const bin = await fakeShell(dir, [
    `printf '%s\\n' ${JSON.stringify(frame)}`,
    'exec sleep 30',
  ]);
  const started = Date.now();
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.equal(err.errorClass, 'usage_limit');
    assert.equal(classifyError(err), 'usage_limit');
    assert.match(err.message, /session limit.*resets 6pm/i);
    return true;
  });
  assert.ok(Date.now() - started < 2000, 'the public runner does not wait for the lingering CLI');
});

test('an early auth error is not misrouted to network by connection chatter in the tail', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeShell(dir, [
    `printf '%s\\n' 'API Error: 401 Invalid authentication credentials' 1>&2`,
    `i=0; while [ $i -lt 300 ]; do printf 'MCP chatter %s: connection reset by peer, retrying\\n' $i 1>&2; i=$((i+1)); done`,
    'exit 1',
  ]);
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.equal(err.errorClass, 'auth', 'auth outranks the network chatter that filled the tail');
    assert.equal(classifyError(err), 'auth');
    return true;
  });
});

test('a long stdout is_error detail keeps its class when the marker is capped away', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const detail = 'Not logged in · Please run /login. ' + 'chatter '.repeat(400);
  const bin = await fakeBin(dir, {
    code: 1,
    stdout: JSON.stringify({ type: 'result', is_error: true, result: detail }),
  });
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.doesNotMatch(err.message, /Not logged in/, 'precondition: marker capped out of the message');
    assert.equal(err.errorClass, 'auth', 'classified against the full errorDetail, not the capped message');
    assert.equal(err.stream, undefined, 'stdout-borne failure is still not stream:err');
    return true;
  });
});

test('spawn failure (ENOENT) stamps errorClass so the run can pause, not hard-fail', async () => {
  const dir = await makeTmpDir();
  const bin = join(dir, 'no-such-claude');
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.match(err.message, /ENOENT/, 'the spawn cause stays in the message');
    assert.equal(err.errorClass, 'network', 'unspawnable CLI is stamped recoverable');
    assert.equal(classifyError(err), 'network', 'the stamp is authoritative for the gate');
    return true;
  });
});

const NOTICE = '[claude-code:unrecognized_model] {"model":"local-qwen3-8-27b-free","query_source":"sdk"}';
const API_429 = 'API Error: Request rejected (429) · openai: rate limited (429) — qwen/qwen3.8-27b:free is temporarily rate-limited upstream';

test('a benign CLI notice on stderr does not mask the stdout API error', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeBin(dir, {
    code: 1,
    stderr: NOTICE,
    stdout:
      `{"type":"assistant","message":{"content":[{"type":"text","text":${JSON.stringify(API_429)}}]}}\n` +
      `{"type":"result","is_error":true,"result":${JSON.stringify(API_429)}}`,
  });
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.match(err.message, /exited with code 1: API Error: Request rejected \(429\)/);
    assert.doesNotMatch(err.message, /unrecognized_model/, 'the notice is not the cause');
    assert.equal(err.errorClass, 'rate_limit', 'the 429 on the stream classifies');
    assert.equal(classifyError(err), 'rate_limit');
    assert.equal(err.stream, undefined, 'the detail came from stdout, not stderr');
    return true;
  });
});

test('an API error that only arrives as assistant text still reaches the detail', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeBin(dir, {
    code: 1,
    stderr: NOTICE,
    stdout: `{"type":"assistant","message":{"content":[{"type":"text","text":${JSON.stringify(API_429)}}]}}`,
  });
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.match(err.message, /API Error: Request rejected \(429\)/);
    assert.equal(err.errorClass, 'rate_limit');
    return true;
  });
});

test('real stderr beside a benign notice still wins, without the notice', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeShell(dir, [
    `printf '%s\\n' '${NOTICE}' 1>&2`,
    `printf '%s\\n' 'boom from stderr' 1>&2`,
    'exit 1',
  ]);
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.match(err.message, /exited with code 1: boom from stderr$/);
    assert.equal(err.stream, 'err');
    return true;
  });
});

test('a benign notice alone (no other evidence) is still reported rather than "no stderr"', POSIX_SHIM, async () => {
  const dir = await makeTmpDir();
  const bin = await fakeBin(dir, { code: 1, stderr: NOTICE });
  await assert.rejects(() => runClaude({ bin, prompt: 'hi', cwd: dir }), (err) => {
    assert.match(err.message, /unrecognized_model/);
    assert.equal(err.errorClass, null);
    return true;
  });
});

test('a bridged spawn with only the notice reports the bridge failure for its model + tag', POSIX_SHIM, async () => {
  const { recordBridgeError } = await import('../src/core/bridge/telemetry.mjs');
  const dir = await makeTmpDir();
  const bin = join(dir, 'slow-claude.sh');
  await writeFile(bin, `#!/bin/sh\nsleep 0.4\nprintf '%s\\n' ${JSON.stringify(NOTICE)} 1>&2\nexit 1\n`, 'utf8');
  await chmod(bin, 0o755);
  const modelEnv = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/m/local-inkling-free/r/x%3An_plan%3A1', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_MODEL: 'local-inkling-free' };
  const p = runClaude({ bin, prompt: 'hi', cwd: dir, model: 'local-inkling-free', modelEnv });
  setTimeout(() => {
    recordBridgeError({ tag: 'x:n_other:1', catalogId: 'local-inkling-free', provider: 'openai', status: 500, message: 'openai: not this one' });
    recordBridgeError({ tag: 'x:n_plan:1', catalogId: 'other-model', provider: 'openai', status: 500, message: 'openai: nor this one' });
    recordBridgeError({ tag: 'x:n_plan:1', catalogId: 'local-inkling-free', provider: 'openai', status: 403, message: 'openai: refused (403) — only available on agentic harnesses' });
  }, 100);
  await assert.rejects(() => p, (err) => {
    assert.match(err.message, /refused \(403\) — only available on agentic harnesses/);
    assert.doesNotMatch(err.message, /unrecognized_model|not this one|nor this one/);
    assert.equal(err.errorClass, null, 'a policy refusal is permanent');
    return true;
  });
});
