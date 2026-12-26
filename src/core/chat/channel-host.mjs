import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { PluginOpError, pluginChildSpawn, killPluginChild, warnWithheldProxy } from '../plugin-shim.mjs';
import { negotiatedApi } from '../plugin-manifest.mjs';
import { pluginManifest } from '../plugin-manifest-read.mjs';
import { WORCA_PLUGIN_API } from '../plugin-api.mjs';
import { enabledPlugins, pluginCurrentDir } from '../plugins-lock.mjs';
import { readPluginConfig, readPluginState, writePluginState } from '../plugin-config.mjs';
import { encodeFrame, decodeFrame, isValidMessage, isValidSendOptions, isValidHistory, CONTROL_LIMITS, MAX_FRAME_BYTES, INBOUND_LIMITS, FILE_REF_RE, FILE_LIMITS } from './channel-protocol.mjs';
import { redactMessengerTokens } from './redact.mjs';
import { streamTail } from '../ask/redact.mjs';
import { isMockEnv } from '../model-env.mjs';
import { lastWords } from '../../shared/error-text.mjs';

const CHILD_PATH = fileURLToPath(new URL('./channel-worker-child.mjs', import.meta.url));

const RESTART_BACKOFF_MS = [1000, 5000, 30000, 60000];
const MAX_CONSECUTIVE_FAILURES = 10;
const HEALTHY_AFTER_MS = 60000;
const PING_INTERVAL_MS = 30000;
const SHUTDOWN_GRACE_MS = 5000;
const MAX_OUT_QUEUE = 100;
const DELIVERY_RING_SIZE = 50;
const LOG_LINE_CHARS = 8 * 1024;

const workerKey = (plugin, channelId) => `${plugin}/${channelId}`;

function refused(err) {
  err.permanent = true;
  return err;
}

const CHUNK_VERDICT = Symbol('file-chunk verdict');

let _mockBehavior = null;
const _mockSent = [];

export function setMockChannelBehavior(map) {
  _mockBehavior = map && typeof map === 'object' ? map : null;
}

export function mockSentMessages() { return _mockSent.slice(); }

export function clearMockSentMessages() { _mockSent.length = 0; }
const _mockReplies = [];
export function mockInteractionReplies() { return _mockReplies.slice(); }
export function clearMockInteractionReplies() { _mockReplies.length = 0; }

export function withoutControls(message) {
  if (!Array.isArray(message.controls)) return message;
  const links = message.controls.filter((c) => c.kind === 'link')
    .flatMap((c) => [{ kind: 'text', value: '\n' }, { kind: 'link', value: c.label, href: c.url }]);
  const { controls: _drop, ...rest } = message;
  return { ...rest, body: [...rest.body, ...links] };
}

export function discoverChannels() {
  const out = [];
  for (const name of enabledPlugins({ blank: true })) {
    const dir = pluginCurrentDir(name);
    const { manifest } = pluginManifest(name);
    if (!manifest) continue;
    for (const ch of manifest.chatChannels) {
      const missing = (ch.configSchema || [])
        .filter((f) => f.required)
        .filter((f) => {
          const v = readPluginConfig(name, ch.configSchema)[f.key];
          return v === undefined || v === null || v === '';
        })
        .map((f) => f.key);
      out.push({
        plugin: name,
        channelId: ch.id,
        displayName: ch.displayName,
        platform: ch.platform,
        ingress: ch.ingress,
        capabilities: ch.capabilities,
        ...(ch.attachmentHosts ? { attachmentHosts: ch.attachmentHosts } : {}),
        configSchema: ch.configSchema,
        modulePath: resolve(dir, ch.module),
        apiVersion: negotiatedApi(manifest.engines?.worcaApi) ?? WORCA_PLUGIN_API,
        missingConfig: missing,
      });
    }
  }
  return out;
}

export function createChannelHost({ logger, onInbound, onInteraction, onStatus, _spawn = spawn, _backoffMs = RESTART_BACKOFF_MS, _healthyAfterMs = HEALTHY_AFTER_MS } = {}) {
  const log = typeof logger === 'function' ? logger : (level, msg) => console.error(`chat ${level}: ${msg}`);
  const workers = new Map();
  let stopping = false;

  const makeRedactor = (entry) => {
    let values = [];
    try {
      const cfg = readPluginConfig(entry.plugin, entry.configSchema);
      values = (entry.configSchema || [])
        .filter((f) => f.secret)
        .map((f) => cfg[f.key])
        .filter((v) => typeof v === 'string' && v.length >= 4);
    } catch {}
    return (s) => values.reduce((acc, v) => acc.split(v).join('<redacted>'), redactMessengerTokens(s));
  };

  const setStatus = (w, state, detail = null) => {
    const red = detail == null ? null : w.redact(detail);
    if (w.state === state && w.detail === red) return;
    if (state === 'connected' && w.state !== 'connected') w.healthySince = Date.now();
    w.state = state;
    w.detail = red;
    try { onStatus?.({ plugin: w.entry.plugin, channelId: w.entry.channelId, platform: w.entry.platform, state, detail: red }); }
    // Why: A throw from the listener would escape an exit event and crash the server.
    catch {}
  };

  const rejectPending = (w, err) => {
    for (const [, p] of w.pending) { clearTimeout(p.timer); p.reject(err); }
    w.pending.clear();
  };

  const pushDelivery = (w, rec) => {
    w.deliveries.push({ at: new Date().toISOString(), ...rec });
    if (w.deliveries.length > DELIVERY_RING_SIZE) w.deliveries.shift();
  };

  const writeFrame = (w, frame) => {
    if (!w.proc?.stdin || w.proc.killed) throw new PluginOpError('plugin', 'worker is not running');
    if (w.backpressured || w.outQueue.length) {
      w.outQueue.push(frame);
      while (w.outQueue.length > MAX_OUT_QUEUE) {
        const dropped = w.outQueue.shift();
        w.dropped += 1;
        const p = dropped?.id ? w.pending.get(dropped.id) : null;
        if (p) { w.pending.delete(dropped.id); clearTimeout(p.timer); p.reject(new PluginOpError('rate-limit', 'outbound queue overflow; frame dropped')); }
      }
      return;
    }
    const ok = w.proc.stdin.write(encodeFrame(frame));
    if (!ok) {
      w.backpressured = true;
      w.proc.stdin.once('drain', () => flushQueue(w));
    }
  };
  const flushQueue = (w) => {
    w.backpressured = false;
    while (w.outQueue.length && w.proc && !w.proc.killed) {
      if (!w.proc.stdin.write(encodeFrame(w.outQueue.shift()))) {
        w.backpressured = true;
        w.proc.stdin.once('drain', () => flushQueue(w));
        return;
      }
    }
  };

  const handleFrame = (w, frame) => {
    switch (frame.type) {
      case 'ready':
        w.identity = frame.identity ?? null;
        if (!w.statusSinceSpawn) setStatus(w, 'connected', null);
        break;
      case 'status':
        w.statusSinceSpawn = true;
        setStatus(w, frame.state, frame.detail ?? null);
        break;
      case 'inbound':
        // Why: This channel was approved as outbound-only: a message it sends anyway could run commands.
        if (!w.entry.capabilities.inbound) break;
        try { onInbound?.({ plugin: w.entry.plugin, channelId: w.entry.channelId, platform: w.entry.platform, msg: frame.msg }); }
        catch (err) { log('error', `chat inbound handler failed: ${w.redact(err?.message || err)}`); }
        break;
      case 'interaction':
        if (!w.entry.capabilities.inbound || w.entry.capabilities.interactive !== true) break;
        try { onInteraction?.({ plugin: w.entry.plugin, channelId: w.entry.channelId, platform: w.entry.platform, evt: frame.evt }); }
        catch (err) { log('error', `chat interaction handler failed: ${w.redact(err?.message || err)}`); }
        break;
      case 'file-chunk': {
        const p = w.pending.get(frame.id);
        if (!p?.onChunk) break;
        const settle = p.onChunk(frame);
        if (settle) { w.pending.delete(frame.id); clearTimeout(p.timer); p.resolve(settle); }
        break;
      }
      case 'send-result':
      case 'webhook-result': {
        const p = w.pending.get(frame.id);
        if (!p) break;
        w.pending.delete(frame.id);
        clearTimeout(p.timer);
        p.resolve(frame);
        break;
      }
      case 'state-delta':
        try { writePluginState(w.entry.plugin, frame.delta); }
        catch (err) { log('error', `chat state persist failed for ${w.key}: ${err?.message || err}`); }
        break;
      case 'pong':
        w.missedPongs = 0;
        break;
      case 'log':
        log(frame.level || 'info', `[chat:${w.key}] ${w.redact(frame.msg).slice(0, LOG_LINE_CHARS)}`);
        break;
      default:
        break;
    }
  };

  const spawnWorker = (w) => {
    if (stopping) return;
    setStatus(w, 'connecting', null);
    warnWithheldProxy();
    const run = pluginChildSpawn([...(process.env.WORCA_PLUGIN_INSPECT ? ['--inspect'] : []), CHILD_PATH]);
    const proc = _spawn(run.file, run.args, { ...run.options, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = () => killPluginChild(proc, run.user);
    w.proc = proc;
    w.kill = kill;
    w.missedPongs = 0;
    w.spawnedAt = Date.now();
    w.statusSinceSpawn = false;

    // Why: Without this listener, EPIPE from a dying worker is an uncaught error that ends the server.
    proc.stdin?.on('error', () => {});
    const stderrTail = streamTail(32_000, w.redact);
    proc.stderr?.setEncoding('utf8');
    proc.stderr?.on('data', (d) => stderrTail.add(d));

    const rl = proc.stdout ? createInterface({ input: proc.stdout, crlfDelay: Infinity }) : null;
    rl?.on('line', (line) => {
      if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) {
        log('error', `[chat:${w.key}] oversize frame; protocol violation, restarting worker`);
        kill();
        return;
      }
      const frame = decodeFrame(line);
      if (!frame) { log('warn', `[chat:${w.key}] invalid worker frame dropped`); return; }
      handleFrame(w, frame);
    });

    w.pingTimer = setInterval(() => {
      if (!w.proc || w.proc.killed) return;
      w.missedPongs += 1;
      if (w.missedPongs > 2) {
        log('warn', `[chat:${w.key}] unresponsive (missed pongs); restarting worker`);
        kill();
        return;
      }
      try { writeFrame(w, { type: 'ping', id: `ping-${Date.now()}` }); } catch {}
    }, PING_INTERVAL_MS);
    w.pingTimer.unref?.();

    const onExit = (code, signal) => {
      // Why: Node may send 'exit' after 'error' for one child: a second pass would start a second worker.
      if (w.proc !== proc) return;
      clearInterval(w.pingTimer);
      w.proc = null;
      w.outQueue.length = 0;
      w.backpressured = false;
      rejectPending(w, new PluginOpError('plugin', `worker exited (${signal || code})`));
      if (stopping || w.removed) { setStatus(w, 'disconnected', null); return; }
      if (w.shuttingDown) { w.shuttingDown = false; setStatus(w, 'disconnected', null); return; }

      const healthyLongEnough = w.healthySince && Date.now() - w.healthySince > _healthyAfterMs;
      w.consecutiveFailures = healthyLongEnough ? 1 : w.consecutiveFailures + 1;
      w.healthySince = null;
      const detail = w.spawnErrorDetail || lastWords(stderrTail.text()).slice(-2000) || `exit ${signal || code}`;
      w.spawnErrorDetail = null;
      if (w.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        log('error', `[chat:${w.key}] giving up after ${w.consecutiveFailures} failures: ${w.redact(detail)}`);
        setStatus(w, 'failed', detail);
        return;
      }
      const delay = _backoffMs[Math.min(w.consecutiveFailures - 1, _backoffMs.length - 1)];
      log('warn', `[chat:${w.key}] worker exited (${signal || code}); restart in ${delay}ms`);
      setStatus(w, 'disconnected', detail);
      w.restartTimer = setTimeout(() => spawnWorker(w), delay);
      w.restartTimer.unref?.();
    };
    proc.on('exit', onExit);
    proc.on('error', (err) => {
      const msg = w.redact(err?.message || String(err));
      log('error', `[chat:${w.key}] worker process error: ${msg}`);
      if (proc.pid) kill();
      else { w.spawnErrorDetail = msg; onExit(-1, null); }
    });

    // Why: Secrets go only over stdin: other processes can read a child's arguments and environment.
    try {
      writeFrame(w, {
        type: 'hello',
        apiVersion: w.entry.apiVersion,
        plugin: w.entry.plugin,
        channelId: w.entry.channelId,
        platform: w.entry.platform,
        module: w.entry.modulePath,
        config: readPluginConfig(w.entry.plugin, w.entry.configSchema),
        state: readPluginState(w.entry.plugin),
        mock: false,
      });
    } catch (err) {
      log('error', `[chat:${w.key}] hello failed: ${w.redact(err?.message || err)}`);
    }
  };

  const makeRecord = (entry) => ({
    key: workerKey(entry.plugin, entry.channelId),
    entry,
    redact: makeRedactor(entry),
    proc: null,
    state: 'disconnected',
    detail: null,
    identity: null,
    pending: new Map(),
    outQueue: [],
    backpressured: false,
    dropped: 0,
    deliveries: [],
    consecutiveFailures: 0,
    healthySince: null,
    statusSinceSpawn: false,
    spawnErrorDetail: null,
    missedPongs: 0,
    shuttingDown: false,
    removed: false,
    pingTimer: null,
    restartTimer: null,
    mock: false,
  });

  const startEntry = (entry) => {
    const key = workerKey(entry.plugin, entry.channelId);
    if (workers.has(key)) return;
    const w = makeRecord(entry);
    workers.set(key, w);
    if (entry.missingConfig.length) {
      setStatus(w, 'unconfigured', `missing config: ${entry.missingConfig.join(', ')}`);
      return;
    }
    if (isMockEnv()) {
      w.mock = true;
      w.identity = 'mock';
      setStatus(w, 'connected', null);
      return;
    }
    spawnWorker(w);
  };

  const stopWorker = async (w) => {
    w.removed = true;
    clearTimeout(w.restartTimer);
    clearInterval(w.pingTimer);
    const proc = w.proc;
    const kill = w.kill;
    if (!proc || proc.killed) { setStatus(w, 'disconnected', null); return; }
    w.shuttingDown = true;
    try { writeFrame(w, { type: 'shutdown' }); } catch {}
    await new Promise((resolveWait) => {
      const t = setTimeout(kill, SHUTDOWN_GRACE_MS);
      t.unref?.();
      proc.once('exit', () => { clearTimeout(t); resolveWait(); });
      if (proc.exitCode !== null) { clearTimeout(t); resolveWait(); }
    });
  };

  const rpc = (w, frame, timeoutMs, kindOnTimeout = 'timeout', onChunk = null) => new Promise((resolveRpc, rejectRpc) => {
    const timer = setTimeout(() => {
      w.pending.delete(frame.id);
      const qi = w.outQueue.findIndex((f) => f && f.id === frame.id);
      if (qi >= 0) w.outQueue.splice(qi, 1);
      rejectRpc(new PluginOpError(kindOnTimeout, `worker did not answer within ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    w.pending.set(frame.id, { resolve: resolveRpc, reject: rejectRpc, timer, onChunk });
    try { writeFrame(w, frame); } catch (err) {
      w.pending.delete(frame.id);
      clearTimeout(timer);
      rejectRpc(err instanceof PluginOpError ? err : new PluginOpError('plugin', err?.message || String(err)));
    }
  });

  let rpcSeq = 0;

  return {
    start(filter) {
      for (const entry of discoverChannels()) {
        if (filter && (entry.plugin !== filter.plugin || entry.channelId !== filter.channelId)) continue;
        startEntry(entry);
      }
    },

    async stop() {
      stopping = true;
      await Promise.all([...workers.values()].map((w) => stopWorker(w)));
      workers.clear();
      stopping = false;
    },

    async reloadPlugin(name) {
      const mine = [...workers.values()].filter((w) => w.entry.plugin === name);
      await Promise.all(mine.map((w) => stopWorker(w)));
      for (const w of mine) workers.delete(w.key);
      for (const entry of discoverChannels().filter((e) => e.plugin === name)) startEntry(entry);
    },

    list() { return [...workers.values()].map((w) => w.entry); },

    status() {
      return [...workers.values()].map((w) => ({
        plugin: w.entry.plugin,
        channelId: w.entry.channelId,
        displayName: w.entry.displayName,
        platform: w.entry.platform,
        ingress: w.entry.ingress,
        capabilities: w.entry.capabilities,
        state: w.state,
        detail: w.detail,
        identity: w.identity,
        dropped: w.dropped,
        restarts: w.consecutiveFailures,
        deliveries: w.deliveries.slice(),
        missingConfig: [...(w.entry.missingConfig || [])],
      }));
    },

    async sendMessage({ plugin, channelId, chatId, message, options = null, timeoutMs = 15000 }) {
      if (!isValidMessage(message)) throw refused(new PluginOpError('plugin', 'invalid NormalizedMessage'));
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new PluginOpError('plugin', `no such channel worker "${plugin}/${channelId}"`);
      const interactive = w.entry.capabilities.interactive === true;
      if (options && !interactive) throw new PluginOpError('plugin', 'channel is not interactive (edits and threads need the interactive capability)');
      if (options && !isValidSendOptions(options)) throw new PluginOpError('plugin', 'invalid send options');
      const msg = interactive ? message : withoutControls(message);
      if (w.mock) {
        const behavior = _mockBehavior?.[w.key] ?? _mockBehavior?.['*'];
        _mockSent.push({ plugin, channelId, chatId, message: msg, ...(options ? { options } : {}) });
        if (behavior?.send) {
          const r = await behavior.send(chatId, msg, options);
          pushDelivery(w, { chatId, ok: true });
          return r ?? { ok: true };
        }
        pushDelivery(w, { chatId, ok: true });
        return { ok: true };
      }
      if (w.state === 'unconfigured' || w.state === 'failed' || !w.proc) {
        throw new PluginOpError('plugin', `channel worker is ${w.state}`);
      }
      const id = `s-${++rpcSeq}`;
      const res = await rpc(w, { type: 'send', id, chatId, message: msg, ...(options ? { options } : {}) }, timeoutMs);
      if (res.ok) {
        pushDelivery(w, { chatId, ok: true });
        return { ok: true, ...(res.detail && typeof res.detail === 'object' && !Array.isArray(res.detail) ? { detail: res.detail } : {}) };
      }
      pushDelivery(w, { chatId, ok: false, errorKind: res.error?.kind || 'plugin' });
      const err = new PluginOpError(res.error?.kind || 'plugin', w.redact(res.error?.message || 'send failed'));
      if (Number.isFinite(res.error?.retryAfterMs)) err.retryAfterMs = res.error.retryAfterMs;
      throw res.error?.permanent === true ? refused(err) : err;
    },

    async replyInteraction({ plugin, channelId, interactionId, text, timeoutMs = 15000 }) {
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new PluginOpError('plugin', `no such channel worker "${plugin}/${channelId}"`);
      if (w.entry.capabilities.interactive !== true) throw new PluginOpError('plugin', 'channel is not interactive');
      const body = String(text || '').slice(0, CONTROL_LIMITS.replyText) || '…';
      if (w.mock) { _mockReplies.push({ plugin, channelId, interactionId, text: body }); return { ok: true }; }
      if (w.state === 'unconfigured' || w.state === 'failed' || !w.proc) throw new PluginOpError('plugin', `channel worker is ${w.state}`);
      const res = await rpc(w, { type: 'interaction-reply', id: `r-${++rpcSeq}`, interactionId, text: body }, timeoutMs);
      if (res.ok) return { ok: true };
      throw new PluginOpError(res.error?.kind || 'plugin', w.redact(res.error?.message || 'reply failed'));
    },

    async react({ plugin, channelId, chatId, messageId, emoji, on, timeoutMs = 60000 }) {
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new PluginOpError('plugin', `no such channel worker "${plugin}/${channelId}"`);
      if (w.entry.capabilities.interactive !== true) throw refused(new PluginOpError('plugin', 'channel is not interactive'));
      const frame = { chatId: String(chatId), messageId: String(messageId), emoji: String(emoji), on: on === true };
      if (w.mock) {
        const behavior = _mockBehavior?.[w.key] ?? _mockBehavior?.['*'];
        if (behavior?.react) await behavior.react(frame);
        return { ok: true };
      }
      if (w.state === 'unconfigured' || w.state === 'failed' || !w.proc) throw new PluginOpError('plugin', `channel worker is ${w.state}`);
      const res = await rpc(w, { type: 'react', id: `x-${++rpcSeq}`, ...frame }, timeoutMs);
      if (res.ok) return { ok: true };
      const err = new PluginOpError(res.error?.kind || 'plugin', w.redact(res.error?.message || 'reaction failed'));
      if (Number.isFinite(res.error?.retryAfterMs)) err.retryAfterMs = res.error.retryAfterMs;
      throw res.error?.permanent === true ? refused(err) : err;
    },

    async typing({ plugin, channelId, chatId, on, timeoutMs = 15000 }) {
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new PluginOpError('plugin', `no such channel worker "${plugin}/${channelId}"`);
      if (w.entry.capabilities.interactive !== true) throw refused(new PluginOpError('plugin', 'channel is not interactive'));
      const frame = { chatId: String(chatId), on: on === true };
      if (w.mock) {
        const behavior = _mockBehavior?.[w.key] ?? _mockBehavior?.['*'];
        if (behavior?.typing) await behavior.typing(frame);
        return { ok: true };
      }
      if (w.state === 'unconfigured' || w.state === 'failed' || !w.proc) throw new PluginOpError('plugin', `channel worker is ${w.state}`);
      const res = await rpc(w, { type: 'typing', id: `t-${++rpcSeq}`, ...frame }, timeoutMs);
      if (res.ok) return { ok: true };
      const err = new PluginOpError(res.error?.kind || 'plugin', w.redact(res.error?.message || 'typing failed'));
      if (Number.isFinite(res.error?.retryAfterMs)) err.retryAfterMs = res.error.retryAfterMs;
      throw res.error?.permanent === true ? refused(err) : err;
    },

    async history({ plugin, channelId, chatId, before, limit, timeoutMs = 30000 }) {
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new PluginOpError('plugin', `no such channel worker "${plugin}/${channelId}"`);
      if (w.entry.capabilities.interactive !== true) throw refused(new PluginOpError('plugin', 'channel is not interactive'));
      const frame = { chatId: String(chatId), before: String(before),
        limit: Math.max(1, Math.min(INBOUND_LIMITS.history, Math.trunc(Number(limit)) || 1)) };
      let messages;
      if (w.mock) {
        const behavior = _mockBehavior?.[w.key] ?? _mockBehavior?.['*'];
        messages = behavior?.history ? await behavior.history(frame) : [];
      } else {
        if (w.state === 'unconfigured' || w.state === 'failed' || !w.proc) throw new PluginOpError('plugin', `channel worker is ${w.state}`);
        const res = await rpc(w, { type: 'history', id: `h-${++rpcSeq}`, ...frame }, timeoutMs);
        if (!res.ok) {
          const err = new PluginOpError(res.error?.kind || 'plugin', w.redact(res.error?.message || 'history read failed'));
          if (Number.isFinite(res.error?.retryAfterMs)) err.retryAfterMs = res.error.retryAfterMs;
          throw res.error?.permanent === true ? refused(err) : err;
        }
        messages = res.detail?.messages;
      }
      if (!isValidHistory(messages)) throw new PluginOpError('protocol', 'the channel worker answered an invalid history');
      return messages.slice(-frame.limit);
    },

    async fetchFile({ plugin, channelId, ref, maxBytes, timeoutMs = 20000 }) {
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new PluginOpError('plugin', `no such channel worker "${plugin}/${channelId}"`);
      if (!w.entry.capabilities.inbound) throw refused(new PluginOpError('plugin', 'channel has no inbound messages'));
      const frame = {
        ref: String(ref ?? ''), maxBytes: Math.trunc(Number(maxBytes)),
        timeoutMs: Math.max(FILE_LIMITS.minTimeoutMs, Math.min(FILE_LIMITS.maxTimeoutMs, Math.trunc(Number(timeoutMs)) || FILE_LIMITS.minTimeoutMs)),
      };
      if (!FILE_REF_RE.test(frame.ref) || !Number.isSafeInteger(frame.maxBytes) || frame.maxBytes < 1 || frame.maxBytes > FILE_LIMITS.maxBytes) {
        throw refused(new PluginOpError('plugin', 'invalid file request'));
      }
      if (w.mock) {
        const behavior = _mockBehavior?.[w.key] ?? _mockBehavior?.['*'];
        if (!behavior?.file) throw refused(new PluginOpError('plugin', 'worker cannot download files'));
        let r;
        try { r = await behavior.file(frame); } catch (err) { if (err?.tooBig === true) return { tooBig: true }; throw err; }
        const buf = Buffer.from(r?.data ?? []);
        return buf.length > frame.maxBytes ? { tooBig: true } : { buf, contentType: typeof r?.contentType === 'string' ? r.contentType : null };
      }
      if (w.state === 'unconfigured' || w.state === 'failed' || !w.proc) throw new PluginOpError('plugin', `channel worker is ${w.state}`);
      const chunks = [];
      let total = 0;
      let next = 0;
      const res = await rpc(w, { type: 'file', id: `f-${++rpcSeq}`, ...frame }, frame.timeoutMs + 1000, 'timeout', (c) => {
        if (c.seq !== next) return { [CHUNK_VERDICT]: `file chunk ${c.seq} out of order` };
        next += 1;
        const b = Buffer.from(c.dataB64, 'base64');
        total += b.length;
        if (total > frame.maxBytes) return { [CHUNK_VERDICT]: 'tooBig' };
        chunks.push(b);
        return null;
      });
      if (res[CHUNK_VERDICT] === 'tooBig') return { tooBig: true };
      if (res[CHUNK_VERDICT]) throw new PluginOpError('protocol', res[CHUNK_VERDICT]);
      if (!res.ok) {
        if (res.error?.tooBig === true) return { tooBig: true };
        const err = new PluginOpError(res.error?.kind || 'plugin', w.redact(res.error?.message || 'file download failed'));
        if (Number.isFinite(res.error?.retryAfterMs)) err.retryAfterMs = res.error.retryAfterMs;
        throw res.error?.permanent === true ? refused(err) : err;
      }
      if (res.detail?.bytes !== total || res.detail?.chunks !== next) throw new PluginOpError('protocol', 'the channel worker answered an incomplete file');
      return { buf: Buffer.concat(chunks, total), contentType: typeof res.detail.contentType === 'string' ? res.detail.contentType : null };
    },

    injectInteraction(plugin, channelId, evt) {
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new Error(`no such channel worker "${plugin}/${channelId}"`);
      handleFrame(w, { type: 'interaction', evt });
    },

    async handleWebhook({ plugin, channelId, method, path, headers, bodyB64, timeoutMs = 10000 }) {
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new PluginOpError('plugin', `no such channel worker "${plugin}/${channelId}"`);
      if (w.mock) {
        const behavior = _mockBehavior?.[w.key] ?? _mockBehavior?.['*'];
        if (behavior?.webhook) return behavior.webhook({ method, path, headers, bodyB64 });
        return { statusCode: 200 };
      }
      if (!w.proc) throw new PluginOpError('plugin', `channel worker is ${w.state}`);
      const id = `w-${++rpcSeq}`;
      const res = await rpc(w, { type: 'webhook', id, method, path, headers, bodyB64 }, timeoutMs);
      return { statusCode: res.statusCode, headers: res.headers, bodyB64: res.bodyB64 };
    },

    injectInboundMessage(plugin, channelId, msg) {
      const w = workers.get(workerKey(plugin, channelId));
      if (!w) throw new Error(`no such channel worker "${plugin}/${channelId}"`);
      handleFrame(w, { type: 'inbound', msg });
    },

    async checkChannel(plugin, channelId, { timeoutMs = 30000 } = {}) {
      const entry = discoverChannels().find((e) => e.plugin === plugin && e.channelId === channelId);
      if (!entry) throw new PluginOpError('plugin', `no such chat channel "${plugin}/${channelId}"`);
      if (isMockEnv()) return { ok: true, mock: true };
      warnWithheldProxy();
      return new Promise((resolveCheck, rejectCheck) => {
        const run = pluginChildSpawn([CHILD_PATH, '--check']);
        const proc = _spawn(run.file, run.args, { ...run.options, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let settled = false;
        const timer = setTimeout(() => { settled = true; killPluginChild(proc, run.user); rejectCheck(new PluginOpError('timeout', `validateConfig timed out after ${timeoutMs}ms`)); }, timeoutMs);
        timer.unref?.();
        proc.stdout?.setEncoding('utf8');
        proc.stdout?.on('data', (d) => { stdout += d; });
        proc.on('exit', () => {
          if (settled) return;
          clearTimeout(timer);
          const line = stdout.trim().split('\n').filter(Boolean).pop();
          try { resolveCheck(JSON.parse(line)); }
          catch { rejectCheck(new PluginOpError('protocol', 'validateConfig produced no result frame')); }
        });
        proc.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rejectCheck(new PluginOpError('plugin', `validateConfig child failed: ${err?.message || err}`));
        });
        // Why: Without a listener, a broken pipe to a dying child would crash the server.
        proc.stdin?.on('error', () => {});
        try {
          proc.stdin?.write(encodeFrame({
            type: 'hello',
            apiVersion: entry.apiVersion,
            plugin, channelId,
            platform: entry.platform,
            module: entry.modulePath,
            config: readPluginConfig(plugin, entry.configSchema),
            state: readPluginState(plugin),
            mock: false,
          }));
        } catch {}
      });
    },
  };
}
