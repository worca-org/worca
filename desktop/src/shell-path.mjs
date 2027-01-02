import { execFile as realExecFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const PATH_MARK = '__WORCA_PATH__';
export const FALLBACK_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '<home>/.local/bin'];

export function loginShellCommand(shell) {
  return { file: shell, args: ['-ilc', `printf '\\n${PATH_MARK}%s${PATH_MARK}\\n' "$PATH"`] };
}

export function parseLoginShellPath(stdout) {
  const text = String(stdout || '');
  const end = text.lastIndexOf(PATH_MARK);
  if (end < 0) return null;
  const start = text.lastIndexOf(PATH_MARK, end - 1);
  if (start < 0) return null;
  const value = text.slice(start + PATH_MARK.length, end).trim();
  if (!value || /[\r\n]/.test(value)) return null;
  return value;
}

export function mergePath(first, second, sep = ':') {
  const out = [];
  for (const part of [first, second]) {
    for (const p of String(part || '').split(sep)) if (p && !out.includes(p)) out.push(p);
  }
  return out.join(sep);
}

function defaultShell(platform, env) {
  const s = String(env.SHELL || '');
  if (s && isAbsolute(s)) return s;
  return platform === 'darwin' ? '/bin/zsh' : '/bin/sh';
}

export async function readLoginShellPath({ platform = process.platform, env = process.env, home, execFile = realExecFile, timeoutMs = 5000 } = {}) {
  if (platform === 'win32') return { path: null, source: 'skipped' };
  const fallback = (error) => {
    const dirs = FALLBACK_DIRS.map((d) => d.replace('<home>', home || '')).filter((d) => { try { return existsSync(d); } catch { return false; } });
    return { path: mergePath(dirs.join(':'), env.PATH), source: 'fallback', error: String(error) };
  };
  const { file, args } = loginShellCommand(defaultShell(platform, env));
  try {
    const stdout = await new Promise((resolve, reject) => {
      execFile(file, args, { timeout: timeoutMs, env: { ...env, TERM: 'dumb' }, encoding: 'utf8' }, (err, out) => (err ? reject(err) : resolve(out)));
    });
    const path = parseLoginShellPath(stdout);
    return path ? { path, source: 'login-shell' } : fallback(`${file} printed no PATH`);
  } catch (err) {
    return fallback(err && err.message ? err.message : err);
  }
}
