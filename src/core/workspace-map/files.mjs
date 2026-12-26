import { readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

import { LIMITS } from '../../shared/workspace-map/limits.mjs';
import { pathInside } from '../fs-scope.mjs';
import { runGit, GIT_ENV_DROP } from '../git-run.mjs';
import { readRegularBytes } from '../regular-file.mjs';

export const SKIP_DIRS = Object.freeze(['.git', 'node_modules', 'vendor', 'dist', 'build', 'target', 'out',
  '.next', '.nuxt', 'coverage', 'graphify-out', '.venv', 'venv', '__pycache__', '.gradle', '.idea', '.vscode',
  'bin', 'obj', 'Pods', 'DerivedData', '.terraform', '.worca-cc', 'bower_components', 'jspm_packages']);

const FOLD = process.platform === 'win32' || process.platform === 'darwin';
const fold = (s) => (FOLD ? s.toLowerCase() : s);
const SKIP = new Set(SKIP_DIRS.map(fold));
const TEST_DIR_RE = /(^|\/)(test|tests|__tests__|e2e|fixtures?|testdata|androidtest|[^/]+\.tests?)\//i;
const TEST_FILE_RE = /(\.test\.[^/]+$)|(_test\.go$)|(Tests?\.(java|kt)$)|(Tests\.cs$)|((^|\/)test_[^/]+\.py$)|((^|\/)tests?\.py$)|(_test\.py$)|(_spec\.rb$)/;
const SPEC_TEST_RE = /(^|\/)specs?\/|\.spec\.[^/]+$/i;
const CONTRACT_RE = /\.(ya?ml|json|graphqls?|gql|proto)$/i;
const SNIFF_BYTES = 8192;

export function isTestPath(rel) {
  if (typeof rel !== 'string') return false;
  if (TEST_DIR_RE.test(rel) || TEST_FILE_RE.test(rel)) return true;
  return SPEC_TEST_RE.test(rel) && !CONTRACT_RE.test(rel);
}

const ROOT_VENDORED_RE = /^(?:(?:third|3rd)[-_]?party|external)\//i;
const VENDORED_CONTRACT_RE = /\.proto$|\.pb\.go$|\.connect\.go$|_grpc\.py$|Grpc(?:Kt)?\.(?:java|kt|cs)$|_grpc(?:_web)?_pb\.[cm]?[jt]s$|ServiceClientPb\.ts$|(?:^|\/)(?:[\w.-]{0,100}[-_.])?requirements(?:[-_.][\w.-]{0,100})?\.(?:txt|in)$|(?:^|\/)requirements\/[^/]{1,255}\.(?:txt|in)$|^(?:third|3rd)[-_]?party\/(?:(?:python|py|pip|pypi|rust|rust_crates|cargo|crates)\/)?(?:pyproject|Cargo)\.toml$/i;
const rootVendored = (rel) => ROOT_VENDORED_RE.test(rel) && !VENDORED_CONTRACT_RE.test(rel);
const skipped = (rel) => rootVendored(rel) || rel.split('/').some((seg) => SKIP.has(fold(seg)));

const inside = (root, abs) => pathInside(root, abs, { strict: true, fold: process.platform === 'win32' });

export async function gitOutput(dir, args, { timeoutMs = 30000, maxBuffer = 256 * 1024 * 1024 } = {}) {
  if (typeof dir !== 'string' || !dir || !Array.isArray(args)) return null;
  const fullEnv = { ...process.env };
  for (const k of GIT_ENV_DROP) delete fullEnv[k];
  const r = await runGit(dir, args, { timeout: timeoutMs, fullEnv, maxBytes: maxBuffer, kill: 'close' });
  // Why: A cut listing would read as if every file after the cut were gone.
  return r.ok && !r.truncated ? r.stdout : null;
}

async function walk(dir, maxFiles) {
  const files = [];
  const queue = [''];
  let truncated = false;
  let visited = 0;
  while (queue.length) {
    const relDir = queue.shift();
    let entries;
    try {
      entries = await readdir(relDir ? join(dir, ...relDir.split('/')) : dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      visited += 1;
      if (visited > maxFiles * 4) return { files, truncated: true };
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP.has(fold(e.name))) queue.push(rel); continue; }
      if (!e.isFile() || rootVendored(rel)) continue;
      if (files.length >= maxFiles) { truncated = true; continue; }
      files.push(rel);
    }
  }
  return { files, truncated };
}

export async function listMemberFiles(dir, { maxFiles = LIMITS.MAX_FILES_PER_MEMBER, git = true } = {}) {
  if (typeof dir !== 'string' || !dir) return { files: [], truncated: false, via: 'walk' };
  const out = git === false ? null : await gitOutput(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (out !== null) {
    const all = [...new Set(out.split('\0').filter((p) => p && !skipped(p)))].sort();
    const kept = all.length > maxFiles
      ? all.map((p) => [p.split('/').length, p]).sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).slice(0, maxFiles).map((x) => x[1]).sort()
      : all;
    return { files: kept, truncated: all.length > maxFiles, via: 'git' };
  }
  const w = await walk(dir, maxFiles);
  return { files: w.files.sort(), truncated: w.truncated, via: 'walk' };
}

export function resolveInside(dir, rel) {
  if (typeof dir !== 'string' || !dir || typeof rel !== 'string' || !rel.trim() || rel.includes('\0')) return null;
  if (isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || /^[\\/]/.test(rel)) return null;
  if (rel.split(/[\\/]/).some((seg) => seg === '..' || /^[A-Za-z]:/.test(seg))) return null;
  const root = resolve(dir);
  const abs = resolve(root, rel.split(/[\\/]/).filter(Boolean).join('/'));
  return inside(root, abs) ? abs : null;
}

export async function readText(dir, rel, { maxBytes = LIMITS.MAX_FILE_BYTES, realRoot = null } = {}) {
  const abs = resolveInside(dir, rel);
  if (!abs) return null;
  return readAbsText(abs, { maxBytes, root: dir, realRoot });
}

export async function readAbsText(abs, { maxBytes = LIMITS.MAX_FILE_BYTES, root = null, realRoot = null } = {}) {
  try {
    const top = realRoot ?? (root === null ? null : await realpath(root));
    const buf = await readRegularBytes(abs, { maxBytes, root: top });
    if (buf.subarray(0, SNIFF_BYTES).includes(0)) return null;
    const text = buf.toString('utf8');
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return null;
  }
}
