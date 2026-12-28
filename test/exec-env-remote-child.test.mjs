import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeE2b } from '../src/core/exec-env/e2b-fake.mjs';
import { E2bExecEnv } from '../src/core/exec-env/e2b-env.mjs';
import { superviseSpawn } from '../src/core/engines/spawn.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { scratchDirs, fixture, makeEnvOpts } from './helpers/e2b-fixture.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'e2b mode is POSIX-only' : false };
const { tmp, cleanup } = scratchDirs(); after(cleanup);
useTempHome(after, 'worca-remote-child-home-');

const until = (cond, p) => Promise.race([new Promise((r) => { const iv = setInterval(() => { if (cond()) { clearInterval(iv); r(); } }, 5); }),
  p.then(() => {}, () => {})]);

async function started(extra = {}, { missing = [], onCommand = null, ...sdkOpts } = {}) {
  const f = fixture(tmp);
  const probes = [];
  const sdk = createFakeE2b({ root: tmp('worca-e2b-root-'), ...sdkOpts, onCommand: (cmd, o) => {
    const cli = cmd.match(/^command -v '([^']+)'/)?.[1];
    if (cli) { probes.push(cli); return { lines: missing.includes(cli) ? [] : [`/usr/local/bin/${cli}`] }; }
    return onCommand ? onCommand(cmd, o) : null;
  } });
  const env = new E2bExecEnv(makeEnvOpts(tmp, sdk, f, extra));
  await env.start();
  return { f, sdk, env, probes };
}

function supervise(env, { file = 'bash', args, cwd, stdin = null, signal, stagedDir = null, childEnv = {} }) {
  const lines = [];
  const p = superviseSpawn({
    file, args, displayBin: 'claude', cwd, env: childEnv, stdin, signal, asAgent: false, stagedDir,
    cleanup: () => {}, onEvent: () => {}, onStdoutLine: (l) => lines.push(l), stdoutErrorDetail: () => '',
    classify: () => null, spawnError: (err) => err, onDone: (code) => ({ exitCode: code }), execEnv: env,
  });
  return p.then((result) => ({ lines, result }));
}

test('a command that fails or is stopped still brings home what it wrote, code and files', POSIX, async () => {
  const { f, env } = await started();
  for (const end of ['exit 3', 'sleep 5']) {
    const out = join(f.pipelineDir, `${end}.md`); const code = `${end}.txt`;
    const ac = new AbortController();
    const p = supervise(env, { args: ['-c', `echo code > '${code}'; echo written > '${env.sb(out)}'; ${end}`], cwd: f.repo, signal: ac.signal });
    if (end !== 'exit 3') { await until(() => existsSync(env.sb(out)), p); ac.abort(); }
    await assert.rejects(p);
    assert.deepEqual([out, join(f.repo, code)].map((file) => existsSync(file)), [true, true], end);
  }
  await env.close('test');
});

const STREAM = [
  JSON.stringify({ type: 'system', subtype: 'init', session_id: '11111111-2222-3333-4444-555555555555' }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }),
  JSON.stringify({ type: 'result', subtype: 'success', result: 'done', total_cost_usd: 0.01 }),
];

function withEnv(vars, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) { prev[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return fn().finally(() => { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

test('runClaude runs claude in the sandbox: no host guard, allowlisted env, never the server credential, hidden in every event should claude print it', POSIX, () =>
  withEnv({ WORCA_MOCK: undefined, ORCH_MOCK: undefined, WORCA_HOST_GUARD: '1', GH_TOKEN: 'ghp_host', WORCA_HOST_PID: String(process.pid),
    WORCA_HEARTBEAT_TOKEN: 'hb', OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Bearer x', E2B_API_KEY: 'e2b_k', WORCA_E2B_TEMPLATE: 't' }, async () => {
    let seen;
    const credential = 'server-oauth-0123456789';
    const said = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `it is ${credential}` }] } });
    const { f, env } = await started({ env: { CLAUDE_CODE_OAUTH_TOKEN: credential } }, { onCommand: (cmd, o) => {
      if (cmd.startsWith("'claude'")) { seen = { cmd, envs: o.envs }; return { lines: [STREAM[0], said, STREAM[2]], exitCode: 0 }; }
      return null;
    } });
    const events = [];
    const r = await runClaude({ cwd: f.repo, prompt: 'hello', systemPrompt: 'sys', permissionMode: 'acceptEdits', execEnv: env,
      onEvent: (e) => events.push(e), resumeSessionId: 'abc-session' });
    assert.equal(r.text, 'done');
    assert.ok(events.some((e) => e.type === 'session' && e.sessionId === '11111111-2222-3333-4444-555555555555'));
    assert.equal(events.find((e) => e.type === 'text').text, 'it is [redacted]');
    assert.equal(JSON.stringify(events).includes(credential), false);
    assert.match(seen.cmd, /'--resume' 'abc-session'/);
    assert.doesNotMatch(seen.cmd, /host-guard\.mjs/, 'no host guard hook in --settings');
    assert.equal(seen.envs.WORCA_HOST_PID, undefined);
    assert.equal(seen.envs.CLAUDE_CODE_OAUTH_TOKEN, undefined, 'the server credential stays in worca');
    assert.equal(seen.envs.GH_TOKEN, undefined);
    assert.equal(seen.envs.PATH, undefined);
    for (const k of ['WORCA_HEARTBEAT_TOKEN', 'OTEL_EXPORTER_OTLP_HEADERS', 'E2B_API_KEY', 'WORCA_E2B_TEMPLATE']) assert.equal(k in seen.envs, false, k);
    await env.close('test');
  }));


