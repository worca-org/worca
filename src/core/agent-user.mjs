import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, chownSync, closeSync, constants, fchmodSync, fchownSync, fstatSync, lstatSync, openSync, readdirSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

export function agentIdentity(env = process.env) {
  const user = String(env.WORCA_AGENT_USER || '').trim();
  const home = String(env.WORCA_AGENT_HOME || '').trim();
  if (!USER_RE.test(user) || !isAbsolute(home)) return null;
  const gid = Number.parseInt(env.WORCA_AGENT_GID, 10);
  return { user, home, gid: Number.isInteger(gid) && gid > 0 ? gid : null };
}

export function pluginIdentity(env = process.env) {
  return agentIdentity({ WORCA_AGENT_USER: env.WORCA_PLUGIN_USER, WORCA_AGENT_HOME: env.WORCA_PLUGIN_HOME, WORCA_AGENT_GID: env.WORCA_AGENT_GID });
}

// Why: sudo looks a bare name up in its own secure_path and could run another program.
export function resolveOnPath(bin, pathVar = process.env.PATH || '', isFile = defaultIsFile) {
  if (isAbsolute(bin)) return bin;
  if (bin.includes('/')) return null;
  for (const dir of String(pathVar).split(delimiter)) {
    if (dir && isAbsolute(dir) && isFile(join(dir, bin))) return join(dir, bin);
  }
  return null;
}

function defaultIsFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

export function agentSpawn(bin, args, env, id, { isFile = defaultIsFile, home = null } = {}) {
  const abs = resolveOnPath(bin, env.PATH || process.env.PATH || '', isFile);
  if (!abs) throw new Error(`cannot run ${bin} as ${id.user}: not found on PATH`);
  return {
    file: 'sudo',
    args: ['-n', '-E', '-u', id.user, '--', abs, ...args],
    env: { ...env, HOME: home || id.home, USER: id.user, LOGNAME: id.user },
  };
}

// Why: The server cannot signal another user's process, and a killed sudo leaves its command running.
export function killAgentGroup(pgid, id, spawnImpl = spawn) {
  if (!id || !Number.isInteger(pgid) || pgid <= 1) return;
  try {
    const c = spawnImpl('sudo', ['-n', '-u', id.user, '--', 'kill', '-KILL', '--', `-${pgid}`], { stdio: 'ignore' });
    c.on?.('error', () => {});
    c.unref?.();
  } catch {}
}

export function killAgentGroupSync(pgid, id, spawnSyncImpl = spawnSync) {
  if (!id || !Number.isInteger(pgid) || pgid <= 1) return;
  try {
    spawnSyncImpl('sudo', ['-n', '-u', id.user, '--', 'kill', '-KILL', '--', `-${pgid}`], { stdio: 'ignore', timeout: 5000 });
  } catch {}
}

export function shareWithAgent(dir, id, { writable = false, stopAt = null, fsOps = { chownSync, chmodSync, statSync, readdirSync } } = {}) {
  if (!id || id.gid == null) return;
  const own = Number.isInteger(id.runGid) ? id.runGid : id.gid;
  const stop = stopAt ? resolve(stopAt) : null;
  for (let p = dirname(resolve(dir)), n = 0; n < 8 && p !== dirname(p) && (stop ? p !== stop && p.startsWith(`${stop}${sep}`) : n < 1); p = dirname(p), n++) {
    try {
      const m = fsOps.statSync(p).mode & 0o7777;
      fsOps.chownSync(p, -1, id.gid);
      fsOps.chmodSync(p, ((m & 0o1000) ? m : (m & ~0o060)) | 0o010);
    } catch {}
  }
  const share = (p, isDir) => {
    fsOps.chownSync(p, -1, own);
    fsOps.chmodSync(p, isDir ? (writable ? 0o770 : 0o750) : (fsOps.statSync(p).mode & 0o100 ? 0o750 : 0o640));
  };
  const walk = (d) => {
    share(d, true);
    for (const e of fsOps.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.isFile()) share(join(d, e.name), false);
    }
  };
  try { walk(dir); } catch {}
}

export function assertOwnFolders(dir, base, { uid = process.getuid?.() ?? null, lstat = lstatSync } = {}) {
  if (uid == null) return;
  let p = resolve(base);
  for (const part of relative(p, resolve(dir)).split(sep).filter(Boolean)) {
    p = join(p, part);
    let st;
    try { st = lstat(p); } catch { return; }
    if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== uid) throw new Error(`${p} is not a folder worca made (a link, or another user's): a chat's files are never written there`);
  }
}

function openOwn(p, flags, uid) {
  const fd = openSync(p, flags | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (uid != null && st.uid !== uid) throw new Error(`${p} belongs to uid ${st.uid}, not worca: another user made it first`);
    return fd;
  } catch (err) { closeSync(fd); throw err; }
}

// Why: In the shared group, every person's agent could read this token.
export function claimFileForAgent(file, id, { uid = process.getuid?.() ?? null } = {}) {
  if (!id || !Number.isInteger(id.runGid)) return;
  const fd = openOwn(file, constants.O_RDONLY, uid);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${file} is not a regular file`);
    fchownSync(fd, -1, id.runGid);
    fchmodSync(fd, 0o640);
  } finally { closeSync(fd); }
}

const realFdOps = { fchown: fchownSync, fchmod: fchmodSync };

function extrasGid(id) {
  if (!id) return null;
  if (Number.isInteger(id.runGid)) return id.runGid;
  return Number.isInteger(id.gid) ? id.gid : null;
}

export function claimExtraFile(file, id, { uid = process.getuid?.() ?? null, fdOps = realFdOps } = {}) {
  const gid = extrasGid(id);
  if (gid == null) return;
  const fd = openOwn(file, constants.O_RDONLY | constants.O_NONBLOCK, uid);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${file} is not a regular file`);
    fdOps.fchown(fd, -1, gid);
    fdOps.fchmod(fd, 0o640);
  } finally { closeSync(fd); }
}

export function claimExtrasDir(dir, id, { uid = process.getuid?.() ?? null, fdOps = realFdOps } = {}) {
  const failed = [];
  const gid = extrasGid(id);
  if (gid == null) return failed;
  const fd = openOwn(dir, constants.O_RDONLY | constants.O_DIRECTORY, uid);
  try {
    fdOps.fchown(fd, -1, gid);
    fdOps.fchmod(fd, 0o2750);
    // Why: Go through the open folder's fd: an agent can swap extras/ for a link after the
    // check, and a path would then hand worca's own files to it.
    const via = `/proc/self/fd/${fd}`;
    for (const name of readdirSync(via)) {
      try { claimExtraFile(`${via}/${name}`, id, { uid, fdOps }); } catch (error) { failed.push({ name, error }); }
    }
  } finally { closeSync(fd); }
  return failed;
}

// Why: In the shared group, every other person's agent could open this run folder.
export function claimForAgent(dir, id, { uid = process.getuid?.() ?? null, mode = 0o2770, sharedFallback = false } = {}) {
  if (!id) return;
  const gid = Number.isInteger(id.runGid) ? id.runGid : sharedFallback && Number.isInteger(id.gid) ? id.gid : null;
  const fd = openOwn(dir, constants.O_RDONLY | constants.O_DIRECTORY, uid);
  try {
    if (gid == null) return;
    fchownSync(fd, -1, gid);
    fchmodSync(fd, mode);
  } finally { closeSync(fd); }
  const pfd = openOwn(dirname(resolve(dir)), constants.O_RDONLY | constants.O_DIRECTORY, uid);
  try { fchmodSync(pfd, (fstatSync(pfd).mode & 0o7777) | 0o1000); } finally { closeSync(pfd); }
}

// Why: Take write off a folder before listing it, and follow no link and wait
// on no pipe: an agent may still swap what is inside.
export function readOnlyForAgents(root) {
  const walk = (p) => {
    let fd;
    try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return; }
    let isDir = false;
    try {
      const st = fstatSync(fd);
      isDir = st.isDirectory();
      if (st.mode & 0o022) fchmodSync(fd, st.mode & 0o7777 & ~0o022);
    } catch {} finally { closeSync(fd); }
    if (!isDir) return;
    let names = [];
    try { names = readdirSync(p); } catch {}
    for (const n of names) walk(join(p, n));
  };
  walk(root);
}
