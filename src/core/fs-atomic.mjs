import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const RENAME_RETRIES = 3;
const RENAME_WAIT_MS = 50;
const RENAME_HELD = new Set(['EPERM', 'EBUSY']);
const WRITE_IN_PLACE = fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0);
const READ_IN_PLACE = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
const OWNER = 0o600;
const needsMode = (mode) => mode !== undefined && (mode & OWNER) !== OWNER;

export function atomicTmpName(path) {
  return `${path}.${randomBytes(4).toString('hex')}.tmp`;
}

const tryAgain = (err, attempt, { platform, retries }) => platform === 'win32' && RENAME_HELD.has(err?.code) && attempt < retries;

// Why: prepareTmp gets the empty file: a Windows ACL must be in place before the secret is written.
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
    try { fs.rmSync(tmpName, { force: true }); } catch {}
    throw err;
  }
}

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
    await fsp.rm(tmpName, { force: true }).catch(() => {});
    throw err;
  }
}

export function writeJsonAtomic(file, obj, { mode, prepareTmp, beforeRename } = {}) {
  fs.mkdirSync(dirname(file), { recursive: true });
  writeFileAtomicSync(file, JSON.stringify(obj, null, 2) + '\n', { mode, prepareTmp, beforeRename });
}
