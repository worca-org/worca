import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { wholeFileHunk, PATCH_MAX_EDIT_LENGTH, PATCH_DIFF_TIMEOUT_MS } from '../folder-copy.mjs';
import { gitMissingError } from '../git-available.mjs';
import { repoSnapshotRoot, discoverPlugins, assembleManifestDelta, manifestMcp, emptyManifestDelta, manifestVersion, finishPreview } from '../plugin-repo.mjs';
import { buildInstallInventory } from '../plugin-store.mjs';
import { findEscapingSymlinks } from '../plugin-manifest.mjs';
import { pluginsLockToChange, pluginVersionDir } from '../plugins-lock.mjs';
import { mcpUpdatePreview } from '../mcp/plugin-lifecycle.mjs';
import { extractTarGz, ARCHIVE_LIMITS, isSafeRelPath } from './archive.mjs';
import { createGithubClient, resolveCommit, resolveBranch, githubRepoOf, GithubError } from './github.mjs';

const KEEP_SNAPSHOTS = 3;
const BRANCH_RE = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SHA_RE = /^[0-9a-f]{40}$/;

export function githubPluginRepo(url) {
  const r = githubRepoOf(url);
  if (!r) throw gitMissingError(url);
  return r;
}

const clientFor = (url) => createGithubClient({ ...githubPluginRepo(url), role: 'read' });
const metaFile = (root, sha) => join(root, `${sha}.meta.json`);
const nativeJoin = (dir, rel) => {
  if (rel && !isSafeRelPath(rel)) throw Object.assign(new Error('invalid subdir'), { code: 'BAD_REQUEST' });
  return rel ? join(dir, ...rel.split('/')) : dir;
};

export function snapshotMeta(repoUrl, sha) {
  try { return { linksEscaping: [], ...JSON.parse(readFileSync(metaFile(repoSnapshotRoot(repoUrl), sha), 'utf8')) }; } catch { return { paths: [], linksSkipped: [], linksEscaping: [] }; }
}

const revsFile = (root) => join(root, '.revs.json');
const readRevs = (root) => { try { return new Map(Object.entries(JSON.parse(readFileSync(revsFile(root), 'utf8')))); } catch { return new Map(); } };
function recordRev(root, rev, sha) {
  const revs = readRevs(root);
  if (revs.get(rev) === sha) return;
  revs.set(rev, sha);
  try {
    mkdirSync(root, { recursive: true });
    const tmp = `${revsFile(root)}.${randomBytes(4).toString('hex')}`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(revs)));
    renameSync(tmp, revsFile(root));
  } catch {}
}

function prune(root, keep) {
  let list;
  try { list = readdirSync(root, { withFileTypes: true }); } catch { return; }
  // Why: Another process can remove a folder after this listing: its failed stat must not fail the read.
  const shas = list.filter((e) => e.isDirectory() && SHA_RE.test(e.name))
    .map((e) => { try { return { name: e.name, t: statSync(join(root, e.name)).mtimeMs }; } catch { return null; } }).filter(Boolean)
    .sort((a, b) => b.t - a.t || (a.name === keep ? -1 : 1));
  const revs = readRevs(root);
  let lock;
  try { lock = pluginsLockToChange(); } catch { return; }
  const pinned = new Set(Object.values(lock).filter((e) => e?.repo && repoSnapshotRoot(e.repo) === root)
    .map((e) => (SHA_RE.test(e.pinnedSha) ? e.pinnedSha : revs.get(e.pinnedSha))));
  for (const { name } of shas.slice(KEEP_SNAPSHOTS)) {
    if (name === keep || pinned.has(name)) continue;
    try {
      rmSync(metaFile(root, name), { force: true });
      rmSync(join(root, name), { recursive: true, force: true });
    } catch {}
  }
}

export async function pluginSnapshot(repoUrl, rev) {
  const root = repoSnapshotRoot(repoUrl);
  const c = clientFor(repoUrl);
  let sha = rev;
  if (!SHA_RE.test(rev)) {
    if (!BRANCH_RE.test(rev)) throw new Error(`branch "${rev}" not found`);
    sha = await resolveCommit(c, rev);
    recordRev(root, rev, sha);
  }
  const dest = join(root, sha);
  if (existsSync(dest) && existsSync(metaFile(root, sha))) return dest;
  // Why: A folder left by a half done removal would be taken for a whole snapshot by the rename below.
  rmSync(dest, { recursive: true, force: true });
  const tree = await c.json('GET', `/git/trees/${sha}?recursive=1`);
  if (tree.truncated) throw new GithubError('GITHUB_HTTP', 'the repository is too large to read without git');
  const paths = tree.tree.filter((e) => e.type !== 'tree').map((e) => e.path);
  const dirs = paths.filter((p) => p === 'worca-cc-plugin.json' || p.endsWith('/worca-cc-plugin.json'))
    .map((p) => (p === 'worca-cc-plugin.json' ? '' : p.slice(0, -'/worca-cc-plugin.json'.length)));
  mkdirSync(root, { recursive: true });
  const partial = join(root, `.partial-${randomBytes(4).toString('hex')}`);
  try {
    const r = await extractTarGz(await c.archive(sha), partial, {
      include: (p) => p === 'worca-cc-marketplace.json' || dirs.some((d) => d === '' || p === d || p.startsWith(`${d}/`)),
      limits: ARCHIVE_LIMITS,
    });
    const below = (why) => r.skipped.filter((s) => s.why === why).map((s) => s.path.slice(s.path.indexOf('/') + 1));
    const linksSkipped = below('windows-link');
    const linksEscaping = below('escaping-link');
    const tmpMeta = `${metaFile(root, sha)}.${randomBytes(4).toString('hex')}`;
    writeFileSync(tmpMeta, JSON.stringify({ paths, linksSkipped, linksEscaping }));
    renameSync(tmpMeta, metaFile(root, sha));
    try { renameSync(partial, dest); } catch (e) { if (!existsSync(dest)) throw e; rmSync(partial, { recursive: true, force: true }); }
  } catch (e) {
    rmSync(partial, { recursive: true, force: true });
    throw e?.code === 'TOO_LARGE' ? new GithubError('GITHUB_HTTP', 'the repository is too large to read without git') : e;
  }
  prune(root, sha);
  return dest;
}

export async function addPluginRepoHttps(repoUrl, { ref = null, onProgress = null } = {}) {
  const c = clientFor(repoUrl);
  let sha;
  if (ref) {
    const bad = () => new Error(`branch "${ref}" not found`);
    if (!BRANCH_RE.test(ref)) throw bad();
    sha = await resolveBranch(c, ref);
    if (!sha) throw bad();
  } else {
    sha = await resolveCommit(c, null);
  }
  const snap = await pluginSnapshot(repoUrl, sha);
  onProgress?.({ phase: 'reading', sha });
  const { paths } = snapshotMeta(repoUrl, sha);
  const readText = async (p) => {
    const f = nativeJoin(snap, p);
    if (lstatSync(f).isSymbolicLink()) throw new Error(`${p}: a symlink`);
    return readFile(f, 'utf8');
  };
  return { repoUrl, sha, ...(await discoverPlugins(paths, readText)) };
}

export async function inventoryHttps(repoUrl, sha, subdir) {
  const snap = await pluginSnapshot(repoUrl, sha);
  const tmp = await mkdtemp(join(tmpdir(), 'worca-cc-consent-'));
  try {
    const src = nativeJoin(snap, subdir);
    if (existsSync(src)) cpSync(src, tmp, { recursive: true, verbatimSymlinks: true });
    // Why: The snapshot keeps links that leave the plugin's folder but stay in the repository: drop them here.
    for (const rel of findEscapingSymlinks(tmp)) rmSync(join(tmp, rel), { force: true });
    const inv = buildInstallInventory(tmp);
    if (Array.isArray(inv.setupCommands)) {
      inv.setupCommands = inv.setupCommands.map((cmd) => String(cmd).split(tmp).join('<plugin-dir>'));
    }
    return inv;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export async function exportVersionHttps(name, sha, { repoUrl, subdir = '' } = {}) {
  const versionDir = pluginVersionDir(name, sha);
  githubPluginRepo(repoUrl);
  const snap = await pluginSnapshot(repoUrl, sha);
  rmSync(versionDir, { recursive: true, force: true });
  mkdirSync(versionDir, { recursive: true });
  try {
    const src = nativeJoin(snap, subdir);
    if (existsSync(src)) cpSync(src, versionDir, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  } catch (err) {
    rmSync(versionDir, { recursive: true, force: true });
    throw err;
  }
  const escaping = [];
  for (const rel of findEscapingSymlinks(versionDir)) {
    unlinkSync(join(versionDir, rel));
    escaping.push(rel);
  }
  const meta = snapshotMeta(repoUrl, basename(snap));
  for (const p of meta.linksEscaping) if (!subdir || p.startsWith(`${subdir}/`)) escaping.push(subdir ? p.slice(subdir.length + 1) : p);
  const warnings = escaping.sort().map((rel) => `removed symlink escaping the export dir: ${rel}`);
  if (process.platform === 'win32') {
    for (const p of meta.linksSkipped) {
      if (!subdir || p.startsWith(`${subdir}/`)) warnings.push(`skipped symlink ${subdir ? p.slice(subdir.length + 1) : p} (Windows)`);
    }
  }
  return { versionDir, warnings };
}

const readManifestRaw = (dir) => {
  const f = join(dir, 'worca-cc-plugin.json');
  try { return lstatSync(f).isSymbolicLink() ? null : JSON.parse(readFileSync(f, 'utf8')); } catch { return null; }
};

function commitSubject(message) {
  const lines = String(message ?? '').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const out = [];
  for (; i < lines.length && lines[i].trim(); i++) out.push(lines[i].trimEnd());
  return out.join(' ');
}

function treeEntries(dir) {
  const out = new Map();
  const walk = (abs, rel) => {
    let list;
    try { list = readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const a = join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) out.set(r, { mode: '120000', bytes: Buffer.from(readlinkSync(a)) });
      else if (e.isDirectory()) walk(a, r);
      else if (e.isFile()) out.set(r, { mode: statSync(a).mode & 0o111 ? '100755' : '100644', bytes: readFileSync(a) });
    }
  };
  walk(dir, '');
  return out;
}

// Why: Diffs of large files would block the whole server here: a worker makes them, with one time budget.
const REVIEW_DIFF_BUDGET_MS = 2_000;
let reviewBudgetMs = REVIEW_DIFF_BUDGET_MS;
const nextTurn = () => new Promise((r) => setImmediate(r));
let reviewYield = nextTurn;

function reviewDiffer() {
  let worker = null;
  return {
    diff(oldText, newText, timeout) {
      worker ??= new Worker(new URL('./diff-worker.mjs', import.meta.url));
      const w = worker;
      return new Promise((resolve, reject) => {
        const settle = (fn, v) => { w.off('message', onMessage).off('error', onError).off('exit', onExit); fn(v); };
        const onMessage = (hunk) => settle(resolve, hunk);
        const onError = (err) => settle(reject, err);
        const onExit = (code) => settle(reject, new Error(`the update review's diff worker exited (${code})`));
        w.on('message', onMessage).on('error', onError).on('exit', onExit);
        w.postMessage({ oldText, newText, options: { context: 3, maxEditLength: PATCH_MAX_EDIT_LENGTH, timeout } });
      });
    },
    close() { worker?.terminate().catch(() => {}); },
  };
}
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

async function treeChanges(pinRoot, candRoot, subdir) {
  const a = treeEntries(pinRoot);
  const b = treeEntries(candRoot);
  const prefix = subdir ? `${subdir}/` : '';
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
  const out = [];
  const deadline = Date.now() + reviewBudgetMs;
  const differ = reviewDiffer();
  try {
    for (const p of paths) {
      const x = a.get(p);
      const y = b.get(p);
      if (x && y && x.mode === y.mode && x.bytes.equals(y.bytes)) continue;
      const before = x?.bytes ?? Buffer.alloc(0);
      const after = y?.bytes ?? Buffer.alloc(0);
      const f = { filename: prefix + p, status: !x ? 'added' : !y ? 'removed' : 'modified', oldMode: x?.mode ?? null, newMode: y?.mode ?? null, before, after };
      if (isBinary(before) || isBinary(after)) {
        out.push({ ...f, binary: true, oldSize: before.length, newSize: after.length, additions: 0, deletions: 0, changes: 0 });
        continue;
      }
      const [oldText, newText] = [before.toString('utf8'), after.toString('utf8')];
      await reviewYield();
      const left = Math.min(PATCH_DIFF_TIMEOUT_MS, deadline - Date.now());
      const hunk = (left > 0 ? await differ.diff(oldText, newText, left) : null) ?? wholeFileHunk(oldText, newText);
      let additions = 0;
      let deletions = 0;
      for (const l of hunk) { if (l[0] === '+') additions++; else if (l[0] === '-') deletions++; }
      out.push({ ...f, additions, deletions, changes: additions + deletions, hunk });
    }
  } finally {
    differ.close();
  }
  return out;
}

async function scopeCommits(c, candidateSha, subdir, range) {
  if (!subdir || !range.length) return range;
  const inRange = new Set(range.map((x) => x.sha));
  const touched = new Set();
  for (let page = 1; page <= 3; page++) {
    const rows = await c.json('GET', `/commits?sha=${candidateSha}&path=${encodeURIComponent(subdir)}&per_page=100&page=${page}`);
    if (!Array.isArray(rows)) return range;
    const hits = rows.filter((r) => inRange.has(r?.sha));
    for (const r of hits) touched.add(r.sha);
    if (touched.size === inRange.size || rows.length < 100 || !hits.length) break;
  }
  return range.filter((x) => touched.has(x.sha));
}

export async function fetchCandidateHttps(name, { fullDiff = false } = {}) {
  const entry = pluginsLockToChange()[name];
  if (!entry || !entry.repo) throw new Error(`plugin "${name}" is not installed from a repo`);
  const c = clientFor(entry.repo);
  let candidateSha;
  if (entry.ref) {
    const bad = () => new Error(`branch "${entry.ref}" not found`);
    if (!BRANCH_RE.test(entry.ref)) throw bad();
    candidateSha = await resolveBranch(c, entry.ref);
    if (!candidateSha) throw bad();
  } else {
    candidateSha = await resolveCommit(c, null);
  }
  const pinnedSha = entry.pinnedSha;
  const subdir = entry.subdir || '';
  let commits = [];
  let diffstat = '';
  let diffFull = '';
  let manifestDelta = emptyManifestDelta();
  let candidateVersion = null;
  if (candidateSha !== pinnedSha) {
    let cmp = null;
    try { cmp = await c.json('GET', `/compare/${pinnedSha}...${candidateSha}`); } catch (err) { if (err.code !== 'GITHUB_NOT_FOUND') throw err; }
    const range = (cmp?.commits || []).slice().reverse().map((x) => ({ sha: x.sha, subject: commitSubject(x.commit?.message) }));
    commits = await scopeCommits(c, candidateSha, subdir, range);
    const pinRoot = nativeJoin(await pluginSnapshot(entry.repo, pinnedSha), subdir);
    const candRoot = nativeJoin(await pluginSnapshot(entry.repo, candidateSha), subdir);
    const manifestPath = subdir ? `${subdir}/worca-cc-plugin.json` : 'worca-cc-plugin.json';
    if (!snapshotMeta(entry.repo, candidateSha).paths.includes(manifestPath)) throw Object.assign(new Error(`plugin "${name}": ${subdir || 'the repository root'} has no worca-cc-plugin.json at ${candidateSha.slice(0, 7)}`), { code: 'BAD_REQUEST' });
    const scratch = mkdtempSync(join(tmpdir(), 'worca-cc-skills-'));
    try {
      const side = (src, name_) => {
        const d = join(scratch, name_);
        cpSync(src, d, { recursive: true, verbatimSymlinks: true });
        for (const rel of findEscapingSymlinks(d)) unlinkSync(join(d, rel));
        return d;
      };
      const candDir = side(candRoot, 'cand');
      const pinDir = side(pinRoot, 'pin');
      const changes = await treeChanges(pinRoot, candRoot, subdir);
      diffstat = formatDiffstat(changes).trim();
      diffFull = fullDiff ? formatPatch(changes) : '';
      const agents = subdir ? `${subdir}/agents/` : 'agents/';
      const metas = (status) => changes.filter((f) => f.status === status && f.filename.startsWith(agents) && f.filename.endsWith('.meta.json'));
      const gone = metas('removed');
      const newAgents = metas('added').filter((f) => !gone.some((g) => g.before.equals(f.after)))
        .map((f) => f.filename.split('/').pop().replace(/\.meta\.json$/, ''));
      const pin = readManifestRaw(pinDir);
      const cand = readManifestRaw(candDir);
      candidateVersion = manifestVersion(cand);
      const lifecycle = await mcpUpdatePreview(name, manifestMcp(pin), manifestMcp(cand), { pinDir, candDir });
      manifestDelta = assembleManifestDelta({ pin, cand, newAgents, lifecycle });
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }
  return finishPreview({ entry, pinnedSha, candidateSha, candidateVersion, commits, diffstat, diffFull, manifestDelta });
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Why: Unquoted, a line break in a file name could forge a row of the review, or an escape reach a terminal.
const C_ESCAPES = new Map([[0x07, 'a'], [0x08, 'b'], [0x09, 't'], [0x0a, 'n'], [0x0b, 'v'], [0x0c, 'f'], [0x0d, 'r'], [0x22, '"'], [0x5c, '\\']]);
function quotePath(name) {
  const bytes = Buffer.from(name);
  if (!bytes.some((b) => b < 0x20 || b >= 0x7f || C_ESCAPES.has(b))) return name;
  let out = '';
  for (const b of bytes) out += C_ESCAPES.has(b) ? `\\${C_ESCAPES.get(b)}` : b < 0x20 || b >= 0x7f ? `\\${b.toString(8).padStart(3, '0')}` : String.fromCharCode(b);
  return `"${out}"`;
}

export function formatDiffstat(files) {
  if (!files.length) return '';
  const names = files.map((f) => quotePath(f.filename));
  const w = Math.max(...names.map((n) => n.length));
  const cw = Math.max(...files.map((f) => (f.binary ? 3 : String(f.changes).length)));
  const max = Math.max(...files.map((f) => f.changes));
  const scale = max > 50 ? 50 / max : 1;
  const rows = files.map((f, i) => {
    if (f.binary) return ` ${names[i].padEnd(w)} | ${'Bin'.padStart(cw)} ${f.oldSize} -> ${f.newSize} bytes`;
    const bar = '+'.repeat(Math.round(f.additions * scale)) + '-'.repeat(Math.round(f.deletions * scale));
    return ` ${names[i].padEnd(w)} | ${String(f.changes).padStart(cw)}${f.changes ? ` ${bar}` : ''}`;
  });
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  let sum = ` ${plural(files.length, 'file changed', 'files changed')}`;
  if (add || !del) sum += `, ${plural(add, 'insertion(+)', 'insertions(+)')}`;
  if (del || !add) sum += `, ${plural(del, 'deletion(-)', 'deletions(-)')}`;
  return [...rows, sum].join('\n');
}

export function formatPatch(files) {
  const tab = (label) => (label.includes(' ') ? '\t' : '');
  return files.map((f) => {
    const [qa, qb] = [quotePath(`a/${f.filename}`), quotePath(`b/${f.filename}`)];
    const a = f.status === 'added' ? '/dev/null' : qa;
    const b = f.status === 'removed' ? '/dev/null' : qb;
    const head = [`diff --git ${qa} ${qb}`];
    if (f.status === 'added') head.push(`new file mode ${f.newMode}`);
    else if (f.status === 'removed') head.push(`deleted file mode ${f.oldMode}`);
    else if (f.oldMode !== f.newMode) head.push(`old mode ${f.oldMode}`, `new mode ${f.newMode}`);
    if (f.binary) return [...head, `Binary files ${a} and ${b} differ`].join('\n');
    if (!f.hunk?.length) return head.join('\n');
    return [...head, `--- ${a}${tab(a)}`, `+++ ${b}${tab(b)}`, ...f.hunk].join('\n');
  }).join('\n');
}

export const _testing = {
  setReviewBudget(ms) { reviewBudgetMs = ms ?? REVIEW_DIFF_BUDGET_MS; },
  setReviewYield(fn) { reviewYield = fn ?? nextTurn; },
};
