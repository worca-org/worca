import { join } from 'node:path';
import { spawnActionProcess, stopProcess, actionBaseEnv } from '../actions/spawn.mjs';
import { withTryGuardEnv, scratchTryLog } from './try-guard-env.mjs';
import { createRedactor } from '../redact.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { readRegularText } from '../regular-file.mjs';
import { redactSecrets as redactTokenShapes } from '../../shared/workspace-map/redact.mjs';

export const TAIL_LINES = 40;
export const TAIL_BYTES = 8 * 1024;
export const SETUP_TIMEOUT_MS = 30 * 60_000;
export const TRY_SETUP_FILE = 'try-setup.json';
export const TRY_SETUP_STAGE = 'Running setup';

export function tryShellEnv({ logFile = null, keepRegistryAuth = false } = {}) {
  return withTryGuardEnv({ ...actionBaseEnv(), WORCA_TEST: '1' },
    { logFile: logFile || scratchTryLog(), ...(keepRegistryAuth ? { keepRegistryAuth: true } : {}) });
}

const SECRET_ENV_KEY = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|AUTH/i;
export function redactTail(text, env) {
  const values = Object.entries(env || {}).filter(([k, v]) => SECRET_ENV_KEY.test(k) && typeof v === 'string').map(([, v]) => v);
  return redactTokenShapes(createRedactor(values).text(text));
}

export async function runShellStep({ command, cwd, env, timeoutMs = SETUP_TIMEOUT_MS, signal = null, spawnImpl = null, onLine: tap = null } = {}) {
  const t0 = Date.now();
  const lines = [];
  let bytes = 0;
  const onLine = (_stream, line) => {
    // Why: This runs in the child's output event: a throw from the reader would end the server.
    if (tap) { try { tap(line); } catch {} }
    lines.push(line);
    bytes += line.length + 1;
    while (lines.length > TAIL_LINES || (bytes > TAIL_BYTES && lines.length > 1)) bytes -= lines.shift().length + 1;
  };
  let child;
  try { child = spawnActionProcess({ command, cwd, env, onLine, ...(spawnImpl ? { spawnImpl } : {}) }); }
  catch (e) { return { ok: false, exitCode: null, timedOut: false, ms: Date.now() - t0, tail: String(e && e.message ? e.message : e) }; }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; void stopProcess(child); }, timeoutMs);
  const onAbort = () => { void stopProcess(child); };
  if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  const exitCode = await new Promise((done) => {
    child.once('error', (e) => { onLine('err', String(e && e.message ? e.message : e)); done(null); });
    child.once('close', (code) => done(code));
  });
  clearTimeout(timer);
  if (signal) signal.removeEventListener('abort', onAbort);
  return { ok: exitCode === 0 && !timedOut && !(signal && signal.aborted), exitCode, timedOut, ms: Date.now() - t0, tail: redactTail(lines.join('\n'), env) };
}

export async function writeTrySetup(pipelineDir, rec) {
  await writeFileAtomic(join(pipelineDir, TRY_SETUP_FILE), `${JSON.stringify(rec, null, 2)}\n`);
}

export async function readTrySetup(pipelineDir) {
  try {
    const v = JSON.parse(await readRegularText(join(pipelineDir, TRY_SETUP_FILE)));
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

export const firstLine = (t) => (typeof t === 'string' ? t.trim().split(/\r?\n/)[0].slice(0, 300) : '');
