import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeProjectPath } from './projects.mjs';
import { readRegularText } from './regular-file.mjs';
import { mapLimit } from './async-util.mjs';
import { runGit } from './git-run.mjs';
import { GIT_MISSING, gitAvailable } from './git-available.mjs';
import { firstLine } from '../shared/error-text.mjs';
import { capital } from '../shared/text.mjs';
import { projectKey } from './store.mjs';

export const IMPORT_MAX_INPUTS = 100;
export const IMPORT_MAX_CANDIDATES = 100;
export const IMPORT_SCAN_MAX_DIRS = 2000;
export const CODE_WORKSPACE_MAX_BYTES = 1024 * 1024;

const CODE_WORKSPACE_RE = /\.code-workspace$/i;
const GIT_TIMEOUT_MS = 15000;
const PROBE_CONCURRENCY = 8;
const HOME_PATH_RE = /^~(?:[\\/]|$)/;
const denied = (e) => !!e && (e.code === 'EACCES' || e.code === 'EPERM');
const PERMISSION_DENIED = 'Cannot be read: permission denied';
const unreadable = (e) => (denied(e) ? PERMISSION_DENIED : `Cannot be read: ${e.code || e.message}`);

function stringEnd(s, i) {
  let j = i + 1;
  while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
  return Math.min(j + 1, s.length);
}

export function parseJsonc(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  let bare = '';
  for (let i = 0; i < src.length;) {
    if (src[i] === '"') { const e = stringEnd(src, i); bare += src.slice(i, e); i = e; continue; }
    if (src.startsWith('//', i)) { const e = src.indexOf('\n', i); i = e === -1 ? src.length : e; bare += ' '; continue; }
    if (src.startsWith('/*', i)) {
      const e = src.indexOf('*/', i + 2);
      if (e === -1) throw new SyntaxError('Unterminated comment');
      i = e + 2;
      bare += ' ';
      continue;
    }
    bare += src[i];
    i += 1;
  }
  let out = '';
  for (let i = 0; i < bare.length;) {
    if (bare[i] === '"') { const e = stringEnd(bare, i); out += bare.slice(i, e); i = e; continue; }
    if (bare[i] === ',') {
      let j = i + 1;
      while (j < bare.length && /\s/.test(bare[j])) j += 1;
      if (bare[j] === '}' || bare[j] === ']') { i += 1; continue; }
    }
    out += bare[i];
    i += 1;
  }
  return JSON.parse(out);
}

export function codeWorkspaceFolders(text, filePath) {
  let doc;
  try { doc = parseJsonc(text); } catch (e) { return { problem: `Cannot read this .code-workspace file: ${e.message}` }; }
  const folders = doc && typeof doc === 'object' && Array.isArray(doc.folders) ? doc.folders : [];
  if (!folders.length) return { problem: 'Lists no folders' };
  const base = dirname(filePath);
  const rows = [];
  for (const f of folders) {
    if (!f || typeof f !== 'object') continue;
    const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : undefined;
    if (typeof f.path === 'string' && f.path.trim()) {
      const p = f.path.trim();
      rows.push({ name, path: isAbsolute(p) ? resolve(p) : resolve(base, p) });
    } else if (typeof f.uri === 'string' && f.uri.trim()) {
      const uri = f.uri.trim();
      const scheme = (/^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1] || '').toLowerCase();
      if (scheme !== 'file') {
        rows.push({ name, path: uri, problem: `A remote folder (${scheme || 'no scheme'}): only folders on this machine can join` });
        continue;
      }
      try { rows.push({ name, path: resolve(fileURLToPath(uri)) }); } catch { rows.push({ name, path: uri, problem: 'Not a usable file: URI' }); }
    }
  }
  if (!rows.length) return { problem: 'Lists no folders' };
  return { rows, workspaceName: basename(filePath).replace(CODE_WORKSPACE_RE, '') };
}

export function parsePathList(text, max = Infinity) {
  const out = [];
  const seen = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    let p = line.trim();
    if (!p || p.startsWith('#')) continue;
    if (p.length >= 2 && (p[0] === '"' || p[0] === "'") && p[p.length - 1] === p[0]) p = p.slice(1, -1).trim();
    // Why: One malformed file: URL must not fail the whole pasted list.
    if (/^file:\/\//i.test(p)) { try { p = fileURLToPath(p); } catch {} }
    if (/^(?:\/|~\/)/.test(p)) p = p.replace(/\\(.)/g, '$1');
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    if (out.length > max) break;
  }
  return out;
}

const statOrNull = (p) => stat(p).catch(() => null);
const closed = (p) => readdir(p).then(() => false, denied);
const realOrSelf = (p) => realpath(p).catch(() => resolve(p));

// Why: Unguarded: other git commands than rev-parse run programs that a repository
// names. A guard refusal would read as "not a git repository".
async function git(cwd, args) {
  const r = await runGit(cwd, args, { timeout: GIT_TIMEOUT_MS, env: { GIT_OPTIONAL_LOCKS: '0' }, kill: 'close', guard: false });
  if (r.code >= 0) return r.ok ? r.stdout.trim() : null;
  if (!gitAvailable()) throw new Error(`could not be checked: ${GIT_MISSING.message}`);
  if (await closed(cwd)) throw new Error('cannot be read: permission denied');
  throw new Error(`could not be checked: ${r.timedOut ? `git did not answer within ${GIT_TIMEOUT_MS / 1000} seconds` : firstLine(r.stderr) || 'git gave no answer'}. Try again`);
}

export async function probeContext(projects, outsideProblem = null) {
  const memo = (fn) => { const m = new Map(); return (p) => { const k = resolve(p); if (!m.has(k)) m.set(k, fn(k)); return m.get(k); }; };
  const registered = (Array.isArray(projects) ? projects : []).filter((p) => p && typeof p.key === 'string');
  const reals = await Promise.all(registered.map((p) => realpath(p.path).catch(() => null)));
  return {
    repo: memo(async (dir) => {
      const out = await git(dir, ['rev-parse', '--show-toplevel', '--show-superproject-working-tree']);
      if (!out) return null;
      const [top, superproject] = out.split(/\r?\n/);
      return { top: resolve(top), superproject: superproject ? resolve(superproject) : null };
    }),
    head: memo(async (dir) => (await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'])) !== null),
    byKey: new Map(registered.map((p) => [p.key, p])),
    byReal: new Map(registered.map((p, i) => [reals[i], p])),
    probe: { dirs: IMPORT_SCAN_MAX_DIRS, cut: false, outside: outsideProblem },
  };
}

async function expandCodeWorkspace(it) {
  if (it.size > CODE_WORKSPACE_MAX_BYTES) return { rows: [{ path: it.path, problem: 'Too large for a .code-workspace file' }] };
  let text;
  try { text = await readRegularText(it.path, { follow: true }); } catch (e) { return { rows: [{ path: it.path, problem: unreadable(e) }] }; }
  const ws = codeWorkspaceFolders(text, it.path);
  return ws.problem ? { rows: [{ path: it.path, problem: ws.problem }] } : ws;
}

async function reposUnder(dir, depth, budget) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return []; }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const found = [];
  for (const d of entries) {
    if (d.name.startsWith('.') || d.name === 'node_modules') continue;
    const p = join(dir, d.name);
    if (d.isSymbolicLink() && budget.outside && (await budget.outside(p))) continue;
    if (!d.isDirectory() && !(d.isSymbolicLink() && (await statOrNull(p))?.isDirectory())) continue;
    if (budget.dirs <= 0) { budget.cut = true; break; }
    budget.dirs -= 1;
    if (await statOrNull(join(p, '.git'))) found.push(p);
    else if (depth > 1) found.push(...(await reposUnder(p, depth - 1, budget)));
  }
  return found;
}

async function expandParentFolder(it, { depth, budget }) {
  try { await readdir(it.path); } catch (e) { return { rows: [{ path: it.path, problem: unreadable(e) }] }; }
  const cutBefore = budget.cut;
  budget.cut = false;
  const repos = await reposUnder(it.path, depth, budget);
  const cut = budget.cut;
  budget.cut = cutBefore || cut;
  if (repos.length) return { rows: repos.map((path) => ({ path })) };
  const problem = cut ? 'The search stopped early: too many folders'
    : depth > 1 ? 'Not a git repository, and none inside (two levels searched)' : 'Not a git repository, and none directly inside';
  return { rows: [{ path: it.path, problem }] };
}

export const IMPORT_SOURCES = Object.freeze([
  { id: 'code-workspace', match: (it) => !!it.isFile && CODE_WORKSPACE_RE.test(it.path), expand: expandCodeWorkspace },
  { id: 'repo', match: (it) => !!it.isDir && !!it.repo && !it.holdsRepos, expand: async (it) => ({ rows: [{ path: it.path }] }) },
  { id: 'parent-folder', match: (it) => !!it.isDir, expand: expandParentFolder },
]);

async function describeInput(path, ctx, depth) {
  let st;
  try { st = await stat(path); } catch (e) {
    return { path, problem: denied(e) ? PERMISSION_DENIED : 'Does not exist' };
  }
  if (st.isFile()) return { path, isFile: true, size: st.size };
  if (!st.isDirectory()) return { path, problem: 'Not a folder or a .code-workspace file' };
  try { return await describeFolder(path, ctx, depth); } catch (err) { return { path, problem: capital(err.message) }; }
}

async function describeFolder(path, ctx, depth) {
  const repo = await ctx.repo(path);
  let holdsRepos = false;
  if (repo && (await realOrSelf(path)) !== (await realOrSelf(repo.top))) {
    let silent = null;
    for (const p of await reposUnder(path, depth, ctx.probe)) {
      let r;
      try { r = await ctx.repo(p); } catch (err) { silent = err; continue; }
      if (r && !r.superproject) { holdsRepos = true; break; }
    }
    if (silent && !holdsRepos) throw silent;
  }
  return { path, isDir: true, repo, holdsRepos };
}

export async function ownRepoProblem(dir, ctx, { notOwn, noCommit }) {
  try {
    const repo = await ctx.repo(dir);
    if (!repo || (await realOrSelf(repo.top)) !== (await realOrSelf(dir))) return notOwn;
    return (await ctx.head(dir)) ? null : noCommit;
  } catch (err) { return err.message; }
}

async function memberProblem(dir, ctx) {
  if (!(await statOrNull(dir))?.isDirectory()) return 'does not exist';
  return ownRepoProblem(dir, ctx, { notOwn: 'is not the top folder of its own git repository', noCommit: 'has no commit yet' });
}

async function classify(row, ctx) {
  const problem = (path, text, extra = {}) => ({
    path, name: row.name || basename(path) || path, key: '', status: 'problem', problem: text, liftedFrom: [], ...extra,
  });
  if (row.problem) return problem(row.path, row.problem);
  let st;
  try { st = await stat(row.path); } catch (e) { return problem(row.path, denied(e) ? PERMISSION_DENIED : 'Does not exist'); }
  if (!st.isDirectory()) return problem(row.path, 'Not a folder');
  let repo;
  try { repo = await ctx.repo(row.path); } catch (err) { return problem(row.path, capital(err.message)); }
  if (!repo) return problem(row.path, (await closed(row.path)) ? PERMISSION_DENIED : 'Not in a git repository');
  const real = await realOrSelf(row.path);
  const top = await realOrSelf(repo.top);
  const lifted = real !== top;
  // Why: projectKey keeps the letter case: stored as typed, one folder could become two projects.
  const caseOnly = real !== row.path && real.toLowerCase() === row.path.toLowerCase();
  const path = lifted ? repo.top : caseOnly ? real : row.path;
  const liftedFrom = lifted ? [row.path] : [];
  const name = lifted ? basename(path) : row.name || basename(path);
  if (repo.superproject) return problem(path, `A git submodule of ${repo.superproject}: submodules cannot join a workspace yet`, { name, liftedFrom });
  const key = projectKey(path);
  const reg = ctx.byKey.get(key) || ctx.byReal.get(top);
  if (reg) {
    const why = await memberProblem(reg.path, ctx);
    if (why) return problem(path, `Already the project "${reg.name}" (${reg.path}), which ${why}`, { name, liftedFrom });
    return { path: reg.path, name: reg.name, key: reg.key, status: 'registered', problem: null, liftedFrom };
  }
  const why = await memberProblem(path, ctx);
  if (why) return problem(path, capital(why), { name, liftedFrom });
  return { path, name, key, status: 'new', problem: null, liftedFrom };
}

function mergeRows(rows) {
  const out = [];
  const seen = new Map();
  for (const r of rows) {
    const id = r.status === 'problem' ? `problem:${r.path}` : `key:${r.key}`;
    const prev = seen.get(id);
    if (!prev) { seen.set(id, r); out.push(r); continue; }
    for (const p of r.liftedFrom) if (!prev.liftedFrom.includes(p)) prev.liftedFrom.push(p);
  }
  return out;
}

export async function importCandidates(inputs, { depth = 1, projects = [], outsideProblem = null } = {}) {
  const levels = depth === 2 ? 2 : 1;
  const ctx = await probeContext(projects, outsideProblem);
  const budget = { dirs: IMPORT_SCAN_MAX_DIRS, cut: false, outside: outsideProblem };
  const raw = [];
  let workspaceName = null;
  let truncated = false;
  const list = [...new Set((Array.isArray(inputs) ? inputs : []).filter((s) => typeof s === 'string').map((s) => s.trim()).filter(Boolean))];
  for (const input of list) {
    if (!isAbsolute(input) && !HOME_PATH_RE.test(input)) { raw.push({ path: input, problem: 'Not a full path: start it with / or ~/' }); continue; }
    const path = normalizeProjectPath(input);
    const refused = outsideProblem ? await outsideProblem(path) : null;
    if (refused) { raw.push({ path, problem: refused }); continue; }
    const it = await describeInput(path, ctx, levels);
    const source = it.problem ? null : IMPORT_SOURCES.find((s) => s.match(it));
    if (!source) { raw.push({ path: it.path, problem: it.problem || 'Not a folder or a .code-workspace file' }); continue; }
    const out = await source.expand(it, { depth: levels, budget });
    if (out.workspaceName && workspaceName === null) workspaceName = out.workspaceName;
    if (out.truncated) truncated = true;
    raw.push(...out.rows);
    if (raw.length > IMPORT_MAX_CANDIDATES) break;
  }
  if (raw.length > IMPORT_MAX_CANDIDATES) { raw.length = IMPORT_MAX_CANDIDATES; truncated = true; }
  if (budget.cut) truncated = true;
  if (outsideProblem) {
    for (const r of raw) {
      if (r.problem) continue;
      const refused = await outsideProblem(r.path);
      if (refused) r.problem = refused;
    }
  }
  const rows = await mapLimit(raw, PROBE_CONCURRENCY, (r) => classify(r, ctx));
  return { candidates: mergeRows(rows), workspaceName, truncated };
}
