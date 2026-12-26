import { spawn, spawnSync } from 'node:child_process';
import { resolveCliCommand, explainUnspawnableCli, GENERIC_CLI } from '../cli-resolve.mjs';
import { createInterface } from 'node:readline';
import { realpathSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, sep, isAbsolute } from 'node:path';
import { strongestClass } from '../recoverable-error.mjs';
import { stripHostCredentials } from '../host-credentials.mjs';
import { agentSpawn, killAgentGroup, shareWithAgent } from '../agent-user.mjs';
import { agentIdentityFor } from '../agent-pool.mjs';
import { currentOwner } from '../billing.mjs';
import { isReservedModelEnvKey } from '../model-env.mjs';
import { worcaHome } from '../projects.mjs';
import { agentGroupsDir, createGroupTracker } from '../agent-groups.mjs';
import { noteSpawned } from '../agent-tree.mjs';
import { isWithin, realOnDisk, realOrNullSync } from '../fs-scope.mjs';
import { withNoGitPath } from '../nogit-stub.mjs';
import { withTryGuardEnv } from '../workflow-tests/try-guard-env.mjs';
import { withoutProxyLogin } from '../env-proxy.mjs';
import { testWorkerCap } from '../settings.mjs';
import { redactTail } from '../ask/redact.mjs';

// Why: Claude Code saves ~/.claude.json while it stops: a SIGKILL inside a save leaves a large temp file behind.
export const DEFAULT_SIGKILL_GRACE_MS = 5000;
export function sigkillGraceMs() {
  const n = Number(process.env.WORCA_SIGKILL_GRACE_MS);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_SIGKILL_GRACE_MS;
}

// Why: No cloud credentials here: every agent of a scrubbed run could
// read them. A project that needs one allowlists it.
export const SPAWN_ENV_BASE = [
  'PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'SHELL', 'USER', 'LOGNAME', 'TERM',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'WORCA_CORPORATE_PROXY_URL',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'GIT_SSL_CAINFO', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE',
];

// Why: Never set CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: Claude Code then drops acceptEdits and runs cannot edit.
export function buildSpawnEnv(envScrub, envAllowlist, prefixes = ['ANTHROPIC_', 'CLAUDE_']) {
  if (!envScrub) return undefined;
  const allow = new Set(Array.isArray(envAllowlist) ? envAllowlist : []);
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (SPAWN_ENV_BASE.includes(k) || prefixes.some((p) => k.startsWith(p)) || allow.has(k)) {
      env[k] = v;
    }
  }
  return env;
}

export function cleanRunEnv(env) {
  if (!env || typeof env !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string' && (k === 'TMPDIR' || !isReservedModelEnvKey(k))) out[k] = v;
  return Object.keys(out).length ? out : null;
}

const RUN_SCRATCH_KEYS = ['TMPDIR', 'PWTEST_SOCKETS_DIR', 'GIT_CEILING_DIRECTORIES'];

export function carryRunScratch(env, runSpawnEnv) {
  for (const k of RUN_SCRATCH_KEYS) if (typeof runSpawnEnv?.[k] === 'string') env[k] = runSpawnEnv[k];
  return env;
}

let agentHomeDir = null;
// Why: mkdtemp: in a shared /tmp another local user could claim a guessable name first and own this home.
export function agentHome() {
  if (!agentHomeDir) {
    // Why: An unwritable temp folder must not stop every spawn.
    try { agentHomeDir = mkdtempSync(join(tmpdir(), 'worca-cc-agent-home-')); } catch { agentHomeDir = join(tmpdir(), `worca-cc-agent-home-${process.pid}`); }
    const dir = agentHomeDir;
    process.once('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
  }
  return agentHomeDir;
}

export function composeSpawnEnv({ envScrub, envAllowlist, prefixes, runEnv, overlay, hostPid, tryGuard = null, signInEnv = null, signInOverModel = false } = {}) {
  const scrubbedEnv = buildSpawnEnv(envScrub, envAllowlist, prefixes);
  // Why: Set it also when the server has none: without it a `worca` command of an agent writes the person's live data.
  let env = { ...(scrubbedEnv ?? process.env), WORCA_HOME: agentHome() };
  if (process.env.WORCA_SETTINGS_FILE) env.WORCA_SETTINGS_FILE = process.env.WORCA_SETTINGS_FILE;
  if (runEnv) env = { ...env, ...runEnv };
  const carried = signInEnv && Object.keys(signInEnv).length ? signInEnv : null;
  if (carried && !signInOverModel) env = { ...env, ...carried };
  if (overlay) env = { ...env, ...overlay };
  if (carried && signInOverModel) env = { ...env, ...carried };
  if (hostPid != null) env = { ...env, WORCA_HOST_PID: String(hostPid) };
  env = stripHostCredentials(env);
  delete env.WORCA_BROKER_SECRET;
  delete env.WORCA_BROKER_SECRET_FILE;
  if (tryGuard) env = withTryGuardEnv(env, tryGuard);
  env = withNoGitPath(withoutProxyLogin(env));
  if (!env.WORCA_TEST_CONCURRENCY) env = { ...env, WORCA_TEST_CONCURRENCY: String(testWorkerCap()) };
  return { env, scrubbed: !!scrubbedEnv };
}

export function safeEmit(onEvent, e) {
  try {
    onEvent(e);
  } catch {
    // Why: A listener that throws here would break the stream reader and could take the server down with it.
  }
}

const STDERR_DETAIL_MAX = 2000;

const liveGroups = new Set();
const groupRecord = createGroupTracker({ dir: () => agentGroupsDir(worcaHome()) });
const trackGroup = (pid, bin) => { liveGroups.add(pid); groupRecord.add(pid, { bin }); };
const untrackGroup = (pid) => { liveGroups.delete(pid); groupRecord.delete(pid); };
// Why: A detached agent gets no Ctrl+C from the terminal: without this it runs on after Worca has exited.
process.on('exit', () => {
  for (const pid of liveGroups) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
  groupRecord.clear();
});

export function signalTree(child, sig, { group = true, platform = process.platform } = {}) {
  if (!child || typeof child.pid !== 'number') return;
  if (platform === 'win32') {
    if (child.exitCode === null && child.signalCode === null) {
      try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
    }
    try { child.kill(sig); } catch {}
    return;
  }
  if (group) { try { process.kill(-child.pid, sig); return; } catch {} }
  try { child.kill(sig); } catch {}
}

const notedResolutions = new Set();
function noteResolved(r) {
  if (!r?.note) return;
  const key = [r.bin, ...r.prefixArgs].join('|');
  if (notedResolutions.has(key)) return;
  notedResolutions.add(key);
  console.warn('[worca] ' + r.note);
}

const startFailure = (err, prefix) => Object.assign(new Error(`${prefix}: ${err.message}`), { errorClass: /ENOENT|EINVAL/.test(String(err.code || err.message)) ? 'network' : null });

export function superviseSpawn(o) {
  const { file, args, cli = GENERIC_CLI, displayBin, cwd, env, stdin, signal, asAgent, stagedDir, agentHome = null, cleanup, onEvent,
    onStdoutLine, stdoutErrorDetail, classify, isBenignStderr = () => false, redactText = null, spawnError = startFailure, onDone, execEnv = null } = o;
  const remote = execEnv?.remote ? execEnv : null;
  return new Promise((resolveP, rejectP) => {
    let childEnv = env;
    const withShimHint = (err) => {
      if (!err || !/^(ENOENT|EINVAL)$/.test(String(err.code))) return err;
      let hint = null;
      try { hint = explainUnspawnableCli(file, cli); } catch {}
      return hint ? Object.assign(new Error(`${err.message}: ${hint}`), { code: err.code, path: err.path }) : err;
    };
    let agentId = null;
    try { agentId = asAgent && !remote ? agentIdentityFor(currentOwner()) : null; } catch (err) { cleanup(); rejectP(err); return; }
    const ownGroup = !agentId && !remote && process.platform !== 'win32';
    let child;
    try {
      const cmd = remote ? { file, args, resolved: null } : resolveCliCommand(file, args, cli);
      let exe = cmd.file;
      let argv = cmd.args;
      noteResolved(cmd.resolved);
      if (agentId) {
        for (const d of [stagedDir].flat()) if (d) shareWithAgent(typeof d === 'string' ? d : d.dir, agentId, { stopAt: join(worcaHome(), 'tmp'), writable: typeof d === 'object' && d.writable === true });
        ({ file: exe, args: argv, env: childEnv } = agentSpawn(exe, argv, childEnv, agentId, agentHome ? { home: agentHome(agentId) } : {}));
      }
      child = remote
        ? remote.spawn(exe, argv, { cwd, env: childEnv, stdin, uploads: [stagedDir].flat().filter(Boolean).map((d) => (typeof d === 'string' ? d : d.dir)) })
        : spawn(exe, argv, {
          cwd, stdio: [stdin != null ? 'pipe' : 'ignore', 'pipe', 'pipe'], ...(childEnv ? { env: childEnv } : {}),
          ...(agentId || ownGroup ? { detached: true } : {}),
          windowsHide: true,
        });
      if (ownGroup && typeof child.pid === 'number') trackGroup(child.pid, displayBin);
      noteSpawned(child.pid);
    } catch (err) {
      cleanup();
      rejectP(spawnError(withShimHint(err), `Failed to spawn ${displayBin}`));
      return;
    }
    if (!child.stdout) {
      child.on('error', (err) => { cleanup(); rejectP(spawnError(withShimHint(err), `Failed to spawn ${displayBin}`)); });
      return;
    }
    if (stdin != null && child.stdin) {
      // Why: A child that dies before it reads stdin raises EPIPE here; with no listener that ends the server.
      child.stdin.on('error', () => {});
      child.stdin.end(stdin, 'utf8');
    }

    let stderrBuf = '';
    let stderrClass = null;
    let stdoutFatalError = null;
    let settled = false;
    let killTimer = null;
    let terminationStarted = false;

    const terminateChild = () => {
      if (terminationStarted) return;
      terminationStarted = true;
      if (remote) { try { child.kill('SIGTERM'); } catch {} }
      else signalTree(child, 'SIGTERM', { group: ownGroup });
      killTimer = setTimeout(() => {
        const stuck = child.exitCode === null && child.signalCode === null;
        // Why: The leader can be gone while a job that ignored SIGTERM holds its pipes: the stop would never end.
        if (ownGroup) { signalTree(child, 'SIGKILL'); return; }
        // Why: After sudo has exited its pid may belong to someone else: a late group kill would hit a stranger.
        if (!stuck) return;
        if (remote) { try { child.kill('SIGKILL'); } catch {} return; }
        signalTree(child, 'SIGKILL', { group: false });
        if (agentId && stuck) killAgentGroup(child.pid, agentId);
      }, sigkillGraceMs()).unref?.();
    };
    const onAbort = () => terminateChild();
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener?.('abort', onAbort);
      if (killTimer) clearTimeout(killTimer);
      if (ownGroup && typeof child?.pid === 'number') { signalTree(child, 'SIGKILL'); untrackGroup(child.pid); }
      cleanup();
      fn(arg);
    };

    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed || stdoutFatalError) return;
      const fatal = onStdoutLine(trimmed);
      if (fatal instanceof Error) {
        stdoutFatalError = fatal;
        terminateChild();
      }
    });

    const rlErr = createInterface({ input: child.stderr });
    rlErr.on('line', (line) => {
      if (!isBenignStderr(line)) stderrClass = strongestClass(stderrClass, classify(line));
      stderrBuf += (redactText ? redactText(line) : line) + '\n';
      if (stderrBuf.length > STDERR_DETAIL_MAX * 4) stderrBuf = stderrBuf.slice(-STDERR_DETAIL_MAX * 2);
      const text = line.trim();
      if (text && !signal?.aborted && !stdoutFatalError) safeEmit(onEvent, { type: 'stderr', stream: 'err', text });
    });

    child.on('error', (err) => {
      finish(rejectP, spawnError(withShimHint(err), `${displayBin} error`));
    });

    child.on('close', (code) => {
      rl.close();
      rlErr.close();
      if (signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        finish(rejectP, err);
        return;
      }
      if (stdoutFatalError) {
        finish(rejectP, stdoutFatalError);
        return;
      }
      if (code !== 0) {
        const fromStderr = stderrBuf.split('\n').filter((l) => !isBenignStderr(l)).join('\n').trim();
        const streamDetail = stdoutErrorDetail();
        const found = fromStderr || streamDetail || stderrBuf.trim() || 'no stderr';
        // Why: The stdout detail is still raw: the tail cut could leave a piece of a secret that matches no value.
        const raw = redactText ? redactText(found) : found;
        const detail = raw.length > STDERR_DETAIL_MAX ? `… ${redactTail(raw, STDERR_DETAIL_MAX)}` : raw;
        const err = new Error(`${displayBin} exited with code ${code}: ${detail}`);
        // Why: Unrelated stderr can fill the message: without the stream's class a rate limit would fail the run.
        err.errorClass = fromStderr
          ? strongestClass(stderrClass, streamDetail ? classify(streamDetail) : null)
          : classify(raw);
        if (fromStderr) err.stream = 'err';
        finish(rejectP, err);
        return;
      }
      finish(resolveP, onDone(code ?? 0));
    });
  });
}

export function ruleDirs(d) {
  let real = resolve(d);
  try { real = realpathSync(d); } catch {}
  return [...new Set([real, realOrNullSync(d) ?? real])];
}

export function writableRootsInWorcaHome({ cwd, roots = [], home = worcaHome() } = {}) {
  const h = realOnDisk(home);
  const allowed = [join(h, 'store'), join(h, 'runs')];
  const bad = [];
  for (const r of roots) {
    if (typeof r !== 'string' || !r) continue;
    const p = realOnDisk(r);
    if (isWithin(h, p) || (isWithin(p, h) && !allowed.some((a) => p !== a && isWithin(p, a)))) bad.push(r);
  }
  if (typeof cwd === 'string' && cwd && isWithin(h, realOnDisk(cwd))) bad.unshift(cwd);
  return bad;
}

export function storeProjectDirs(dirs, home = worcaHome()) {
  const store = resolve(home, 'store');
  const out = [];
  for (const d of dirs) {
    if (!d) continue;
    const rel = relative(store, resolve(d));
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    const parts = rel.split(sep);
    const p = parts[0] === 'workspaces'
      ? (parts[1] ? join(store, 'workspaces', parts[1]) : null)
      : join(store, parts[0]);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}
