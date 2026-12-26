import { readdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { normalizeProjectPath } from './projects.mjs';
import { defaultRoot, getProjectsRoot, projectsRootSource } from './settings.mjs';
import { checkInside, insideRoots, isWithin, outsideAllowedError, realOrNull } from './fs-scope.mjs';

function err(message, code) { return Object.assign(new Error(message), { code }); }

async function startFolder(home) {
  if (projectsRootSource() === 'default') return home;
  const root = getProjectsRoot();
  try {
    if (root !== home && (await stat(root)).isDirectory()) return root;
  } catch {}
  return home;
}

export async function listFolders(input, { roots = null } = {}) {
  if (Array.isArray(roots)) return listLimited(input, roots);
  const home = resolve(defaultRoot());
  const path = normalizeProjectPath(input) || await startFolder(home);
  const dirs = await readDirs(path);
  const parent = dirname(path);
  return { path, parent: parent === path ? null : parent, home, dirs };
}

async function listLimited(input, roots) {
  if (!roots.length) throw err('no folder can be browsed on this server', 'BAD_REQUEST');
  const projects = projectsRootSource() === 'default' ? null : await realOrNull(resolve(getProjectsRoot()));
  const home = projects && roots.some((r) => isWithin(projects, r)) ? projects : roots[0];
  const asked = normalizeProjectPath(input);
  let path = home;
  if (asked) {
    const { inside, real } = await checkInside(asked, roots);
    if (!inside) throw outsideAllowedError(asked);
    if (!real) throw err(`no such directory: ${asked}`, 'BAD_REQUEST');
    path = real;
  }
  const all = await readDirs(path);
  const dirs = [];
  for (const d of all) {
    const real = await realOrNull(d.path);
    if (real && insideRoots(real, roots)) dirs.push(d);
  }
  const parent = dirname(path);
  const atRoot = roots.includes(path) || parent === path || !roots.some((r) => isWithin(parent, r));
  return { path, parent: atRoot ? null : parent, home, dirs, limited: true, roots: [...roots] };
}

async function readDirs(path) {
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') throw err(`no such directory: ${path}`, 'BAD_REQUEST');
    if (e.code === 'ENOTDIR') throw err(`not a directory: ${path}`, 'BAD_REQUEST');
    if (e.code === 'EACCES' || e.code === 'EPERM') throw err(`permission denied: ${path}`, 'BAD_REQUEST');
    throw err(`cannot read directory: ${e.message}`, 'BAD_REQUEST');
  }
  const dirs = [];
  for (const d of entries) {
    if (d.name.startsWith('.')) continue;
    let isDir = d.isDirectory();
    if (!isDir && d.isSymbolicLink()) {
      try { isDir = (await stat(join(path, d.name))).isDirectory(); } catch { isDir = false; }
    }
    if (isDir) dirs.push({ name: d.name, path: join(path, d.name) });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return dirs;
}
