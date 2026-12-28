import { execFile, execFileSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, dirname, basename, isAbsolute } from 'node:path';
import { blockedGitFile, gitPlace, readGitPointer } from './git-pointer.mjs';
import { readRegularTextSync } from './regular-file.mjs';
import { worcaHome } from './home.mjs';
import { realOrNullSync } from './fs-scope.mjs';
import { NO_ANSWER_MS, SYNC_GIT_LIMIT, gitAnswered, gitAvailable } from './git-available.mjs';
import { NO_PROJECT_KEY, isNoProjectKey, WORK_DIR_NAME } from '../shared/no-project.mjs';
import { PROJECT_KEY_RE } from '../shared/project-key.mjs';

export { NO_PROJECT_KEY, isNoProjectKey } from '../shared/no-project.mjs';
export { PROJECT_KEY_RE } from '../shared/project-key.mjs';

const _keyCache = new Map();

const _rootCache = new Map();

export function _resetCanonicalRootCache() { _rootCache.clear(); }

export function gitMarker(dir) {
  const lexical = markerWalk(dir);
  if (lexical) return lexical;
  let real;
  try { real = realpathSync.native(dir); } catch { return ''; }
  return real === dir ? '' : markerWalk(real);
}
function markerWalk(dir) {
  for (let p = dir; ;) {
    try {
      const st = statSync(join(p, '.git'));
      if (st.isFile()) return JSON.stringify([p, st.ino, st.mtimeMs]);
      if (existsSync(join(p, '.git', 'HEAD'))) return JSON.stringify([p, st.ino, 'dir']);
    } catch {}
    if (looksLikeGitDir(p)) { try { return JSON.stringify([p, statSync(p).ino, 'gitdir']); } catch {} }
    const up = dirname(p);
    if (up === p) return '';
    p = up;
  }
}

export function gitMarkerTargetOk(marker) {
  let m;
  try { m = JSON.parse(marker); } catch { return false; }
  if (!Array.isArray(m) || typeof m[2] !== 'number') return true;
  try {
    const dotGit = join(m[0], '.git');
    const pointer = readGitPointer(dotGit);
    if (!pointer) return false;
    const gitDir = resolve(m[0], pointer);
    if (!existsSync(join(gitDir, 'HEAD'))) return false;
    const cd = join(gitDir, 'commondir');
    return !existsSync(cd) || existsSync(resolve(gitDir, readRegularTextSync(cd, { follow: true }).trim()));
  } catch { return false; }
}

function looksLikeGitDir(p) {
  return existsSync(join(p, 'HEAD')) && existsSync(join(p, 'objects')) && existsSync(join(p, 'refs'));
}

export function noRepoFrom(dir, marker = gitMarker(resolve(dir)), env = process.env) {
  return marker === '' && !env.GIT_DIR && !env.GIT_WORK_TREE;
}

function commonOnDisk(dir, common, commonAbs) {
  if (isAbsolute(common) || existsSync(commonAbs)) return commonAbs;
  try { return resolve(realpathSync.native(dir), common); } catch { return commonAbs; }
}

function askCommonDir(dir) {
  if (blockedGitFile(dir)) return null;
  try {
    return execFileSync('git', ['rev-parse', '--git-common-dir'], { ...SYNC_GIT_LIMIT, cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch (err) { return gitAnswered(err) || !existsSync(dir) ? '' : null; }
}

export function repoFromFiles(marker) {
  try {
    const [top, , kind] = JSON.parse(marker);
    const common = kind === 'dir' ? join(top, '.git') : kind === 'gitdir' ? top : gitPlace(top)?.common;
    return common ? { root: realpathSync(dirname(common)), common } : null;
  } catch { return null; }
}

const live = (hit) => !(hit.until <= Date.now());

export function canonicalProjectRoot(projectDir) { return rootOf(projectDir).root; }

function rootOf(projectDir) {
  const dir = resolve(projectDir);
  const marker = gitMarker(dir);
  const hit = _rootCache.get(dir);
  if (hit && marker && hit.marker === marker && existsSync(hit.common) && live(hit)) return { root: hit.root, sure: hit.until === undefined };
  const itself = () => { try { return realpathSync(dir); } catch { return dir; } };
  if (!gitAvailable() || noRepoFrom(dir, marker)) { _rootCache.delete(dir); return { root: itself(), sure: true }; }
  const common = askCommonDir(dir);
  const sure = common !== null;
  let found = null;
  if (common) {
    const commonAbs = isAbsolute(common) ? common : resolve(dir, common);
    const root = dirname(commonAbs);
    found = { root: resolve(root), common: commonOnDisk(dir, common, commonAbs) };
    try { found.root = realpathSync(root); } catch {}
  } else if (!sure) found = repoFromFiles(marker);
  if (found && marker) _rootCache.set(dir, { ...found, marker, ...(sure ? {} : { until: Date.now() + NO_ANSWER_MS }) });
  else _rootCache.delete(dir);
  return { root: found ? found.root : itself(), sure };
}

export function primeGitFacts(projectDir) {
  const dir = resolve(projectDir);
  const running = _primeInflight.get(dir);
  if (running) return running;
  const p = primeGitFactsNow(dir).finally(() => { if (_primeInflight.get(dir) === p) _primeInflight.delete(dir); });
  _primeInflight.set(dir, p);
  return p;
}
const _primeInflight = new Map();
async function primeGitFactsNow(dir) {
  const marker = gitMarker(dir);
  if (noRepoFrom(dir, marker) || !gitAvailable() || blockedGitFile(dir)) return null;
  const out = await new Promise((done) => {
    try {
      execFile('git', ['rev-parse', '--is-inside-work-tree', '--git-common-dir'], { cwd: dir, windowsHide: true, timeout: 10_000 },
        (err, stdout) => done(!err ? String(stdout) : gitAnswered(err) ? false : undefined));
    } catch { done(undefined); }
  });
  if (out === undefined) return null;
  if (out === false) return { marker, ok: false };
  const common = out.split(/\r?\n/)[1]?.trim();
  if (common && marker && marker === gitMarker(dir)) {
    const commonAbs = isAbsolute(common) ? common : resolve(dir, common);
    let root;
    try { root = realpathSync(dirname(commonAbs)); } catch { root = resolve(dirname(commonAbs)); }
    _rootCache.set(dir, { root, marker, common: commonOnDisk(dir, common, commonAbs) });
  }
  return { marker, ok: true };
}

export function canonicalRootKnown(projectDir) {
  const dir = resolve(projectDir);
  const marker = gitMarker(dir);
  if (!gitAvailable() || noRepoFrom(dir, marker)) return true;
  const hit = _rootCache.get(dir);
  return !!(hit && marker && hit.marker === marker && existsSync(hit.common) && live(hit));
}

const PIPELINE_ID_RE = /^[0-9a-f]{8}$/;

export function noProjectWorkDir(pipelineId) {
  if (!PIPELINE_ID_RE.test(String(pipelineId ?? ''))) throw new Error('noProjectWorkDir: pipeline id must be 8 hex characters');
  return join(worcaHome(), 'runs', String(pipelineId), WORK_DIR_NAME);
}

export function isNoProjectWorkDir(dir) {
  if (!dir) return false;
  const r = resolve(String(dir));
  const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  if (fold(basename(r)) !== WORK_DIR_NAME) return false;
  const id = fold(basename(dirname(r)));
  if (!/^[0-9a-f]{8}$/.test(id)) return false;
  const runs = dirname(dirname(r));
  if (basename(runs).toLowerCase() !== 'runs') return false;
  let home;
  try { home = worcaHome(); } catch { return false; }
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (same(runs, resolve(home, 'runs'))) return true;
  const [at, own] = [runs, resolve(home, 'runs')].map(realOrNullSync);
  return !!at && !!own && same(at, own);
}

export function testCopiesRoot() {
  return join(worcaHome(), 'workflow-tests', 'repos');
}

export function testCopyDirFor(key) {
  if (!PROJECT_KEY_RE.test(String(key ?? ''))) throw new Error(`testCopyDirFor: not a project key: ${JSON.stringify(key ?? null)}`);
  return join(testCopiesRoot(), key);
}

export function testCopyKeyOf(dir) {
  if (!dir) return null;
  const r = resolve(String(dir));
  const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const name = fold(basename(r));
  if (!PROJECT_KEY_RE.test(name)) return null;
  const parent = dirname(r);
  if (fold(basename(parent)) !== 'repos' || fold(basename(dirname(parent))) !== 'workflow-tests') return null;
  let root;
  try { root = testCopiesRoot(); } catch { return null; }
  if (fold(parent) === fold(resolve(root))) return name;
  const [at, own] = [parent, root].map(realOrNullSync);
  return at && own && fold(at) === fold(own) ? name : null;
}

export async function runProjectDir(row, lookup) {
  if (isNoProjectKey(row?.project_key)) return noProjectWorkDir(row.id);
  if (row?.is_test && row?.target !== 'workspace' && PROJECT_KEY_RE.test(String(row?.project_key ?? ''))) return testCopyDirFor(row.project_key);
  return lookup(row?.project_key);
}

export function projectKey(projectDir) {
  if (isNoProjectWorkDir(projectDir)) return NO_PROJECT_KEY;
  const cacheKey = resolve(projectDir);
  const hit = _keyCache.get(cacheKey);
  if (hit) return hit;
  const { root, sure } = rootOf(projectDir);
  const keep = sure && gitAvailable();
  const copyKey = testCopyKeyOf(root);
  if (copyKey) {
    if (keep) _keyCache.set(cacheKey, copyKey);
    return copyKey;
  }
  const slug =
    basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
  const hash = createHash('sha1').update(root).digest('hex').slice(0, 8);
  const key = `${slug}-${hash}`;
  if (keep) _keyCache.set(cacheKey, key);
  return key;
}

export function storeRoot() {
  return join(worcaHome(), 'store');
}

export function projectStorePath(key) {
  return join(storeRoot(), key);
}

export function workspacesStoreRoot() {
  return join(storeRoot(), 'workspaces');
}

export function workspaceStorePath(workspaceKey) {
  return join(workspacesStoreRoot(), workspaceKey);
}
