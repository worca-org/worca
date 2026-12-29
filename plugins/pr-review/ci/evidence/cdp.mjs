import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LINUX_CHROME = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium'];

export function chromeCandidates(env = process.env, platform = process.platform) {
  const list = [...(env.CHROME_BIN ? [env.CHROME_BIN] : []), ...LINUX_CHROME, MAC_CHROME];
  return platform === 'linux' ? list.filter((p) => p !== MAC_CHROME || env.CHROME_BIN === p) : list;
}

export function findChrome(env = process.env, exists = existsSync, platform = process.platform) {
  return chromeCandidates(env, platform).find((p) => exists(p)) ?? null;
}

export function chromeArgs({ userDataDir, uid = process.getuid?.(), env = process.env }) {
  const noSandbox = uid === 0 || env.CHROME_NO_SANDBOX === '1';
  return [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--use-mock-keychain',
    '--remote-debugging-pipe', `--user-data-dir=${userDataDir}`,
    ...(noSandbox ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
  ];
}

export async function launchChrome({ chrome, spawn = nodeSpawn, userDataDir, env = process.env, uid, timeoutMs = 20000 }) {
  const dir = userDataDir ?? mkdtempSync(join(tmpdir(), 'pr-review-chrome-'));
  const child = spawn(chrome, chromeArgs({ userDataDir: dir, uid, env }), { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let exited = false;
  let closing = null;
  child.on('exit', () => { exited = true; });
  const close = () => {
    closing ??= (async () => {
      if (!exited) {
        const gone = new Promise((resolve) => child.once('exit', resolve));
        try { child.kill?.('SIGKILL'); } catch {}
        let timer;
        await Promise.race([gone, new Promise((resolve) => { timer = setTimeout(resolve, 3000); })]);
        clearTimeout(timer);
      }
      if (!userDataDir) rmSync(dir, { recursive: true, force: true });
    })();
    return closing;
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(), timeoutMs);
    const fail = () => { clearTimeout(timer); close(); reject(new Error('Chrome could not be started')); };
    child.once('spawn', () => { clearTimeout(timer); resolve(); });
    child.once('error', fail);
    child.once('exit', fail);
  });
  return { pipe: { input: child.stdio[3], output: child.stdio[4] }, close };
}

function pipeTransport({ input, output }) {
  const handlers = { message: null, closed: null };
  let rest = Buffer.alloc(0);
  output.on('data', (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    let at;
    while ((at = rest.indexOf(0)) !== -1) {
      const frame = rest.subarray(0, at).toString('utf8');
      rest = rest.subarray(at + 1);
      if (frame) handlers.message?.(frame);
    }
  });
  const closed = () => handlers.closed?.();
  output.on('end', closed);
  output.on('close', closed);
  input.on('error', () => {});
  return {
    ready: Promise.resolve(),
    send: (text) => input.write(`${text}\0`),
    onMessage: (fn) => { handlers.message = fn; },
    onClosed: (fn) => { handlers.closed = fn; },
    close: () => { try { input.end(); } catch {} },
  };
}

async function socketTransport(wsUrl, WebSocketImpl) {
  const ws = new WebSocketImpl(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP connection failed')), { once: true });
  });
  return {
    send: (text) => ws.send(text),
    onMessage: (fn) => ws.addEventListener('message', (ev) => fn(typeof ev.data === 'string' ? ev.data : String(ev.data))),
    onClosed: (fn) => ws.addEventListener('close', fn),
    close: () => { try { ws.close(); } catch {} },
  };
}

export async function connect(target, { WebSocketImpl = globalThis.WebSocket, sendTimeoutMs = 30000 } = {}) {
  const transport = typeof target === 'string' ? await socketTransport(target, WebSocketImpl) : pipeTransport(target.pipe);
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  transport.onMessage((text) => {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`CDP ${p.method} failed: ${msg.error.message ?? 'error'}`));
      else p.resolve(msg.result ?? {});
    } else if (msg.method) {
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params ?? {}, msg.sessionId);
    }
  });
  transport.onClosed(() => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Chrome closed its pipe')); }
    pending.clear();
  });
  return {
    send(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const n = ++id;
        const timer = setTimeout(() => {
          pending.delete(n);
          reject(new Error(`CDP ${method} timed out`));
        }, sendTimeoutMs);
        pending.set(n, { resolve, reject, timer, method });
        transport.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    close() {
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
      transport.close();
    },
  };
}
