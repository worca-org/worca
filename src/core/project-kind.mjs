import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseJsonOr } from './json-file.mjs';

export const FOLDER_MANIFEST_FILE = 'folder-manifest.json';
export const CHANGES_FILE = 'changes.json';
export const CHANGES_PATCH_FILE = 'changes.patch';
export const FOLDER_SKIPPED_DIR = 'skipped';
export const FOLDER_FILES = Object.freeze({ manifest: FOLDER_MANIFEST_FILE, changes: CHANGES_FILE, patch: CHANGES_PATCH_FILE });

export function folderFiles(dir) {
  return { dir, manifest: join(dir, FOLDER_MANIFEST_FILE), changes: join(dir, CHANGES_FILE),
    patch: join(dir, CHANGES_PATCH_FILE), skipped: join(dir, FOLDER_SKIPPED_DIR) };
}

export function normalizeVcs(v) { return v === 'none' ? 'none' : 'git'; }

export function normalizeWorkMode(v) { return v === 'folder' || v === 'none' ? v : 'git'; }

export function detectVcs(path) {
  if (!path) return 'none';
  return existsSync(join(path, '.git')) ? 'git' : 'none';
}

export function vcsAtUpgrade(path) {
  try {
    if (path && statSync(path).isDirectory() && !existsSync(join(path, '.git'))) return 'none';
  } catch {}
  return 'git';
}

export function effectiveWorkMode(vcs, gitAvailable) {
  if (normalizeVcs(vcs) === 'none') return 'folder';
  return gitAvailable ? 'git' : 'folder';
}

export function workModeForStart({ projectDir } = {}, { getProjectByPath, gitAvailable } = {}) {
  const row = projectDir && typeof getProjectByPath === 'function' ? getProjectByPath(projectDir) : null;
  const avail = typeof gitAvailable === 'function' ? gitAvailable() : !!gitAvailable;
  return effectiveWorkMode(row ? row.vcs : 'git', avail);
}

const parseJson = (v) => (typeof v === 'object' ? v : parseJsonOr(v, null));

export function workModeOfRow(row) {
  if (!row) return 'git';
  const rec = row.target === 'workspace' ? parseJson(row.workspace_meta) : parseJson(row.branch);
  return normalizeWorkMode(rec?.workMode);
}

export function samePath(a, b, platform = process.platform) {
  if (a == null || b == null) return false;
  let x = resolve(String(a)); let y = resolve(String(b));
  if (platform === 'win32' || platform === 'darwin') { x = x.toLowerCase(); y = y.toLowerCase(); }
  return x === y;
}

export function displayPath(p, { home = homedir(), platform = process.platform } = {}) {
  if (platform === 'win32' || typeof p !== 'string') return p;
  const h = String(home || '').replace(/\/+$/, '') || '/';
  if (p === h) return '~';
  if (p.startsWith(h + '/')) return '~/' + p.slice(h.length + 1);
  return p;
}
