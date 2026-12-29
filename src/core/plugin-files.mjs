import { lstatSync, mkdirSync, chmodSync, linkSync, unlinkSync, renameSync, realpathSync } from 'node:fs';
import { isAbsolute, join, dirname } from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { writeFileAtomicSync } from './fs-atomic.mjs';
import { readRegularBytesSync, regularFileUnder } from './regular-file.mjs';

export const PROJECT_FILE_LIMITS = Object.freeze({ files: 100, bytes: 1_048_576, toLength: 300 });

const PATCH_MAX_EDIT_LENGTH = 4000;
const PATCH_TIMEOUT_MS = 1000;
const NO_DIFF = '(no difference shown: binary, too large or too different)';
const IGNORED_BY_HFS = /[\u200C-\u200F\u202A-\u202E\u206A-\u206F\uFEFF]/g;
const CONTROL_IN_TO = /[\u0000-\u001f\u007f-\u009f]/;
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

export function shownText(text) {
  return String(text ?? '').replace(CONTROL_IN_TEXT, '');
}

export function foldsToGit(part) {
  const folded = String(part).normalize('NFC').toLowerCase().replace(IGNORED_BY_HFS, '').replace(/[ .]+$/, '');
  return folded === '.git' || folded === 'git~1';
}

function partsProblem(path) {
  if (isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.startsWith('/')) return 'must be a relative path';
  if (path.includes('\\')) return 'must not contain a backslash';
  return null;
}

export function pluginPathProblem(from) {
  if (typeof from !== 'string' || !from.trim()) return 'must be a non-empty string';
  const bad = partsProblem(from);
  if (bad) return bad;
  const rest = from.startsWith('./') ? from.slice(2) : from;
  if (rest.split('/').some((p) => p === '' || p === '.' || p === '..')) return 'must not have an empty, "." or ".." part';
  return null;
}

export function projectPathProblem(to) {
  if (typeof to !== 'string' || !to) return 'must be a non-empty string';
  if (to.length > PROJECT_FILE_LIMITS.toLength) return `must be at most ${PROJECT_FILE_LIMITS.toLength} characters`;
  if (CONTROL_IN_TO.test(to)) return 'must not contain control characters';
  const bad = partsProblem(to);
  if (bad) return bad;
  const parts = to.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'must not have an empty, "." or ".." part';
  if (parts.some(foldsToGit)) return 'must not be under ".git"';
  return null;
}

export function gitTopProblem(projectDir) {
  const exists = (p) => { try { return lstatSync(p); } catch { return null; } };
  const top = exists(projectDir);
  const git = top && top.isDirectory() ? exists(join(projectDir, '.git')) : null;
  if (git && (git.isDirectory() || git.isFile())) return null;
  return `${projectDir} is not the top folder of a git checkout; run it there or pass --project <dir>`;
}

export function readPluginFiles(pluginRoot, manifest) {
  const read = (from) => {
    if (regularFileUnder(pluginRoot, from) === null) {
      throw new Error(`the plugin's file "${from}" is missing, not a regular file or links out of the plugin`);
    }
    return readRegularBytesSync(join(pluginRoot, from), { maxBytes: PROJECT_FILE_LIMITS.bytes });
  };
  const files = (manifest.projectFiles || []).map((f) => ({ from: f.from, to: f.to, starter: f.starter === true, bytes: read(f.from) }));
  const notes = manifest.projectNotes ? read(manifest.projectNotes).toString('utf8') : null;
  return { files, notes };
}

function look(path) {
  try { return lstatSync(path); } catch (err) { return err.code === 'ENOENT' ? null : { error: err }; }
}

function folderProblem(to, part, st) {
  if (st.isSymbolicLink()) return `${to}: ${part} is a symbolic link; nothing is written through a link`;
  if (!st.isDirectory()) return `${to}: ${part} is a file where a folder should be`;
  return null;
}

function checkPath(projectDir, to, { create = false } = {}) {
  const parts = to.split('/');
  let cur = projectDir;
  let missing = false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    cur = join(cur, parts[i]);
    const part = parts.slice(0, i + 1).join('/');
    if (!missing) {
      let st = look(cur);
      if (st?.error) return { problem: `${to}: could not be checked (${st.error.code})` };
      if (st === null && create) {
        try { mkdirSync(cur, { mode: 0o755 }); } catch (err) { return { problem: `${to}: could not be written (${err.code})` }; }
        st = look(cur);
        if (!st || st.error) return { problem: `${to}: could not be checked` };
      }
      if (st === null) { missing = true; continue; }
      const problem = folderProblem(to, part, st);
      if (problem) return { problem };
    }
  }
  const file = join(projectDir, ...parts);
  if (missing) return { missing: true, file };
  const st = look(file);
  if (st === null) return { missing: true, file };
  if (st.error) return { problem: `${to}: could not be checked (${st.error.code})` };
  if (st.isSymbolicLink()) return { problem: `${to}: ${to} is a symbolic link; nothing is written through a link` };
  if (st.isDirectory()) return { problem: `${to}: is a folder where a file should be` };
  if (!st.isFile()) return { problem: `${to}: is not a regular file` };
  return { file, size: st.size };
}

function diffLines(to, oldBytes, newBytes) {
  if (oldBytes.includes(0) || newBytes.includes(0) || oldBytes.length > PROJECT_FILE_LIMITS.bytes) return [NO_DIFF];
  const patch = createTwoFilesPatch(`a/${to}`, `b/${to}`, oldBytes.toString('utf8'), newBytes.toString('utf8'), undefined, undefined,
    { context: 3, maxEditLength: PATCH_MAX_EDIT_LENGTH, timeout: PATCH_TIMEOUT_MS });
  if (patch === undefined) return [NO_DIFF];
  const lines = patch.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.slice(lines.findIndex((l) => l.startsWith('--- '))).map(shownText);
}

export function projectFileRows(projectDir, files) {
  return files.map((f) => {
    const row = { to: f.to, from: f.from, starter: f.starter };
    const at = checkPath(projectDir, f.to);
    if (at.problem) return { ...row, state: 'refused', reason: at.problem };
    if (at.missing) return { ...row, state: 'new' };
    let existing = null;
    if (at.size <= PROJECT_FILE_LIMITS.bytes) {
      try { existing = readRegularBytesSync(at.file, { follow: false }); } catch (err) {
        return { ...row, state: 'refused', reason: `${f.to}: could not be read (${err.code || err.message})` };
      }
    }
    if (existing && existing.equals(f.bytes)) return { ...row, state: 'same' };
    if (f.starter) return { ...row, state: 'yours' };
    return { ...row, state: 'different', diff: existing ? diffLines(f.to, existing, f.bytes) : [NO_DIFF] };
  });
}

export function replaceProblem(rows, replace, plugin = 'the plugin') {
  for (const p of replace) {
    const row = rows.find((r) => r.to === p);
    if (!row) return `--replace ${p}: not one of the files ${plugin} brings`;
    if (row.starter && (row.state === 'same' || row.state === 'yours')) {
      return `--replace ${p}: is a starter file that is already in the project; it stays yours`;
    }
  }
  return null;
}

const FOLDS_CASE = process.platform === 'darwin' || process.platform === 'win32';
const sameFolder = (a, b) => (FOLDS_CASE ? a.toLowerCase() === b.toLowerCase() : a === b);

function noClobberRename(tmp, dest) {
  try {
    linkSync(tmp, dest);
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'ENOTSUP') {
      if (look(dest) !== null) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      renameSync(tmp, dest);
      return;
    }
    throw err;
  }
  unlinkSync(tmp);
}

function writeOne(projectDir, to, bytes, expectMissing) {
  const at = checkPath(projectDir, to, { create: true });
  if (at.problem) return at.problem;
  if (expectMissing && !at.missing) return `${to}: appeared since it was checked; nothing was written`;
  const folder = join(projectDir, ...to.split('/').slice(0, -1));
  const inPlace = (tmp) => {
    chmodSync(tmp, 0o644);
    if (!sameFolder(realpathSync(dirname(tmp)), folder)) {
      throw Object.assign(new Error('moved'), { code: 'EMOVED' });
    }
  };
  try {
    writeFileAtomicSync(at.file, bytes, {
      mode: 0o644,
      beforeRename: inPlace,
      ...(expectMissing ? { rename: noClobberRename } : {}),
    });
  } catch (err) {
    if (err.code === 'EEXIST') return `${to}: appeared since it was checked; nothing was written`;
    if (err.code === 'EMOVED') return `${to}: its folder changed while it was written; nothing was written`;
    return `${to}: could not be written (${err.code || err.message})`;
  }
  return null;
}

export function writeProjectFiles(projectDir, rows, files, replace) {
  const result = { written: [], replaced: [], kept: [], refused: [] };
  projectDir = realpathSync(projectDir);
  const byTo = new Map(files.map((f) => [f.to, f]));
  for (const row of rows) {
    if (row.state === 'refused') { result.refused.push({ to: row.to, reason: row.reason }); continue; }
    const replacing = row.state === 'different' && replace.has(row.to);
    if (row.state === 'different' && !replacing) { result.kept.push(row.to); continue; }
    if (row.state !== 'new' && !replacing) continue;
    const reason = writeOne(projectDir, row.to, byTo.get(row.to).bytes, row.state === 'new');
    if (reason) result.refused.push({ to: row.to, reason });
    else (replacing ? result.replaced : result.written).push(row.to);
  }
  return result;
}
