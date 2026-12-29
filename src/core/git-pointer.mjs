import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { readRegularText, readRegularTextSync } from './regular-file.mjs';

function withoutLineEnd(text) {
  let end = text.length;
  while (end && (text[end - 1] === '\n' || text[end - 1] === '\r')) end--;
  return text.slice(0, end);
}

export function gitPointerIn(text) {
  return String(text).startsWith('gitdir: ') ? withoutLineEnd(String(text).slice(8)) || null : null;
}

export function readGitPointer(dotGit) {
  return gitPointerIn(readRegularTextSync(dotGit, { follow: true }));
}

export const realFrom = (from, p) => realpathSync.native(isAbsolute(p) ? p : `${from}/${p}`);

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

export function worktreeEntryOfSync(path) {
  const small = { maxBytes: 64 * 1024 };
  try {
    const pointer = gitPointerIn(readRegularTextSync(join(path, '.git'), small));
    if (!pointer) return null;
    const entry = realFrom(path, pointer);
    const back = withoutLineEnd(readRegularTextSync(`${entry}/gitdir`, small));
    return realFrom(entry, back) === realFrom(path, '.git') ? entry : null;
  } catch { return null; }
}

const commonOf = (gitDir) => (existsSync(`${gitDir}/commondir`)
  ? realFrom(gitDir, withoutLineEnd(readRegularTextSync(`${gitDir}/commondir`, { follow: true }))) : gitDir);
// Why: Git passes over a .git folder that fails this and takes the repository above it.
function isGitDir(dir) {
  try {
    if (!/^(?:ref:\s*refs\/|[0-9a-f]{40})/.test(readRegularTextSync(`${dir}/HEAD`, { follow: true }))) return false;
    const common = commonOf(dir);
    return existsSync(`${common}/objects`) && existsSync(`${common}/refs`);
  } catch { return false; }
}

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

const OWN_READS = ['HEAD', 'commondir', 'index', 'config.worktree'];
const SHARED_READS = ['config', 'packed-refs', 'shallow', 'info/exclude', 'objects/info/alternates'];
export const isNull = (st) => { try { return st.isCharacterDevice() && st.rdev === statSync('/dev/null').rdev; } catch { return false; } };
// Why: A pipe or an endless device at one of these files would hold git, and the server that waits for it.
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
