// src/core/git-pointer.mjs
// A `.git` FILE (a linked worktree, a submodule) names its git folder in one `gitdir: <path>` line. An agent can put
// anything at `.git` in its checkout, and these reads are synchronous in the server: a pipe there must not hold them,
// and a long line must cost one pass.
//
// LEAF MODULE: regular-file.mjs only.

import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { readRegularText, readRegularTextSync } from './regular-file.mjs';

/** `text` without its last line ends: all git takes off a pointer or a `commondir` (a space at the end is the name's own). */
function withoutLineEnd(text) {
  let end = text.length;
  while (end && (text[end - 1] === '\n' || text[end - 1] === '\r')) end--;
  return text.slice(0, end);
}

/** The path a `.git` file's text names as git reads it, or null when git finds none in it. */
export function gitPointerIn(text) {
  return String(text).startsWith('gitdir: ') ? withoutLineEnd(String(text).slice(8)) || null : null;
}

/** The path the `.git` file at `dotGit` names, or null. Throws when it cannot be read (a folder and a pipe included). */
export function readGitPointer(dotGit) {
  return gitPointerIn(readRegularTextSync(dotGit, { follow: true }));
}

/** The real path of `p` read from the folder `from` as git reads it (chdir, realpath(3)): a link is followed before the
 *  `..` after it. path.resolve and join drop `link/..` as text and can name another folder. Throws when it is not there. */
export const realFrom = (from, p) => realpathSync.native(isAbsolute(p) ? p : `${from}/${p}`);

/** The git folder of the linked worktree that stands in the open folder `folder` (real-folder.mjs), a real path. Only when the
 *  two name each other, as git itself wants before it removes a worktree: the folder's `.git` file names the git folder, whose
 *  `gitdir` names that very file. null for anything else that stands there. Never throws. */
export async function worktreeEntryOf(folder) {
  const small = { maxBytes: 64 * 1024 };
  try {
    const pointer = gitPointerIn(await readRegularText(folder.at('.git'), small));
    if (!pointer) return null;
    const entry = realFrom(folder.path, pointer);
    const back = withoutLineEnd(await readRegularText(`${entry}/gitdir`, small));
    return realFrom(entry, back) === realFrom(folder.path, '.git') ? entry : null;
  } catch { return null; }
}

const commonOf = (gitDir) => (existsSync(`${gitDir}/commondir`)
  ? realFrom(gitDir, withoutLineEnd(readRegularTextSync(`${gitDir}/commondir`, { follow: true }))) : gitDir);
/** git's own test for a git folder (a `.git` folder that fails it is passed over for the repository above it). */
function isGitDir(dir) {
  try {
    if (!/^(?:ref:\s*refs\/|[0-9a-f]{40})/.test(readRegularTextSync(`${dir}/HEAD`, { follow: true }))) return false;
    const common = commonOf(dir);
    return existsSync(`${common}/objects`) && existsSync(`${common}/refs`);
  } catch { return false; }
}

/** The checkout around `cwd`, found as git finds it: `{ top, gitDir, common }`, all real paths. null when there is none, or
 *  when git would take something else than the nearest `.git` (a `.git` folder that is no repository, a folder that is
 *  itself a git folder): nothing can be said of that place. Throws when a `.git` file cannot be read. */
export function gitPlace(cwd) {
  let top = realpathSync.native(cwd);
  while (!existsSync(join(top, '.git'))) {
    const up = dirname(top);
    if (up === top || isGitDir(top)) return null;
    top = up;
  }
  const dotGit = join(top, '.git');
  const pointer = existsSync(join(dotGit, 'HEAD')) ? dotGit : readGitPointer(dotGit);
  const gitDir = pointer && realFrom(top, pointer);
  return gitDir && isGitDir(gitDir) ? { top, gitDir, common: commonOf(gitDir) } : null;
}

/** What git opens to answer anything about a checkout, in its own git folder and in the one its worktrees share. */
const OWN_READS = ['HEAD', 'commondir', 'index', 'config.worktree'];
const SHARED_READS = ['config', 'packed-refs', 'shallow', 'info/exclude', 'objects/info/alternates'];
/** The null device reads as an empty file: a person can link one of git's files to it. */
export const isNull = (st) => { try { return st.isCharacterDevice() && st.rdev === statSync('/dev/null').rdev; } catch { return false; } };
/** The first file git would open for `cwd` that could hold it until it is ended, and the server with it where it waits for
 *  git: a pipe an agent put there, a socket, a device that never ends. null when there is none. Never throws, and opens
 *  no such file itself. `ownIndex`: the call brings an index of its own (GIT_INDEX_FILE), so the checkout's is not read. */
export function blockedGitFile(cwd, { ownIndex = false } = {}) {
  const stops = (path) => { try { const st = statSync(path); return !st.isFile() && !st.isDirectory() && !isNull(st); } catch { return false; } };
  const stopIn = (dir, names) => names.map((n) => join(dir, n)).find(stops) ?? null;
  try {
    let top = realpathSync.native(cwd);
    let gitDir = null;
    while (!gitDir) {
      const dotGit = join(top, '.git');
      if (stops(dotGit)) return dotGit;
      if (existsSync(join(dotGit, 'HEAD'))) gitDir = dotGit;
      else if (existsSync(dotGit) && statSync(dotGit).isFile()) gitDir = realFrom(top, readGitPointer(dotGit));
      else if (['HEAD', 'objects', 'refs'].every((n) => existsSync(join(top, n)))) gitDir = top;
      else if (dirname(top) === top) return null;
      else top = dirname(top);
    }
    return stopIn(gitDir, ownIndex ? OWN_READS.filter((n) => n !== 'index') : OWN_READS) ?? stopIn(commonOf(gitDir), SHARED_READS);
  } catch { return null; }
}
