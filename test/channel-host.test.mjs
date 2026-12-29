import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { writePluginsLock, pluginCurrentDir } from '../src/core/plugins-lock.mjs';
import { writePluginConfig, readPluginState } from '../src/core/plugin-config.mjs';
import { PluginOpError } from '../src/core/plugin-shim.mjs';
import { setProxyEnv } from './helpers/proxy-net.mjs';
import { createChannelHost } from '../src/core/chat/channel-host.mjs';

useTempHome(after);
const restoreProxyOfTheShell = setProxyEnv({});
after(restoreProxyOfTheShell);

// Why: Older Node cancels a test that waits only on unref'd timers, as channel-host's RPC timers are.
const keepLoopAlive = setInterval(() => {}, 60_000);
after(() => clearInterval(keepLoopAlive));

const NAME = 'fixture-chat';
const SCHEMA = [{ key: 'token', type: 'text', label: 'Token', secret: true, required: true }];

const WORKER = [
  'export function createChannelWorker(ctx) {',
  '  return {',
  '    async start() {',
  "      ctx.log('info', 'starting with token ' + ctx.config.token);",
  "      ctx.log('info', 'x'.repeat(8 * 1024 - 3) + ctx.config.token + ' the end');",
  "      return { identity: 'fixture-bot' };",
  '    },',
  '    async stop() {},',
  '    async send(chatId, message) {',
  "      if (chatId === 'FAIL') { const e = new Error('slow down bot123456:AAHtokentokentokentokentoken'); e.kind = 'rate-limit'; e.retryAfterMs = 250; throw e; }",
  "      if (chatId === 'REFUSED') { const e = new Error('channel or message not found'); e.kind = 'plugin'; e.permanent = true; throw e; }",
  "      if (chatId === 'PLUGINERR') { const e = new Error('send failed'); e.kind = 'plugin'; throw e; }",
  "      if (chatId === 'CRASH') { process.exit(3); }",
  "      if (chatId === 'STATE') { await ctx.state.set('cursor', 41 + 1); return { ok: true }; }",
  "      if (chatId === 'EMIT') { ctx.emitMessage({ chatId: '77', userId: 'u9', text: '/status', meta: { platform: ctx.platform }, raw: { token: 'platform' } }); return { ok: true }; }",
  "      if (chatId === 'DEGRADE') { ctx.setStatus('degraded', 'partial outage'); return { ok: true }; }",
  "      if (chatId === 'HUGE') { process.stdout.write(JSON.stringify({ type: 'log', level: 'info', msg: 'x'.repeat(2 * 1024 * 1024) }) + String.fromCharCode(10)); return { ok: true }; }",
  "      if (chatId === 'BIGSTATE') { await ctx.state.set('big', 'x'.repeat(2 * 1024 * 1024)); return { ok: true }; }",
  '      return { ok: true };',
  '    },',
  '    async handleWebhook(req) {',
  "      if ((req.headers.authorization || '') === 'Bearer good') return { statusCode: 200, bodyB64: req.bodyB64 };",
  '      return { statusCode: 401 };',
  '    },',
  '  };',
  '}',
  'export async function validateConfig(config) {',
  "  if (config.token === 'sekret') return { ok: true, identity: 'fixture-bot' };",
  "  return { ok: false, errors: [{ field: 'token', message: 'bad token' }] };",
  '}',
].join('\n');

async function installFixture({ worker = WORKER, config = { token: 'sekret' } } = {}) {
  const cur = pluginCurrentDir(NAME);
  mkdirSync(join(cur, 'channel'), { recursive: true });
  writeFileSync(join(cur, 'worca-cc-plugin.json'), JSON.stringify({
    name: NAME,
    engines: { 'worca-cc-api': '>=2 <3' },
    chatChannels: [{
      id: 'main', displayName: 'Fixture', platform: 'testchat',
      module: './channel/worker.mjs', configSchema: SCHEMA,
    }],
  }));
  writeFileSync(join(cur, 'channel', 'worker.mjs'), worker);
  writePluginsLock({
    [NAME]: { repoUrl: 'https://example.test/fixture.git', subdir: '', pinnedSha: 'f'.repeat(40), version: null, enabled: true, installedAt: '2026-08-12T00:00:00.000Z' },
  });
  if (config) await writePluginConfig(NAME, SCHEMA, config);
}

async function waitFor(fn, { timeoutMs = 60_000, stepMs = 25, label = 'condition' } = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function collectingHost() {
  const seen = { inbound: [], status: [], logs: [] };
  const host = createChannelHost({
    logger: (level, msg) => seen.logs.push({ level, msg }),
    onInbound: (ev) => seen.inbound.push(ev),
    onStatus: (ev) => seen.status.push(ev),
  });
  return { host, seen };
}

test('full worker lifecycle: hello -> ready -> send RPC -> errors -> state -> inbound -> webhook -> stop', async () => {
  await installFixture();
  const { host, seen } = collectingHost();
  host.start();
  after(() => host.stop());

  await waitFor(() => host.status()[0]?.state === 'connected', { label: 'worker connected' });
  const row = host.status()[0];
  assert.equal(row.identity, 'fixture-bot');
  assert.equal(row.platform, 'testchat');

  const startLog = await waitFor(() => seen.logs.find((l) => /starting with token/.test(l.msg)), { label: 'start log' });
  assert.doesNotMatch(startLog.msg, /sekret/);
  const longLog = await waitFor(() => seen.logs.find((l) => /xxxx/.test(l.msg)), { label: 'a long line' });
  assert.match(longLog.msg, /xxx<re$/, 'masked before it is cut: no part of the secret stands at the cut');

  const ok = await host.sendMessage({
    plugin: NAME, channelId: 'main', chatId: '42',
    message: { title: 'hi', body: [{ kind: 'text', value: 'x' }], severity: 'info' },
  });
  assert.equal(ok.ok, true);

  await assert.rejects(
    host.sendMessage({ plugin: NAME, channelId: 'main', chatId: 'FAIL', message: { title: null, body: [], severity: 'info' } }),
    (err) => {
      assert.ok(err instanceof PluginOpError);
      assert.equal(err.kind, 'rate-limit');
      assert.equal(err.retryAfterMs, 250);
      assert.doesNotMatch(err.message, /AAHtokentoken/);
      return true;
    },
  );

  const asks = (chatId) => host.sendMessage({ plugin: NAME, channelId: 'main', chatId, message: { title: null, body: [], severity: 'info' } });
  await assert.rejects(asks('REFUSED'), (err) => err.kind === 'plugin' && err.permanent === true);
  await assert.rejects(asks('PLUGINERR'), (err) => err.kind === 'plugin' && err.permanent !== true);
  await assert.rejects(asks('FAIL'), (err) => err.kind === 'rate-limit' && err.permanent !== true);

  await host.sendMessage({ plugin: NAME, channelId: 'main', chatId: 'STATE', message: { title: null, body: [], severity: 'info' } });
  await waitFor(() => readPluginState(NAME).cursor === 42, { label: 'state persisted' });

  await host.sendMessage({ plugin: NAME, channelId: 'main', chatId: 'EMIT', message: { title: null, body: [], severity: 'info' } });
  const inbound = await waitFor(() => seen.inbound[0], { label: 'inbound message' });
  assert.equal(inbound.plugin, NAME);
  assert.equal(inbound.channelId, 'main');
  assert.deepEqual(inbound.msg, { chatId: '77', userId: 'u9', text: '/status', meta: { platform: 'testchat' } }, 'what else the plugin left on the message stays in the worker');

  await host.sendMessage({ plugin: NAME, channelId: 'main', chatId: 'DEGRADE', message: { title: null, body: [], severity: 'info' } });
  await waitFor(() => host.status()[0].state === 'degraded', { label: 'degraded status' });
  assert.ok(seen.status.some((s) => s.state === 'degraded' && s.detail === 'partial outage'));

  const res = await host.handleWebhook({
    plugin: NAME, channelId: 'main', method: 'POST', path: '/api/ingress/teams',
    headers: { authorization: 'Bearer good' }, bodyB64: Buffer.from('{"a":1}').toString('base64'),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(Buffer.from(res.bodyB64, 'base64').toString(), '{"a":1}');
  const bad = await host.handleWebhook({
    plugin: NAME, channelId: 'main', method: 'POST', path: '/x', headers: {}, bodyB64: '',
  });
  assert.equal(bad.statusCode, 401);

  const withDeliveries = host.status()[0];
  assert.ok(withDeliveries.deliveries.some((d) => d.ok === false && d.errorKind === 'rate-limit'));

  await host.sendMessage({ plugin: NAME, channelId: 'main', chatId: 'BIGSTATE', message: MSG });
  await waitFor(
    () => seen.logs.some((l) => l.level === 'warn' && /exceeds the 1 MiB frame cap/.test(l.msg)),
    { label: 'oversize state-delta warning' },
  );
  assert.equal(readPluginState(NAME).big, undefined, 'the oversize delta must stay unpersisted');

  await host.stop();
  assert.equal(host.status().length, 0);
});

test('crash -> backoff restart; oversize frame -> protocol violation restart', async () => {
  await installFixture();
  const { host, seen } = collectingHost();
  host.start();
  after(() => host.stop());
  await waitFor(() => host.status()[0]?.state === 'connected', { label: 'initial connect' });

  await assert.rejects(
    host.sendMessage({ plugin: NAME, channelId: 'main', chatId: 'CRASH', message: { title: null, body: [], severity: 'info' }, timeoutMs: 5000 }),
    (err) => err instanceof PluginOpError,
  );
  await waitFor(() => host.status()[0]?.state === 'disconnected' || host.status()[0]?.state === 'connecting', { label: 'crash noticed' });
  await waitFor(() => host.status()[0]?.state === 'connected', { label: 'restart after backoff' });
  assert.ok(seen.logs.some((l) => /restart in \d+ms/.test(l.msg)));

  await host.sendMessage({ plugin: NAME, channelId: 'main', chatId: 'HUGE', message: { title: null, body: [], severity: 'info' } }).catch(() => {});
  await waitFor(() => seen.logs.some((l) => /oversize frame/.test(l.msg)), { label: 'oversize log' });
  await waitFor(() => host.status()[0]?.state === 'connected', { label: 'restart after violation' });
  await host.stop();
});

import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';

function makeFakeProc({ backpressure = false, spawnFailed = false } = {}) {
  const p = new EventEmitter();
  p.pid = spawnFailed ? undefined : 12345;
  p.killed = false;
  p.exitCode = null;
  p.stdout = new PassThrough();
  p.stderr = new PassThrough();
  p.stdin = Object.assign(new EventEmitter(), {
    written: [],
    write(chunk) { this.written.push(String(chunk)); return !backpressure; },
  });
  p.kill = (sig) => {
    if (p.killed) return true;
    p.killed = true;
    p.exitCode = 0;
    queueMicrotask(() => p.emit('exit', 0, sig || 'SIGKILL'));
    return true;
  };
  return p;
}

async function makeFakeHost({ backoffMs = [10, 10, 10, 10], healthyAfterMs, procOpts, ...listeners } = {}) {
  await installFixture();
  const spawned = [];
  const logs = [];
  const host = createChannelHost({
    logger: (level, msg) => logs.push({ level, msg }),
    _backoffMs: backoffMs,
    ...(healthyAfterMs ? { _healthyAfterMs: healthyAfterMs } : {}),
    ...listeners,
    _spawn: (...args) => { const p = Object.assign(makeFakeProc(procOpts), { spawnArgs: args }); spawned.push(p); return p; },
  });
  return { host, spawned, logs };
}
const endWorkers = (spawned) => { for (const p of spawned) if (!p.killed && p.exitCode === null) p.emit('exit', 0, null); };
const MSG = { title: null, body: [], severity: 'info' };

test('a secret setting reaches a worker and --check over stdin only, never in arguments or environment', async () => {
  const { host, spawned } = await makeFakeHost();
  host.start();
  const check = host.checkChannel(NAME, 'main').catch(() => null);
  assert.equal(spawned.length, 2);
  for (const p of spawned) {
    assert.doesNotMatch(JSON.stringify(p.spawnArgs), /sekret/);
    assert.match(p.stdin.written.join(''), /sekret/);
  }
  endWorkers(spawned);
  await check;
  await host.stop();
});

test('workers and --check spawn as the container plugin user when there is one', async () => {
  await installFixture();
  const calls = [];
  const saved = { ...process.env };
  Object.assign(process.env, { WORCA_PLUGIN_USER: 'worca-plugin', WORCA_PLUGIN_HOME: '/data/plugin-home', WORCA_AGENT_GID: '1001' });
  try {
    const host = createChannelHost({
      logger: () => {}, _backoffMs: [10_000],
      _spawn: (file, args, opts) => { const p = makeFakeProc(); calls.push({ file, args, opts, p }); return p; },
    });
    host.start();
    const check = host.checkChannel(NAME, 'main', { timeoutMs: 50 }).catch(() => null);
    await check;
    assert.equal(calls.length, 2, 'one worker, one --check');
    for (const c of calls) {
      assert.equal(c.file, 'sudo');
      assert.deepEqual(c.args.slice(0, 5), ['-n', '-E', '-u', 'worca-plugin', '--']);
      assert.equal(c.opts.env.HOME, '/data/plugin-home');
      assert.ok(!Object.keys(c.opts.env).some((k) => k.startsWith('WORCA_')), 'still scrubbed');
      assert.equal(c.opts.detached, true);
    }
    assert.ok(calls[1].args.includes('--check'));
    endWorkers(calls.map((c) => c.p));
    await host.stop();
  } finally {
    for (const k of ['WORCA_PLUGIN_USER', 'WORCA_PLUGIN_HOME', 'WORCA_AGENT_GID']) {
      if (k in saved) process.env[k] = saved[k]; else delete process.env[k];
    }
  }
});
