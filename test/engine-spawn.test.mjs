import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import childProcess from 'node:child_process';
import { superviseSpawn, buildSpawnEnv, composeSpawnEnv, agentHome } from '../src/core/engines/spawn.mjs';
import { GENERIC_CLI } from '../src/core/cli-resolve.mjs';
import { withEnv } from './helpers/with-env.mjs';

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

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async (pid, ms = 3000) => { const t = Date.now(); while (alive(pid) && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 25)); return !alive(pid); };

test('a stop kills the agent\'s whole process group — a background job dies with it', POSIX, async () => {
  const d = tmp();
  const pidFile = join(d, 'bg.pid');
  const file = script(`sleep 30 & echo $! > ${pidFile}; echo started; wait`);
  const ac = new AbortController();
  const p = superviseSpawn(base({ file, args: [], signal: ac.signal, onStdoutLine: (l) => { if (l === 'started') ac.abort(); } }))
    .then(() => null, (e) => e);
  const err = await p;
  assert.equal(err.name, 'AbortError');
  const bg = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(await waitDead(bg), `background job ${bg} was killed with the group`);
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

test('a CLI that ends before it has read its prompt fails that step with its own error, never the server', POSIX, async () => {
  const file = script('echo "unknown option" 1>&2; exit 2');
  const err = await superviseSpawn(base({ file, args: [], stdin: 'x'.repeat(4_000_000) })).then(() => null, (e) => e);
  assert.equal(err?.message, 'fake exited with code 2: unknown option');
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

import { runClaudeProcess } from '../src/core/engines/claude.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const LIMIT_LINE = "You've hit your session limit · resets 6pm (Europe/Sofia)";

test('a usage limit ends a Claude step at once with the class that pauses the run', POSIX, async () => {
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
  assert.ok(err.message.includes('resets 6pm'), 'the reset time survives: the run waits for it');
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

test('on Windows an npm command file starts its program without a shell: arguments and prompt arrive as they are', async () => {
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
});
