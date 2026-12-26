import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { ENGLISH_GIT, gitAvailable, gitMissingResult, wholeAnswer } from './git-available.mjs';
import { abortedGit, guardedGitEnv } from './git-guard.mjs';

// Why: runGit must not drop these by itself: a call that brings its own GIT_INDEX_FILE would then write the real index.
export const GIT_ENV_DROP = Object.freeze(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_PREFIX']);

export const gaveNoAnswer = (r, dir = null) => !r.ok && r.code < 0 && gitAvailable() && (!dir || existsSync(dir));

export const unsaid = (message) => Object.assign(new Error(message), { code: 'NO_ANSWER' });
export const noAnswerError = (r, dir) => unsaid(`git gave no answer in ${dir}: ${r.stderr.trim() || 'it was ended'}`);

export function mustAnswer(r, dir) {
  if (gaveNoAnswer(r, dir)) throw noAnswerError(r, dir);
  return r;
}

const WIN = process.platform === 'win32';
const TERM_GRACE_MS = 1_000;
const guardBudget = (timeout) => (timeout > 0 && timeout < 10_000 ? timeout : 0);

const liveGroups = new Set();
let exitHooked = false;
function trackGroup(pid) {
  // Why: A group of its own gets no Ctrl+C and no hangup: it would go on running after the server is gone.
  liveGroups.add(pid);
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => { for (const p of liveGroups) { try { process.kill(-p, 'SIGKILL'); } catch {} } });
}

export async function runGit(cwd, args, {
  timeout = 30_000, env, fullEnv, hooks = false, maxBytes = 0, group = false, kill = 'now', signal, startSignal = signal, guard = true,
} = {}) {
  if (!gitAvailable()) return gitMissingResult();
  if (startSignal?.aborted) return abortedGit();
  let childEnv = fullEnv ? { ...fullEnv } : { ...process.env, ...env };
  if (guard) {
    try { childEnv = await guardedGitEnv(cwd, { env: childEnv, hooks, timeout: guardBudget(timeout) }); }
    catch (err) { return { ok: false, stdout: '', stderr: err.message, code: -1 }; }
  }
  if (!hooks) childEnv = { ...childEnv, ...ENGLISH_GIT };
  if (startSignal?.aborted) return abortedGit();
  return new Promise((done) => {
    const ownGroup = group && !WIN;
    let child;
    try {
      child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: ownGroup, signal, env: childEnv });
    } catch (err) { done({ ok: false, stdout: '', stderr: err.message, code: -1 }); return; }
    if (ownGroup && child.pid) trackGroup(child.pid);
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
        try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
        return;
      }
      const sig = (s) => { try { if (ownGroup) process.kill(-child.pid, s); else child.kill(s); } catch {} };
      if (kill === 'now') { sig('SIGKILL'); return; }
      sig('SIGTERM');
      if (kill === 'term') setTimeout(() => sig('SIGKILL'), TERM_GRACE_MS).unref();
    };
    const stop = (answer) => {
      if (stopped || settled) return;
      stopped = answer;
      end();
      if (kill !== 'close') { finish(answer); return; }
      child.stdout?.destroy(); child.stderr?.destroy();
    };
    if (timeout > 0) timer = setTimeout(() => stop({ ok: false, stdout: text(out), stderr: text(err), code: -1, timedOut: true }), timeout);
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
