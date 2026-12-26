import fs from 'node:fs';
import http from 'node:http';
import fsp from 'node:fs/promises';
import process from 'node:process';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

import { writeFileAtomic } from './fs-atomic.mjs';
import { sleep } from './async-util.mjs';
import { worcaHome } from './projects.mjs';

export const DEFAULT_UI_PORT = 4317;
export const DEFAULT_UI_HOST = '127.0.0.1';
export const UI_HEALTH_NAME = '@worca/app';

export function uiInstanceFile() {
  return join(worcaHome(), 'ui.json');
}

export const UI_TOKEN_HEADER = 'x-worca-ui-token';

export function newUiToken() {
  return randomBytes(32).toString('hex');
}

export async function writeUiInstance({ pid, host, port, token, version, startedAt }) {
  const file = uiInstanceFile();
  await fsp.mkdir(join(file, '..'), { recursive: true });
  const body = JSON.stringify({ pid, host, port, token, version, startedAt }, null, 2) + '\n';
  await writeFileAtomic(file, body, { mode: 0o600 });
  return file;
}

export function readUiInstance() {
  try {
    const data = JSON.parse(fs.readFileSync(uiInstanceFile(), 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const port = Number(data.port);
    if (!Number.isInteger(port) || port <= 0) return null;
    return { ...data, port, pid: Number(data.pid) || null };
  } catch {
    return null;
  }
}

export function removeUiInstance({ ifPid } = {}) {
  const file = uiInstanceFile();
  try {
    if (ifPid !== undefined) {
      const cur = readUiInstance();
      if (cur && cur.pid && cur.pid !== ifPid) return false;
    }
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

export function keepIdleConnections(server) {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  return server;
}

export function urlHost(host) {
  if (!host) return 'localhost';
  if (host === '127.0.0.1') return '127.0.0.1';
  if (host === '::1' || host === '[::1]' || host === 'localhost') return 'localhost';
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export function uiUrl({ host = DEFAULT_UI_HOST, port = DEFAULT_UI_PORT } = {}) {
  return `http://${urlHost(host)}:${port}`;
}

export function dialHost(host) {
  if (!host || host === '0.0.0.0' || host === '::') return DEFAULT_UI_HOST;
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function errorCodes(err) {
  const out = new Set();
  const walk = (e, depth) => {
    if (!e || depth > 4) return;
    if (typeof e.code === 'string') out.add(e.code);
    if (e.cause) walk(e.cause, depth + 1);
    if (Array.isArray(e.errors)) for (const inner of e.errors) walk(inner, depth + 1);
  };
  walk(err, 0);
  return out;
}

// Why: No fetch: on Windows its closing socket crashes a CLI that calls process.exit right after.
function request(url, { method = 'GET', headers = {}, signal, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, agent: false, signal, headers: { ...headers, connection: 'close' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => resolve({
        status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function getJson(url, signal) {
  const res = await request(url, { signal, headers: { accept: 'application/json' } });
  if (!res.ok) return null;
  try {
    const data = JSON.parse(res.text);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

export async function probeUi({ host = DEFAULT_UI_HOST, port = DEFAULT_UI_PORT, timeoutMs = 1500 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const base = `http://${dialHost(host)}:${port}`;
  try {
    const info = await getJson(`${base}/api/health`, ctl.signal);
    if (info) return info.name === UI_HEALTH_NAME ? { state: 'worca', info } : { state: 'busy' };
    const legacy = await getJson(`${base}/api/settings`, ctl.signal);
    if (legacy && typeof legacy.projectsRootDefault === 'string' && 'askMaxTurns' in legacy) {
      return { state: 'worca', info: { name: UI_HEALTH_NAME, legacy: true } };
    }
    return { state: 'busy' };
  } catch (err) {
    const codes = errorCodes(err);
    if (codes.has('ECONNREFUSED')) return { state: 'free' };
    return { state: 'busy' };
  } finally {
    clearTimeout(timer);
  }
}

export async function callUi(path, { method = 'GET', body, signal } = {}) {
  const target = readUiInstance();
  // Why: Neither the default port nor another pid will do: that server can belong to
  // another Worca home, and the call would reach the wrong projects.
  if (!target?.port) return null;
  const probe = await probeUi({ host: target.host, port: target.port }).catch(() => null);
  if (probe?.state !== 'worca') return null;
  // Why: Another Worca may hold this port now: the call would reach a server with a different home.
  if (target.pid && probe.info?.pid && probe.info.pid !== target.pid) return null;
  const text = body === undefined ? undefined : JSON.stringify(body);
  const res = await request(`http://${dialHost(target.host)}:${target.port}${path}`, { method, signal, body: text,
    headers: { accept: 'application/json', ...(text !== undefined ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) } : {}) } });
  let data = null; try { data = JSON.parse(res.text); } catch {}
  return { status: res.status, ok: res.ok, data };
}

export async function waitForUiState({ host, port, states, timeoutMs = 10000, intervalMs = 100 } = {}) {
  const want = new Set(Array.isArray(states) ? states : [states]);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = await probeUi({ host, port, timeoutMs: Math.min(1500, Math.max(200, deadline - Date.now())) });
    if (want.has(r.state)) return r;
    if (Date.now() >= deadline) return null;
    await sleep(intervalMs);
  }
}

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err && err.code === 'EPERM'; }
}

export async function stopUi({ host = DEFAULT_UI_HOST, port = DEFAULT_UI_PORT, token, timeoutMs = 10000 } = {}) {
  const probe = await probeUi({ host, port });
  if (probe.state === 'free') { removeUiInstance(); return { status: 'not-running' }; }
  if (probe.state === 'busy') return { status: 'busy' };
  if (probe.info.legacy) {
    return { status: 'failed', pid: null, reason: 'it is an older Worca UI without shutdown support; stop it from its own terminal (Ctrl+C) and start again' };
  }
  const pid = Number(probe.info.pid) || null;

  const file = readUiInstance();
  const owned = !!(file && pid && file.port === port && file.pid === pid);
  const bearer = token || (owned ? file.token : null);
  let method = null;

  // Why: On Windows a signal kills the server at once, before it can pause active runs.
  if (bearer) {
    try {
      const res = await request(`http://${dialHost(host)}:${port}/api/shutdown`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 202 || res.status === 200) method = 'request';
    } catch {
      // Why: The server can drop this connection while it exits: that is a stop, not a refusal.
      method = 'request';
    }
  }
  if (!method && owned) {
    try { process.kill(pid, 'SIGTERM'); method = 'signal'; } catch {}
  }
  if (!method) {
    return {
      status: 'failed', pid,
      reason: owned ? 'it refused the shutdown request and could not be signalled'
        : `${uiInstanceFile()} does not name this server${pid ? ` (pid ${pid})` : ''}; it was started with another WORCA_HOME, or its instance file is missing; stop it from its own terminal (Ctrl+C)`,
    };
  }

  const freed = await waitForUiState({ host, port, states: ['free'], timeoutMs });
  if (!freed) return { status: 'timeout', pid };
  removeUiInstance();
  return { status: 'stopped', method, pid };
}
