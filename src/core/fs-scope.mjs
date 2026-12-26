import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export const FS_OUTSIDE_ALLOWED = 'FS_OUTSIDE_ALLOWED';

export function outsideAllowedMessage(path) {
  return `${path} is outside Worca's data and projects folders. On a hosted Worca, folders can only be ` +
    'browsed and added inside those folders (hidden folders, whose names start with a dot, excluded) while ' +
    'the terminal and actions are off. An administrator can ' +
    'allow any folder with WORCA_TERMINAL_REMOTE=1 or WORCA_ACTIONS_REMOTE=1.';
}

export function outsideAllowedError(path) {
  return Object.assign(new Error(outsideAllowedMessage(path)), { code: FS_OUTSIDE_ALLOWED });
}

export async function realOrNull(p) {
  try { return await realpath(p); } catch { return null; }
}

export function realOrNullSync(p) {
  try { return realpathSync.native(p); } catch { return null; }
}

// Why: A link that leads nowhere counts as missing here, so this alone never proves that a path is inside a folder.
export const realOnDisk = (p) => nearestReal(p, realOrNullSync);

function nearestReal(p, realOf) {
  const abs = resolve(p);
  for (let at = abs; ; at = dirname(at)) {
    const real = realOf(at);
    if (real) return at === abs ? real : join(real, abs.slice(at.length));
    if (dirname(at) === at) return abs;
  }
}

export const spellingsOf = (p) => allSpellings(p, realOnDisk(p));
const allSpellings = (p, real) => [...new Set([resolve(p), real, asGitWrites(real)])];

export const spelledAlike = (a, b) => asGitWrites(a).toLowerCase() === asGitWrites(b).toLowerCase();

// Why: Where a disk tells case apart, a link an agent plants from `runs` to `Runs` looks like another spelling.
export function respelledOnDisk(p) {
  const real = realOnDisk(p);
  const plain = (at) => { try { return realpathSync(at); } catch { return null; } };
  return spelledAlike(resolve(p), real) && nearestReal(p, plain) === resolve(p) ? real : null;
}

export const ownSpellingsOf = (p) => { const real = respelledOnDisk(p); return real ? allSpellings(p, real) : [resolve(p)]; };

export function isWithin(p, root) {
  if (p === root) return true;
  const base = root.endsWith(sep) ? root : root + sep;
  return p.startsWith(base);
}

// Why: Follows no links: where one could lead out, pass both sides as real paths.
export function pathInside(root, p, { strict = false, fold = false } = {}) {
  if (typeof root !== 'string' || !root || typeof p !== 'string' || !p) return false;
  const [base, path] = [resolve(root), resolve(p)].map((x) => (fold ? x.toLowerCase() : x));
  return path === base ? !strict : isWithin(path, base);
}

// Why: macOS can hold an accent in two parts where git writes one letter: compared as given, one folder reads as two.
export const asGitWrites = (p) => (process.platform === 'darwin' ? p.normalize('NFC') : p);

function segments(p) {
  const parts = String(p).replace(/^\\\\[^\\/]+[\\/][^\\/]+/, '').split(/[\\/]+/).filter(Boolean);
  if (parts.length && /^[A-Za-z]:$/.test(parts[0])) parts.shift();
  return parts;
}

export function isBroadRoot(p) {
  return segments(p).length < 2;
}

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

export function insideRoots(target, roots) {
  return roots.some((r) => isWithin(target, r) && !segments(target.slice(r.length)).some((s) => s.startsWith('.')));
}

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
      // Why: A missing path outside must answer outside too, or the answer tells which folders exist there.
      return { inside: insideRoots(joined, roots), real: null };
    }
  }
}
