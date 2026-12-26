import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { shq } from './shell.mjs';
import { AGENT_COMMAND_TIMEOUT_MS } from './policy.mjs';

export class RemoteChild extends EventEmitter {
  constructor(env, cmd, { cwd, envs, stdinText = null, uploads = [] }) {
    super();
    this._env = env;
    this.stdin = null;
    this.stdout = new PassThrough(); this.stderr = new PassThrough();
    this.pid = undefined; this.remotePid = null;
    this.exitCode = null; this.signalCode = null;
    this._killed = false; this._handle = null; this._stdinFile = null;
    setImmediate(() => { this._run(cmd, { cwd, envs, stdinText, uploads }); });
  }

  async _run(cmd, opts) {
    const env = this._env;
    let code = null; let failure = null; let counted = false;
    try {
      await env._spawnStarted(); counted = true;
      await env.beforeSpawn();
      code = await this._command(cmd, opts);
    } catch (err) { failure = err; }
    // Why: Sync after a failure or a stop too: else what the agent wrote is lost, or read stale by the caller.
    if (!env.lost) { try { await env.afterSpawn(); } catch (err) { failure ||= err; } }
    if (counted) await env._spawnEnded().catch(() => {});
    if (this._stdinFile) env.removeScratch(this._stdinFile);
    if (this._killed) return this._exit(null, 'SIGKILL');
    if (failure) return this._fail(failure);
    return this._exit(code, null);
  }

  async _command(cmd, { cwd, envs, stdinText, uploads }) {
    const env = this._env;
    for (const p of uploads) await env.uploadPath(p);
    let line = cmd;
    if (stdinText != null) { this._stdinFile = await env.writeScratch(stdinText); line = `${cmd} < ${shq(this._stdinFile)}`; }
    if (this._killed) return null;
    this._handle = await env._call(() => env.client.run(env.sandbox, line, {
      background: true, cwd, env: envs, timeoutMs: AGENT_COMMAND_TIMEOUT_MS,
      onStdout: (d) => { this.stdout.write(d); }, onStderr: (d) => { this.stderr.write(d); },
    }));
    this.remotePid = this._handle.pid;
    if (this._killed) await this._handle.kill().catch(() => {});
    try { return (await env._call(() => this._handle.wait())).exitCode; }
    catch (err) {
      if (typeof err?.exitCode === 'number') return err.exitCode;
      if (this._killed) return null;
      throw err;
    }
  }

  async _exit(code, signal) {
    this.exitCode = code; this.signalCode = signal;
    this.stdout.end(); this.stderr.end();
    await Promise.race([Promise.all([finished(this.stdout), finished(this.stderr)]).catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    this.emit('exit', code, signal); this.emit('close', code, signal);
  }
  _fail(err) { this.stdout.end(); this.stderr.end(); this.emit('error', err); }
  kill() {
    this._killed = true;
    if (this._handle) this._handle.kill().catch(() => {});
    return true;
  }
}
