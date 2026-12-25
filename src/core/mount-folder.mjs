// src/core/mount-folder.mjs
// Where Worca's own files stand in a run's checkout: skills in `.claude/skills` (or `.agents/skills`), the read-only
// memory copy in `.claude/rules/worca`, an engine's config in `.cursor` or `.gemini`. Worca puts them there, clears them
// on a resume and removes them at teardown, while the agents can rename any folder on the way and plant a link in its
// place. So a mount is reached through the checkout's own real folders only, with one exception: a project may link one
// of these folders out of its checkout itself (`.claude` shared by several projects). Those links are recorded before any
// agent runs (readMountLinks) and kept in the run's branch record in the database, which no agent can write; one is
// followed later only while it still leads to the same folder.
//
// LEAF MODULE: node builtins, fs-scope.mjs and real-folder.mjs only (run-manifest.mjs loads it).

import { lstatSync, realpathSync } from 'node:fs';
import { lstat, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { notReal, openFolder } from './real-folder.mjs';
import { pathInside } from './fs-scope.mjs';

/** Every folder a mount may stand in, a parent before its children. */
const MOUNT_PARENTS = ['.claude', '.claude/skills', '.claude/rules', '.agents', '.agents/skills', '.cursor', '.gemini'];

const inside = (root, p) => pathInside(root, p, { fold: process.platform === 'win32' });
const realOf = (p) => realpath(p).catch(() => null);

/**
 * The mount folders the project itself links out of its checkout `root`: `{ '.claude': { real, id } }`, `id` the target's
 * `dev:ino`. Read it before any agent runs in the checkout. The project's own folder must have the same link: a branch an
 * earlier run left can carry one its agent committed. A link into the Worca home, or to a folder that holds it, is never
 * recorded: nothing Worca clears or removes may stand there. Only a folder beside a project that stands in it (its projects
 * folder) is no part of Worca.
 * @param {string} root
 * @param {{ home: string, projectDir: string }} o  `home`: the Worca home; `projectDir`: the project's own folder
 * @returns {Promise<Record<string, { real: string, id: string }>>}
 */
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
    if (!own || inside(own, real)) continue;                  // the project's own folder: a branch's link to it is an agent's
    if ((await realOf(join(projectDir, rel))) !== real) continue;
    const above = out[dirname(rel)];
    if (above && real === join(above.real, rel.slice(dirname(rel).length + 1))) continue;   // its parent's link leads there
    const st = await stat(real).catch(() => null);
    if (st?.isDirectory()) out[rel] = { real, id: `${st.dev}:${st.ino}` };
  }
  return out;
}

/** How far above a checkout the folder stands that no agent can rename an entry of, by the names on the way:
 *  `<home>/runs/<id>/repos/<name>`, `<home>/runs/<id>/work`, `<home>/ask/<thread>/wt/<name>` and, for a run started the old
 *  way, `<project>/.worca-cc/worktrees/<id>`. Any other folder is one the person chose, and is trusted itself. */
function levelsBelowTrusted(dir) {
  const [d, c, b, a] = resolve(dir).split(sep).slice(-4).reverse();
  if ((a === 'runs' && c === 'repos') || (a === 'ask' && c === 'wt') || (b === '.worca-cc' && c === 'worktrees')) return 3;
  return b === 'runs' && d === 'work' ? 2 : c === 'runs' ? 1 : 0;
}

/**
 * The checkout `dir` as an open folder, reached from the folder above every run without following a link, so what a caller
 * does through it stays in it whatever an agent puts at its path meanwhile. null: missing, or a link stands on the way.
 * Throws when it is there and cannot be opened, or that cannot be told: a caller that removes it next would lose what is in it.
 * @returns {Promise<import('./real-folder.mjs').Folder|null>}
 */
export async function openCheckout(dir) { return openFrom(resolve(dir), levelsBelowTrusted(dir)); }

/** openCheckout for the folder the checkout `dir` stands in: to look at, or remove, whatever stands at its name. */
export async function openCheckoutParent(dir) { return openFrom(dirname(resolve(dir)), Math.max(0, levelsBelowTrusted(dir) - 1)); }

function openFrom(dir, levels) {
  const base = up(dir, levels);
  return openFolder(base, relative(base, dir).split(sep).filter(Boolean));
}
const up = (dir, levels) => { let base = dir; for (let n = levels; n > 0; n--) base = dirname(base); return base; };

/** The folder above the checkout `dir` that no agent can rename an entry of: the base of a caller that cannot wait and
 *  walks down with `inRealFolderSync`. */
export const trustedAbove = (dir) => up(resolve(dir), levelsBelowTrusted(dir));

/**
 * Opens the real folder that holds the mount `rel` (`.claude/skills/demo`: its `.claude/skills`), so the caller acts on
 * `folder.at(name)`. A link inside the checkout is fine; one that leaves it must be in `links` and lead where it did.
 * @param {string|import('./real-folder.mjs').Folder} root  the checkout: its path (openCheckout), or its open folder, for a
 *   caller with several steps (never closed here, and never looked up by its path again)
 * @param {string} rel  a path below `root`; one with an empty, `.` or `..` part is refused
 * @param {{ links?: Record<string, { real: string, id: string }>|null|false, create?: boolean }} [o]  `create`: make the folders
 *   that are missing; `links: false`: `root` is a folder Worca made itself (a run root), so any link in it is an agent's
 * @returns {Promise<import('./real-folder.mjs').Folder|null>} null when a folder on the way is missing; close it when done.
 *   Throws ENOTDIR when a link that is not the project's own, or a file, stands on the way.
 */
export async function mountFolder(root, rel, { links = null, create = false } = {}) {
  const parts = String(rel).split(/[\\/]/);
  const refuse = () => { throw notReal(join(typeof root === 'string' ? root : root.path, dirname(String(rel)))); };
  if (isAbsolute(String(rel)) || parts.some((p) => !p || p === '.' || p === '..')) refuse();   // run.json may name anything
  parts.pop();
  const first = typeof root === 'string' ? await openCheckout(root) : await root.again();
  if (!first) return null;
  const held = [first];                       // the real folders from the checkout down to the open one
  const cur = () => held[held.length - 1];
  let left = false;                           // past a link that leaves the checkout
  try {
    for (let i = 0; i < parts.length; i++) {
      const next = await cur().child(parts[i], { create });
      if (next) { held.push(next); continue; }
      const st = await lstat(cur().at(parts[i])).catch((err) => { if (err?.code === 'ENOENT') return null; throw err; });
      if (!st) return null;
      if (!st.isSymbolicLink() || links === false) refuse();
      const own = links?.[parts.slice(0, i + 1).join('/')];
      const to = own && await stat(cur().at(parts[i])).catch(() => null);
      if (to && `${to.dev}:${to.ino}` === own.id) {       // the project's own link still leads there: that folder, by its handle
        const out = await openFolder(own.real, []);
        if (!out) refuse();
        held.push(out);
        if (out.id !== own.id) refuse();
        left = true;
        continue;
      }
      if (left) refuse();
      // A link inside the checkout: its target walked level by level through the open folders, never above the checkout.
      const todo = [parts[i]];
      for (let hops = 0; todo.length;) {
        const name = todo.shift();
        if (!name || name === '.') continue;
        if (name === '..') { if (held.length === 1) refuse(); await held.pop().close(); continue; }
        const sub = await cur().child(name);
        if (sub) { held.push(sub); continue; }
        const target = await readlink(cur().at(name)).catch((err) => (err?.code === 'ENOENT' ? undefined : null));
        if (target === undefined && !create) return null;                      // it leads nowhere
        if (!target || isAbsolute(target) || ++hops > 40) refuse();
        todo.unshift(...target.split(/[\\/]/));
      }
    }
    await cur().assertSame();
    return held.pop();
  } finally { for (const f of held) await f.close(); }
}

/**
 * `rel` of the checkout `root` as git names it: a link on the way that stays inside is followed, as git refuses a pathspec
 * beyond one; null when a link on the way leaves the checkout or leads nowhere (git never looks past it).
 */
export function gitPathOf(root, rel) {
  const parts = String(rel).split(/[\\/]/);
  const name = parts.pop();
  let top; try { top = realpathSync(root); } catch { return rel; }
  for (let n = parts.length; n > 0; n--) {
    const at = join(top, ...parts.slice(0, n));
    try { lstatSync(at); } catch { continue; }               // missing: the level above decides
    let real; try { real = realpathSync(at); } catch { return null; }
    if (!inside(top, real)) return null;
    if (real === at) return rel;
    return [...relative(top, real).split(sep).filter(Boolean), ...parts.slice(n), name].join('/');
  }
  return rel;
}

/** Which file or folder stands at `p` (a link: the link itself), whatever its name; null when nothing does. With the time it was
 *  made: a Linux disk (ext4) gives the number of a folder that was removed to the next one made, which would pass for it. */
export const entryId = (p) => { try { const st = lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}:${st.birthtimeNs}`; } catch { return null; } };

/** A path in a checkout in the `/` form its record has on every platform, the form git names it in too: `join` gives `\` on
 *  Windows, and so do the records an older Worca wrote there. */
export const toPosixRel = (p) => String(p).replace(/\\/g, '/');

/** The files and folders beside the skills that Worca puts in a checkout, each with the kind its record has. */
const INJECTED = { '.claude/rules/worca': 'memory', '.cursor/cli.json': 'engineConfig', '.cursor/mcp.json': 'engineConfig', '.agents/mcp_config.json': 'engineConfig' };

/** Whether `e` is a record of something Worca itself puts in a checkout, as it writes one (assembleSkills, the memory
 *  copy, the engines' own files), with the path in `/` form. */
function isInjectedRecord(e) {
  if (typeof e?.path !== 'string' || e.path.includes('\0')) return false;
  if (e.kind === 'claudeMdSection') return e.path === 'CLAUDE.md';                 // rescued, never removed
  if (e.kind !== 'skill') return Object.hasOwn(INJECTED, e.path) && INJECTED[e.path] === e.kind;
  const parts = e.path.split('/');
  return parts.length === 3 && (parts[0] === '.claude' || parts[0] === '.agents') && parts[1] === 'skills'
    && !!parts[2] && parts[2] !== '.' && parts[2] !== '..';
}

/** Whether a folder can have this name at all: what cannot is never one that is only out of reach for now. */
export const isFolderName = (s) => !/^\.{0,2}$|[\\/\0]/.test(s) && Buffer.byteLength(s) <= 255;

/** The mount records of a run.json, their paths in `/` form. An agent can write that file, so a record of anything Worca does
 *  not put there is dropped. */
export function injectedRecordsOf(manifest) {
  const all = manifest?.injectedPaths;
  if (!all || typeof all !== 'object') return {};
  const posix = (e) => (typeof e?.path === 'string' ? { ...e, path: toPosixRel(e.path) } : e);
  return Object.fromEntries(Object.entries(all).filter(([scope, list]) => Array.isArray(list) && isFolderName(scope))
    .map(([scope, list]) => [scope, list.map(posix).filter(isInjectedRecord)]));
}
