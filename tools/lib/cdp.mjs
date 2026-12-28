import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromeNoSandbox, findChrome } from '../../assets/deck-preview/chrome.mjs';
import { chromeEnv } from '../../assets/promo-kit/tools/cdp.mjs';

const COLD_CHROME_ON_CI_MS = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ args = [], env = process.env } = {}) {
  const exe = env.CHROME_BIN || findChrome({ env });
  if (!exe || !existsSync(exe)) throw new Error(`no Chrome at ${exe || 'any known place'}: set CHROME_BIN`);
  const profile = mkdtempSync(path.join(tmpdir(), 'worca-chrome-'));
  const sandbox = chromeNoSandbox(env) ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  const proc = spawn(exe, ['--remote-debugging-port=0', `--user-data-dir=${profile}`, ...sandbox, ...args, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: chromeEnv(env) });
  let gone = ''; let words = '';
  const ended = new Promise((resolve) => {
    proc.once('error', (e) => { gone ||= e.message; resolve(); });
    proc.once('close', (code, signal) => { gone ||= signal ? `signal ${signal}` : `exit code ${code}`; resolve(); });
  });
  proc.stderr.on('data', (d) => { words = (words + d).slice(-4000); });
  async function close() {
    if (gone) return;
    // Why: On Windows the helper processes of Chrome outlive a plain kill.
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 20_000, windowsHide: true });
    proc.kill('SIGKILL');
    await Promise.race([ended, sleep(4000)]);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  const until = Date.now() + COLD_CHROME_ON_CI_MS;
  while (!gone && Date.now() < until) {
    try {
      const port = Number(readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
      const page = tabs.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return { port, pageUrl: page.webSocketDebuggerUrl, close };
    } catch {}
    await sleep(100);
  }
  const why = gone ? `Chrome ended before it answered (${gone})` : `Chrome opened no page in ${COLD_CHROME_ON_CI_MS / 1000} s`;
  await close();
  throw new Error([why, ...words.trim().split('\n').slice(-15)].join('\n').trim());
}

export async function connectCdp(chrome, { timeoutMs = 15_000 } = {}) {
  const ws = new WebSocket(chrome.pageUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error(`no DevTools connection at ${chrome.pageUrl}`)); });
  const waiting = new Map(); const listeners = new Map();
  let last = 0;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id === undefined) { for (const fn of [...(listeners.get(m.method) ?? [])]) fn(m.params); return; }
    waiting.get(m.id)?.(m.error, m.result);
  };
  ws.onclose = () => { for (const settle of [...waiting.values()]) settle({ message: 'the connection to Chrome closed' }); };
  const send = (method, params = {}, ms = timeoutMs) => new Promise((resolve, reject) => {
    const id = last += 1;
    let timer;
    const settle = (error, result) => {
      clearTimeout(timer);
      waiting.delete(id);
      if (error) reject(new Error(`${method}: ${error.message}`)); else resolve(result);
    };
    waiting.set(id, settle);
    if (ms) timer = setTimeout(() => settle({ message: `no answer in ${ms} ms` }), ms);
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, method, params }));
    else settle({ message: 'the connection to Chrome closed' });
  });
  function on(method, fn) {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(fn);
    return () => { listeners.get(method).delete(fn); };
  }
  return { send, on };
}
