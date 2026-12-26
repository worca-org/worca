import { pathToFileURL } from 'node:url';
import { useEnvProxy, proxyNotice } from './env-proxy.mjs';

const logs = [];

const proxyLine = proxyNotice(useEnvProxy());
if (proxyLine?.level === 'warn') logs.push({ level: 'warn', msg: proxyLine.text });

async function main() {
  process.stdin.setEncoding('utf8');
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const msg = JSON.parse(raw);

  const snapshot = msg.state && typeof msg.state === 'object' ? msg.state : {};
  const stateDelta = {};
  const ctx = {
    apiVersion: msg.apiVersion ?? 1,
    profile: typeof msg.profile === 'string' && msg.profile ? msg.profile : 'default',
    config: msg.config && typeof msg.config === 'object' ? msg.config : {},
    state: {
      get: async (k) => (k in stateDelta ? stateDelta[k] : (snapshot[k] ?? null)),
      set: async (k, v) => { stateDelta[k] = v; },
    },
    log: (level, text) => { logs.push({ level, msg: String(text) }); },
  };

  const mod = await import(pathToFileURL(msg.module).href);
  if (typeof mod.default !== 'function') {
    throw Object.assign(new Error(`connector module has no default-export factory: ${msg.module}`), { kind: 'plugin' });
  }
  const source = mod.default(ctx);
  const fn = source?.[msg.op];
  if (typeof fn !== 'function') {
    throw Object.assign(new Error(`connector does not implement op "${msg.op}"`), { kind: 'unimplemented' });
  }

  const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
  let result;
  if (msg.op === 'getTask') {
    result = await fn.call(source, args.id);
  } else if (msg.op === 'reportResult') {
    const { id, ...r } = args;
    result = await fn.call(source, id, r);
  } else {
    result = await fn.call(source, args);
  }
  return { ok: true, result: result === undefined ? null : result, stateDelta, logs };
}

const hold = setInterval(() => {}, 1 << 30);

const EXIT_GRACE_MS = 500;

main()
  .catch((err) => ({
    ok: false,
    error: { kind: err?.kind || 'plugin', message: err?.message || String(err) },
    logs,
  }))
  .then((frame) => {
    const writeFrame = process.stdout.write.bind(process.stdout);
    process.stdout.write = () => true;
    writeFrame(JSON.stringify(frame), () => {
      const leftover = (err) => {
        try { process.stderr.write(`leftover work failed after the answer: ${err?.stack || err}
`); } catch {}
        process.exit(0);
      };
      process.on('uncaughtException', leftover);
      process.on('unhandledRejection', leftover);
      process.exitCode = 0;
      clearInterval(hold);
      // Why: On Windows, process.exit() right after a connector's HTTPS fetch
      // can crash Node, so it ends by itself first.
      setTimeout(() => process.exit(0), EXIT_GRACE_MS).unref();
    });
  });
