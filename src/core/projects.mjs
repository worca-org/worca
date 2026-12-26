import { existsSync, realpathSync, lstatSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { defaultRoot } from './home.mjs';
import { worcaProjectsFolder } from './settings.mjs';
import { isWithin, realOnDisk, realOrNullSync, spelledAlike } from './fs-scope.mjs';
import { getDb, prepare, tx } from './db.mjs';
import { projectKey, canonicalProjectRoot, isNoProjectWorkDir } from './store.mjs';
import { gitAvailable, gitState } from './git-available.mjs';
import { detectVcs, normalizeVcs, samePath } from './project-kind.mjs';
import { NO_PROJECT_ERRORS } from '../shared/no-project.mjs';
import { readRegularTextSync } from './regular-file.mjs';
import { isDir, listProjects, readRows } from './project-registry.mjs';

export { detectVcs, displayPath } from './project-kind.mjs';
export { worcaHome } from './home.mjs';
export { listProjects, runOnboarded } from './project-registry.mjs';

export function normalizeProjectPath(input) {
  if (!input || typeof input !== 'string' || !input.trim()) return null;
  let p = input.trim();
  if (p.startsWith('~')) p = join(defaultRoot(), p.slice(1));
  return resolve(p);
}

export function countProjects() {
  getDb();
  const row = prepare('SELECT COUNT(*) AS n FROM projects').get();
  return row ? Number(row.n) : 0;
}

export function markProjectGit(key) {
  getDb();
  let changes = 0;
  tx(() => { changes = Number(prepare("UPDATE projects SET vcs = 'git' WHERE key = ? AND vcs = 'none'").run(key).changes); });
  return changes === 1;
}

export function insertProject(input, { gitOn = gitAvailable() } = {}) {
  const name = (input && typeof input.name === 'string' ? input.name : '').trim();
  if (!name) throw new Error('project name is required');
  const path = normalizeProjectPath(input && input.path);
  if (!path) throw new Error('project path is required');
  if (isNoProjectWorkDir(path)) throw new Error(NO_PROJECT_ERRORS.register);
  if (existsSync(path) && !isDir(path)) throw new Error('path is not a directory');

  const vcs = input?.vcs != null ? input.vcs : existsSync(path) ? detectVcs(path) : 'git';
  if (vcs !== 'git' && vcs !== 'none') throw new Error('vcs must be "git" or "none"');
  const nested = existsSync(path) ? nestedRepoOf(path, { gitOn }) : enclosingRepoOf(path, { gitOn });
  if (nested) {
    const err = new Error(nested.partOf ? `Part of ${nested.partOf}` : 'Inside a git repository');
    err.code = 'NESTED_IN_REPO'; err.repoRoot = nested.repoRoot; err.partOf = nested.partOf;
    throw err;
  }
  const key = projectKey(path);
  const createdAt = new Date().toISOString();
  tx(() => {
    const clash = prepare('SELECT 1 FROM projects WHERE name = ? COLLATE NOCASE').get(name);
    if (clash) throw new Error(`a project named "${name}" already exists`);
    const sameKey = prepare('SELECT 1 FROM projects WHERE key = ?').get(key);
    if (sameKey) throw new Error('this project path is already registered');
    prepare(
      'INSERT INTO projects (key, name, path, created_at, vcs) VALUES (?, ?, ?, ?, ?)'
    ).run(key, name, path, createdAt, vcs);
  });
  return { key, name, path, vcs };
}

const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
// Why: A Mac disk can hold `Work` and `work` as two folders: ignore case only when neither is there.
function sameFolder(a, b) {
  const [x, y] = [a, b].map(realOnDisk);
  return x === y || ((process.platform === 'win32' || !(existsSync(x) || existsSync(y))) && samePath(x, y));
}

export function indexOfFolder(paths, dir, realOf = real) {
  const same = paths.findIndex((p) => resolve(p) === resolve(dir));
  if (same >= 0) return same;
  const want = realOf(dir); const all = paths.map((p) => realOf(p));
  return all.includes(want) ? all.indexOf(want) : all.findIndex((p) => spelledAlike(p, want) && sameFolder(p, want));
}

function nearestGitAncestor(dir) {
  let p = dirname(dir);
  for (;;) {
    if (existsSync(join(p, '.git'))) return p;
    const up = dirname(p);
    if (up === p) return null;
    p = up;
  }
}

export function nestedRepoOf(path, { gitOn = gitAvailable() } = {}) {
  if (!path || !isDir(path) || detectVcs(path) !== 'none') return null;
  let root;
  if (gitOn && gitAvailable()) {
    root = canonicalProjectRoot(path);
    if (sameFolder(root, path)) return null;
  } else {
    root = nearestGitAncestor(real(path));
    if (!root) return null;
  }
  return { repoRoot: root, partOf: getProjectByFolder(root)?.name ?? null };
}

export function enclosingRepoOf(dir, { gitOn = gitAvailable() } = {}) {
  if (!dir || typeof dir !== 'string') return null;
  const p = resolve(dir);
  if (existsSync(p)) return isDir(p) ? nestedRepoOf(p, { gitOn }) : null;
  let a = dirname(p);
  while (!existsSync(a)) {
    const up = dirname(a);
    if (up === a) return null;
    a = up;
  }
  if (!isDir(a)) return null;
  if (detectVcs(a) === 'git') return { repoRoot: real(a), partOf: getProjectByFolder(a)?.name ?? null };
  return nestedRepoOf(a, { gitOn });
}

export function nestedInRepoMessage(dir, { repoRoot, partOf = null } = {}) {
  const rule = 'Worca runs only on the top folder of a git repository.';
  return partOf
    ? `${dir} is inside the project "${partOf}" (${repoRoot}). ${rule} Run on "${partOf}" instead.`
    : `${dir} is inside the git repository at ${repoRoot}. ${rule} Add ${repoRoot} as a project and run there.`;
}

export function worcaNestedRepoOf(dir) {
  if (!dir || typeof dir !== 'string' || !isDir(dir)) return null;
  const gitDir = join(dir, '.git');
  try { if (!lstatSync(gitDir).isDirectory()) return null; } catch { return null; }
  let config;
  try { config = readRegularTextSync(join(gitDir, 'config'), { follow: true }); } catch { return null; }
  if (!/^\s*email\s*=\s*orchestrator@local\s*$/m.test(config)) return null;
  const repoRoot = nearestGitAncestor(real(dir));
  if (!repoRoot) return null;
  return { repoRoot: real(repoRoot), partOf: getProjectByFolder(repoRoot)?.name ?? null };
}

export function worcaNestedRepoHint(dir, { repoRoot }) {
  return `${dir} has its own git repository inside your repository at ${repoRoot}. An older Worca created it. ` +
    'Runs here use that inner repository, not yours, so your branches are not in it. ' +
    `To fix it: check that ${join(dir, '.git')} holds nothing you need, delete it, remove this project from Worca, then add ${repoRoot}. ` +
    'Worca does not change it for you.';
}

const asProject = (e) => (e ? { key: e.key, name: e.name, path: e.path, vcs: normalizeVcs(e.vcs) } : null);

export function getProjectByPath(dir) {
  if (!dir || typeof dir !== 'string') return null;
  const want = real(resolve(dir));
  return asProject(readRows().find((r) => samePath(real(r.path), want)));
}

export function getProjectByFolder(dir) {
  if (!dir || typeof dir !== 'string') return null;
  const rows = readRows();
  return asProject(rows[indexOfFolder(rows.map((r) => r.path), dir)]);
}

export async function addProject(input) {
  await gitState();
  // Why: Until git is probed it counts as missing, and a linked worktree would get a key of its own.
  insertProject(input);
  return listProjects();
}

export async function addProjects(items) {
  await gitState();
  const list = Array.isArray(items) ? items : [];
  const results = list.map((item, index) => {
    const name = item && typeof item.name === 'string' ? item.name.trim() : '';
    const rawPath = item && typeof item.path === 'string' ? item.path : '';
    const path = normalizeProjectPath(rawPath);
    try {
      if (path && !existsSync(path)) throw new Error('folder does not exist');
      const row = insertProject({ name, path: rawPath });
      return { index, status: 'added', key: row.key, name: row.name, path: row.path, vcs: row.vcs };
    } catch (err) {
      return { index, status: 'skipped', name, path: path || rawPath, reason: err && err.message ? err.message : String(err) };
    }
  });
  return { results, projects: await listProjects() };
}

export function pruneWaitMsFrom(env = process.env) {
  const n = Number(env.WORCA_PRUNE_WAIT_MS);
  return Number.isFinite(n) && n > 0 && n <= 600_000 ? n : 10_000;
}

export function getProjectByName(name) {
  const want = (typeof name === 'string' ? name : '').trim();
  if (!want) return null;
  getDb();
  const e = prepare('SELECT key, name, path, vcs FROM projects WHERE name = ? COLLATE NOCASE').get(want);
  return asProject(e);
}

export function ownsProjectFolder(project) {
  try {
    if (!project || project.vcs !== 'none' || typeof project.path !== 'string' || !project.path.trim()) return false;
    const dir = resolve(project.path);
    if (!lstatSync(dir).isDirectory()) return false;
    if (detectVcs(dir) !== 'none') return false;
    const folder = worcaProjectsFolder();
    const me = realOrNullSync(dir);
    const projectsDir = realOrNullSync(folder);
    const home = realOrNullSync(dirname(folder));
    if (!me || !projectsDir || !home) return false;
    // Why: Only a direct child is a project Worca made: Remove would delete a folder inside another project.
    if (dirname(me) !== projectsDir) return false;
    return !isWithin(projectsDir, me) && !isWithin(home, me);
  } catch {
    return false;
  }
}

async function unregisterProject(name, { pruneWaitMs }) {
  const key = (typeof name === 'string' ? name : '').trim();
  let removed = null;
  let teamKey = null;
  if (key) {
    tx(() => {
      const row = prepare('SELECT key, name, path, vcs FROM projects WHERE name = ? COLLATE NOCASE').get(key);
      removed = row ? { key: row.key, name: row.name, path: row.path, vcs: normalizeVcs(row.vcs) } : null;
      prepare('DELETE FROM projects WHERE name = ? COLLATE NOCASE').run(key);
      const inWorkspace = !!row && prepare('SELECT project_key AS path FROM workspace_projects').all()
        .some((w) => { try { return projectKey(w.path) === row.key; } catch { return false; } });
      const pc = row ? prepare('SELECT extra FROM project_config WHERE project_key = ?').get(row.key) : null;
      let extra = null;
      try { extra = pc ? JSON.parse(pc.extra) : null; } catch {}
      let dirty = false;
      if (!inWorkspace && extra && typeof extra === 'object' && Object.hasOwn(extra, 'teamPolicy')) {
        const acks = extra.teamPolicy?.acks;
        if (acks && typeof acks === 'object') extra.teamPolicy = { acks }; else delete extra.teamPolicy;
        dirty = true;
      }
      // Why: Team memory goes off here for a workspace member too: nothing could switch
      // it off later, and its notes would go on being shared.
      const mem = extra && typeof extra === 'object' && extra.settings && typeof extra.settings === 'object' ? extra.settings.memory : null;
      if (mem && typeof mem === 'object' && Object.hasOwn(mem, 'team')) {
        delete mem.team;
        if (!Object.keys(mem).length) delete extra.settings.memory;
        if (!Object.keys(extra.settings).length) delete extra.settings;
        teamKey = row.key;
        dirty = true;
      }
      if (dirty) prepare('UPDATE project_config SET extra = ? WHERE project_key = ?').run(JSON.stringify(extra), row.key);
    });
  }
  if (removed) {
    try {
      const { pruneMetricsWorktreesFor } = await import('./metrics/sync.mjs');
      const prune = pruneMetricsWorktreesFor(removed.path).catch(() => []);
      await Promise.race([prune, new Promise((r) => setTimeout(r, pruneWaitMs).unref?.())]);
    } catch {}
  }
  if (teamKey) {
    try {
      const { discardTeamState } = await import('./memory-team.mjs');
      const drop = discardTeamState(teamKey, { projectDir: removed?.path ?? null }).catch(() => false);
      // Why: A push can hold the lock of the team state for minutes: waiting for it would hang the removal.
      await Promise.race([drop, new Promise((r) => setTimeout(r, pruneWaitMs).unref?.())]);
    } catch {}
  }
  return { removed, projects: await listProjects() };
}

export async function removeProject(name, { pruneWaitMs = pruneWaitMsFrom() } = {}) {
  return (await unregisterProject(name, { pruneWaitMs })).projects;
}

const removeTree = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 3 });

export async function removeProjectAndFolder(name, { pruneWaitMs = pruneWaitMsFrom(), removeFolder = removeTree } = {}) {
  const { removed, projects } = await unregisterProject(name, { pruneWaitMs });
  if (!removed || !ownsProjectFolder(removed)) return { projects, removed, folder: null };
  try {
    await removeFolder(resolve(removed.path));
    return { projects, removed, folder: { path: removed.path, deleted: true } };
  } catch (err) {
    return { projects, removed, folder: { path: removed.path, deleted: false, error: err && err.message ? err.message : String(err) } };
  }

}
