import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, lstatSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gsapPath } from '../../../assets/promo-kit/tools/init-film.mjs';
import { kitFolder, kitScriptNames } from './kinds.mjs';
import { inFolder, inWorkFolder, PICTURE_KIT, removeWorkEntry, setAside } from './paths.mjs';

export const KIT_ROOT = fileURLToPath(new URL('../../../assets/design-kit/', import.meta.url));

const DECK_KIT = fileURLToPath(new URL('../../../assets/deck-kit/', import.meta.url));
const UI_FONTS = fileURLToPath(new URL('../../../ui/public/fonts/', import.meta.url));
const WORCA_LOOK = join(KIT_ROOT, 'document', 'worca-look');

export const WORCA_FONTS = Object.freeze([
  'poppins-latin-400-normal.woff2', 'poppins-latin-500-normal.woff2', 'poppins-latin-600-normal.woff2',
  'poppins-latin-700-normal.woff2', 'jetbrains-mono-latin-400-normal.woff2',
]);
const WORCA_LICENCES = Object.freeze(['LICENSE-poppins.txt', 'LICENSE-jetbrains-mono.txt']);

function stageFile(src, to, name) {
  const dest = join(to, name);
  const tmp = `${dest}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    copyFileSync(src, tmp, constants.COPYFILE_EXCL);
    try {
      renameSync(tmp, dest);
    } catch (err) {
      if (!lstatSync(dest, { throwIfNoEntry: false })?.isDirectory()) throw err;
      setAside(to, name);
      renameSync(tmp, dest);
    }
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function stageTree(from, workDir, parts, extra = []) {
  const dirs = [];
  inFolder(workDir, parts, { create: true }, (to) => {
    for (const e of readdirSync(from, { withFileTypes: true })) {
      if (e.isDirectory()) dirs.push(e.name);
      else if (e.isFile()) stageFile(join(from, e.name), to, e.name);
    }
    for (const [src, name] of extra) stageFile(src, to, name);
  });
  for (const name of dirs) stageTree(join(from, name), workDir, [...parts, name]);
}

function runtimeFiles(folder, kind) {
  if (folder === 'deck') return kitScriptNames(kind).map((name) => [join(DECK_KIT, name), name]);
  if (folder === 'video') return [[gsapPath(), 'gsap.min.js']];
  return [];
}

export async function stageDesignKit({ kind, workDir } = {}) {
  const folder = kitFolder(kind);
  if (!folder) return false;
  const from = join(KIT_ROOT, folder);
  try { await stat(from); } catch { return false; }
  // Why: Never empty .kit first: an agent that reads it meanwhile would find its files gone.
  stageTree(from, workDir, ['.kit'], runtimeFiles(folder, kind));
  return true;
}

export function stagePictureKit({ workDir }) {
  inFolder(workDir, ['.kit'], { create: true }, (to) => stageFile(PICTURE_KIT, to, 'picture.mjs'));
  return true;
}

export function unstagePictureKit({ designId }) {
  for (const [parts, name] of [[['.kit'], 'picture.mjs'], [[], '.pictures']]) {
    try {
      inWorkFolder(designId, parts, {}, (base) => removeWorkEntry(designId, base, name, { aside: true }));
    } catch (err) {
      console.warn(`[worca-design] ${[...parts, name].join('/')} of ${designId} could not be removed (${err.code ?? err.message})`);
    }
  }
}

export async function stageWorcaLook({ workDir } = {}) {
  const files = [...WORCA_FONTS.map((name) => [join(UI_FONTS, name), name]), ...WORCA_LICENCES.map((name) => [join(WORCA_LOOK, name), name])];
  for (const [src] of files) await stat(src);
  inFolder(workDir, ['assets', 'worca'], { create: true }, (to) => {
    for (const [src, name] of files) stageFile(src, to, name);
  });
  return files.map(([, name]) => name).sort();
}
