import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { SHELL_COMMANDS } from '../shared/cli-finding.mjs';
import { cliChecksApply } from './cli-check.mjs';
import { composeSpawnEnv } from './engines/spawn.mjs';
import { remoteModeOf } from './remote-access.mjs';
import { agentIdentityFor } from './agent-pool.mjs';
import { currentOwner } from './billing.mjs';
import { killTree, trackChild } from './graph/script-runner.mjs';
import { onExit } from './on-exit.mjs';

const READ_MAX = 1024 * 1024;
const FILES = { zsh: '.zshrc', bash: '.bashrc' };

const SHELL_OPTION_SKIP = ['errexit', 'errreturn', 'errtrace', 'functrace', 'nounset', 'xtrace', 'verbose', 'noexec', 'exec', 'monitor', 'interactive', 'login', 'login_shell', 'shinstdin', 'singlecommand', 'onecmd', 'zle', 'emacs', 'vi', 'history', 'privileged', 'restricted', 'restricted_shell', 'extdebug', 'expand_aliases', 'posix'];
const ZSH_SKIP = [...SHELL_OPTION_SKIP, ...SHELL_OPTION_SKIP.map((n) => `no${n}`)].join('|');
const BASH_SKIP = SHELL_OPTION_SKIP.join('|');

const SNAPSHOT = {
  zsh: `source "$HOME/.zshrc" </dev/null 2>/dev/null; { unsetopt kshoptionprint; for o in $(setopt); do case $o in ${ZSH_SKIP}) ;; *) print -r -- "setopt $o 2>/dev/null";; esac; done; for f in \${(k)functions}; do case $f in _*) ;; *) typeset -f -- "$f";; esac; done; alias -L; print -r -- "export PATH=\${(q)PATH}"; } >"$WORCA_SHELL_SNAPSHOT" 2>/dev/null`,
  bash: String.raw`source "$HOME/.bashrc" </dev/null 2>/dev/null; { { shopt -p; set +o; } | while read -r a b c; do case $c in ${BASH_SKIP}) ;; *) printf '%s %s %s 2>/dev/null\n' "$a" "$b" "$c";; esac; done; for f in $(compgen -A function); do case $f in _*) ;; *) declare -f -- "$f";; esac; done; alias -p; printf "export PATH=%q\n" "$PATH"; } >"$WORCA_SHELL_SNAPSHOT" 2>/dev/null`,
};
const TEST = (command) => `shopt -s expand_aliases 2>/dev/null; source "$WORCA_SHELL_SNAPSHOT"; eval '${command} --version'`;

let inflight = null;
const liveDirs = new Set();
let stopCleanup = null;

function removeLiveDirs() {
  for (const d of liveDirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
}

function trackDir(dir) {
  stopCleanup ??= onExit(removeLiveDirs);
  liveDirs.add(dir);
}

function untrackDir(dir) {
  liveDirs.delete(dir);
  if (liveDirs.size === 0) { stopCleanup?.(); stopCleanup = null; }
}

export function shellFileFor(env = process.env, { platform = process.platform } = {}) {
  if (platform === 'win32') return null;
  const shell = typeof env?.SHELL === 'string' ? env.SHELL.trim() : '';
  if (!shell || !isAbsolute(shell) || !existsSync(shell)) return null;
  const name = basename(shell);
  if (!FILES[name]) return null;
  const home = (typeof env.HOME === 'string' && env.HOME.trim()) || homedir();
  return { shell, name, file: `~/${FILES[name]}`, path: join(home, FILES[name]), home };
}

export function scanShellText(text) {
  const lines = String(text ?? '').split('\n').filter((l) => !/^\s*#/.test(l));
  return SHELL_COMMANDS.filter((c) => {
    const re = new RegExp(`^\\s*(?:function\\s+${c}(?![\\w.-])|${c}\\s*\\(\\s*\\)|alias\\s+(?:--\\s+)?${c}=)`);
    return lines.some((l) => re.test(l));
  });
}

function readCapped(path) {
  if (!statSync(path).isFile()) return null;
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(READ_MAX);
    const n = readSync(fd, buf, 0, READ_MAX, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally { closeSync(fd); }
}

export function readShellFile({ env = process.env } = {}) {
  try {
    const info = shellFileFor(env);
    if (!info) return null;
    const text = readCapped(info.path);
    if (text === null) return null;
    const replaces = scanShellText(text);
    return replaces.length ? { file: info.file, replaces, tested: false, fails: [] } : null;
  } catch { return null; }
}

export const shellTestEnv = () => composeSpawnEnv({}).env;

export function shellCheckApplies({ env = process.env, remoteMode = remoteModeOf(env), agentOf = () => agentIdentityFor(currentOwner()) } = {}) {
  if (!cliChecksApply({ env, remoteMode })) return false;
  try { return !agentOf(); } catch { return false; }
}

export function shellFinding(result, engine = 'claude') {
  if (!result?.tested || !result.fails?.length) return null;
  return { engine, state: 'shell', reason: 'shell-file', command: result.fails[0], file: result.file };
}

async function run({ env = process.env, timeoutMs = 8000, spawnImpl = spawn, platform = process.platform, signal } = {}) {
  if (signal?.aborted) return null;
  const info = shellFileFor(env, { platform });
  const read = info && readShellFile({ env });
  if (!info || !read) return null;
  const silent = { ...read, tested: false, fails: [] };
  const dir = mkdtempSync(join(tmpdir(), 'worca-shell-'));
  trackDir(dir);
  const snap = join(dir, 'snapshot');
  const children = new Set();
  let expired = false;
  const wakers = new Set();
  const expire = () => { expired = true; for (const c of children) killTree(c); for (const w of [...wakers]) w(); };
  const timer = setTimeout(expire, timeoutMs);
  const abort = () => { expire(); try { rmSync(dir, { recursive: true, force: true }); } catch {} };
  signal?.addEventListener('abort', abort, { once: true });
  const exec = (file, args, extraEnv) => new Promise((resolve) => {
    if (expired) { resolve(null); return; }
    let child;
    try {
      child = spawnImpl(file, args, { cwd: info.home, env: { ...env, ...extraEnv }, stdio: 'ignore', detached: true, windowsHide: true });
    } catch { resolve(null); return; }
    children.add(child);
    const release = trackChild(child);
    const end = (code) => { children.delete(child); release(); wakers.delete(wake); resolve(code); };
    const wake = () => end(null);
    child.on('error', () => end(null));
    child.on('close', (code) => { killTree(child); end(code); });
    wakers.add(wake);
  });
  try {
    const extraEnv = { WORCA_SHELL_SNAPSHOT: snap };
    await exec(info.shell, ['-c', '-l', SNAPSHOT[info.name]], extraEnv);
    if (expired || !existsSync(snap)) return silent;
    const fails = [];
    for (const c of read.replaces) {
      const [inside, outside] = await Promise.all([exec(info.shell, ['-c', TEST(c)], extraEnv), exec(c, ['--version'], {})]);
      if (expired) return silent;
      if (inside !== null && inside !== 0 && outside === 0) fails.push(c);
    }
    return { ...read, tested: true, fails };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    for (const c of children) killTree(c);
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
    untrackDir(dir);
  }
}

export function testShellFile(opts = {}) {
  if (inflight) return inflight;
  inflight = run(opts).catch(() => null).finally(() => { inflight = null; });
  return inflight;
}
