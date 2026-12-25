// test/helpers/git-off.mjs — "no git on this machine" for a test, without touching PATH (CONTRACT §0, SEAMS S1/S24), and a git
// that is out of file handles.
import { execFileSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpDir } from './tmp.mjs';
import { withEnv } from './with-env.mjs';
import { _testing } from '../../src/core/git-available.mjs';

/** WORCA_GIT=0 + a stored "missing" state until restore() (registered on t.after when a node:test context is given). */
export function withNoGit(t) {
  const saved = process.env.WORCA_GIT;
  process.env.WORCA_GIT = '0';
  _testing.set({ available: false });
  const restore = () => { if (saved === undefined) delete process.env.WORCA_GIT; else process.env.WORCA_GIT = saved; _testing.reset(); };
  if (t && typeof t.after === 'function') t.after(restore);
  return restore;
}
/** `fn` with a git that can open none of the new folders in a checkout: `status` and `add -A` leave out what is in them, say so on
 *  stderr only, and end well. Not on Windows: a shell script stands in for git. */
export function withGitOutOfHandles(fn) {
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-git-handles-');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
case " $* " in *' status '*|*' add -A '*) echo "warning: could not open directory 'deep/': Too many open files" >&2; exit 0;; esac
exec '${real}' "$@"
`);
  chmodSync(join(bin, 'git'), 0o755);
  return withEnv({ PATH: `${bin}${delimiter}${process.env.PATH}` }, fn);
}
/** git "installed meanwhile": WORCA_GIT=1 and a stored flip to available, so onGitChange subscribers run. */
export function gitArrives({ version = '2.43.0' } = {}) {
  process.env.WORCA_GIT = '1';
  return _testing.set({ available: true, version, path: '/usr/bin/git', reason: 'ok' });
}
