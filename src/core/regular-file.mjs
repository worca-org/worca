// src/core/regular-file.mjs
// Reading and copying a file from a folder an agent can write in (a run folder, a pipeline folder, the store). Under
// hosted isolation the agent's OS user can put a link to one of Worca's own files at a name Worca reads, or a pipe that
// blocks the reader for good. So a file is opened without following a link and without waiting on a pipe, and only
// what the open handle says it is counts: a check by path alone can be true for one file and the read hit another. The
// same goes for WHERE the file is: with `root` the handle is judged after the open, never the path before it.
//
// LEAF MODULE: node builtins and fs-atomic.mjs only (run-manifest.mjs loads it).

import { closeSync, constants as fsc, fstatSync, lstatSync, openSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { lstat, open, rename, rm, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { atomicTmpName } from './fs-atomic.mjs';

const READ_THROUGH = fsc.O_RDONLY | (fsc.O_NONBLOCK ?? 0);
const READ = READ_THROUGH | (fsc.O_NOFOLLOW ?? 0);
const WRITE = fsc.O_WRONLY | fsc.O_CREAT | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0);
const OVERWRITE = WRITE | fsc.O_TRUNC;
const APPEND = WRITE | fsc.O_APPEND;

/** Errors that pass (no free handle, a full disk): what could not be read or copied then can be a while later. */
export const PASSES = new Set(['EMFILE', 'ENFILE', 'ENOMEM', 'EAGAIN', 'EBUSY', 'EIO', 'ESTALE', 'ENOSPC', 'EDQUOT']);

const notRegular = (path) => Object.assign(new Error(`not a regular file: ${path}`), { code: 'EINVAL' });

const tooLarge = (path, max) => Object.assign(new Error(`over ${max} bytes: ${path}`), { code: 'EFBIG' });
const outsideRoot = (path) => Object.assign(new Error(`outside its folder: ${path}`), { code: 'EOUTSIDE' });
const FOLDS = process.platform === 'darwin' || process.platform === 'win32';
const isIn = (root, p) => {
  const [top, at] = FOLDS ? [root.toLowerCase(), p.toLowerCase()] : [root, p];
  return top !== '' && (at === top || at.startsWith(top.endsWith(sep) ? top : top + sep));
};
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
/** Where an open handle's file is: Linux says it, and agents run as another OS user only there. Elsewhere the path is
 *  asked, and must lead to the very file the handle holds, twice, so a link swapped in and out again shows. */
const HELD = process.platform === 'linux' ? '/proc/self/fd' : null;

/** Throws EOUTSIDE unless the file `st` that `fd` holds is in `root`, a real path taken before the open: a folder on the
 *  way (or the root itself) swapped for a link in between led the open out of it, whatever a check of the path said.
 *  The awaited readers use this synchronous check too: the path was opened a moment ago, so the answers come at once, while
 *  awaiting each question (four of them off Linux) cost a scan more than reading the file. */
function assertInSync(root, path, fd, st) {
  if (HELD) { if (!isIn(root, readlinkSync(`${HELD}/${fd}`))) throw outsideRoot(path); return; }
  for (let i = 0; i < 2; i++) if (!isIn(root, realpathSync.native(path)) || !sameFile(st, statSync(path))) throw outsideRoot(path);
}

/** An open handle on the regular file at `path`; the caller closes it. Throws for a link at its own name (O_NOFOLLOW;
 *  the lstat stands in on win32; `follow` allows one), a pipe, a folder, a missing file, and with `root` (a folder's real
 *  path) for a file that is not in that folder (EOUTSIDE). */
export const openRegularFile = async (path, opts) => (await opened(path, opts)).fh;
async function opened(path, { follow = false, root = null } = {}) {
  if (!(await (follow ? stat : lstat)(path)).isFile()) throw notRegular(path);
  const fh = await open(path, follow ? READ_THROUGH : READ);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw notRegular(path);
    if (root !== null) assertInSync(root, path, fh.fd, st);
    return { fh, st };
  } catch (err) { await fh.close(); throw err; }
}

/** An open handle on the folder at `path`, links followed, which is in `root` (openRegularFile), and the path to list it
 *  and reach what is in it by: through the handle on Linux, so what is swapped above it afterwards changes nothing. */
export async function openFolderIn(root, path) {
  const fh = await open(path, fsc.O_RDONLY | (fsc.O_DIRECTORY ?? 0));
  try {
    const st = await fh.stat();
    if (!st.isDirectory()) throw Object.assign(new Error(`not a folder: ${path}`), { code: 'ENOTDIR' });
    assertInSync(root, path, fh.fd, st);
    return { at: HELD ? `${HELD}/${fh.fd}` : path, close: () => fh.close().catch(() => {}) };
  } catch (err) { await fh.close(); throw err; }
}

/** openRegularFile for a caller that cannot wait: a file descriptor. */
export function openRegularFileSync(path, { follow = false, root = null } = {}) {
  if (!(follow ? statSync : lstatSync)(path).isFile()) throw notRegular(path);
  const fd = openSync(path, follow ? READ_THROUGH : READ);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw notRegular(path);
    if (root !== null) assertInSync(root, path, fd, st);
    return fd;
  } catch (err) { closeSync(fd); throw err; }
}

/** At most `limit` bytes of an open handle from offset 0, however large the file is or grows while it is read. `size` is what
 *  the file said it holds: the buffer is one byte larger, not `limit` long, and that byte left empty is the end of the file.
 *  A file that holds more than it said is read on. One that says 0 gets a page: the files under /proc say so, and some of
 *  them answer the first read only. */
export async function readAtMost(fh, limit, size = limit) {
  let buf = Buffer.allocUnsafe(Math.min(limit, (size || 4095) + 1));
  let got = 0;
  while (got < limit) {
    if (got === buf.length) buf = Buffer.concat([buf], limit);   // it holds more than it said
    const { bytesRead } = await fh.read(buf, got, buf.length - got, got);
    if (!bytesRead) break;
    got += bytesRead;
    if (got === size) break;
  }
  return buf.subarray(0, got);
}

/**
 * The regular file at `path`, never through a link and never waiting on a pipe.
 * @param {number|null} [opts.maxBytes] a larger file throws
 * @param {boolean} [opts.follow] a link at the file's own name is followed: for a file of the person's checkout, where a
 *   link is theirs to use
 * @param {string|null} [opts.root] a folder's real path: a file that is not in it throws EOUTSIDE (openRegularFile)
 */
export async function readRegularBytes(path, { maxBytes = null, follow = false, root = null } = {}) {
  const { fh, st } = await opened(path, { follow, root });
  try {
    if (maxBytes == null) return await fh.readFile();
    if (st.size > maxBytes) throw tooLarge(path, maxBytes);
    const buf = await readAtMost(fh, maxBytes + 1, st.size);
    if (buf.length > maxBytes) throw tooLarge(path, maxBytes);
    return buf;
  } finally { await fh.close(); }
}

/** readRegularBytes as text. */
export async function readRegularText(path, opts) {
  return (await readRegularBytes(path, opts)).toString('utf8');
}

/** readRegularBytes for a caller that cannot wait: a pipe at `path` throws, it never stops the process. */
export function readRegularBytesSync(path, { maxBytes = null, follow = false, root = null } = {}) {
  const fd = openRegularFileSync(path, { follow, root });
  try {
    if (maxBytes != null && fstatSync(fd).size > maxBytes) throw tooLarge(path, maxBytes);
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

/** readRegularBytesSync as text. */
export function readRegularTextSync(path, opts) {
  return readRegularBytesSync(path, opts).toString('utf8');
}

/** The Stats of `<base>/<rel>` when it is a regular file reached through no link: its real path is exactly the base's
 *  real path joined with `rel` (the base itself may sit behind a link, a linked HOME). Else null. Never throws. */
export function regularFileUnder(base, rel) {
  try {
    const file = join(base, rel);
    const st = lstatSync(file);
    return st.isFile() && realpathSync(file) === join(realpathSync(base), rel) ? st : null;
  } catch { return null; }
}

/** Adds `text` to the end of the regular file at `path`, made where missing; never through a link or into a pipe. */
export async function appendRegularFile(path, text) {
  const fh = await open(path, APPEND);
  try {
    if (!(await fh.stat()).isFile()) throw notRegular(path);
    await fh.writeFile(text);
  } finally { await fh.close(); }
}

/** appendRegularFile for a caller that cannot wait: a pipe at `path` throws, it never stops the process. `follow`: a link
 *  at the file's own name is followed (readRegularBytes), and one that leads nowhere gets its file. */
export function appendRegularFileSync(path, text, { follow = false } = {}) {
  const fd = openSync(path, follow ? APPEND & ~(fsc.O_NOFOLLOW ?? 0) : APPEND);
  try {
    if (!fstatSync(fd).isFile()) throw notRegular(path);
    writeFileSync(fd, text);
  } finally { closeSync(fd); }
}

/**
 * Copies the regular file `src` over `dest`: a new file beside it under a random name, renamed into place, so a reader
 * sees the old file or the new one. When the rename is refused (Windows, while a reader holds the old file open) the old
 * file is written in place, never through a link. A source that grows meanwhile is copied up to the size it had when it
 * was opened. Any throw removes the temp file.
 * @param {boolean} [opts.keepMode] the copy gets the file's permission bits, instead of the umask's
 * @param {boolean} [opts.keepTime] the copy gets the file's own time, in whole seconds. A copy of git's index needs it: git
 *   reads a file again that changed in the second its index was written, and beside a newer index takes it for unchanged
 * @param {boolean} [opts.follow] a link at `src` is followed
 * @param {boolean} [opts.exclusive] `dest` must be a new name (EEXIST): written straight there, gone again when it fails
 * @param {string|null} [opts.root] a folder's real path: a source that is not in it throws EOUTSIDE (openRegularFile)
 * @param {(from: string, to: string) => Promise<void>} [opts.renameFile] test seam
 */
export async function copyRegularFile(src, dest, { keepMode = false, keepTime = false, follow = false, root = null, exclusive = false, renameFile = rename } = {}) {
  const from = await openRegularFile(src, { follow, root });
  const { size, mode, mtimeMs } = await from.stat().catch(async (err) => { await from.close(); throw err; });
  const tmp = atomicTmpName(dest);
  const into = async (path, flags) => {
    const to = await open(path, flags);
    try {
      if (size) for await (const chunk of from.createReadStream({ start: 0, end: size - 1, autoClose: false })) await to.writeFile(chunk);
      if (keepMode) await to.chmod(mode & 0o777);
      if (keepTime) { const at = Math.floor(mtimeMs / 1000); await to.utimes(at, at); }
    } finally { await to.close(); }
  };
  try {
    if (exclusive) { await into(dest, 'wx').catch(async (err) => { if (err?.code !== 'EEXIST') await rm(dest, { force: true }).catch(() => {}); throw err; }); return; }
    await into(tmp, 'wx');
    try { await renameFile(tmp, dest); } catch { await into(dest, OVERWRITE); }
  } finally {
    await from.close();
    // `recursive` only so that Node retries (it retries nothing without it): a Windows scanner may hold a fresh file.
    await rm(tmp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
