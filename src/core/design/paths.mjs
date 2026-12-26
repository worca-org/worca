import { randomBytes } from 'node:crypto';
import {
  closeSync, constants as fsc, fchmodSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync,
  renameSync, rmdirSync, rmSync, statSync, writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { worcaHome } from '../projects.mjs';
import { notThere } from '../real-folder.mjs';
import { DesignError, DESIGN_ID_RE, sectionIdProblem } from './ids.mjs';

const POSIX = process.platform !== 'win32';
// Why: A retry on POSIX only blocks the event loop: the locked folder stays locked.
const RM = Object.freeze(POSIX ? { recursive: true, force: true } : { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
// Why: On POSIX a backslash is a plain name character, so an agent's file name may hold one.
const SEP_RE = POSIX ? /\// : /[\\/]/;
// Why: One unreadable or too long entry must not fail every later copy.
const SKIPPED = new Set(['EACCES', 'EPERM', 'ENAMETOOLONG']);
// Why: Shared by every copy: an async copy would mix the bytes of two files.
const COPY_BUF = Buffer.allocUnsafe(1 << 18);
const TRIES = 5;
// Why: Windows refuses a rename over a file another program has open, so each new try waits first.
const RENAME_HELD = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_WAIT_MS = 50;
// Why: On Linux an agent is another user and can swap a folder for a link after any check:
// an open descriptor still names the checked folder, a path does not.
const VIA_FD = process.platform === 'linux';
const OPEN_DIR = fsc.O_RDONLY | fsc.O_DIRECTORY | (fsc.O_NOFOLLOW ?? 0);
// Why: Without O_NONBLOCK, opening a FIFO that an agent put there blocks the whole server.
const OPEN_FILE = fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0);
const worcaUid = () => process.getuid?.() ?? null;

export function designRoot() {
  return join(worcaHome(), 'design');
}

export function designDir(id) {
  if (typeof id !== 'string' || !DESIGN_ID_RE.test(id)) {
    throw new DesignError('BAD_REQUEST', `design id ${JSON.stringify(String(id))} is not valid`);
  }
  return join(designRoot(), id);
}

export function designWorkDir(id) { return join(designDir(id), 'work'); }
export function distDir(id) { return join(designDir(id), 'dist'); }
export function versionsDir(id) { return join(designDir(id), 'versions'); }
export function madeKeptDir(id) { return join(designDir(id), 'made'); }
export function thumbFile(id) { return join(designDir(id), 'thumb.png'); }

export function versionDir(id, n) {
  const dir = versionsDir(id);
  if (!Number.isInteger(n) || n < 1) {
    throw new DesignError('BAD_REQUEST', `version ${JSON.stringify(String(n))} must be a whole number from 1`);
  }
  return join(dir, String(n));
}

export function sectionDir(id, sectionId) {
  const work = designWorkDir(id);
  const problem = sectionIdProblem(sectionId);
  if (problem) throw new DesignError('BAD_REQUEST', problem);
  return join(work, 'sections', sectionId);
}

export function asksDir(id) { return join(designWorkDir(id), '.asks'); }
export function kitDir(id) { return join(designWorkDir(id), '.kit'); }
export function picturesDir(id) { return join(designWorkDir(id), '.pictures'); }
export const CAPTURE_KIT = fileURLToPath(new URL('../../../assets/promo-kit/capture/lib.mjs', import.meta.url));

export const LOOK_KIT = fileURLToPath(new URL('../../../assets/design-kit/look.mjs', import.meta.url));

export const PICTURE_KIT = fileURLToPath(new URL('../../../assets/design-kit/picture.mjs', import.meta.url));

export function attDir(id) { return join(designWorkDir(id), 'assets', 'att'); }
export function madeDir(id) { return join(designWorkDir(id), 'assets', 'made'); }
export function crewFile(id) { return join(designWorkDir(id), '.crew.json'); }

// Why: A long name plus the suffix is over the name limit: the rename, so every restore, would fail.
export function setAside(dir, name) {
  checkPart(name);
  const from = join(dir, name);
  const to = join(dir, `.${Buffer.byteLength(name) > 200 ? 'aside' : name}-${randomBytes(4).toString('hex')}`);
  try {
    renameSync(from, to);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    if (err.code !== 'EACCES' || process.platform !== 'darwin' || !unlockOwnFolder(from)) throw err;
    renameSync(from, to);
  }
}

function unlockOwnFolder(p) {
  let fd = null;
  try {
    fd = openSync(p, fsc.O_RDONLY | fsc.O_DIRECTORY | fsc.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o200)) return false;
    fchmodSync(fd, (st.mode & 0o7777) | 0o200);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function realFolder(p, { create, uid = null }) {
  let above = null;
  const same = () => {
    try {
      const now = statSync(dirname(p));
      return now.dev === above.dev && now.ino === above.ino;
    } catch {
      return false;
    }
  };
  for (let tries = 1; ; tries += 1) {
    let st = null;
    try {
      st = lstatSync(p);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (st?.isDirectory() && (uid == null || st.uid === uid)) return true;
    if (!st && !create) return false;
    above ??= statSync(dirname(p));
    try {
      if (st?.isDirectory()) setAside(dirname(p), basename(p));
      else if (st) rmSync(p, { force: true });
    } catch (err) {
      if (tries >= TRIES || !same()) throw err;
      continue;
    }
    if (!create) return false;
    try {
      mkdirSync(p);
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST' || tries >= TRIES || !same()) throw err;
    }
  }
}

export function ensureDesignFolders(id, { uid = worcaUid() } = {}) {
  const dir = designDir(id);
  // Why: No mode here: 0700 would shut a hosted agent's user out of every design.
  mkdirSync(designRoot(), { recursive: true });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  mkdirSync(designWorkDir(id), { recursive: true });
  for (const parts of [['sections'], ['assets', 'att'], ['.asks']]) inWorkFolder(id, parts, { create: true, uid });
  for (const p of [distDir(id), versionsDir(id), madeKeptDir(id)]) mkdirSync(p, { recursive: true, mode: 0o700 });
  return dir;
}

function checkPart(part) {
  if (typeof part !== 'string' || !part || part === '.' || part === '..' || SEP_RE.test(part)) {
    throw new DesignError('BAD_REQUEST', `${JSON.stringify(String(part))} is not a folder name`);
  }
}

// Why: fn must not be async: the folders close when it returns, and a reused descriptor names another folder.
export function inFolder(root, parts, { create = false, uid = worcaUid() } = {}, fn = () => true) {
  for (const part of parts) checkPart(part);
  const fds = [];
  const hold = (p) => {
    if (!VIA_FD) return p;
    fds.push(openSync(p, OPEN_DIR));
    return `/proc/self/fd/${fds.at(-1)}`;
  };
  try {
    if (!realFolder(root, { create })) return null;
    let base = hold(root);
    for (const part of parts) {
      const p = join(base, part);
      if (!realFolder(p, { create, uid })) return null;
      base = hold(p);
    }
    return fn(base);
  } finally {
    for (const fd of fds) closeSync(fd);
  }
}

export function inWorkFolder(id, parts, opts = {}, fn = () => true) {
  return inFolder(designWorkDir(id), parts, opts, fn);
}

export function readFolder(root, parts, fn) {
  for (const part of parts) checkPart(part);
  const fds = [];
  const hold = (p, flags) => {
    if (VIA_FD) {
      fds.push(openSync(p, flags));
      return `/proc/self/fd/${fds.at(-1)}`;
    }
    const st = flags === OPEN_DIR ? lstatSync(p) : statSync(p);
    if (!st.isDirectory()) throw Object.assign(new Error(`${p} is not a folder`), { code: 'ENOTDIR' });
    return p;
  };
  try {
    let base;
    try {
      base = hold(root, fsc.O_RDONLY | fsc.O_DIRECTORY);
      for (const part of parts) base = hold(join(base, part), OPEN_DIR);
    } catch (err) {
      if (notThere(err)) return null;
      throw err;
    }
    return fn(base);
  } finally {
    for (const fd of fds) closeSync(fd);
  }
}

// Why: Keep this mode and size, not the source's: an agent could lock the copy or append without end.
function writeCopy(fd, size, dest, mode) {
  const out = openSync(dest, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | (fsc.O_NOFOLLOW ?? 0), mode);
  try {
    fchmodSync(out, mode);
    for (let pos = 0, n; pos < size && (n = readSync(fd, COPY_BUF, 0, Math.min(COPY_BUF.length, size - pos), pos)) > 0; pos += n) {
      for (let off = 0; off < n;) off += writeSync(out, COPY_BUF, off, n - off);
    }
  } finally {
    closeSync(out);
  }
}

function writeBytes(dest, bytes, mode) {
  const out = openSync(dest, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | (fsc.O_NOFOLLOW ?? 0), mode);
  try {
    fchmodSync(out, mode);
    for (let off = 0; off < bytes.length;) off += writeSync(out, bytes, off, bytes.length - off);
  } finally {
    closeSync(out);
  }
}

function copyFileOut(src, dest) {
  let fd;
  try {
    fd = openSync(src, OPEN_FILE);
  } catch (err) {
    if (notThere(err)) return;
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (st.isFile()) writeCopy(fd, st.size, dest, 0o600);
  } finally {
    closeSync(fd);
  }
}

function copyHeldTree(base, to, rel, skipped, { recursive = false, entries = readdirSync(base, { withFileTypes: true }) } = {}) {
  mkdirSync(to, { recursive });
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const at = rel ? `${rel}/${e.name}` : e.name;
    try {
      if (e.isDirectory()) readFolder(base, [e.name], (sub) => copyHeldTree(sub, join(to, e.name), at, skipped));
      else if (e.isFile()) copyFileOut(join(base, e.name), join(to, e.name));
    } catch (err) {
      if (!SKIPPED.has(err?.code)) throw err;
      skipped.push(`${at} (${err.code})`);
    }
  }
}

export function copyTreeOut(root, parts, to) {
  const skipped = [];
  const start = parts.join('/');
  let listed = false;
  let copied;
  try {
    copied = readFolder(root, parts, (base) => {
      const entries = readdirSync(base, { withFileTypes: true });
      listed = true;
      copyHeldTree(base, to, start, skipped, { recursive: true, entries });
      return true;
    }) ?? false;
  } catch (err) {
    if (listed || !parts.length || !SKIPPED.has(err?.code)) throw err;
    skipped.push(`${start} (${err.code})`);
    copied = false;
  }
  if (skipped.length) {
    const more = skipped.length > 5 ? ` and ${skipped.length - 5} more` : '';
    console.warn(`[worca-design] not copied (unreadable, or too long a path): ${skipped.slice(0, 5).join(', ')}${more}`);
  }
  return copied;
}

export function removeWorkEntry(id, base, name, { aside = false } = {}) {
  checkPart(name);
  try {
    dropWorkEntry(id, base, name);
  } catch (err) {
    if (!aside || err.code === 'ELOOP') throw err;
    setAside(base, name);
    console.warn(`[worca-design] ${name} could not be removed (${err.code ?? err.message}): moved aside`);
  }
}

function placeVia(id, base, name, writeTemp) {
  const to = join(base, name);
  let tmp = null;
  try {
    for (let tries = 1; ; tries += 1) {
      if (!tmp) {
        tmp = join(base, `.${randomBytes(6).toString('hex')}.tmp`);
        writeTemp(tmp);
      }
      try {
        renameSync(tmp, to);
        break;
      } catch (err) {
        // Why: An agent can change the name or the temp file between two steps, so each try looks again.
        if (tries >= TRIES) throw err;
        if (!POSIX && RENAME_HELD.has(err.code)) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS);
        }
        if (lstatSync(to, { throwIfNoEntry: false })?.isDirectory()) removeWorkEntry(id, base, name, { aside: true });
        if (!lstatSync(tmp, { throwIfNoEntry: false })?.isFile()) tmp = null;
      }
    }
  } catch (err) {
    if (tmp) rmSync(tmp, { force: true });
    throw err;
  }
}

export function placeWorkFile(id, base, name, src) {
  checkPart(name);
  const fd = openSync(src, OPEN_FILE);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw Object.assign(new Error(`${name} is not a regular file`), { code: 'EINVAL' });
    placeVia(id, base, name, (tmp) => writeCopy(fd, st.size, tmp, 0o660));
  } finally {
    closeSync(fd);
  }
}

export function placeWorkBytes(id, base, name, bytes) {
  checkPart(name);
  placeVia(id, base, name, (tmp) => writeBytes(tmp, bytes, 0o660));
}

// Why: fs/promises rm resolves the path again at every level: if an agent swaps a
// folder for a link meanwhile, it empties the target of the link.
function dropWorkEntry(id, base, name) {
  const p = join(base, name);
  if (VIA_FD || !POSIX) {
    rmSync(p, RM);
    return;
  }
  let seen;
  try {
    seen = lstatSync(p);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (!seen.isDirectory()) {
    rmSync(p, { force: true });
    return;
  }
  const trash = mkdtempSync(join(designDir(id), '.trash-'));
  const moved = join(trash, name);
  try {
    renameSync(p, moved);
  } catch (err) {
    rmdirSync(trash);
    if (err.code === 'ENOENT') return;
    throw err;
  }
  const now = lstatSync(moved);
  if (now.dev !== seen.dev || now.ino !== seen.ino) {
    renameSync(moved, p);
    rmdirSync(trash);
    throw Object.assign(new Error(`${name} was replaced while it was removed: nothing removed`), { code: 'ELOOP' });
  }
  rmSync(trash, RM);
}

export function realSectionDir(id, sectionId, { create = false, asks = false } = {}) {
  const dir = sectionDir(id, sectionId);
  return inWorkFolder(id, ['sections', sectionId, ...(asks ? ['.asks'] : [])], { create }, () => dir);
}

export function removeSectionDir(id, sectionId) {
  sectionDir(id, sectionId);
  inWorkFolder(id, ['sections'], {}, (sections) => removeWorkEntry(id, sections, sectionId));
}

// Why: chmod by path would follow a link put at the folder's name.
export function closeToWorca(dir, { uid = process.getuid?.() ?? null } = {}) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = openSync(dir, fsc.O_RDONLY | fsc.O_DIRECTORY | fsc.O_NOFOLLOW);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (uid != null && st.uid !== uid) throw Object.assign(new Error(`${dir} belongs to uid ${st.uid}, not worca`), { code: 'EPERM' });
    if ((st.mode & 0o7777) !== 0o700) fchmodSync(fd, 0o700);
  } finally {
    closeSync(fd);
  }
}

export function leadWriteDirs(id) {
  return [designWorkDir(id)];
}

export function builderWriteDirs(id, sectionId) {
  return [sectionDir(id, sectionId), asksDir(id)];
}
