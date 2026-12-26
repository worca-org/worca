import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import { pythonPath } from '../settings.mjs';

export const PYTHON_MIN = Object.freeze([3, 8]);
export const PROBE_TIMEOUT_MS = 5000;
export const PROBE_CACHE_MS = 60000;
export const PROBE_OUTPUT_MAX = 4096;
export const VERSION_SCRIPT = 'import sys,json;print(json.dumps(list(sys.version_info[:3])))';

const blank = (v) => typeof v !== 'string' || v.trim() === '';

function explicitCommand(value, platform, cwd) {
  const v = value.trim();
  const p = platform === 'win32' ? path.win32 : path.posix;
  const hasDir = platform === 'win32' ? /[\\/]/.test(v) : v.includes('/');
  return [hasDir && !p.isAbsolute(v) ? p.resolve(cwd, v) : v];
}
const label = (command) => command.join(' ');

export function pythonCandidates({ env = process.env, platform = process.platform, settings = null, cwd = process.cwd() } = {}) {
  if (!blank(env.WORCA_PYTHON)) return [{ command: explicitCommand(env.WORCA_PYTHON, platform, cwd), source: 'WORCA_PYTHON' }];
  const configured = settings ? settings.pythonPath : pythonPath();
  if (!blank(configured)) return [{ command: explicitCommand(configured, platform, cwd), source: 'pythonPath' }];
  if (platform === 'win32') {
    return [{ command: ['py', '-3'], source: 'path' }, { command: ['python'], source: 'path' }, { command: ['python3'], source: 'path' }];
  }
  return [{ command: ['python3'], source: 'path' }, { command: ['python'], source: 'path' }];
}

export function parseVersion(text) {
  const lines = String(text || '').trim().split('\n');
  const last = lines[lines.length - 1].trim();
  if (!last) return null;
  let v;
  try { v = JSON.parse(last); } catch { return null; }
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => Number.isInteger(n) && n >= 0)) return null;
  return v;
}

export const meetsFloor = (v) => v[0] > PYTHON_MIN[0] || (v[0] === PYTHON_MIN[0] && v[1] >= PYTHON_MIN[1]);

function askVersion(command, { spawn, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command[0], [...command.slice(1), '-c', VERSION_SCRIPT], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      resolve({ error: err?.message || String(err) });
      return;
    }
    let out = '';
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch {}
      resolve(v);
    };
    const timer = setTimeout(() => done({ error: `no answer in ${Math.round(timeoutMs / 1000)} s` }), timeoutMs);
    child.stdout?.setEncoding('utf8').on('data', (c) => {
      if (settled) return;
      out += c;
      if (out.length > PROBE_OUTPUT_MAX) done({ error: 'printed more than a version' });
    });
    child.stderr?.resume();
    child.on('error', (err) => done({ error: err?.message || String(err) }));
    child.on('close', (code) => {
      const version = parseVersion(out);
      done(version ? { version } : { error: `exit ${code} with no version` });
    });
  });
}

function failureReason(candidates, tried, tooOld) {
  if (tooOld) return `python ${tooOld.version.join('.')} at "${label(tooOld.command)}" is older than 3.8; point WORCA_PYTHON at a newer interpreter`;
  const first = candidates[0];
  if (first?.source === 'WORCA_PYTHON') return `WORCA_PYTHON "${label(first.command)}" is not a working python`;
  if (first?.source === 'pythonPath') return `the pythonPath setting "${label(first.command)}" is not a working python`;
  return `no python 3.8 or newer found (tried ${tried.join(', ')})`;
}

async function runProbe({ env, platform, spawn, settings, timeoutMs, cwd }) {
  const candidates = pythonCandidates({ env, platform, settings, cwd });
  const tried = [];
  let tooOld = null;
  for (const c of candidates) {
    const r = await askVersion(c.command, { spawn, timeoutMs });
    tried.push(label(c.command));
    if (r.version && meetsFloor(r.version)) return { ok: true, command: c.command, version: r.version };
    if (r.version && !tooOld) tooOld = { command: c.command, version: r.version };
  }
  return { ok: false, reason: failureReason(candidates, tried, tooOld) };
}

let cached = null;

export function probePython(opts = {}) {
  const bare = Object.keys(opts).length === 0;
  if (bare && cached && Date.now() - cached.at < PROBE_CACHE_MS) return cached.promise;
  const promise = runProbe({
    env: opts.env || process.env,
    platform: opts.platform || process.platform,
    spawn: opts.spawn || nodeSpawn,
    settings: opts.settings || null,
    timeoutMs: Number.isInteger(opts.timeoutMs) ? opts.timeoutMs : PROBE_TIMEOUT_MS,
    cwd: opts.cwd,
  }).catch((err) => ({ ok: false, reason: `the python probe failed: ${err?.message || err}` }));
  if (bare) cached = { at: Date.now(), promise };
  return promise;
}

export function resetPythonProbe() { cached = null; }

export function pythonRuntimeState(probe) {
  return probe?.ok
    ? { ok: true, version: probe.version.join('.'), command: probe.command }
    : { ok: false, reason: probe?.reason || 'python was not probed' };
}
