import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { attachmentPath, listAttachments } from '../ask/store.mjs';
import { WINDOWS_RESERVED } from './ids.mjs';

const STEM_MAX = 60;
const POSIX = process.platform !== 'win32';
// Why: After attStill an agent can still swap a folder for a link; a copy
// through the open folder cannot be sent elsewhere.
const VIA_FD = process.platform === 'linux';
const EXT_RE = /\.([A-Za-z0-9]{1,8})$/;
const EDGES_RE = /^[.\-_ ]+|[.\-_ ]+$/g;
const NAME_TRIES = 64;
const NEXT = new WeakMap();

// Why: Never by name: a disk can find one entry under several names (case, Unicode forms).
const idOf = (st) => (st?.dev == null || st?.ino == null ? null : `${st.dev}:${st.ino}`);
const UNKNOWN = 'unknown';

const ATT_PARTS = ['assets', 'att'];

export function safeAttachmentName(name, taken) {
  const base = String(name ?? '').split(/[\\/]/).pop();
  const m = EXT_RE.exec(base);
  const ext = m ? `.${m[1].toLowerCase()}` : '';
  const ascii = [...(m ? base.slice(0, m.index) : base).normalize('NFKD')]
    .filter((c) => c >= ' ' && c <= '~').join('').toLowerCase();
  let stem = ascii.replace(/[^a-z0-9._-]+/g, '-').replace(EDGES_RE, '').slice(0, STEM_MAX).replace(EDGES_RE, '') || 'file';
  if (WINDOWS_RESERVED.test(stem.split('.')[0])) stem = `file-${stem}`;
  let out = `${stem}${ext}`;
  if (taken.has(out)) {
    if (!NEXT.has(taken)) NEXT.set(taken, new Map());
    const next = NEXT.get(taken);
    const key = `${stem}/${ext}`;
    let n = next.get(key) ?? 2;
    while (taken.has(`${stem}-${n}${ext}`)) n += 1;
    out = `${stem}-${n}${ext}`;
    next.set(key, n + 1);
  }
  taken.add(out);
  return out;
}

async function ensureAttDir(workDir, io) {
  let dir = workDir;
  for (const [i, part] of ATT_PARTS.entries()) {
    dir = join(dir, part);
    await io.mkdir(dir, { recursive: true });
    if ((await io.lstat(dir)).isSymbolicLink()) throw new Error(`${ATT_PARTS.slice(0, i + 1).join('/')} is a link`);
  }
  return dir;
}

const replaced = () => Object.assign(new Error('assets/att was replaced while the uploads were copied'), { code: 'ELOOP' });

async function openAttDir(workDir, io) {
  const dir = await ensureAttDir(workDir, io);
  const st = await io.lstat(dir);
  if (!VIA_FD) return { st, base: dir, fh: null };
  const fh = await io.open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    // Why: O_NOFOLLOW guards only the last name: with `assets` swapped for a link this opens a folder outside work/.
    const now = await fh.stat();
    if (now.dev !== st.dev || now.ino !== st.ino) throw replaced();
  } catch (err) {
    await fh.close();
    throw err;
  }
  return { st, base: `/proc/self/fd/${fh.fd}`, fh };
}

async function attStill(workDir, st, io) {
  let dir = workDir;
  let now = null;
  for (const part of ATT_PARTS) {
    dir = join(dir, part);
    now = await io.lstat(dir);
    if (!now.isDirectory()) throw replaced();
  }
  if (now.dev !== st.dev || now.ino !== st.ino) throw replaced();
}

async function groupUsable(file, io) {
  const fh = await io.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await fh.stat()).isFile()) throw Object.assign(new Error('an attachment copy is not a regular file'), { code: 'EINVAL' });
    // Why: copyFile keeps the upload's mode: a private one would be closed to the agent's own system user.
    await fh.chmod(0o660);
  } finally {
    await fh.close();
  }
}

async function listAttDir(base, taken, io) {
  const listed = new Map();
  for (const e of await (io.readdir ?? readdir)(base, { withFileTypes: true })) {
    if (e.isDirectory()) taken.add(e.name);
    const id = idOf(await io.lstat(join(base, e.name)).catch(() => null)) ?? UNKNOWN;
    listed.set(id, (listed.get(id) ?? 0) + 1);
  }
  return listed;
}

async function freeName(a, base, taken, listed, io) {
  for (let tries = 0; ;) {
    const name = safeAttachmentName(a.name, taken);
    const to = join(base, name);
    const there = await io.lstat(to).catch(() => null);
    if (!there) return name;
    if (!there.isDirectory()) {
      try {
        await io.rm(to, { force: true });
        return name;
      } catch (err) {
        if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
      }
    }
    const id = idOf(there);
    const credit = listed.get(id) > 0 ? id : !listed.has(id) && listed.get(UNKNOWN) > 0 ? UNKNOWN : null;
    if (credit !== null) {
      listed.set(credit, listed.get(credit) - 1);
      continue;
    }
    tries += 1;
    if (tries >= NAME_TRIES) {
      throw Object.assign(new Error(`assets/att/${name} and the ${NAME_TRIES - 1} names before it are taken while the uploads are copied`), { code: 'EEXIST' });
    }
  }
}

export async function copyThreadAttachments({ threadId, workDir, io = { mkdir, lstat, rm, copyFile, open, readdir } } = {}) {
  const taken = new Set();
  const names = [];
  let att = null;
  let listed = null;
  try {
    for (const a of listAttachments(threadId)) {
      if (a.messageId == null) continue;
      const from = attachmentPath(threadId, a.id);
      if (!from) continue;
      if (!att) {
        att = await openAttDir(workDir, io);
        listed = await listAttDir(att.base, taken, io);
      }
      await attStill(workDir, att.st, io);
      const name = await freeName(a, att.base, taken, listed, io);
      const to = join(att.base, name);
      await io.copyFile(from, to, constants.COPYFILE_EXCL);
      if (POSIX) await groupUsable(to, io);
      names.push(name);
    }
  } finally {
    await att?.fh?.close();
  }
  return names;
}
