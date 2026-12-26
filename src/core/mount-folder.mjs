import { lstatSync, realpathSync } from 'node:fs';
import { lstat, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { notReal, openFolder } from './real-folder.mjs';
import { pathInside } from './fs-scope.mjs';

const MOUNT_PARENTS = ['.claude', '.claude/skills', '.claude/rules', '.agents', '.agents/skills', '.cursor', '.gemini'];

const inside = (root, p) => pathInside(root, p, { fold: process.platform === 'win32' });
const realOf = (p) => realpath(p).catch(() => null);

export async function readMountLinks(root, { home, projectDir }) {
  const out = {};
  const top = await realOf(root);
  if (!top) return out;
  const worca = (await realOf(home)) ?? home;
  const own = await realOf(projectDir);
  const beside = own && inside(worca, own) && !['', 'store', 'runs', 'ask'].includes(relative(worca, dirname(own)).split(sep)[0]) ? dirname(own) : null;
  for (const rel of MOUNT_PARENTS) {
    const real = await realOf(join(top, rel));
    if (!real || inside(top, real) || (inside(worca, real) && !(beside && inside(beside, real) && real !== beside)) || inside(real, worca)) continue;
    if (!own || inside(own, real)) continue;
    if ((await realOf(join(projectDir, rel))) !== real) continue;
    const above = out[dirname(rel)];
    if (above && real === join(above.real, rel.slice(dirname(rel).length + 1))) continue;
    const st = await stat(real).catch(() => null);
    if (st?.isDirectory()) out[rel] = { real, id: `${st.dev}:${st.ino}` };
  }
  return out;
}

// Why: If a checkout layout is missing here, an agent can swap a parent
// folder for a link, and Worca deletes what it leads to.
function levelsBelowTrusted(dir) {
  const [d, c, b, a] = resolve(dir).split(sep).slice(-4).reverse();
  if ((a === 'runs' && c === 'repos') || (a === 'ask' && c === 'wt') || (b === '.worca-cc' && c === 'worktrees')) return 3;
  return b === 'runs' && d === 'work' ? 2 : c === 'runs' ? 1 : 0;
}

export async function openCheckout(dir) { return openFrom(resolve(dir), levelsBelowTrusted(dir)); }

export async function openCheckoutParent(dir) { return openFrom(dirname(resolve(dir)), Math.max(0, levelsBelowTrusted(dir) - 1)); }

function openFrom(dir, levels) {
  const base = up(dir, levels);
  return openFolder(base, relative(base, dir).split(sep).filter(Boolean));
}
const up = (dir, levels) => { let base = dir; for (let n = levels; n > 0; n--) base = dirname(base); return base; };

export const trustedAbove = (dir) => up(resolve(dir), levelsBelowTrusted(dir));

export async function mountFolder(root, rel, { links = null, create = false } = {}) {
  const parts = String(rel).split(/[\\/]/);
  const refuse = () => { throw notReal(join(typeof root === 'string' ? root : root.path, dirname(String(rel)))); };
  if (isAbsolute(String(rel)) || parts.some((p) => !p || p === '.' || p === '..')) refuse();
  parts.pop();
  // Why: The finally below closes every held folder: a caller's open folder goes in as a second handle.
  const first = typeof root === 'string' ? await openCheckout(root) : await root.again();
  if (!first) return null;
  const held = [first];
  const cur = () => held[held.length - 1];
  let left = false;
  try {
    for (let i = 0; i < parts.length; i++) {
      const next = await cur().child(parts[i], { create });
      if (next) { held.push(next); continue; }
      const st = await lstat(cur().at(parts[i])).catch((err) => { if (err?.code === 'ENOENT') return null; throw err; });
      if (!st) return null;
      if (!st.isSymbolicLink() || links === false) refuse();
      const own = links?.[parts.slice(0, i + 1).join('/')];
      const to = own && await stat(cur().at(parts[i])).catch(() => null);
      if (to && `${to.dev}:${to.ino}` === own.id) {
        const out = await openFolder(own.real, []);
        if (!out) refuse();
        held.push(out);
        // Why: The folder can be swapped for a link after the stat, so the opened one must have the id too.
        if (out.id !== own.id) refuse();
        left = true;
        continue;
      }
      // Why: Past the project's own link, a planted relative link could lead a removal to other files behind it.
      if (left) refuse();
      // Why: An agent can swap a folder for a link after a realpath, so the target is walked folder by folder.
      const todo = [parts[i]];
      for (let hops = 0; todo.length;) {
        const name = todo.shift();
        if (!name || name === '.') continue;
        if (name === '..') { if (held.length === 1) refuse(); await held.pop().close(); continue; }
        const sub = await cur().child(name);
        if (sub) { held.push(sub); continue; }
        const target = await readlink(cur().at(name)).catch((err) => (err?.code === 'ENOENT' ? undefined : null));
        if (target === undefined && !create) return null;
        if (!target || isAbsolute(target) || ++hops > 40) refuse();
        todo.unshift(...target.split(/[\\/]/));
      }
    }
    await cur().assertSame();
    return held.pop();
  } finally { for (const f of held) await f.close(); }
}

export function gitPathOf(root, rel) {
  const parts = String(rel).split(/[\\/]/);
  const name = parts.pop();
  let top; try { top = realpathSync(root); } catch { return rel; }
  for (let n = parts.length; n > 0; n--) {
    const at = join(top, ...parts.slice(0, n));
    try { lstatSync(at); } catch { continue; }
    let real; try { real = realpathSync(at); } catch { return null; }
    if (!inside(top, real)) return null;
    if (real === at) return rel;
    return [...relative(top, real).split(sep).filter(Boolean), ...parts.slice(n), name].join('/');
  }
  return rel;
}

// Why: A Linux disk (ext4) gives the number of a removed folder to the next one made: compare the time too.
export const entryId = (p) => { try { const st = lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}:${st.birthtimeNs}`; } catch { return null; } };

export const toPosixRel = (p) => String(p).replace(/\\/g, '/');

const INJECTED = { '.claude/rules/worca': 'memory', '.cursor/cli.json': 'engineConfig', '.cursor/mcp.json': 'engineConfig', '.agents/mcp_config.json': 'engineConfig' };

function isInjectedRecord(e) {
  if (typeof e?.path !== 'string' || e.path.includes('\0')) return false;
  if (e.kind === 'claudeMdSection') return e.path === 'CLAUDE.md';
  if (e.kind !== 'skill') return Object.hasOwn(INJECTED, e.path) && INJECTED[e.path] === e.kind;
  const parts = e.path.split('/');
  return parts.length === 3 && (parts[0] === '.claude' || parts[0] === '.agents') && parts[1] === 'skills'
    && !!parts[2] && parts[2] !== '.' && parts[2] !== '..';
}

export const isFolderName = (s) => !/^\.{0,2}$|[\\/\0]/.test(s) && Buffer.byteLength(s) <= 255;

export function injectedRecordsOf(manifest) {
  const all = manifest?.injectedPaths;
  if (!all || typeof all !== 'object') return {};
  const posix = (e) => (typeof e?.path === 'string' ? { ...e, path: toPosixRel(e.path) } : e);
  return Object.fromEntries(Object.entries(all).filter(([scope, list]) => Array.isArray(list) && isFolderName(scope))
    .map(([scope, list]) => [scope, list.map(posix).filter(isInjectedRecord)]));
}
