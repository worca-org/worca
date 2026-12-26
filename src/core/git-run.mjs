// src/core/git-run.mjs — the one place worca starts git for its own calls, and what every such call shares: the
// "git is missing" answer, the guard's config listing, a time limit, and output decoded once.
//
// A leaf on purpose: small modules use it without pulling in the forge and credential code. So it knows nothing of
// tokens. A caller that must keep some from git passes the environment it wants as `fullEnv`.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { ENGLISH_GIT, gitAvailable, gitMissingResult, wholeAnswer } from './git-available.mjs';
import { abortedGit, guardedGitEnv } from './git-guard.mjs';

// Why: runGit must not drop these by itself: a call that brings its own GIT_INDEX_FILE would then write the real index.
export const GIT_ENV_DROP = Object.freeze(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_PREFIX']);

/** Whether a failed runGit result says nothing about `dir`: git was ended (too slow, held by a pipe) or never started, so
 *  it is not git's "no". A machine without git and a folder that is gone are answers: they stay the same when asked again. */
export const gaveNoAnswer = (r, dir = null) => !r.ok && r.code < 0 && gitAvailable() && (!dir || existsSync(dir));

/** An error that says git did not tell: whoever asked may ask again, and must not act on a guess. */
export const unsaid = (message) => Object.assign(new Error(message), { code: 'NO_ANSWER' });
export const noAnswerError = (r, dir) => unsaid(`git gave no answer in ${dir}: ${r.stderr.trim() || 'it was ended'}`);

/** The result, or a throw when it is no answer, for a caller that would act on a "no" (delete, move, refuse for good). */
export function mustAnswer(r, dir) {
  if (gaveNoAnswer(r, dir)) throw noAnswerError(r, dir);
  return r;
}

const WIN = process.platform === 'win32';
const TERM_GRACE_MS = 1_000;
// The guard ends its own listing after 10 s, so only a shorter limit has to be passed on. A longer one would read as
// "smaller budget than the listing that runs now" and make this call list again instead of waiting for that one.
const guardBudget = (timeout) => (timeout > 0 && timeout < 10_000 ? timeout : 0);

const liveGroups = new Set();   // pids of detached groups still running (POSIX)
let exitHooked = false;
function trackGroup(pid) {
  // Why: A group of its own gets no Ctrl+C and no hangup: it would go on running after the server is gone.
  liveGroups.add(pid);
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => { for (const p of liveGroups) { try { process.kill(-p, 'SIGKILL'); } catch { /* gone */ } } });
}

/**
 * Run `git args` in `cwd`. Never throws: { ok, stdout, stderr, code }, code -1 when git did not end by itself, plus
 * `timedOut: true` past `timeout` and `truncated: true` past `maxBytes` (then ok, with what fits: the caller decides
 * whether a cut answer is one). `ok: false` with code 0: git left out a folder that it could not open (wholeAnswer).
 * Without git on this machine: gitMissingResult(), and nothing is started. Nor is it once `signal` is aborted
 * (abortedGit). `startSignal` instead of it only keeps git from starting: a call that runs by then ends by itself, for a
 * write that must not stop half-way.
 *
 * `env` is merged over process.env. `fullEnv` replaces it, so a key taken out stays out (`env` is then not read).
 * `timeout: 0` is no limit. `hooks: true` keeps the repository's hooks; `guard: false` skips the guard, for plumbing
 * that runs no program a repository can name (test/git-raw-spawn-lint.test.mjs lists each such call, with why).
 *
 * `kill` says how a call past a limit ends:
 *  - 'now': SIGKILL, answer at once.
 *  - 'close': SIGTERM, answer when git has closed. For a caller that goes on to use the folder git worked in.
 *  - 'term': SIGTERM so git can remove its *.lock files, SIGKILL a second later, answer at once.
 *
 * `group: true` is for commands that talk to a remote. They run in their OWN session/process group on POSIX
 * (`detached: true` = setsid). GIT_TERMINAL_PROMPT / *_ASKPASS only silence git's own prompts: ssh asks for a key
 * passphrase or a host-key yes/no on /dev/tty directly, so when worca runs in a terminal the prompt lands there, and a
 * SIGKILL of `git` alone leaves the `ssh` child blocked forever. With no controlling tty ssh fails at once, and the
 * time limit ends the whole group. Windows has no setsid: Git for Windows' ssh can still prompt on an inherited
 * console, and the time limit ends the tree with `taskkill /T /F`, as script-runner.mjs `killTree` does.
 */
export async function runGit(cwd, args, {
  timeout = 30_000, env, fullEnv, hooks = false, maxBytes = 0, group = false, kill = 'now', signal, startSignal = signal, guard = true,
} = {}) {
  if (!gitAvailable()) return gitMissingResult();
  if (startSignal?.aborted) return abortedGit();   // before the guard too: it asks git for the config
  let childEnv = fullEnv ? { ...fullEnv } : { ...process.env, ...env };
  if (guard) {
    try { childEnv = await guardedGitEnv(cwd, { env: childEnv, hooks, timeout: guardBudget(timeout) }); }
    catch (err) { return { ok: false, stdout: '', stderr: err.message, code: -1 }; }
  }
  if (!hooks) childEnv = { ...childEnv, ...ENGLISH_GIT };   // a person's hook speaks their language
  if (startSignal?.aborted) return abortedGit();
  return new Promise((done) => {
    const ownGroup = group && !WIN;
    let child;
    try {
      child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: ownGroup, signal, env: childEnv });
    } catch (err) { done({ ok: false, stdout: '', stderr: err.message, code: -1 }); return; }
    if (ownGroup && child.pid) trackGroup(child.pid);
    // Kept as bytes and decoded once: a read can end in the middle of a character.
    const out = [], err = [];
    let outBytes = 0, settled = false, timer = null, stopped = null;
    const text = (chunks) => Buffer.concat(chunks).toString('utf8');
    const finish = (answer) => {
      if (settled) return;
      settled = true; clearTimeout(timer); done(answer);
    };
    const end = () => {
      // Why: On Windows child.kill ends git alone and leaves its ssh running: the whole tree has to go.
      if (group && WIN && child.pid) {
        try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ }
        return;
      }
      const sig = (s) => { try { if (ownGroup) process.kill(-child.pid, s); else child.kill(s); } catch { /* gone */ } };
      if (kill === 'now') { sig('SIGKILL'); return; }
      sig('SIGTERM');
      if (kill === 'term') setTimeout(() => sig('SIGKILL'), TERM_GRACE_MS).unref();
    };
    // Past a limit: `answer` is final from here on, whatever git still does.
    const stop = (answer) => {
      if (stopped || settled) return;
      stopped = answer;
      end();
      if (kill !== 'close') { finish(answer); return; }
      // Let go of the pipes: a program git left running holds them open, and git would never read as closed.
      child.stdout?.destroy(); child.stderr?.destroy();
    };
    if (timeout > 0) timer = setTimeout(() => stop({ ok: false, stdout: text(out), stderr: text(err), code: -1, timedOut: true }), timeout);
    // Out of file handles, Node gives a child with no streams and an 'error' on the next tick.
    child.stdout?.on('data', (b) => {
      if (stopped) return;
      out.push(b); outBytes += b.length;
      if (maxBytes > 0 && outBytes > maxBytes) {
        stop({ ok: true, stdout: Buffer.concat(out).subarray(0, maxBytes).toString('utf8'), stderr: text(err), code: 0, truncated: true });
      }
    });
    child.stderr?.on('data', (b) => { err.push(b); });
    // Why: In liveGroups until it closes: a server that stops in the second before SIGKILL would leave git.
    child.on('error', (e) => { liveGroups.delete(child.pid); finish(stopped || { ok: false, stdout: text(out), stderr: text(err) || e.message, code: -1 }); });
    // Why: A git that was told to stop can still end with 0: what it had said by then is no whole answer.
    child.on('close', (code) => { liveGroups.delete(child.pid); finish(stopped || wholeAnswer({ ok: code === 0, stdout: text(out), stderr: text(err), code: code ?? -1 })); });
  });
}
