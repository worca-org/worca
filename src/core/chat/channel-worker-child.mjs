import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { encodeFrame, decodeFrame, isValidIncoming, isValidMessage, isValidInteraction, CONNECTION_STATES, withoutInboundContext, FILE_LIMITS } from './channel-protocol.mjs';
import { useEnvProxy, proxyNotice } from '../env-proxy.mjs';

const CHECK_MODE = process.argv.includes('--check');
const MAX_LOG_CHARS = 24 * 1024;

function writeFrame(frame) {
  try { process.stdout.write(encodeFrame(frame)); return true; }
  catch { return false; }
}

const proxyLine = proxyNotice(useEnvProxy());
if (proxyLine?.level === 'warn' && !CHECK_MODE) writeFrame({ type: 'log', level: 'warn', msg: proxyLine.text });

function shimConsole() {
  const to = (level) => (...args) => {
    const msg = args.map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ');
    writeFrame({ type: 'log', level, msg: msg.slice(0, MAX_LOG_CHARS) });
  };
  console.log = to('info');
  console.info = to('info');
  console.warn = to('warn');
  console.error = to('error');
}

function errKind(err) {
  const kinds = ['auth', 'rate-limit', 'network', 'plugin', 'timeout', 'protocol'];
  return kinds.includes(err?.kind) ? err.kind : 'plugin';
}

async function main() {
  process.stdin.setEncoding('utf8');
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const iter = lines[Symbol.asyncIterator]();

  const first = await iter.next();
  if (first.done) process.exit(1);
  const hello = decodeFrame(first.value);
  if (!hello || hello.type !== 'hello') {
    process.stderr.write('channel-worker-child: first frame must be a valid hello\n');
    process.exit(1);
  }

  const config = { ...hello.config };
  const stateSnapshot = { ...hello.state };
  const shutdownController = new AbortController();

  const ctx = {
    apiVersion: hello.apiVersion,
    platform: hello.platform,
    mock: hello.mock === true,
    config,
    state: {
      get: async (k) => (stateSnapshot[k] ?? null),
      set: async (k, v) => {
        stateSnapshot[k] = v;
        if (!writeFrame({ type: 'state-delta', delta: { [k]: v } })) {
          writeFrame({ type: 'log', level: 'warn', msg: `state-delta for "${k}" exceeds the 1 MiB frame cap, not persisted` });
        }
      },
    },
    log: (level, msg) => writeFrame({ type: 'log', level: String(level || 'info'), msg: String(msg).slice(0, MAX_LOG_CHARS) }),
    emitMessage: (msg) => {
      let m = msg;
      if (!isValidIncoming(m) && m && typeof m === 'object' && isValidIncoming(withoutInboundContext(m))) {
        ctx.log('warn', 'emitMessage: invalid reply, history or attachments dropped');
        m = withoutInboundContext(m);
      }
      if (!isValidIncoming(m)) { ctx.log('warn', 'emitMessage: invalid IncomingMessage dropped'); return; }
      const base = { chatId: m.chatId, userId: m.userId, text: m.text, meta: m.meta ?? {} };
      const withContext = m.attachments !== undefined || m.replyTo !== undefined || m.history !== undefined;
      const full = withContext ? { ...base, ...(m.attachments !== undefined ? { attachments: m.attachments } : {}),
        ...(m.replyTo !== undefined ? { replyTo: m.replyTo } : {}), ...(m.history !== undefined ? { history: m.history } : {}) } : base;
      if (writeFrame({ type: 'inbound', msg: full })) return;
      if (withContext && writeFrame({ type: 'inbound', msg: base })) ctx.log('warn', 'emitMessage: chat context over the frame cap dropped');
    },
    // Why: Named fields only: a platform token the plugin leaves on the event must not reach the host.
    emitInteraction: (evt) => {
      if (!isValidInteraction(evt)) { ctx.log('warn', 'emitInteraction: invalid interaction dropped'); return; }
      writeFrame({ type: 'interaction', evt: {
        id: evt.id, chatId: evt.chatId, userId: evt.userId, ref: evt.ref, kind: evt.kind,
        ...(evt.values ? { values: evt.values } : {}), ...(evt.fields ? { fields: evt.fields } : {}), meta: evt.meta ?? {},
      } });
    },
    setStatus: (state, detail) => {
      if (!CONNECTION_STATES.includes(state)) return;
      writeFrame({ type: 'status', state, detail: detail == null ? null : String(detail) });
    },
    shutdownSignal: shutdownController.signal,
  };

  shimConsole();

  const mod = await import(pathToFileURL(hello.module).href);

  if (CHECK_MODE) {
    let result;
    try {
      result = typeof mod.validateConfig === 'function'
        ? await mod.validateConfig(config)
        : { ok: true, skipped: 'plugin exports no validateConfig' };
    } catch (err) {
      result = { ok: false, errors: [{ field: null, message: err?.message || String(err) }] };
    }
    process.stdout.write(`${JSON.stringify(result ?? { ok: false, errors: [{ field: null, message: 'validateConfig returned nothing' }] })}\n`, () => process.exit(0));
    return;
  }

  if (typeof mod.createChannelWorker !== 'function') {
    process.stderr.write(`channel module has no createChannelWorker export: ${hello.module}\n`);
    process.exit(1);
  }
  const worker = mod.createChannelWorker(ctx);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    shutdownController.abort();
    try { await worker.stop?.(); } catch {}
    process.exit(0);
  };

  let startInfo;
  try {
    startInfo = await worker.start?.();
  } catch (err) {
    process.stderr.write(`worker start failed: ${err?.message || err}\n`);
    process.exit(1);
  }
  writeFrame({ type: 'ready', identity: startInfo?.identity ?? null });

  for await (const line of lines) {
    const frame = decodeFrame(line);
    if (!frame) { ctx.log('warn', 'invalid host frame dropped'); continue; }
    switch (frame.type) {
      case 'send': {
        (async () => {
          try {
            if (!isValidMessage(frame.message)) throw Object.assign(new Error('invalid NormalizedMessage'), { kind: 'protocol' });
            const r = await worker.send(frame.chatId, frame.message, frame.options || {});
            writeFrame({ type: 'send-result', id: frame.id, ok: true, ...(r && typeof r === 'object' ? { detail: r } : {}) });
          } catch (err) {
            writeFrame({
              type: 'send-result', id: frame.id, ok: false,
              error: {
                kind: errKind(err), message: err?.message || String(err),
                ...(Number.isFinite(err?.retryAfterMs) ? { retryAfterMs: err.retryAfterMs } : {}),
                ...(err?.permanent === true ? { permanent: true } : {}),
              },
            });
          }
        })();
        break;
      }
      case 'interaction-reply': {
        (async () => {
          try {
            if (typeof worker.replyInteraction !== 'function') throw Object.assign(new Error('worker cannot reply to interactions'), { kind: 'plugin' });
            await worker.replyInteraction(frame.interactionId, frame.text);
            writeFrame({ type: 'send-result', id: frame.id, ok: true });
          } catch (err) {
            writeFrame({ type: 'send-result', id: frame.id, ok: false, error: { kind: errKind(err), message: err?.message || String(err) } });
          }
        })();
        break;
      }
      case 'react': {
        (async () => {
          try {
            if (typeof worker.react !== 'function') throw Object.assign(new Error('worker cannot add reactions'), { kind: 'plugin', permanent: true });
            await worker.react(frame.chatId, frame.messageId, frame.emoji, frame.on);
            writeFrame({ type: 'send-result', id: frame.id, ok: true });
          } catch (err) {
            writeFrame({
              type: 'send-result', id: frame.id, ok: false,
              error: {
                kind: errKind(err), message: err?.message || String(err),
                ...(Number.isFinite(err?.retryAfterMs) ? { retryAfterMs: err.retryAfterMs } : {}),
                ...(err?.permanent === true ? { permanent: true } : {}),
              },
            });
          }
        })();
        break;
      }
      case 'typing': {
        (async () => {
          try {
            if (typeof worker.typing !== 'function') throw Object.assign(new Error('worker cannot show typing'), { kind: 'plugin', permanent: true });
            await worker.typing(frame.chatId, frame.on);
            writeFrame({ type: 'send-result', id: frame.id, ok: true });
          } catch (err) {
            writeFrame({
              type: 'send-result', id: frame.id, ok: false,
              error: {
                kind: errKind(err), message: err?.message || String(err),
                ...(Number.isFinite(err?.retryAfterMs) ? { retryAfterMs: err.retryAfterMs } : {}),
                ...(err?.permanent === true ? { permanent: true } : {}),
              },
            });
          }
        })();
        break;
      }
      case 'history': {
        (async () => {
          try {
            if (typeof worker.history !== 'function') throw Object.assign(new Error('worker cannot read channel history'), { kind: 'plugin', permanent: true });
            const messages = await worker.history(frame.chatId, frame.before, frame.limit);
            writeFrame({ type: 'send-result', id: frame.id, ok: true, detail: { messages: Array.isArray(messages) ? messages : [] } });
          } catch (err) {
            writeFrame({
              type: 'send-result', id: frame.id, ok: false,
              error: {
                kind: errKind(err), message: err?.message || String(err),
                ...(Number.isFinite(err?.retryAfterMs) ? { retryAfterMs: err.retryAfterMs } : {}),
                ...(err?.permanent === true ? { permanent: true } : {}),
              },
            });
          }
        })();
        break;
      }
      case 'file': {
        (async () => {
          try {
            if (typeof worker.fetchFile !== 'function') throw Object.assign(new Error('worker cannot download files'), { kind: 'plugin', permanent: true });
            const signal = AbortSignal.any([shutdownController.signal, AbortSignal.timeout(frame.timeoutMs)]);
            const r = await worker.fetchFile(frame.ref, { maxBytes: frame.maxBytes, signal });
            const raw = r?.data;
            if (!(raw instanceof Uint8Array)) throw Object.assign(new Error('worker returned no file bytes'), { kind: 'protocol' });
            const data = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
            if (data.length > frame.maxBytes) throw Object.assign(new Error('file is over the size limit'), { kind: 'plugin', tooBig: true, permanent: true });
            let seq = 0;
            for (let at = 0; at < data.length; at += FILE_LIMITS.chunkBytes) {
              const dataB64 = data.subarray(at, at + FILE_LIMITS.chunkBytes).toString('base64');
              if (!writeFrame({ type: 'file-chunk', id: frame.id, seq, dataB64 })) throw Object.assign(new Error('file chunk not written'), { kind: 'protocol' });
              seq += 1;
            }
            const contentType = typeof r.contentType === 'string' && r.contentType ? r.contentType.slice(0, 128) : null;
            writeFrame({ type: 'send-result', id: frame.id, ok: true, detail: { bytes: data.length, chunks: seq, contentType } });
          } catch (err) {
            writeFrame({
              type: 'send-result', id: frame.id, ok: false,
              error: {
                kind: errKind(err), message: err?.message || String(err),
                ...(err?.tooBig === true ? { tooBig: true } : {}),
                ...(Number.isFinite(err?.retryAfterMs) ? { retryAfterMs: err.retryAfterMs } : {}),
                ...(err?.permanent === true ? { permanent: true } : {}),
              },
            });
          }
        })();
        break;
      }
      case 'webhook': {
        (async () => {
          try {
            if (typeof worker.handleWebhook !== 'function') {
              writeFrame({ type: 'webhook-result', id: frame.id, statusCode: 501 });
              return;
            }
            const res = await worker.handleWebhook({ method: frame.method, path: frame.path, headers: frame.headers, bodyB64: frame.bodyB64 });
            writeFrame({
              type: 'webhook-result', id: frame.id,
              statusCode: Number.isInteger(res?.statusCode) ? res.statusCode : 200,
              ...(res?.headers ? { headers: res.headers } : {}),
              ...(typeof res?.bodyB64 === 'string' ? { bodyB64: res.bodyB64 } : {}),
            });
          } catch (err) {
            ctx.log('error', `handleWebhook failed: ${err?.message || err}`);
            writeFrame({ type: 'webhook-result', id: frame.id, statusCode: 500 });
          }
        })();
        break;
      }
      case 'config': {
        Object.keys(config).forEach((k) => { if (!(k in frame.config)) delete config[k]; });
        Object.assign(config, frame.config);
        try { await worker.onConfig?.(config); } catch (err) { ctx.log('warn', `onConfig failed: ${err?.message || err}`); }
        break;
      }
      case 'ping':
        writeFrame({ type: 'pong', id: frame.id });
        break;
      case 'shutdown':
        await shutdown();
        break;
      case 'hello':
        ctx.log('warn', 'duplicate hello ignored');
        break;
      default:
        ctx.log('warn', `unexpected host frame "${frame.type}" ignored`);
    }
  }
  // Why: The host is gone: a worker that lives on competes with the next server's for the same bot.
  await shutdown();
}

main().catch((err) => {
  process.stderr.write(`channel-worker-child crashed: ${err?.stack || err}\n`);
  process.exit(1);
});
