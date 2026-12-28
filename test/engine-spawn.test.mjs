import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import childProcess from 'node:child_process';
import { superviseSpawn, buildSpawnEnv, composeSpawnEnv, agentHome, startFailure, DEFAULT_SIGKILL_GRACE_MS } from '../src/core/engines/spawn.mjs';
import { GENERIC_CLI } from '../src/core/cli-resolve.mjs';
import { CLAUDE_CLI } from '../src/core/engines/cli-specs.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { patchFs } from './helpers/fs-gate.mjs';

const POSIX = process.platform === 'win32' ? { skip: 'POSIX shell fixtures' } : {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-spawn-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function script(body) {
  const d = tmp();
  const f = join(d, 'bin.sh');
  writeFileSync(f, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o755);
  return f;
}

const base = (over = {}) => ({
  displayBin: 'fake', cwd: tmpdir(), env: undefined, stdin: null, signal: undefined, asAgent: false,
  stagedDir: null, cleanup: () => {}, onEvent: () => {}, onStdoutLine: () => {},
  stdoutErrorDetail: () => '', classify: () => null,
  spawnError: (err, prefix) => new Error(`${prefix}: ${err.message}`),
  onDone: (code) => ({ code }), ...over,
});

test('stdout lines reach onStdoutLine, stderr lines become stderr events', POSIX, async () => {
  const seen = []; const events = [];
  const file = script("echo one; echo two; echo warn 1>&2");
  const r = await superviseSpawn(base({ file, args: [], onStdoutLine: (l) => seen.push(l), onEvent: (e) => events.push(e) }));
  assert.deepEqual(r, { code: 0 });
  assert.deepEqual(seen, ['one', 'two']);
  assert.deepEqual(events, [{ type: 'stderr', stream: 'err', text: 'warn' }]);
});

test('a listener that throws on a stderr line does not break the run', POSIX, async () => {
  const file = script('echo warn 1>&2; echo one');
  const seen = [];
  const r = await superviseSpawn(base({ file, args: [], onStdoutLine: (l) => seen.push(l), onEvent: () => { throw new Error('listener'); } }));
  assert.deepEqual([r, seen], [{ code: 0 }, ['one']]);
});

test('an Error returned from onStdoutLine terminates the child and rejects with that error', POSIX, async () => {
  const file = script("trap '' TERM; echo fatal; exec sleep 30");
  const expected = Object.assign(new Error('terminal stream event'), { errorClass: 'usage_limit' });
  let cleaned = 0;
  const previousGrace = process.env.WORCA_SIGKILL_GRACE_MS;
  process.env.WORCA_SIGKILL_GRACE_MS = '50';
  try {
    const started = Date.now();
    const err = await superviseSpawn(base({
      file, args: [], cleanup: () => { cleaned += 1; },
      onStdoutLine: (line) => line === 'fatal' ? expected : undefined,
    })).then(() => null, (e) => e);
    assert.equal(err, expected);
    assert.equal(err.errorClass, 'usage_limit');
    assert.equal(cleaned, 1);
    assert.ok(Date.now() - started < 2000, 'does not wait for the lingering child');
  } finally {
    if (previousGrace === undefined) delete process.env.WORCA_SIGKILL_GRACE_MS;
    else process.env.WORCA_SIGKILL_GRACE_MS = previousGrace;
  }
});

test('non-zero exit with empty stderr keeps the stdout detail and no stream tag', POSIX, async () => {
  const file = script('exit 3');
  const err = await superviseSpawn(base({ file, args: [], stdoutErrorDetail: () => 'Invalid API key', classify: (m) => (/API key/.test(m) ? 'auth' : null) }))
    .then(() => null, (e) => e);
  assert.equal(err.message, 'fake exited with code 3: Invalid API key');
  assert.equal(err.errorClass, 'auth');
  assert.equal(err.stream, undefined);
});

test('non-zero exit with stderr uses the strongest stderr class and tags stream:err', POSIX, async () => {
  const file = script('echo "429 rate limited" 1>&2; exit 1');
  const err = await superviseSpawn(base({ file, args: [], classify: (m) => (/429/.test(m) ? 'rate_limit' : null) })).then(() => null, (e) => e);
  assert.match(err.message, /^fake exited with code 1: 429 rate limited/);
  assert.equal(err.errorClass, 'rate_limit');
  assert.equal(err.stream, 'err');
});

test('a rate limit reported on stdout is the failure\'s class, whatever stderr says', POSIX, async () => {
  const file = script('echo "starting up" 1>&2; exit 1');
  const err = await superviseSpawn(base({ file, args: [], stdoutErrorDetail: () => '429 rate limited', classify: (m) => (/429/.test(m) ? 'rate_limit' : null) })).then(() => null, (e) => e);
  assert.equal(err.message, 'fake exited with code 1: starting up');
  assert.equal(err.errorClass, 'rate_limit');
});

test('a secret that the cut of a long stdout error splits is redacted from the thrown error', POSIX, async () => {
  const secret = 'tok-9f8e7d6c5b4a39281706';
  const err = await superviseSpawn(base({ file: script('exit 1'), args: [], stdoutErrorDetail: () => `bad ${secret}${'y'.repeat(1990)}`, redactText: (s) => s.replaceAll(secret, '[redacted]') })).then(() => null, (e) => e);
  assert.match(err.message, /exited with code 1: … .*y$/);
  assert.ok(!err.message.includes(secret.slice(-8)), err.message.slice(0, 80));
});

test('abort rejects with AbortError and runs cleanup once', POSIX, async () => {
  const file = script('sleep 5');
  const ac = new AbortController();
  let cleaned = 0;
  const p = superviseSpawn(base({ file, args: [], signal: ac.signal, cleanup: () => { cleaned += 1; } }));
  setTimeout(() => ac.abort(), 50);
  const err = await p.then(() => null, (e) => e);
  assert.equal(err.name, 'AbortError');
  assert.equal(cleaned, 1);
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async (pid, ms = 3000) => { const t = Date.now(); while (alive(pid) && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 25)); return !alive(pid); };

test('E3: a stop kills the agent\'s whole process group — a background job dies with it', POSIX, async () => {
  const d = tmp();
  const pidFile = join(d, 'bg.pid');
  const file = script(`sleep 30 & echo $! > ${pidFile}; echo started; wait`);
  const ac = new AbortController();
  const p = superviseSpawn(base({ file, args: [], signal: ac.signal, onStdoutLine: (l) => { if (l === 'started') ac.abort(); } }))
    .then(() => null, (e) => e);
  const err = await p;
  assert.equal(err.name, 'AbortError');
  const { readFileSync } = await import('node:fs');
  const bg = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(await waitDead(bg), `background job ${bg} was killed with the group`);
});

test('a stop ends although the agent is gone and a job it left ignores SIGTERM and keeps its output open', POSIX, async (t) => {
  const file = script(`( trap '' TERM; echo started; while kill -0 $$ 2>/dev/null; do sleep 0.02; done; sleep 5 & echo gone; wait; echo "still there" ) &\nwait`);
  const ac = new AbortController();
  const seen = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const err = await superviseSpawn(base({ file, args: [], signal: ac.signal, onStdoutLine: (l) => {
    seen.push(l);
    if (l === 'started') ac.abort();
    if (l === 'gone') t.mock.timers.tick(DEFAULT_SIGKILL_GRACE_MS);
  } })).then(() => null, (e) => e);
  assert.equal(err?.name, 'AbortError');
  assert.deepEqual(seen, ['started', 'gone']);
});

test('a Worca that exits takes the agents it still runs with it', POSIX, async () => {
  const file = script('echo $$; exec sleep 30');
  const host = `import { superviseSpawn } from ${JSON.stringify(new URL('../src/core/engines/spawn.mjs', import.meta.url).href)};
    superviseSpawn({ file: ${JSON.stringify(file)}, args: [], cleanup() {}, onStdoutLine: (pid) => { console.log(pid); process.exit(0); } });`;
  const r = childProcess.spawnSync(process.execPath, ['--input-type=module', '-e', host], { env: { ...process.env, WORCA_HOME: tmp() }, encoding: 'utf8' });
  const agent = Number(r.stdout);
  assert.ok(agent > 1, r.stderr);
  try { assert.ok(await waitDead(agent), `agent ${agent} was killed`); } finally { try { process.kill(agent, 'SIGKILL'); } catch {} }
});

test('E3: background jobs an agent left behind are reaped when it exits normally', POSIX, async () => {
  const d = tmp();
  const pidFile = join(d, 'bg.pid');
  const file = script(`(trap '' HUP; exec sleep 30) > /dev/null 2>&1 & echo $! > ${pidFile}; exit 0`);
  const r = await superviseSpawn(base({ file, args: [] }));
  assert.deepEqual(r, { code: 0 });
  const { readFileSync } = await import('node:fs');
  const bg = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(await waitDead(bg), `leftover job ${bg} was reaped`);
});

test('stdin is written when given', POSIX, async () => {
  const seen = [];
  const file = script('cat');
  await superviseSpawn(base({ file, args: [], stdin: 'hello', onStdoutLine: (l) => seen.push(l) }));
  assert.deepEqual(seen, ['hello']);
});

test('a CLI that ends before it has read its prompt fails that step with its own error, never the server', POSIX, async () => {
  const file = script('echo "unknown option" 1>&2; exit 2');
  const err = await superviseSpawn(base({ file, args: [], stdin: 'x'.repeat(4_000_000) })).then(() => null, (e) => e);
  assert.equal(err?.message, 'fake exited with code 2: unknown option');
});

test('an agent of another OS user that has ended is not killed again: its process group may belong to a stranger by then', POSIX, async (t) => {
  const release = join(tmp(), 'release');
  const file = script(`( while kill -0 $$ 2>/dev/null; do sleep 0.02; done; echo gone; while [ ! -e "${release}" ]; do sleep 0.02; done ) &\nexit 0`);
  const kills = [];
  const unpatch = patchFs('spawn', (real) => (bin, args, ...rest) => {
    if (bin !== 'sudo') return real(bin, args, ...rest);
    const cmd = args.slice(args.indexOf('--') + 1);
    if (cmd[0] !== 'kill') return real(cmd[0], cmd.slice(1), ...rest);
    kills.push(cmd);
    return { on() {}, unref() {} };
  }, childProcess);
  const ac = new AbortController();
  try {
    await withEnv({ WORCA_AGENT_USER: 'worca-agent', WORCA_AGENT_HOME: tmp(), WORCA_AGENT_GID: undefined, WORCA_AGENT_POOL: undefined }, async () => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const err = await superviseSpawn(base({ file, args: [], env: { ...process.env }, asAgent: true, signal: ac.signal, onStdoutLine: () => {
        ac.abort();
        t.mock.timers.tick(DEFAULT_SIGKILL_GRACE_MS);
        writeFileSync(release, '');
      } })).then(() => null, (e) => e);
      assert.equal(err?.name, 'AbortError');
    });
  } finally { t.mock.timers.reset(); unpatch(); }
  assert.deepEqual(kills, []);
});

test('a spawn failure runs cleanup and rejects through spawnError', async () => {
  let cleaned = 0;
  const err = await superviseSpawn(base({ file: join(tmp(), 'missing'), args: [], cleanup: () => { cleaned += 1; } })).then(() => null, (e) => e);
  assert.match(err.message, /^fake error: /);
  assert.equal(cleaned, 1);
});

test('buildSpawnEnv keeps the adapter prefixes under scrub and is undefined when off', () => {
  process.env.CODEX_TEST_KEEP = '1';
  process.env.ANTHROPIC_TEST_KEEP = '1';
  try {
    assert.equal(buildSpawnEnv(false, []), undefined);
    const claude = buildSpawnEnv(true, []);
    assert.equal(claude.ANTHROPIC_TEST_KEEP, '1');
    assert.equal(claude.CODEX_TEST_KEEP, undefined);
    const codex = buildSpawnEnv(true, [], ['CODEX_']);
    assert.equal(codex.CODEX_TEST_KEEP, '1');
    assert.equal(codex.ANTHROPIC_TEST_KEEP, undefined);
  } finally { delete process.env.CODEX_TEST_KEEP; delete process.env.ANTHROPIC_TEST_KEEP; }
});

test('the key scrub keeps every cloud credential from the agent; a project that needs one allowlists it', async () => {
  const names = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE', 'AWS_WEB_IDENTITY_TOKEN_FILE',
    'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_API_KEY', 'GOOGLE_CLOUD_PROJECT', 'CLOUDSDK_CONFIG', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TENANT_ID', 'AZURE_CONFIG_DIR'];
  await withEnv(Object.fromEntries(names.map((n) => [n, 'x'])), () => {
    const passed = (allowlist) => names.filter((n) => n in buildSpawnEnv(true, allowlist));
    assert.deepEqual(passed([]), []);
    assert.deepEqual(passed(['AWS_PROFILE']), ['AWS_PROFILE']);
  });
});

test('an agent still starts when the temp folder cannot be written', async () => {
  await withEnv({ TMPDIR: join(tmp(), 'missing'), TEMP: undefined, TMP: undefined }, async () => {
    const fresh = await import('../src/core/engines/spawn.mjs?no-temp');
    assert.equal(fresh.composeSpawnEnv().env.WORCA_HOME, fresh.agentHome());
  });
});

test('composeSpawnEnv: the scratch settings file reaches the agent, even scrubbed', async () => {
  await withEnv({ WORCA_SETTINGS_FILE: '/s/settings.json' }, () => {
    assert.equal(composeSpawnEnv({ envScrub: true }).env.WORCA_SETTINGS_FILE, '/s/settings.json');
    assert.equal(composeSpawnEnv({ envScrub: false }).env.WORCA_SETTINGS_FILE, '/s/settings.json');
  });
  await withEnv({ WORCA_SETTINGS_FILE: undefined }, () => {
    assert.equal('WORCA_SETTINGS_FILE' in composeSpawnEnv({ envScrub: true }).env, false);
  });
});

test('composeSpawnEnv: overlay wins, host pid added last, GitHub credentials stripped', () => {
  process.env.GH_TOKEN = 'ghp_test';
  try {
    const { env, scrubbed } = composeSpawnEnv({ envScrub: false, overlay: { ANTHROPIC_MODEL: 'm' }, hostPid: 42 });
    assert.equal(scrubbed, false);
    assert.equal(env.ANTHROPIC_MODEL, 'm');
    assert.equal(env.WORCA_HOST_PID, '42');
    assert.equal(env.GH_TOKEN, undefined);
  } finally { delete process.env.GH_TOKEN; }
});

test('composeSpawnEnv: the child gets a throwaway WORCA_HOME also when the host has none: its worca commands never write the person\'s live data', async () => {
  await withEnv({ WORCA_HOME: undefined }, () => {
    assert.equal(composeSpawnEnv({ overlay: { WORCA_TEST_CONCURRENCY: '2' } }).env.WORCA_HOME, agentHome());
  });
});

test('composeSpawnEnv: the host WORCA_HOME never reaches the child, scrubbed or not, even when allowlisted', () => {
  const saved = process.env.WORCA_HOME;
  process.env.WORCA_HOME = '/live/store';
  try {
    for (const envScrub of [false, true]) {
      const home = composeSpawnEnv({ envScrub, envAllowlist: ['WORCA_HOME'] }).env.WORCA_HOME;
      assert.equal(home, agentHome(), `scrub ${envScrub}`);
      assert.ok(home.startsWith(tmpdir()), home);
    }
    assert.equal(composeSpawnEnv({ envScrub: false, runEnv: { WORCA_HOME: '/chat/home' } }).env.WORCA_HOME, '/chat/home');
    assert.equal(composeSpawnEnv({ envScrub: true, overlay: { WORCA_HOME: '/chat/home' } }).env.WORCA_HOME, '/chat/home');
  } finally {
    if (saved === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = saved;
  }
});

test('composeSpawnEnv: a proxy URL with a login never reaches the child; NO_PROXY and a login-free URL do', () => {
  const saved = Object.fromEntries(['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'NO_PROXY'].map((k) => [k, process.env[k]]));
  const restore = () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
  try {
    for (const k of ['https_proxy', 'http_proxy']) delete process.env[k];
    Object.assign(process.env, { HTTPS_PROXY: 'http://ACME%5Cjdoe:s3cret@proxy.corp.example:8080', HTTP_PROXY: 'http://proxy.corp.example:8080', NO_PROXY: 'intranet.example' });
    for (const envScrub of [false, true]) {
      const { env } = composeSpawnEnv({ envScrub });
      for (const [k, v] of Object.entries(env)) assert.doesNotMatch(String(v), /s3cret/, `${k} (scrub ${envScrub})`);
      assert.equal(env.HTTP_PROXY, undefined, 'all proxy URLs go, or the child would be half-routed');
      assert.equal(env.NO_PROXY, 'intranet.example');
    }
    process.env.HTTPS_PROXY = 'http://127.0.0.1:3128';
    assert.equal(composeSpawnEnv({ envScrub: true }).env.HTTPS_PROXY, 'http://127.0.0.1:3128');
    Object.assign(process.env, { ALL_PROXY: 'http://u:s3cret@proxy:8080', npm_config_https_proxy: 'http://u:s3cret@proxy:8080', FTP_PROXY: 'http://proxy:21' });
    const env = composeSpawnEnv({ envScrub: false, envAllowlist: [] }).env;
    for (const [k, v] of Object.entries(env)) assert.doesNotMatch(String(v), /s3cret/, k);
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:3128', 'a login-free HTTPS_PROXY stays');
    assert.equal(env.FTP_PROXY, 'http://proxy:21', 'a login-free alias stays');
  } finally { restore(); for (const k of ['ALL_PROXY', 'npm_config_https_proxy', 'FTP_PROXY']) delete process.env[k]; }
});

test('composeSpawnEnv: no E2B credential reaches a local agent, scrub on or off, allowlisted or in the overlay', async () => {
  const E2B = { E2B_API_KEY: 'e2b_secret', E2B_API_URL: 'http://localhost:3000', E2B_SANDBOX_URL: 'http://localhost:3002', WORCA_E2B_TEMPLATE: 't' };
  await withEnv(E2B, () => {
    for (const o of [{ envScrub: false }, { envScrub: true, envAllowlist: Object.keys(E2B) }, { envScrub: false, overlay: { E2B_API_KEY: 'x' } }]) {
      const { env } = composeSpawnEnv(o);
      for (const k of Object.keys(E2B)) assert.equal(k in env, false, `${k} (${JSON.stringify(o)})`);
    }
  });
});

import { runClaudeProcess } from '../src/core/engines/claude.mjs';
import { readdirSync } from 'node:fs';
import { tmpDir } from './helpers/tmp.mjs';

test('a staged invocation removes its temp dir when the spawn fails', async () => {
  const before = new Set(readdirSync(tmpdir()).filter((n) => n.startsWith('worca-claude-')));
  const err = await runClaudeProcess({
    cwd: tmpdir(), prompt: 'x'.repeat(30000), systemPrompt: 'S', permissionMode: 'acceptEdits',
    onEvent: () => {}, bin: join(tmp(), 'missing-claude'),
  }).then(() => null, (e) => e);
  assert.ok(err, 'rejects');
  const after = readdirSync(tmpdir()).filter((n) => n.startsWith('worca-claude-') && !before.has(n));
  assert.deepEqual(after, [], 'no staged dir left behind');
});

const LIMIT_LINE = "You've hit your session limit · resets 6pm (Europe/Sofia)";

test('Claude synthetic usage-limit frame terminates a lingering CLI with a graceful-pause class', POSIX, async () => {
  const frame = JSON.stringify({
    type: 'assistant',
    isApiErrorMessage: true,
    message: { model: '<synthetic>', content: [{ type: 'text', text: LIMIT_LINE }] },
    error: 'rate_limit',
  });
  const file = script([
    `printf '%s\\n' ${JSON.stringify(frame)}`,
    'exec sleep 30',
  ].join('\n'));
  const events = [];
  const started = Date.now();
  const err = await runClaudeProcess({
    cwd: tmpdir(), prompt: 'hi', systemPrompt: '', permissionMode: 'acceptEdits',
    onEvent: (e) => events.push(e), bin: file,
  }).then(() => null, (e) => e);
  assert.equal(err.errorClass, 'usage_limit');
  assert.match(err.message, /session limit.*resets 6pm/i);
  assert.ok(Date.now() - started < 2000, 'does not wait for the lingering CLI');
  assert.ok(events.some((e) => e.raw?.message?.model === '<synthetic>'), 'emits the limit event before termination');
});

test('Claude model text that quotes the usage-limit line does not end the run', POSIX, async () => {
  const frame = JSON.stringify({
    type: 'assistant',
    message: { model: 'claude-sonnet', content: [{ type: 'text', text: LIMIT_LINE }] },
  });
  const file = script([
    `printf '%s\\n' ${JSON.stringify(frame)}`,
    `printf '%s\\n' '{"type":"result","result":"done"}'`,
    'exit 0',
  ].join('\n'));
  const out = await runClaudeProcess({
    cwd: tmpdir(), prompt: 'hi', systemPrompt: '', permissionMode: 'acceptEdits',
    onEvent: () => {}, bin: file,
  });
  assert.equal(out.exitCode, 0);
  assert.equal(out.text, 'done');
});

const REFUSAL_FIXTURE = new URL('./fixtures/claude-stream/refusal.jsonl', import.meta.url).pathname;
const PLAIN_FIXTURE = new URL('./fixtures/ask/plain-text.jsonl', import.meta.url).pathname;
const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
function framesFile(frames) {
  const f = join(tmp(), 'frames.jsonl');
  writeFileSync(f, frames.map((o) => JSON.stringify(o)).join('\n') + '\n');
  return f;
}
const catThen = (file, ...tail) => script([`cat ${shq(file)}`, ...tail].join('\n'));
const runRefusal = (bin, over = {}) => runClaudeProcess({
  cwd: tmpdir(), prompt: 'hi', systemPrompt: '', permissionMode: 'acceptEdits', onEvent: () => {}, bin, ...over,
});
const mainRefusalAssistant = { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-x', content: [{ type: 'text', text: 'No.' }], stop_reason: 'refusal' } };
const endTurnResult = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', result: 'fine', total_cost_usd: 0.01 };

test('Claude refusal fixture at exit 0 rejects MODEL_REFUSAL after the result (cost) event', POSIX, async () => {
  const events = [];
  const err = await runRefusal(catThen(REFUSAL_FIXTURE, 'exit 0'), { onEvent: (e) => events.push({ e, at: 'event' }) })
    .then(() => null, (e) => e);
  assert.ok(err, 'rejects');
  assert.equal(err.code, 'MODEL_REFUSAL');
  assert.equal(err.errorClass, 'refusal');
  assert.equal(err.stopReason, 'refusal');
  assert.match(err.message, /Model refusal \(MODEL_REFUSAL\)/);
  assert.match(err.message, /The model declined this request\. Change the prompt or pick another model\. — I can't help/);
  const res = events.find(({ e }) => e.type === 'result');
  assert.ok(res, 'the result event is emitted before the rejection');
  assert.equal(res.e.costUsd, 0.023766);
});

test('Claude refusal with a lingering CLI rejects without waiting for it', POSIX, async () => {
  const started = Date.now();
  const err = await runRefusal(catThen(REFUSAL_FIXTURE, 'exec sleep 30')).then(() => null, (e) => e);
  assert.equal(err?.code, 'MODEL_REFUSAL');
  assert.ok(Date.now() - started < 2000, 'does not wait for the lingering CLI');
});

test('Claude refusal fixture at exit 1 rejects MODEL_REFUSAL', POSIX, async () => {
  const err = await runRefusal(catThen(REFUSAL_FIXTURE, 'exit 1')).then(() => null, (e) => e);
  assert.equal(err?.code, 'MODEL_REFUSAL');
  assert.equal(err.errorClass, 'refusal');
});

test('Claude main refusal frame, no result, exit 1: MODEL_REFUSAL with the exit error as its cause', POSIX, async () => {
  const err = await runRefusal(catThen(framesFile([mainRefusalAssistant]), 'exit 1')).then(() => null, (e) => e);
  assert.equal(err?.code, 'MODEL_REFUSAL');
  assert.ok(err.cause instanceof Error, 'the original exit error is kept as cause');
  assert.match(err.cause.message, /exited with code 1/);
});

test('Claude main assistant refusal with no result frame rejects MODEL_REFUSAL at exit 0', POSIX, async () => {
  const err = await runRefusal(catThen(framesFile([mainRefusalAssistant]), 'exit 0')).then(() => null, (e) => e);
  assert.equal(err?.code, 'MODEL_REFUSAL');
  assert.match(err.message, / — No\.$/);
});

test('Claude refusal result with empty text keeps the decline text from the assistant frame', POSIX, async () => {
  const emptyRefusalResult = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'refusal', result: '', total_cost_usd: 0.01 };
  const err = await runRefusal(catThen(framesFile([mainRefusalAssistant, emptyRefusalResult]), 'exec sleep 30')).then(() => null, (e) => e);
  assert.equal(err?.code, 'MODEL_REFUSAL');
  assert.match(err.message, / — No\.$/);
});

test('Claude main message_delta refusal with no result frame rejects MODEL_REFUSAL at exit 0', POSIX, async () => {
  const delta = { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', delta: { stop_reason: 'refusal' } } };
  const err = await runRefusal(catThen(framesFile([delta]), 'exit 0')).then(() => null, (e) => e);
  assert.equal(err?.code, 'MODEL_REFUSAL');
});

test('Claude main refusal frame then an end_turn result resolves (the result decides)', POSIX, async () => {
  const out = await runRefusal(catThen(framesFile([mainRefusalAssistant, endTurnResult]), 'exit 0'));
  assert.equal(out.exitCode, 0);
  assert.equal(out.text, 'fine');
});

test('Claude refusal frame then an abort stays an AbortError', POSIX, async () => {
  const ac = new AbortController();
  const err = await runRefusal(catThen(framesFile([mainRefusalAssistant]), 'exec sleep 30'), {
    signal: ac.signal,
    onEvent: (e) => { if (e.type === 'assistant') ac.abort(); },
  }).then(() => null, (e) => e);
  assert.equal(err?.name, 'AbortError');
  assert.notEqual(err.code, 'MODEL_REFUSAL');
});

test('Claude refusal frame then the synthetic usage-limit frame keeps usage_limit', POSIX, async () => {
  const limit = { type: 'assistant', isApiErrorMessage: true, error: 'rate_limit',
    message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your session limit · resets 6pm (Europe/Sofia)" }] } };
  const err = await runRefusal(catThen(framesFile([mainRefusalAssistant, limit]), 'exec sleep 30')).then(() => null, (e) => e);
  assert.equal(err?.errorClass, 'usage_limit');
});

test('Claude refusal text is redacted before the 200-char clip', POSIX, async () => {
  const refusal = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'refusal', result: `${'x'.repeat(197)}s3cr3t-value`, total_cost_usd: 0 };
  const err = await runRefusal(catThen(framesFile([refusal]), 'exit 0'), { redactValues: ['s3cr3t-value'] }).then(() => null, (e) => e);
  assert.equal(err?.code, 'MODEL_REFUSAL');
  assert.ok(!err.message.includes('s3cr3t'));
  assert.ok(!err.message.includes('s3c'), err.message);
});

test('Claude sub-agent refusal then a main end_turn result resolves', POSIX, async () => {
  const sub = { type: 'assistant', parent_tool_use_id: 'toolu_A', message: { model: 'claude-x', content: [{ type: 'text', text: 'No.' }], stop_reason: 'refusal' } };
  const out = await runRefusal(catThen(framesFile([sub, endTurnResult]), 'exit 0'));
  assert.equal(out.exitCode, 0);
});

test('Claude end_turn capture (plain-text.jsonl) still resolves with its result text', POSIX, async () => {
  const frames = readFileSync(PLAIN_FIXTURE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const expected = frames.find((f) => f.type === 'result').result;
  const out = await runRefusal(catThen(PLAIN_FIXTURE, 'exit 0'));
  assert.deepEqual({ exitCode: out.exitCode, text: out.text }, { exitCode: 0, text: expected });
});

async function onFakedWindows(dir, fn) {
  const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');
  const prevPath = process.env.PATH;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  process.env.PATH = dir;
  try { return await fn(); } finally {
    Object.defineProperty(process, 'platform', platformDesc);
    process.env.PATH = prevPath;
  }
}
const NODE_SHIM = (target) => [
  '@ECHO off', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', ')',
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`,
].join('\r\n');

test('a node-launched .cmd shim spawns node + the entry script, args and stdin intact, no shell; the note logs once', async () => {
  const dir = tmp();
  const out = join(dir, 'out.json');
  writeFileSync(join(dir, 'zz-spawn-shim.cmd'), NODE_SHIM('entry.js'));
  writeFileSync(join(dir, 'entry.js'),
    `let s=''; process.stdin.on('data',(d)=>{s+=d}); process.stdin.on('end',()=>{ require('node:fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({argv: process.argv.slice(2), stdin: s})); });`);
  const warns = [];
  const realWarn = console.warn;
  console.warn = (m) => warns.push(String(m));
  try {
    await onFakedWindows(dir, async () => {
      for (let i = 0; i < 2; i += 1) {
        await superviseSpawn(base({ file: 'zz-spawn-shim', args: ['-p', 'a & b "c"'], stdin: 'hello', cli: GENERIC_CLI }));
      }
    });
  } finally { console.warn = realWarn; }
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), { argv: ['-p', 'a & b "c"'], stdin: 'hello' });
  assert.equal(warns.filter((w) => w.includes('as node')).length, 1);
});

test('an unspawnable .cmd shim: the spawn error carries the resolver explanation', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'zz-spawn-noshim.cmd'), '@echo off\r\n');
  const err = await onFakedWindows(dir, () => superviseSpawn(base({
    file: 'zz-spawn-noshim', args: [], cli: GENERIC_CLI,
    spawnError: (e, prefix) => Object.assign(new Error(`${prefix}: ${e.message}`), { errorClass: 'network' }),
  })).then(() => null, (e) => e));
  assert.match(err.message, /script shim/);
  assert.equal(err.errorClass, 'network');
});

test('a scrubbed child env still gives the WORCA_CLAUDE_BIN finding for a missing file', POSIX, async () => {
  const missing = join(tmp(), 'no-such-claude');
  await withEnv({ WORCA_CLAUDE_BIN: missing }, async () => {
    const { env } = composeSpawnEnv({ envScrub: true });
    assert.ok(!('WORCA_CLAUDE_BIN' in env));
    await assert.rejects(
      superviseSpawn(base({ file: missing, args: [], cli: CLAUDE_CLI, env, spawnError: startFailure })),
      (err) => err.errorClass === 'cli' && err.cliFinding?.reason === 'var-no-file' && err.cliFinding?.variable === 'WORCA_CLAUDE_BIN',
    );
  });
});

test('a start error in a remote or sandbox environment gives no CLI finding', async () => {
  const enoent = () => Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
  const execEnv = { remote: true, spawn() { throw enoent(); } };
  await assert.rejects(
    superviseSpawn(base({ file: 'claude', args: [], cli: CLAUDE_CLI, execEnv, spawnError: startFailure })),
    (err) => err.errorClass === null && err.cliFinding === undefined,
  );
  assert.equal(startFailure(enoent(), 'x', { remote: true }).cliFinding, undefined);
  assert.equal(startFailure(enoent(), 'x', { env: {} }).errorClass, 'cli');
});

test('startFailure: ENOEXEC gives a cli error with the not-executable finding', async () => {
  const out = startFailure(Object.assign(new Error('spawn claude ENOEXEC'), { code: 'ENOEXEC' }), 'x', { env: {} });
  assert.equal(out.errorClass, 'cli');
  assert.equal(out.cliFinding.reason, 'not-executable');
});
