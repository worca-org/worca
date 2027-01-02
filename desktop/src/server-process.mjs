import { spawn as realSpawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { mergePath } from './shell-path.mjs';
import { waitForReady as realWaitForReady } from './ready.mjs';

const STDERR_TAIL_BYTES = 64 * 1024;

export function whichOnPath(name, { env = process.env, platform = process.platform } = {}) {
  const pathValue = env.PATH ?? env.Path ?? '';
  const exts = platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of String(pathValue).split(platform === 'win32' ? ';' : delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    for (const ext of exts) {
      const p = join(dir, name + ext);
      try { if (statSync(p).isFile()) return p; } catch {}
    }
  }
  return null;
}

export function serverTreeRoot({ packaged, resourcesPath, desktopDir }) {
  return packaged ? join(resourcesPath, 'server') : resolve(desktopDir, '..');
}

export function resolveServerRuntime({ packaged, resourcesPath, desktopDir, platform = process.platform, env = process.env, which = (n) => whichOnPath(n, { env, platform }) }) {
  const serverRoot = serverTreeRoot({ packaged, resourcesPath, desktopDir });
  if (packaged) {
    return { nodePath: join(resourcesPath, 'node', platform === 'win32' ? 'node.exe' : 'node'), serverRoot };
  }
  const nodePath = (env.WORCA_DESKTOP_NODE && String(env.WORCA_DESKTOP_NODE).trim()) || which('node');
  if (!nodePath) {
    throw Object.assign(new Error('Worca needs Node 22.19 or newer to run from a checkout: install it or set WORCA_DESKTOP_NODE'), { code: 'NODE_NOT_FOUND' });
  }
  return { nodePath, serverRoot };
}

export function buildServerEnv({ baseEnv = process.env, loginPath = null, port, platform = process.platform }) {
  const env = {};
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (k.startsWith('ELECTRON_') || v === undefined) continue;
    env[k] = String(v);
  }
  if (platform !== 'win32') env.PATH = mergePath(loginPath, env.PATH);
  env.PORT = String(port);
  env.WORCA_DESKTOP = '1';
  return env;
}

export function serverSpawnSpec({ nodePath, serverRoot, env, home }) {
  return {
    command: nodePath,
    args: ['--disable-warning=ExperimentalWarning', join(serverRoot, 'ui', 'server.mjs')],
    options: { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: false },
  };
}

const hasExited = (child) => (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;

export async function startServer({ runtime, env, spawn = realSpawn, waitForReady = realWaitForReady, logStream = null, home, readyTimeoutMs = 60000, onSpawn = null }) {
  const spec = serverSpawnSpec({ nodePath: runtime.nodePath, serverRoot: runtime.serverRoot, env, home });
  const child = spawn(spec.command, spec.args, spec.options);
  let tail = '';
  const exited = new Promise((r) => {
    if (hasExited(child)) r({ code: child.exitCode ?? null, signal: child.signalCode ?? null });
    else child.once('exit', (code, signal) => r({ code, signal }));
  });
  child.once('error', () => {});
  if (child.stderr) child.stderr.on('data', (d) => { tail = (tail + String(d)).slice(-STDERR_TAIL_BYTES); });
  if (logStream) {
    if (child.stdout) child.stdout.pipe(logStream, { end: false });
    if (child.stderr) child.stderr.pipe(logStream, { end: false });
  }
  const handle = { child, pid: child.pid, url: null, port: null, owned: true, exited, stderrTail: () => tail };
  if (onSpawn) onSpawn(handle);
  try {
    const ready = await waitForReady(child, { timeoutMs: readyTimeoutMs });
    handle.url = ready.url;
    handle.port = ready.port;
    return handle;
  } catch (err) {
    await stopServer(handle, { storeDir: null }).catch(() => {});
    throw err;
  }
}

function exitedWithin(handle, ms, setT, clearT) {
  return new Promise((r) => {
    let t = null;
    handle.exited.then(() => { if (t !== null) clearT(t); r(true); });
    t = setT(() => r(false), ms);
  });
}

export async function stopServer(handle, { storeDir, readFile = readFileSync, fetch = globalThis.fetch, timeoutMs = 40000, graceMs = 5000, setTimeout: setT = globalThis.setTimeout, clearTimeout: clearT = globalThis.clearTimeout } = {}) {
  const { child } = handle;
  if (hasExited(child)) return { exitCode: child.exitCode ?? null, via: 'already-exited' };
  let via = 'signal';
  let file = null;
  if (storeDir) {
    try { file = JSON.parse(String(readFile(join(storeDir, 'ui.json'), 'utf8'))); } catch { file = null; }
  }
  if (file && Number(file.pid) === handle.pid && Number(file.port) === handle.port && typeof file.token === 'string' && handle.url) {
    try {
      const r = await fetch(`${handle.url}/api/shutdown`, { method: 'POST', headers: { authorization: `Bearer ${file.token}` }, signal: AbortSignal.timeout(5000) });
      if (r && r.status === 202) via = 'request';
    } catch {}
  }
  if (via === 'signal') { try { child.kill('SIGTERM'); } catch {} }
  if (!(await exitedWithin(handle, timeoutMs, setT, clearT))) {
    try { child.kill('SIGKILL'); } catch {}
    await exitedWithin(handle, graceMs, setT, clearT);
  }
  return { exitCode: hasExited(child) ? (child.exitCode ?? null) : null, via };
}
