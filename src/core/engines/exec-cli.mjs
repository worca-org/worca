// src/core/engines/exec-cli.mjs — the one execFile every engine CLI probe goes
// through (--version, login status, --help …). It resolves the configured bin
// through the shared resolver first, so a Windows npm `.cmd` shim becomes a
// spawnable program instead of ENOENT/EINVAL, and it tags the error with the
// resolver's explanation when the bin still cannot be spawned. Never a shell.
import { execFile as nodeExecFile } from 'node:child_process';
import { resolveCliCommand, explainUnspawnableCli } from '../cli-resolve.mjs';

const _ov = { execFile: null, explain: null };
/** Test seam: stub the underlying execFile (records file/args/options) and/or the
 *  explanation, which receives `(bin, spec)`. */
export const _testing = {
  set({ execFile = _ov.execFile, explain = _ov.explain } = {}) { _ov.execFile = execFile; _ov.explain = explain; },
  reset() { _ov.execFile = null; _ov.explain = null; },
};

/**
 * `child_process.execFile` for an engine CLI: same callback semantics, but `bin`
 * is resolved for `spec` first. An ENOENT/EINVAL error gets `err.cliHint` (string
 * or null). Returns the ChildProcess (undefined when execFile threw synchronously).
 */
export function execCli(spec, bin, args, options, callback) {
  const run = _ov.execFile ?? nodeExecFile;
  const explain = _ov.explain ?? explainUnspawnableCli;
  const done = (err, stdout, stderr) => {
    if (err && typeof err.code === 'string' && /^(ENOENT|EINVAL)$/.test(err.code)) {
      let hint = null;
      try { hint = explain(bin, spec) ?? null; } catch { hint = null; }
      err.cliHint = hint;
    }
    callback(err, stdout, stderr);
  };
  const { file, args: argv } = resolveCliCommand(bin, args, spec);
  try {
    return run(file, argv, { windowsHide: true, ...options }, done);
  } catch (err) {
    done(err, '', '');
    return undefined;
  }
}

/** The refusal text for a CLI that cannot be run. When the resolver found a shim
 *  (`err.cliHint`), its explanation REPLACES the site's install tail. */
export function cliRefusal({ bin, err, install }) {
  return `cannot run ${bin} (${err.code}): ${err.cliHint ?? install}`;
}

/** A readiness refusal's cause for a CLI that cannot be run, beside cliRefusal's text: 'missing' when it is not there
 *  (ENOENT), else 'cli' (there but not runnable: EACCES, EINVAL, a shim, an exit code). The UI words it short
 *  (ui/public/models/harness-state.mjs). */
export function cliCause(err) {
  return err && err.code === 'ENOENT' ? 'missing' : 'cli';
}

/** What a person can do about a CLI that cannot be run: get it, or name another one. */
export const installHint = (spec) => `${spec.install}, or point ${spec.envVar} at it`;

/**
 * Ask an engine CLI something (its version, its sign-in, its flags) and wait for the answer. Never rejects:
 * - `{refusal, cause}` when it cannot be run (not there, not runnable): cliRefusal with the spec's install words;
 * - else `{code, message, stdout, stderr}`: its exit code, or null when the check itself failed (a time limit), and
 *   then `message` says why. Which exit codes mean what is the caller's to judge.
 * @returns {Promise<{refusal:string, cause:string} | {code:number|null, message:string, stdout:string, stderr:string}>}
 */
export function probeCli(spec, bin, args, options) {
  return new Promise((resolve) => {
    execCli(spec, bin, args, options, (err, stdout, stderr) => {
      if (/^(ENOENT|EACCES|EINVAL)$/.test(String(err?.code))) { resolve({ refusal: cliRefusal({ bin, err, install: installHint(spec) }), cause: cliCause(err) }); return; }
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, message: err ? err.message : '', stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
