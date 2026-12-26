import { rename as fsRename, cp as fsCp, readdir, lstat, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { notThere } from './real-folder.mjs';
import { isRunOnly } from './run-only-files.mjs';

export const WORK_ARTIFACT_KIND = 'work';
export const WORK_INDEX_MAX = 2000;
export const WORK_SKIP_DIRS = Object.freeze(new Set(['.git', '.claude', '.cursor', '.agents', 'node_modules', '__pycache__', '.venv', 'venv']));

const COPY_FALLBACK = new Set(['EXDEV', 'EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EEXIST']);

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

async function copyable(src) {
  try { const st = await lstat(src); return st.isDirectory() || st.isFile(); } catch (err) { if (notThere(err)) return false; throw err; }
}

async function realDir(p) {
  try { const st = await lstat(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; }
}

export async function ownWorkDir(workDir) {
  return !!workDir && (await realDir(workDir)) && (await realDir(dirname(workDir)));
}

async function exists(p) {
  try { await lstat(p); return true; } catch (err) { return !notThere(err); }
}

async function walk(root, max) {
  const files = [];
  let bytes = 0;
  let unindexed = 0;
  const visit = async (dir, relParts) => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => byCodeUnit(a.name, b.name));
    for (const e of entries) {
      if (e.isSymbolicLink() || isRunOnly(e.name)) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (WORK_SKIP_DIRS.has(e.name)) continue;
        await visit(abs, [...relParts, e.name]);
        continue;
      }
      if (!e.isFile()) continue;
      if (files.length >= max) { unindexed += 1; continue; }
      let st;
      try { st = await lstat(abs); } catch { continue; }
      if (st.isSymbolicLink() || !st.isFile()) continue;
      files.push(['work', ...relParts, e.name].join('/'));
      bytes += st.size;
    }
  };
  await visit(root, []);
  return { files, bytes, unindexed };
}

export async function harvestWork({ workDir, pipelineDir } = {}, { rename = fsRename, cp = fsCp, max = WORK_INDEX_MAX } = {}) {
  try {
    if (!workDir || !(await exists(workDir))) {
      const landed = pipelineDir ? join(pipelineDir, 'work') : '';
      if (landed && (await realDir(landed))) return { ok: true, moved: false, ...(await walk(landed, max)) };
      return { ok: true, moved: false, files: [], bytes: 0, unindexed: 0 };
    }
    if (!(await ownWorkDir(workDir))) return { ok: false, moved: false, error: 'work/ is not the run\'s own folder' };
    const dest = join(pipelineDir, 'work');
    let moved = false;
    const copy = async () => {
      try { await cp(workDir, dest, { recursive: true, force: true, filter: copyable }); return null; }
      catch (err) { return err; }
    };
    if (await exists(dest)) {
      const err = await copy();
      if (err) return { ok: false, moved: false, error: err.message };
    } else {
      try {
        await mkdir(pipelineDir, { recursive: true });
        await rename(workDir, dest);
        moved = true;
      } catch (err) {
        if (!COPY_FALLBACK.has(err?.code)) return { ok: false, moved: false, error: err?.message || String(err) };
        const cerr = await copy();
        if (cerr) return { ok: false, moved: false, error: cerr.message };
      }
    }
    const { files, bytes, unindexed } = await walk(dest, max);
    return { ok: true, moved, files, bytes, unindexed };
  } catch (err) {
    return { ok: false, moved: false, error: err?.message || String(err) };
  }
}
