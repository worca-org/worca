import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { probeHealth } from './ready.mjs';

const nonBlank = (v) => typeof v === 'string' && v.trim() !== '';

export function resolveStoreDir({ env = process.env, home, readFile = readFileSync }) {
  const baseHome = env.HOME || env.USERPROFILE || home;
  let base = null;
  if (nonBlank(env.WORCA_HOME)) base = env.WORCA_HOME;
  else {
    try {
      const settingsPath = nonBlank(env.WORCA_SETTINGS_FILE) ? resolve(home || baseHome, env.WORCA_SETTINGS_FILE.trim()) : join(baseHome, '.worca-cc', 'settings.json');
      const s = JSON.parse(String(readFile(settingsPath, 'utf8')).replace(/^\uFEFF/, ''));
      if (s && typeof s === 'object' && !Array.isArray(s) && nonBlank(s.root)) base = s.root;
    } catch {}
  }
  return join(resolve(base || baseHome), '.worca-cc');
}

export function readUiInstanceFile(storeDir, { readFile = readFileSync } = {}) {
  try {
    const d = JSON.parse(String(readFile(join(storeDir, 'ui.json'), 'utf8')));
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    const pid = d.pid; const port = d.port;
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return { pid, host: typeof d.host === 'string' ? d.host : '', port, token: typeof d.token === 'string' ? d.token : '' };
  } catch {
    return null;
  }
}

export function probeUrl(host, port) {
  const h = String(host || '');
  if (!h || h === '0.0.0.0' || h === '::') return `http://127.0.0.1:${port}`;
  if (h === '::1' || h === 'localhost') return `http://localhost:${port}`;
  return `http://${h.includes(':') && !h.startsWith('[') ? `[${h}]` : h}:${port}`;
}

const isWorca = (h) => !!h && h.name === '@worca/app';

export async function findRunningServer({ storeDir, probe = probeHealth, readFile = readFileSync, preferredPort = 4317, raceWaitMs = 3000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const fromFile = async () => {
    const file = readUiInstanceFile(storeDir, { readFile });
    if (!file) return null;
    const url = probeUrl(file.host, file.port);
    const health = await probe(url);
    return isWorca(health) && health.pid === file.pid ? { url, port: file.port, pid: file.pid, owned: false } : null;
  };
  const hit = await fromFile();
  if (hit) return hit;
  if (!isWorca(await probe(`http://127.0.0.1:${preferredPort}`))) return null;
  for (let waited = 0; waited < raceWaitMs; waited += 250) {
    await sleep(250);
    const later = await fromFile();
    if (later) return later;
  }
  return null;
}

export function setupSingleInstance(app, { onSecondInstance }) {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return false;
  }
  app.on('second-instance', onSecondInstance);
  return true;
}

export function shouldStartHidden({ platform, argv = [], loginItem }) {
  if (platform === 'darwin') return loginItem?.wasOpenedAtLogin === true;
  if (platform === 'win32') return argv.includes('--hidden');
  return false;
}
