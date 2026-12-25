// src/core/fs-scope.mjs
// Where a hosted Worca may browse and pick server folders. In remote mode with the
// terminal and actions off, a signed-in person must not be able to list (or register,
// or install into) any folder on the server: the folder browser and the routes that
// take a folder path are limited to Worca's own folders — the data dir (the Worca home)
// and the projects root. Containment is checked on REAL paths (symlinks and `..`
// resolved), so a link inside an allowed folder cannot lead out of it. Below a root, a
// hidden folder (a name starting with a dot: .ssh, .config, .git) counts as outside,
// and a root that is the filesystem root or a one-segment folder (/home, /usr, C:\Users)
// is never accepted, whatever the configuration falls back to.
// Pure besides fs reads; the server decides when the limit applies (ui/server.mjs).

import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export const FS_OUTSIDE_ALLOWED = 'FS_OUTSIDE_ALLOWED';

/** The message a refused path answers with: why, and how an administrator lifts it. */
export function outsideAllowedMessage(path) {
  return `${path} is outside Worca's data and projects folders. On a hosted Worca, folders can only be ` +
    'browsed and added inside those folders (hidden folders, whose names start with a dot, excluded) while ' +
    'the terminal and actions are off. An administrator can ' +
    'allow any folder with WORCA_TERMINAL_REMOTE=1 or WORCA_ACTIONS_REMOTE=1.';
}

export function outsideAllowedError(path) {
  return Object.assign(new Error(outsideAllowedMessage(path)), { code: FS_OUTSIDE_ALLOWED });
}

/** realpath, or null when the path does not exist or cannot be resolved. */
export async function realOrNull(p) {
  try { return await realpath(p); } catch { return null; }
}

/** realOrNull without waiting. Never node's plain `realpathSync`: that one keeps the letter case and the accents of `p` as they
 *  were typed, which open the same folder on macOS and Windows, while `realpath`, git and a process's own cwd have them as they
 *  stand on the disk. So a path that somebody typed is compared only when both sides come from here (or from realOrNull). */
export function realOrNullSync(p) {
  try { return realpathSync.native(p); } catch { return null; }
}

/** The real path of `p`, spelled as on the disk, also where `p` is not there yet: that of its nearest folder that is, with the
 *  rest as given. A link that leads nowhere counts as not there, so this alone never says that an agent's path is inside. */
export const realOnDisk = (p) => nearestReal(p, realOrNullSync);

function nearestReal(p, realOf) {
  const abs = resolve(p);
  for (let at = abs; ; at = dirname(at)) {
    const real = realOf(at);
    if (real) return at === abs ? real : join(real, abs.slice(at.length));
    if (dirname(at) === at) return abs;
  }
}

/** The ways another program can have written down the folder `p`: as given, as it stands on the disk, and as git and others
 *  that compose accents have it. For finding `p` in what they wrote. */
export const spellingsOf = (p) => allSpellings(p, realOnDisk(p));
const allSpellings = (p, real) => [...new Set([resolve(p), real, asGitWrites(real)])];

/** Whether only letter case and accents tell the two paths apart, as text: the disk is not asked, and may hold them as two. To ask
 *  it (realOnDisk) only about a path that can be the one looked for: any other can be on a disk that does not answer. */
export const spelledAlike = (a, b) => asGitWrites(a).toLowerCase() === asGitWrites(b).toLowerCase();

/** realOnDisk(p) when only letter case and accents tell it from `p`, or null when a link is on the way. For a path that was
 *  written down with its links resolved: one that is there now came later, and an agent can put it there to have the path
 *  taken for one in another folder. Node's plain `realpathSync` keeps what was typed, so it changes `p` only at a link: one
 *  from `runs` to `Runs`, where a disk tells the two apart, looks like another spelling. */
export function respelledOnDisk(p) {
  const real = realOnDisk(p);
  const plain = (at) => { try { return realpathSync(at); } catch { return null; } };
  return spelledAlike(resolve(p), real) && nearestReal(p, plain) === resolve(p) ? real : null;
}

/** spellingsOf(p), or only `p` as given when a link is on the way (respelledOnDisk): for what an agent can put a link in place of.
 *  Made of that one answer: asked again, the disk could name the folder of a link that was put there in between. */
export const ownSpellingsOf = (p) => { const real = respelledOnDisk(p); return real ? allSpellings(p, real) : [resolve(p)]; };

/** True when `p` is `root` or lies below it. Both must be absolute and normalized. */
export function isWithin(p, root) {
  if (p === root) return true;
  const base = root.endsWith(sep) ? root : root + sep;
  return p.startsWith(base);
}

/**
 * True when `p` is `root` or lies below it. Both sides are resolved first, so a `..` never leads out of `root`; an empty
 * or missing side is never inside (resolved, it would mean the current folder). Links are the caller's: where one could
 * lead out, both sides are given as real paths.
 * @param {string} root
 * @param {string} p
 * @param {{ strict?: boolean, fold?: boolean }} [opts] `strict`: `root` itself is not inside; `fold`: letter case is ignored
 */
export function pathInside(root, p, { strict = false, fold = false } = {}) {
  if (typeof root !== 'string' || !root || typeof p !== 'string' || !p) return false;
  const [base, path] = [resolve(root), resolve(p)].map((x) => (fold ? x.toLowerCase() : x));
  return path === base ? !strict : isWithin(path, base);
}

/** `p` as git writes it down, for a compare with a path that git gave. On macOS an accent has two spellings that open the same
 *  file: git keeps the composed one, while a folder made in Finder has the other, and `realpath` answers what is on the disk. */
export const asGitWrites = (p) => (process.platform === 'darwin' ? p.normalize('NFC') : p);

/** The path's segments, a Windows drive (C:) or UNC host/share not counted. */
function segments(p) {
  const parts = String(p).replace(/^\\\\[^\\/]+[\\/][^\\/]+/, '').split(/[\\/]+/).filter(Boolean);
  if (parts.length && /^[A-Za-z]:$/.test(parts[0])) parts.shift();
  return parts;
}

/** True for a folder too broad to be a root: the filesystem (or drive) root, or one segment below it. */
export function isBroadRoot(p) {
  return segments(p).length < 2;
}

/**
 * The allowed roots as real paths, in order, existing ones only, with any root already
 * inside an earlier one dropped. `candidates` is a list of absolute (or resolvable) paths;
 * blank/non-string entries are ignored, and a broad one (isBroadRoot, judged on the real
 * path) is skipped and reported through `onSkip(candidate, real)`.
 * @param {Array<string|null|undefined>} candidates
 * @param {{onSkip?: (candidate: string, real: string) => void}} [opts]
 * @returns {Promise<string[]>}
 */
export async function realRoots(candidates, { onSkip = null } = {}) {
  const out = [];
  for (const c of candidates) {
    if (typeof c !== 'string' || !c.trim()) continue;
    const r = await realOrNull(resolve(c.trim()));
    if (!r) continue;
    if (isBroadRoot(r)) { if (onSkip) onSkip(c, r); continue; }
    if (out.some((o) => isWithin(r, o))) continue;
    for (let i = out.length - 1; i >= 0; i--) if (isWithin(out[i], r)) out.splice(i, 1);
    out.push(r);
  }
  return out;
}

/**
 * True when `target` (real) lies inside a root with no hidden folder below THAT root. Roots may nest (while no
 * projects root is configured the server adds worca's projects folder, inside a hidden folder of the OS home): any
 * one containing root suffices.
 */
export function insideRoots(target, roots) {
  return roots.some((r) => isWithin(target, r) && !segments(target.slice(r.length)).some((s) => s.startsWith('.')));
}

/**
 * Where `p` (absolute) really points, checked against `roots` (from realRoots).
 * An existing path is resolved through every symlink; a missing one is judged by its
 * nearest existing ancestor (so a missing path outside answers "outside", not "missing",
 * and leaks nothing about what exists there). A hidden folder below a root is outside.
 * @returns {Promise<{inside: boolean, real: string|null}>} real is null when `p` does not exist.
 */
export async function checkInside(p, roots) {
  const abs = resolve(p);
  const real = await realOrNull(abs);
  if (real) return { inside: insideRoots(real, roots), real };
  let probe = abs;
  for (;;) {
    const parent = resolve(probe, '..');
    if (parent === probe) return { inside: false, real: null };
    probe = parent;
    const rp = await realOrNull(probe);
    if (rp) {
      const rest = abs.slice(probe.length).replace(/^[\\/]+/, '');
      const joined = rest ? resolve(rp, rest) : rp;
      return { inside: insideRoots(joined, roots), real: null };
    }
  }
}
