import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { atomicTmpName } from '../fs-atomic.mjs';
import { assembleDesign, readConfined } from './assemble.mjs';
import { copyTreeOut, designWorkDir, inWorkFolder, placeWorkFile, removeWorkEntry, versionDir, versionsDir } from './paths.mjs';
import { validatePlan } from './plan.mjs';
import { requireDesign, updateDesign } from './store.mjs';
import { errText } from '../../shared/error-text.mjs';

export const KEEP_VERSIONS = 20;

const RM = Object.freeze({ recursive: true, force: true, maxRetries: 5 });
const VERSION_NAME_RE = /^[1-9]\d*$/;

const notAFolder = () => Object.assign(new Error('the design\'s work folder is not a folder'), { code: 'ENOTDIR' });

async function checkWork(work, { missing = false } = {}) {
  let st;
  try {
    st = await lstat(work);
  } catch (err) {
    if (missing && err.code === 'ENOENT') return;
    throw err;
  }
  // Why: readFolder follows a link at work/ itself: its target would be kept as a version of this design.
  if (!st.isDirectory()) throw notAFolder();
}

function versionNumbers(designId) {
  let entries;
  try {
    entries = readdirSync(versionsDir(designId), { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return entries.filter((e) => e.isDirectory() && VERSION_NAME_RE.test(e.name)).map((e) => Number(e.name)).sort((a, b) => a - b);
}

export async function snapshotVersion({ designId } = {}) {
  const design = requireDesign(designId);
  const n = design.version + 1;
  const work = designWorkDir(designId);
  await checkWork(work);
  const root = versionsDir(designId);
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const name of await readdir(root)) {
    if (name.endsWith('.tmp')) await rm(join(root, name), RM);
  }
  const tmp = atomicTmpName(join(root, String(n)));
  const dest = versionDir(designId, n);
  await mkdir(tmp);
  if (!copyTreeOut(work, [], tmp)) throw notAFolder();
  await rm(dest, RM);
  await rename(tmp, dest);
  updateDesign(designId, { version: n });
  for (const old of versionNumbers(designId)) {
    if (old <= n - KEEP_VERSIONS) await rm(versionDir(designId, old), RM);
  }
  return n;
}

function rebuildDist(design, work) {
  const text = readConfined(work, 'plan.json');
  const check = text === null ? null : validatePlan(text, { kind: design.kind });
  if (!check?.ok) return false;
  try {
    assembleDesign({ workDir: work, plan: check.plan, mode: 'dist' });
    return true;
  } catch (err) {
    console.error(`[worca-design] dist not rebuilt: ${errText(err)}`);
    return false;
  }
}

function copyVersionIn(designId, from, parts, plainIn) {
  const dirs = [];
  inWorkFolder(designId, parts, { create: true }, (base) => {
    for (const name of readdirSync(from)) {
      const st = plainIn(join(from, name));
      if (!st) continue;
      if (st.isDirectory()) {
        removeWorkEntry(designId, base, name, { aside: true });
        dirs.push(name);
      } else {
        placeWorkFile(designId, base, name, join(from, name));
      }
    }
  });
  for (const name of dirs) copyVersionIn(designId, join(from, name), [...parts, name], plainIn);
}

function versionReader(designId, n, budget = null) {
  const from = versionDir(designId, n);
  let st = null;
  try { st = lstatSync(from); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const realFrom = st?.isDirectory() ? realpathSync(from) : null;
  if (!realFrom || realFrom !== join(realpathSync(versionsDir(designId)), String(n))) {
    const err = new Error(`version ${n} is no longer kept`);
    err.status = 404;
    throw err;
  }
  const tally = { files: 0, bytes: 0, skipped: 0 };
  const plainIn = (src) => {
    const entry = lstatSync(src);
    if (!entry.isFile() && !entry.isDirectory()) return null;
    const real = realpathSync(src);
    if (real !== realFrom && !real.startsWith(`${realFrom}${sep}`)) {
      throw Object.assign(new Error(`version ${n} was replaced while it was restored`), { code: 'ELOOP' });
    }
    if (!budget || entry.isDirectory()) return entry;
    if (tally.files + 1 > budget.files || tally.bytes + entry.size > budget.bytes) {
      tally.skipped += 1;
      return null;
    }
    tally.files += 1;
    tally.bytes += entry.size;
    return entry;
  };
  return { from, plainIn, tally };
}

export function copyLatestVersionInto({ sourceId, targetId, parts, limits } = {}) {
  const kept = versionNumbers(sourceId);
  if (!kept.length) return null;
  const { from, plainIn, tally } = versionReader(sourceId, kept.at(-1), limits);
  const entries = [];
  const listed = (src) => {
    const st = plainIn(src);
    if (st && dirname(src) === from) entries.push(st.isDirectory() ? `${basename(src)}/` : basename(src));
    return st;
  };
  copyVersionIn(targetId, from, parts, listed);
  return { entries: entries.sort(), files: tally.files, bytes: tally.bytes, skipped: tally.skipped };
}

const clearWork = (designId, name) => inWorkFolder(designId, [], {}, (w) => removeWorkEntry(designId, w, name, { aside: true }));

export async function restoreVersion({ designId, n } = {}) {
  const design = requireDesign(designId);
  // Why: Find the version before clearing work/: a pruned one would leave the design empty.
  const { from, plainIn } = versionReader(designId, n);
  const work = designWorkDir(designId);
  await checkWork(work, { missing: true });
  await mkdir(work, { recursive: true });
  // Why: Windows refuses to rename a folder with an open handle in it, so entries are replaced one by one.
  for (const name of await readdir(work)) {
    if (!name.startsWith('.')) clearWork(designId, name);
  }
  clearWork(designId, '.asks');
  clearWork(designId, '.crew.json');
  copyVersionIn(designId, from, [], plainIn);
  if (rebuildDist(design, work)) updateDesign(designId, { status: 'done' });
  const version = await snapshotVersion({ designId });
  return { version, restoredFrom: n };
}

export function listVersions(designId) {
  return versionNumbers(designId).map((n) => ({ n, createdAt: statSync(versionDir(designId, n)).mtime.toISOString() }));
}
