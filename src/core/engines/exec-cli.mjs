import { execFile as nodeExecFile } from 'node:child_process';
import { resolveCliCommand, explainUnspawnableCli } from '../cli-resolve.mjs';

const _ov = { execFile: null, explain: null };
export const _testing = {
  set({ execFile = _ov.execFile, explain = _ov.explain } = {}) { _ov.execFile = execFile; _ov.explain = explain; },
  reset() { _ov.execFile = null; _ov.explain = null; },
};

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

export function cliRefusal({ bin, err, install }) {
  return `cannot run ${bin} (${err.code}): ${err.cliHint ?? install}`;
}

export function cliCause(err) {
  return err && err.code === 'ENOENT' ? 'missing' : 'cli';
}

export const installHint = (spec) => `${spec.install}, or point ${spec.envVar} at it`;

export function probeCli(spec, bin, args, options) {
  return new Promise((resolve) => {
    execCli(spec, bin, args, options, (err, stdout, stderr) => {
      if (/^(ENOENT|EACCES|EINVAL)$/.test(String(err?.code))) { resolve({ refusal: cliRefusal({ bin, err, install: installHint(spec) }), cause: cliCause(err) }); return; }
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, message: err ? err.message : '', stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
