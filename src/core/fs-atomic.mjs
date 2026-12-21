// src/core/fs-atomic.mjs
// The one atomic file write: a new temp file beside the target, then a rename over it, so a reader never sees half a
// file. An agent can write in many of the folders worca writes in (a run folder, a checkout, the store). With a temp
// name it can guess, it plants a link there first and the write lands in whatever file the link points at. So the name
// is random, and the file is created exclusively (`wx`): a name that is already taken fails the write.
//
// LEAF MODULE: node builtins only (run-manifest.mjs and the egress sidecar's store load it).
// Every fs call goes through the `fs` / `fsp` objects, so a test that patches one of them reaches it.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const RENAME_RETRIES = 3;
const RENAME_WAIT_MS = 50;
/** What Windows answers a rename with while a scanner or a reader holds the file open for a moment. */
const RENAME_HELD = new Set(['EPERM', 'EBUSY']);
/** 'r+' that also refuses a link: an agent can swap the temp for one after it was made. Windows has no such flag. */
const WRITE_IN_PLACE = fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0);
const READ_IN_PLACE = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
/** What the temp needs while it is written, also when the finished file is one nobody may write. */
const OWNER = 0o600;
const needsMode = (mode) => mode !== undefined && (mode & OWNER) !== OWNER;

/** `<path>.<8 hex>.tmp`, the shape the leftover sweeps know (settings.mjs SETTINGS_TMP_RE, design/versions.mjs). */
export function atomicTmpName(path) {
  return `${path}.${randomBytes(4).toString('hex')}.tmp`;
}

const tryAgain = (err, attempt, { platform, retries }) => platform === 'win32' && RENAME_HELD.has(err?.code) && attempt < retries;

/**
 * Writes `data` (text or bytes) to `path` through a temp file and a rename. The folder must exist. Any throw removes
 * the temp and leaves the old file as it was; a temp name that was already taken is not ours, and stays.
 * @param {string} path
 * @param {string|Uint8Array} data
 * @param {object} [opts]
 * @param {number} [opts.mode] the exact mode, whatever the umask; without it the umask decides
 * @param {(tmp: string) => void} [opts.prepareTmp] runs on the EMPTY temp, already at `mode` (its owner may read and
 *   write it until the content is in, also where `mode` says no): what must be in place
 *   before the content is (a Windows ACL). The write that follows keeps the file, its mode and its ACL.
 * @param {(tmp: string) => void} [opts.beforeRename] runs after the write: a last check, throw to abort
 * @param {string} [opts.tmpName] the temp path, for a folder whose sweeps know another shape, and for tests
 * @param {number} [opts.retries] how often Windows tries a held file again
 * @param {string} [opts.platform] test seam
 * @param {(from: string, to: string) => void} [opts.rename] test seam
 */
export function writeFileAtomicSync(path, data, {
  mode, prepareTmp, beforeRename, tmpName = atomicTmpName(path), retries = RENAME_RETRIES,
  platform = process.platform, rename = fs.renameSync,
} = {}) {
  const fd = fs.openSync(tmpName, 'wx', mode === undefined ? mode : mode | OWNER);
  try {
    try { if (mode !== undefined) fs.fchmodSync(fd, mode | OWNER); } finally { fs.closeSync(fd); }
    prepareTmp?.(tmpName);
    fs.writeFileSync(tmpName, data, { flag: WRITE_IN_PLACE });
    if (needsMode(mode)) {
      const at = fs.openSync(tmpName, READ_IN_PLACE);
      try { fs.fchmodSync(at, mode); } finally { fs.closeSync(at); }
    }
    beforeRename?.(tmpName);
    for (let attempt = 0; ; attempt += 1) {
      try { rename(tmpName, path); return; } catch (err) {
        if (!tryAgain(err, attempt, { platform, retries })) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS);
      }
    }
  } catch (err) {
    try { fs.rmSync(tmpName, { force: true }); } catch { /* the first error is the one to report */ }
    throw err;
  }
}

/** writeFileAtomicSync without blocking: the same steps and options, and its hooks and `rename` may be async. */
export async function writeFileAtomic(path, data, {
  mode, prepareTmp, beforeRename, tmpName = atomicTmpName(path), retries = RENAME_RETRIES,
  platform = process.platform, rename = fsp.rename,
} = {}) {
  const handle = await fsp.open(tmpName, 'wx', mode === undefined ? mode : mode | OWNER);
  try {
    try { if (mode !== undefined) await handle.chmod(mode | OWNER); } finally { await handle.close(); }
    await prepareTmp?.(tmpName);
    await fsp.writeFile(tmpName, data, { flag: WRITE_IN_PLACE });
    if (needsMode(mode)) {
      const at = await fsp.open(tmpName, READ_IN_PLACE);
      try { await at.chmod(mode); } finally { await at.close(); }
    }
    await beforeRename?.(tmpName);
    for (let attempt = 0; ; attempt += 1) {
      try { await rename(tmpName, path); return; } catch (err) {
        if (!tryAgain(err, attempt, { platform, retries })) throw err;
        await delay(RENAME_WAIT_MS);
      }
    }
  } catch (err) {
    await fsp.rm(tmpName, { force: true }).catch(() => {});   // the first error is the one to report
    throw err;
  }
}

/** `obj` as indented JSON through writeFileAtomicSync, which takes the options; makes the folder first. */
export function writeJsonAtomic(file, obj, { mode, prepareTmp, beforeRename } = {}) {
  fs.mkdirSync(dirname(file), { recursive: true });
  writeFileAtomicSync(file, JSON.stringify(obj, null, 2) + '\n', { mode, prepareTmp, beforeRename });
}
