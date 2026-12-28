import { execFileSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpDir } from './tmp.mjs';
import { withEnv } from './with-env.mjs';
import { _testing } from '../../src/core/git-available.mjs';

export function withNoGit(t) {
  const saved = process.env.WORCA_GIT;
  process.env.WORCA_GIT = '0';
  _testing.set({ available: false });
  const restore = () => { if (saved === undefined) delete process.env.WORCA_GIT; else process.env.WORCA_GIT = saved; _testing.reset(); };
  if (t && typeof t.after === 'function') t.after(restore);
  return restore;
}
export function withGitAnswering(arms, fn) {
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = tmpDir('worca-git-handles-');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
case " $* " in ${arms} esac
exec '${real}' "$@"
`);
  chmodSync(join(bin, 'git'), 0o755);
  return withEnv({ PATH: `${bin}${delimiter}${process.env.PATH}` }, fn);
}
export const withGitOutOfHandles = (fn) => withGitAnswering(
  `*' status '*|*' add -A '*) echo "warning: could not open directory 'deep/': Too many open files" >&2; exit 0;;`, fn);
export function gitArrives({ version = '2.43.0' } = {}) {
  process.env.WORCA_GIT = '1';
  return _testing.set({ available: true, version, path: '/usr/bin/git', reason: 'ok' });
}
