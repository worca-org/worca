import { accessSync, closeSync, constants, existsSync, openSync, readSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { CLI_COMMANDS } from '../shared/cli-finding.mjs';
import { cliReady } from './cli-resolve.mjs';
import { CLAUDE_CLI, COPILOT_CLI, CODEX_CLI, OPENCODE_CLI, GEMINI_CLI, QWEN_CLI, GOOSE_CLI, CURSOR_CLI } from './engines/cli-specs.mjs';

export const SPECS = { claude: CLAUDE_CLI, copilot: COPILOT_CLI, codex: CODEX_CLI, opencode: OPENCODE_CLI, gemini: GEMINI_CLI, qwen: QWEN_CLI, goose: GOOSE_CLI, cursor: CURSOR_CLI };
const VARIABLES = { claude: ['WORCA_CLAUDE_BIN', 'ORCH_CLAUDE_BIN'], gemini: ['WORCA_AGY_BIN', 'WORCA_GEMINI_BIN'] };

export const setVariables = (engine, env) => (VARIABLES[engine] || [SPECS[engine]?.envVar].filter(Boolean)).filter((v) => String(env?.[v] ?? '').trim());

export function cliTarget(engine, env = process.env) {
  const variable = setVariables(engine, env)[0] || null;
  const bin = variable ? String(env[variable]).trim() : (CLI_COMMANDS[engine] || engine);
  return { bin, variable, command: CLI_COMMANDS[engine] || engine };
}

export const hasPathPart = (bin) => bin.startsWith('~') || bin.includes('/') || bin.includes('\\');

const enterable = (cwd) => {
  try { return statSync(cwd).isDirectory() && (accessSync(cwd, constants.X_OK), true); } catch { return false; }
};

const firstLine = (file) => {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, 256, 0);
    return buf.subarray(0, n).toString('utf8').split('\n')[0].replace(/\r$/, '');
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
};

const interpreterOf = (line) => {
  const words = line.slice(2).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const first = basename(words[0].replace(/\\/g, '/'));
  if (first !== 'env') return first;
  const next = words.slice(1).find((w) => !w.startsWith('-'));
  return next ? basename(next.replace(/\\/g, '/')) : null;
};

const startedFile = (engine, err, env) => {
  const { bin } = cliTarget(engine, env);
  const named = typeof err?.path === 'string' && hasPathPart(err.path) ? err.path : null;
  if (named) return existsSync(named) ? named : null;
  if (hasPathPart(bin)) return existsSync(bin) ? bin : null;
  try { const r = cliReady(bin, SPECS[engine], { pathEnv: env?.PATH }); return r?.ready ? r.bin : null; } catch { return null; }
};

const shebangFinding = (engine, err, env) => {
  const file = startedFile(engine, err, env);
  if (!file) return null;
  const line = firstLine(file);
  if (line === null) return null;
  if (!line.startsWith('#!')) return { engine, state: 'cli', reason: 'other' };
  const program = interpreterOf(line);
  if (program === 'node' || program === 'node.exe') return { engine, state: 'cli', reason: 'node-missing', fix: 'restart' };
  return { engine, state: 'cli', reason: 'other', detail: 'the program its first line names is missing' };
};

export function findingFromSpawnError(engine, err, { env = process.env, cwd } = {}) {
  const code = String(err?.code || '');
  if ((code === 'ENOENT' || code === 'EACCES') && cwd && !enterable(cwd)) return null;
  if (code === 'ENOENT') {
    const sheBang = shebangFinding(engine, err, env);
    if (sheBang) return sheBang;
    const { bin, variable } = cliTarget(engine, env);
    if (!variable) return { engine, state: 'missing', reason: 'not-found' };
    return { engine, state: 'cli', reason: hasPathPart(bin) ? 'var-no-file' : 'var-not-on-path', variable, fix: 'restart' };
  }
  if (code === 'EACCES' || code === 'EISDIR' || code === 'EINVAL' || code === 'ENOEXEC') return { engine, state: 'cli', reason: 'not-executable' };
  if (code && !(cwd && !enterable(cwd))) return { engine, state: 'cli', reason: 'other' };
  return null;
}
