import { promises as fsp, lstatSync, readlinkSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { isWsl } from './system-proxy.mjs';

const WSL_INTERNAL = ['/mnt/wsl', '/mnt/wslg'];
const WINDOWS_SIDE_PREFIX = /^[\\/]{2}(wsl\$|wsl\.localhost)[\\/]/i;

const unescapeMount = (s) => s.replace(/\\([0-7]{3})/g, (_m, o) => String.fromCharCode(parseInt(o, 8)));
const isInternal = (p) => WSL_INTERNAL.some((x) => p === x || p.startsWith(`${x}/`));
const trimmed = (v) => String(v ?? '').trim();
const MAX_HOPS = 40;

function isDirSync(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

export function parseDriveMounts(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 4) continue;
    const point = posix.normalize(unescapeMount(f[1])).replace(/\/+$/, '');
    const drive = f[2] === 'drvfs' || (f[2] === '9p' && /(^|,)aname=drvfs(;|,|$)/.test(f[3])) || (f[2] === 'virtiofs' && f[0].startsWith('drvfs'));
    if (drive && point && point !== '/' && !isInternal(point) && !out.includes(point)) out.push(point);
  }
  return out;
}

export async function worcaSide({ platform = process.platform, env = process.env, readImpl = fsp.readFile, hasDir = isDirSync } = {}) {
  if (platform === 'win32') return 'windows';
  if (platform !== 'linux') return null;
  if (trimmed(env.WSL_DISTRO_NAME) || trimmed(env.WSL_INTEROP)) return (await isWsl(env, readImpl)) ? 'wsl' : null;
  if (!(await isWsl({}, readImpl))) return null;
  try { return hasDir('/run/WSL') ? 'wsl' : null; } catch { return null; }
}

export async function sideContext({ platform = process.platform, env = process.env, readImpl = fsp.readFile, hasDir } = {}) {
  const side = await worcaSide({ platform, env, readImpl, ...(hasDir ? { hasDir } : {}) });
  if (side === 'windows') return { worcaIn: 'windows', drives: [] };
  if (side !== 'wsl') return null;
  const text = await readImpl('/proc/mounts', 'utf8').catch(() => '');
  return { worcaIn: 'wsl', drives: parseDriveMounts(text) };
}

export function folderSide(path, ctx) {
  if (!ctx || typeof path !== 'string' || !path) return null;
  if (ctx.worcaIn === 'windows') return WINDOWS_SIDE_PREFIX.test(path) ? 'wsl' : null;
  if (ctx.worcaIn !== 'wsl') return null;
  const p = posix.normalize(path);
  return (ctx.drives || []).some((d) => p === d || p.startsWith(`${d}/`)) ? 'windows' : null;
}

export function linkedFolderSide(path, ctx, { lstat = lstatSync, readlink = readlinkSync } = {}) {
  if (!ctx || ctx.worcaIn !== 'wsl' || typeof path !== 'string' || !posix.isAbsolute(path)) return folderSide(path, ctx);
  let cur = posix.normalize(path);
  let hops = 0;
  try {
    for (;;) {
      if (folderSide(cur, ctx) === 'windows') return 'windows';
      const parts = cur.split('/').filter(Boolean);
      let at = '';
      let link = null;
      for (let i = 0; i < parts.length && !link; i++) {
        const q = `${at}/${parts[i]}`;
        if (lstat(q).isSymbolicLink()) link = { q, rest: parts.slice(i + 1).join('/') };
        at = q;
      }
      if (!link || ++hops > MAX_HOPS) return null;
      const target = posix.resolve(posix.dirname(link.q), readlink(link.q));
      cur = posix.normalize(link.rest ? `${target}/${link.rest}` : target);
    }
  } catch { return null; }
}
