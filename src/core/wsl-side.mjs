import { promises as fsp } from 'node:fs';
import { posix } from 'node:path';
import { isWsl } from './system-proxy.mjs';

const WSL_INTERNAL = ['/mnt/wsl', '/mnt/wslg'];
const WINDOWS_SIDE_PREFIX = /^[\\/]{2}(wsl\$|wsl\.localhost)[\\/]/i;

const unescapeMount = (s) => s.replace(/\\([0-7]{3})/g, (_m, o) => String.fromCharCode(parseInt(o, 8)));
const isInternal = (p) => WSL_INTERNAL.some((x) => p === x || p.startsWith(`${x}/`));
const trimmed = (v) => String(v ?? '').trim();

export function parseDriveMounts(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 4) continue;
    const point = posix.normalize(unescapeMount(f[1])).replace(/\/+$/, '');
    const drive = f[2] === 'drvfs' || (f[2] === '9p' && /(^|,)aname=drvfs(;|,|$)/.test(f[3]));
    if (drive && point && point !== '/' && !isInternal(point) && !out.includes(point)) out.push(point);
  }
  return out;
}

export async function worcaSide({ platform = process.platform, env = process.env, readImpl = fsp.readFile } = {}) {
  if (platform === 'win32') return 'windows';
  if (platform !== 'linux') return null;
  if (!trimmed(env.WSL_DISTRO_NAME) && !trimmed(env.WSL_INTEROP)) return null;
  return (await isWsl(env, readImpl)) ? 'wsl' : null;
}

export async function sideContext({ platform = process.platform, env = process.env, readImpl = fsp.readFile } = {}) {
  const side = await worcaSide({ platform, env, readImpl });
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
