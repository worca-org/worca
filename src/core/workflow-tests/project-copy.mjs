import { randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { testCopiesRoot, testCopyDirFor, testCopyKeyOf, PROJECT_KEY_RE } from '../store.mjs';
import { uncommittedPatch } from '../git-info.mjs';
import { gitAvailable, GIT_MISSING } from '../git-available.mjs';
import { runGit, GIT_ENV_DROP } from '../git-run.mjs';
import { isSafeBranchName } from '../git-sync.mjs';
import { rmGuarded } from '../run-manifest.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { createKeyedQueue } from '../keyed-queue.mjs';
import { openFolder, removeFolderTree } from '../real-folder.mjs';
import { worktreeEntryOf } from '../git-pointer.mjs';
import { readRegularBytes, readRegularText } from '../regular-file.mjs';
import { getDb, prepare } from '../db.mjs';
import { testError, PIN_MAX_CHANGES } from './store.mjs';
import { lfsText, submodulesText, START_GONE_TEXT, CHANGES_TOO_BIG_TEXT } from '../../shared/workflow-tests/project-text.mjs';
import { ENDED, sqlStatuses } from '../../shared/run-status.mjs';
import { tryGitEnv, withSafeGitArgs } from './try-guard-env.mjs';

const GIT_TIMEOUT_MS = 10 * 60_000;
const firstLine = (s) => String(s || '').trim().split(/\r?\n/)[0].slice(0, 300) || 'git failed';
const WORCA_ID = Object.freeze({ GIT_AUTHOR_NAME: 'Worca', GIT_AUTHOR_EMAIL: 'worca@localhost', GIT_COMMITTER_NAME: 'Worca', GIT_COMMITTER_EMAIL: 'worca@localhost' });
const RM = Object.freeze({ recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES']);
const realpathNative = realpathSync.native;

async function git(cwd, args, { env = null, timeout = GIT_TIMEOUT_MS } = {}) {
  const e = { ...(env || process.env) };
  if (!env) for (const k of GIT_ENV_DROP) delete e[k];
  // Why: The caller removes or retries the folder next, so a stopped git must have closed by then.
  const r = await runGit(cwd, args, { timeout, fullEnv: e, maxBytes: 64 * 1024 * 1024, kill: 'close' });
  return r.truncated ? { ...r, ok: false, code: -1 } : r;
}

// Why: Without the ceiling, git in a copy with a broken .git acts on a repository around it.
function copyGit(dir, args, { env = null, timeout = GIT_TIMEOUT_MS } = {}) {
  if (gitSeam) { const r = gitSeam(dir, args, { timeout }); if (r) return Promise.resolve(r); }
  const e = { ...(env || process.env) };
  if (!env) for (const k of GIT_ENV_DROP) delete e[k];
  e.GIT_CEILING_DIRECTORIES = resolve(testCopiesRoot());
  // Why: Tries write this config: git here must run no program it names and must not get a sign-in token.
  return git(dir, withSafeGitArgs(args), { env: tryGitEnv({ env: e }), timeout });
}
let gitSeam = null;

const CONFIG_LOCKED = /Permission denied|could not lock config file|Unable to create '.*\.lock'|File exists/i;
async function retryLocked(dir, fn, attempts = 5) {
  for (let i = 1; ; i += 1) {
    const r = await fn();
    if (r.ok) {
      if (i > 1) console.warn(`workflow tests: .git/config was busy in ${dir}; written on attempt ${i}`);
      return r;
    }
    if (i >= attempts || !CONFIG_LOCKED.test(r.stderr)) return r;
    await new Promise((res) => setTimeout(res, 100 * i));
  }
}

const samePath = (a, b) => {
  const fold = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  if (fold(a) === fold(b)) return true;
  try { return fold(realpathNative(a)) === fold(realpathNative(b)); } catch { return false; }
};

// Why: A .git file can point at another repository, and Worca would then write there.
async function ownRepo(dir) {
  if (!existsSync(join(dir, '.git'))) return false;
  const r = await copyGit(dir, ['rev-parse', '--absolute-git-dir']);
  return r.ok && !!r.stdout.trim() && samePath(r.stdout.trim(), join(dir, '.git'));
}

const COPY_SETTINGS = Object.freeze([['core.longpaths', 'true'], ['gc.auto', '0'], ['maintenance.auto', 'false']]);
// Why: Without a new stamp, a result kept from the old copy would pass for one of the new copy.
export const COPY_STAMP_FILE = 'worca-copy-made';
export const beforeRoot = (home = worcaHome()) => join(home, 'workflow-tests', 'before');
const INIT_KEYS = Object.freeze(['core.repositoryformatversion', 'core.filemode', 'core.bare', 'core.logallrefupdates', 'core.symlinks',
  'core.ignorecase', 'core.precomposeunicode']);
// Why: Dropped, git takes a sha256 or reftable copy for a sha1 one and finds it broken.
const FORMAT_KEYS = Object.freeze({ 'extensions.objectformat': /^(sha1|sha256)$/i, 'extensions.refstorage': /^(files|reftable)$/i });

async function configEntries(at, file) {
  const r = await copyGit(at, ['config', '--file', file, '--list', '-z']);
  if (!r.ok) return null;
  return r.stdout.split('\0').filter(Boolean).map((e) => { const i = e.indexOf('\n'); return i < 0 ? [e.toLowerCase(), ''] : [e.slice(0, i).toLowerCase(), e.slice(i + 1)]; });
}

async function rmFileOrLink(p) {
  let st;
  try { st = await lstat(p); } catch { return; }
  if (st.isFile() || st.isSymbolicLink()) await rm(p, { force: true });
  else if (st.isDirectory()) { const why = await removeTree(p); if (why) throw new Error(why); }
}

// Why: A try can leave a link at hooks or worktrees: cleaning through it would delete files outside.
async function resetCopyConfig(dir, key) {
  const gitDir = join(dir, '.git');
  const probe = await mkdtemp(join(testCopiesRoot(), `.clone-cfg-${key}-`));
  try {
    const init = await copyGit(testCopiesRoot(), ['init', '-q', '--', probe]);
    const fresh = init.ok ? await configEntries(testCopiesRoot(), join(probe, '.git', 'config')) : null;
    const cur = await configEntries(dir, join(gitDir, 'config'));
    if (!fresh || !cur) throw testError(`Worca could not read the settings of its copy of the project: ${firstLine(init.stderr)}`, 'NOT_READY');
    const keep = new Map(fresh.filter(([k]) => INIT_KEYS.includes(k)));
    keep.set('core.bare', 'false');
    for (const [k, v] of cur) if (FORMAT_KEYS[k] && FORMAT_KEYS[k].test(v)) keep.set(k, v);
    if ([...keep.keys()].some((k) => FORMAT_KEYS[k])) keep.set('core.repositoryformatversion', '1');
    for (const [k, v] of COPY_SETTINGS) keep.set(k, v);
    const next = join(gitDir, `config.worca-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
    try {
      for (const [k, v] of keep) {
        const w = await retryLocked(dir, () => copyGit(dir, ['config', '--file', next, k, v]));
        if (!w.ok) throw testError(`Worca could not set up its copy of the project: ${firstLine(w.stderr)}`, 'NOT_READY');
      }
      await renameRetry(next, join(gitDir, 'config'));
    } finally { await rm(next, { force: true }).catch(() => {}); }
    await resetInfo(join(gitDir, 'info'), join(probe, '.git', 'info'));
  } finally { await removeTree(probe); }
  const rep = await copyGit(dir, ['for-each-ref', '--format=%(refname)', 'refs/replace/']);
  for (const ref of rep.stdout.split(/\r?\n/).filter((r) => r.startsWith('refs/replace/'))) await copyGit(dir, ['update-ref', '-d', ref]);
  await dissociate(dir);
  await rmFileOrLink(join(gitDir, 'config.worktree'));
  let names = [];
  // Why: A process a try left behind can put a link here again: files outside the copy would be deleted through it.
  if (await isRealDir(join(gitDir, 'worktrees'))) {
    try { names = (await readdir(join(gitDir, 'worktrees'), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch {}
  }
  for (const n of names) await rmFileOrLink(join(gitDir, 'worktrees', n, 'config.worktree'));
  const hooks = join(gitDir, 'hooks');
  let hst = null;
  try { hst = await lstat(hooks); } catch {}
  // Why: A try can leave a link here: emptied through it, a folder outside the copy would lose its files.
  if (hst && !hst.isDirectory()) { await rm(hooks, { force: true }); await mkdir(hooks); } else if (hst) {
    for (const e of await readdir(hooks)) if (!e.endsWith('.sample')) await rmFileOrLink(join(hooks, e));
  }
}

// Why: If the alternates go while objects are still borrowed, the copy is damaged for good.
async function dissociate(dir) {
  const alt = join(dir, '.git', 'objects', 'info', 'alternates');
  let st = null;
  try { st = await lstat(alt); } catch { return true; }
  if (!st.isFile()) { console.warn(`workflow tests: ${alt} is not a file; left in place`); return false; }
  const marker = join(dir, '.git', 'worca-repack-failed');
  let last = NaN;
  try { last = Date.parse((await readRegularText(marker)).trim()); } catch {}
  if (Number.isFinite(last) && Date.now() - last < REPACK_RETRY_MS) return false;
  const rp = await copyGit(dir, ['repack', '-a', '-d', '-q']);
  if (!rp.ok) {
    await writeFileAtomic(marker, new Date().toISOString()).catch(() => {});
    console.warn(`workflow tests: could not repack ${dir} (${firstLine(rp.stderr)}); it keeps borrowing objects (tried again in a day)`);
    return false;
  }
  await rm(marker, { force: true }).catch(() => {});
  const aside = `${alt}.worca-off`;
  await rename(alt, aside);
  if ((await copyGit(dir, ['fsck', '--connectivity-only', '--no-dangling', '--no-progress'])).ok) { await rm(aside, { force: true }); return true; }
  await rename(aside, alt);
  console.warn(`workflow tests: ${dir} still needs the objects it borrows; its alternates stay`);
  return false;
}

const REPACK_RETRY_MS = 24 * 60 * 60_000;
const isDamage = (stderr) => /missing (?:blob|tree|commit|tag) object|bad (?:[a-z]+ )?object/.test(String(stderr || ''));

async function commitWhole(dir, sha) {
  const r = await copyGit(dir, ['rev-list', '--objects', '--no-walk', '--missing=error', '--quiet', `${sha}^{commit}`, '--']);
  if (r.ok) return 'whole';
  return isDamage(r.stderr) ? 'damaged' : 'unknown';
}

// Why: stat follows a link a try's agent planted: the reset would then delete files outside the copy.
async function isRealDir(p) { try { return (await lstat(p)).isDirectory(); } catch { return false; } }

// Why: A link at .git/info leads out of the copy: cleaning through it would delete the files there.
async function resetInfo(info, probeInfo) {
  let st = null;
  try { st = await lstat(info); } catch {}
  if (st && !st.isDirectory()) { await rm(info, { force: true }); st = null; }
  if (!st) await mkdir(info, { recursive: true });
  const want = (await isRealDir(probeInfo)) ? (await readdir(probeInfo, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name) : [];
  for (const e of await readdir(info)) if (!want.includes(e)) await rmFileOrLink(join(info, e));
  for (const n of want) { await rmFileOrLink(join(info, n)); await writeFile(join(info, n), await readRegularBytes(join(probeInfo, n))); }
}

// Why: Busy on any doubt: a reset deletes the checkout of a try that still runs or is being checked.
function copyBusy(key) {
  if ((liveTries.get(key) || 0) > 0) return true;
  try {
    getDb();
    return !!prepare(`SELECT 1 FROM pipelines p WHERE p.project_key = ? AND p.is_test IS NOT NULL AND p.archived_at IS NULL
      AND (p.status IS NULL OR p.status NOT IN (${sqlStatuses([...ENDED, 'failed', 'interrupted'])})
        OR EXISTS (SELECT 1 FROM wf_test_tries t WHERE t.pipeline_id = p.id AND t.status = 'running')) LIMIT 1`).get(key);
  } catch { return true; }
}

const liveTries = new Map();
export function holdCopy(key) { liveTries.set(key, (liveTries.get(key) || 0) + 1); }
export function releaseCopy(key) {
  const n = (liveTries.get(key) || 0) - 1;
  if (n > 0) liveTries.set(key, n); else liveTries.delete(key);
}

const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const realOrNull = (p) => { try { return realpathNative(p); } catch { return null; } };
const within = (child, parent) => { const c = fold(child); const b = fold(parent); return c !== b && c.startsWith(b.endsWith(sep) ? b : b + sep); };

// Why: An agent can swap in a link at any moment: git or a plain rm by path would empty what it leads to.
const removeRunFolder = (dir) => {
  const runs = join(worcaHome(), 'runs');
  const real = realOrNull(runs);
  return removeFolderTree(real && within(dir, real) ? real : runs, dir);
};

function partsBelow(runs, dir) {
  const above = [];
  for (let up = dirname(dir); above[0] !== up; up = dirname(up)) above.unshift(up);
  const top = above.find((p) => { const real = realOrNull(p); return real && fold(real) === fold(runs); });
  return top ? relative(top, dir).split(sep) : null;
}

async function removeOwnCheckout(admin, dir) {
  const runs = realOrNull(join(worcaHome(), 'runs'));
  const parts = runs && partsBelow(runs, resolve(dir));
  const folder = parts && await openFolder(runs, parts);
  if (!folder) return;
  try { if (await worktreeEntryOf(folder) !== realpathNative(admin)) return; } finally { await folder.close(); }
  await removeFolderTree(runs, join(runs, ...parts));
}

async function clearCheckouts(dir) {
  const wts = join(dir, '.git', 'worktrees');
  let st = null;
  try { st = await lstat(wts); } catch { return; }
  if (!st.isDirectory()) { await rm(wts, { force: true }); return; }
  let entries = [];
  try { entries = (await readdir(wts, { withFileTypes: true })).filter((e) => e.isDirectory()); } catch { entries = []; }
  for (const e of entries) {
    const admin = join(wts, e.name);
    await rmFileOrLink(join(admin, 'locked'));
    let wt = null;
    try {
      const raw = (await readRegularText(join(admin, 'gitdir'))).trim();
      wt = raw ? dirname(isAbsolute(raw) ? raw : resolve(admin, raw)) : null;
    } catch { wt = null; }
    const seen = wt && realOrNull(wt);
    if (seen) await removeOwnCheckout(admin, wt).catch(() => {});
    if (!wt || seen) {
      const why = await removeTree(admin);
      if (why) console.warn(`workflow tests: could not drop the checkout registration ${admin}: ${why}`);
    }
  }
  await copyGit(dir, ['worktree', 'prune']);
}

async function restoreAsideAlternates(dir) {
  const alt = join(dir, '.git', 'objects', 'info', 'alternates');
  if (existsSync(alt) || !existsSync(`${alt}.worca-off`)) return;
  await rename(`${alt}.worca-off`, alt).catch((e) => console.warn(`workflow tests: could not put back ${alt}: ${e.message}`));
}

const notACopy = (dir) => `${dir} is not a usable copy of the project (no git repository of its own): skipped`;

const copyLocks = createKeyedQueue();
// Why: Not re-entrant: a call for the same key from inside `fn` waits for itself forever.
export function withKeyLock(key, fn) { return copyLocks.run(key, fn); }

// Why: Windows keeps a folder locked for a moment after git is done, so a plain rename fails.
async function renameRetry(from, to, attempts = 10) {
  for (let i = 1; ; i += 1) {
    try { await rename(from, to); return; }
    catch (e) {
      if (i >= attempts || !RETRY_CODES.has(e && e.code)) throw e;
      await new Promise((r) => setTimeout(r, 100 * i));
    }
  }
}

async function ensureTestCopyLocked(key, { projectDir, reset = true }) {
  // Why: Without git every copy reads as broken: a good one, with its pinned starts, would be removed here.
  if (!gitAvailable()) throw testError(`Worca could not set up its copy of the project: ${GIT_MISSING.message}`, 'NOT_READY');
  const dir = testCopyDirFor(key);
  const setUp = async (at, steps) => {
    for (const args of steps) {
      const r = await copyGit(at, args);
      if (!r.ok) throw testError(`Worca could not set up its copy of the project: ${firstLine(r.stderr)}`, 'NOT_READY');
    }
  };
  if (await ownRepo(dir)) {
    try {
      await restoreAsideAlternates(dir);
      const rem = await copyGit(dir, ['remote']);
      if (!rem.ok) throw testError(`Worca could not read its copy of the project: ${firstLine(rem.stderr)}`, 'NOT_READY');
      const remotes = rem.stdout.split(/\r?\n/).map((n) => n.trim()).filter(Boolean);
      const cur = await configEntries(dir, join(dir, '.git', 'config'));
      const differs = ([k, v]) => {
        if (!cur) return true;
        const vals = cur.filter(([ck]) => ck === k).map(([, cv]) => cv);
        return vals.length !== 1 || vals[0] !== v;
      };
      for (const args of [...remotes.map((n) => ['remote', 'remove', '--', n]), ...COPY_SETTINGS.filter(differs).map(([k, v]) => ['config', k, v])]) {
        const r = await retryLocked(dir, () => copyGit(dir, args));
        if (!r.ok) throw testError(`Worca could not set up its copy of the project: ${firstLine(r.stderr)}`, 'NOT_READY');
      }
      if (reset && !copyBusy(key)) {
        await clearCheckouts(dir);
        await resetCopyConfig(dir, key);
      }
    } catch (e) { throw e.code === 'NOT_READY' ? e : testError(`Worca could not set up its copy of the project: ${e.message}`, 'NOT_READY'); }
    return { dir, created: false };
  }
  if (existsSync(dir) && copyBusy(key)) {
    throw testError("Worca cannot read its copy of the project while a test of this project is running. Try again once it has finished.", 'NOT_READY');
  }
  try { await removeCopyFolder(dir); }
  catch (e) { throw testError(`Worca could not remove its broken copy of the project: ${e.message}`, 'NOT_READY'); }
  await mkdir(testCopiesRoot(), { recursive: true });
  // Why: A crash during the clone must leave no half-made copy in place, so it is made beside it.
  const tmp = await mkdtemp(join(testCopiesRoot(), `.clone-${key}-`));
  try {
    const c = await copyGit(testCopiesRoot(), ['clone', '--quiet', '--local', '--dissociate', '--no-checkout', '--no-tags', '--', resolve(projectDir), tmp]);
    if (!c.ok) throw testError(`Worca could not copy the project: ${firstLine(c.stderr)}`, 'NOT_READY');
    await setUp(tmp, [['remote', 'remove', 'origin']]);
    await resetCopyConfig(tmp, key);
    await writeFile(join(tmp, '.git', COPY_STAMP_FILE), `${new Date().toISOString()} ${randomBytes(6).toString('hex')}
`, 'utf8');
    await renameRetry(tmp, dir);
  } catch (e) {
    await rm(tmp, RM).catch(() => {});
    throw e.code === 'NOT_READY' ? e : testError(`Worca could not set up its copy of the project: ${e.message}`, 'NOT_READY');
  }
  return { dir, created: true };
}

export function ensureTestCopy(key, { projectDir }) {
  return withKeyLock(key, () => ensureTestCopyLocked(key, { projectDir }));
}

export async function projectUnsupported({ projectDir, sha }) {
  const unreadable = (r) => testError(`Worca could not read the project: ${firstLine(r.stderr)}`, 'NOT_READY');
  const m = await git(projectDir, ['ls-tree', '--name-only', sha, '--', '.gitmodules']);
  if (!m.ok) throw unreadable(m);
  if (m.stdout.trim()) return 'submodules';
  const g = await git(projectDir, ['grep', '-q', '-I', '-E', '-e', '^[^#]*filter=lfs', sha, '--', '.gitattributes', '*/.gitattributes']);
  if (g.code === 0) return 'lfs';
  if (g.code === 1) return null;
  throw unreadable(g);
}

async function startRefName(projectDir, name) {
  for (const full of [`refs/heads/${name}`, `refs/remotes/${name}`]) {
    if ((await git(projectDir, ['rev-parse', '--verify', '--quiet', `${full}^{commit}`])).ok) return full;
  }
  return null;
}

async function resolveStart(projectDir, { ref, sha }) {
  const current = (await git(projectDir, ['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim() || null;
  if (sha) {
    const v = await git(projectDir, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
    if (!v.ok) throw testError(START_GONE_TEXT, 'NOT_READY');
    return { commit: v.stdout.trim(), startRef: ref ?? null, current };
  }
  const startRef = ref ?? current;
  const full = startRef ? await startRefName(projectDir, startRef) : 'HEAD';
  const v = full ? await git(projectDir, ['rev-parse', '--verify', '--quiet', `${full}^{commit}`]) : { ok: false };
  if (!v.ok) throw testError(startRef ? `the branch ${startRef} is not in the project` : 'the project has no commit yet', 'BAD_REQUEST');
  return { commit: v.stdout.trim(), startRef, current };
}

async function readChanges(projectDir, base) {
  const tmp = await mkdtemp(join(tmpdir(), 'worca-wft-changes-'));
  try {
    const r = await uncommittedPatch(projectDir, { base, outFile: join(tmp, 'changes.patch'), scratchObjects: true });
    if (!r.ok) throw testError(`Worca could not read your changes that are not committed: ${r.message}`, 'BAD_REQUEST');
    if (!r.file) return null;
    if (r.bytes > PIN_MAX_CHANGES) throw testError(CHANGES_TOO_BIG_TEXT, 'BAD_REQUEST');
    return await readRegularBytes(r.file);
  } finally { await rm(tmp, RM).catch(() => {}); }
}

async function fetchInto(dir, projectDir, sha) {
  if ((await copyGit(dir, ['cat-file', '-e', `${sha}^{commit}`])).ok) return;
  const f = await copyGit(dir, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', resolve(projectDir), sha]);
  if (!f.ok) throw testError(START_GONE_TEXT, 'NOT_READY');
}

async function commitChanges(dir, base, patch, at) {
  const tmp = await mkdtemp(join(tmpdir(), 'worca-wft-start-'));
  try {
    const env = { ...process.env, ...WORCA_ID, GIT_INDEX_FILE: join(tmp, 'index'), GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
    for (const k of GIT_ENV_DROP) if (k !== 'GIT_INDEX_FILE') delete env[k];
    env.GIT_CEILING_DIRECTORIES = resolve(testCopiesRoot());
    const file = join(tmp, 'changes.patch');
    await writeFile(file, patch);
    for (const args of [['read-tree', base], ['apply', '--cached', '--binary', '--whitespace=nowarn', file]]) {
      const r = await copyGit(dir, args, { env });
      if (!r.ok) throw testError(`Worca could not apply your changes that are not committed: ${firstLine(r.stderr)}`, 'BAD_REQUEST');
    }
    const w = await copyGit(dir, ['write-tree'], { env });
    const tree = w.stdout.trim();
    if (!w.ok || !tree) throw testError(`Worca could not make the start point: ${firstLine(w.stderr)}`, 'NOT_READY');
    const c = await copyGit(dir, ['commit-tree', '--no-gpg-sign', tree, '-p', base, '-m', 'Worca test start: changes that were not committed yet'], { env });
    if (!c.ok || !c.stdout.trim()) throw testError(`Worca could not make the start point: ${firstLine(c.stderr)}`, 'NOT_READY');
    return c.stdout.trim();
  } finally { await rm(tmp, RM).catch(() => {}); }
}

async function pinRef(dir, sha) {
  const r = await copyGit(dir, ['update-ref', `refs/worca-tests/${sha}`, sha]);
  if (!r.ok) throw testError(`Worca could not keep the start point in its copy of the project: ${firstLine(r.stderr)}`, 'NOT_READY');
  subjects.delete(subjectKey(dir, sha));
}

export async function pinStart({ key, name = key, projectDir, ref = null, sha = null, includeChanges = false } = {}) {
  if (ref != null && !isSafeBranchName(ref)) throw testError('pick a branch of the project', 'BAD_REQUEST');
  const { commit, startRef, current } = await resolveStart(projectDir, { ref, sha });
  const why = await projectUnsupported({ projectDir, sha: commit });
  if (why) throw testError(why === 'lfs' ? lfsText(name) : submodulesText(name), 'NOT_READY');
  const shown = await git(projectDir, ['show', '-s', '--format=%cI', commit]);
  const at = Date.parse(shown.stdout.trim());
  if (!shown.ok || !Number.isFinite(at)) throw testError(`Worca could not read the start point: ${firstLine(shown.stderr)}`, 'NOT_READY');
  const startAt = new Date(at).toISOString();
  let changes = null;
  if (includeChanges) {
    if (sha || !startRef || startRef !== current) throw testError('uncommitted changes can be kept only for the branch your project folder is on', 'BAD_REQUEST');
    changes = await readChanges(projectDir, commit);
  }
  return withKeyLock(key, async () => {
    const { dir } = await ensureTestCopyLocked(key, { projectDir, reset: false });
    await fetchInto(dir, projectDir, commit);
    const startCommit = changes ? await commitChanges(dir, commit, changes, startAt) : commit;
    await pinRef(dir, commit);
    if (startCommit !== commit) await pinRef(dir, startCommit);
    return { key, name, startSha: commit, startRef, startAt, startCommit, changes, setupCmd: null };
  });
}

export async function ensureStartCommit({ key, projectDir, project, changes = null }) {
  return withKeyLock(key, async () => {
    let { dir } = await ensureTestCopyLocked(key, { projectDir });
    // Why: Not while a test runs: making the copy again takes it away from the tries that still use it.
    let have = (await copyGit(dir, ['cat-file', '-e', `${project.startCommit}^{commit}`])).ok;
    if (have) {
      const whole = await commitWhole(dir, project.startCommit);
      if (whole === 'unknown') console.warn(`workflow tests: could not check the start commit in ${dir}; going on`);
      if (whole === 'damaged') {
        if (copyBusy(key)) throw testError("Worca's copy of the project is damaged. It is made again once no test of this project is running.", 'NOT_READY');
        dir = await remakeCopy(key, dir, projectDir);
        have = (await copyGit(dir, ['cat-file', '-e', `${project.startCommit}^{commit}`])).ok;
      }
    }
    if (!have) {
      await fetchInto(dir, projectDir, project.startSha);
      const again = changes ? await commitChanges(dir, project.startSha, changes, project.startAt) : project.startSha;
      if (again !== project.startCommit) throw testError(START_GONE_TEXT, 'NOT_READY');
    }
    if (project.startSha && project.startSha !== project.startCommit) await pinRef(dir, project.startSha);
    await pinRef(dir, project.startCommit);
    // Why: Held inside the lock: held later, another try's start could reset the copy under this one.
    holdCopy(key);
    return { copyDir: dir, startCommit: project.startCommit };
  });
}

async function remakeCopy(key, dir, projectDir) {
  const aside = await mkdtemp(join(testCopiesRoot(), `.clone-old-${key}-`));
  await removeCopyFolder(aside);
  try { await renameRetry(dir, aside); }
  catch (e) { throw testError(`Worca could not set aside its damaged copy of the project: ${e.message}`, 'NOT_READY'); }
  const pins = (await copyGit(aside, ['for-each-ref', '--format=%(objectname)', 'refs/worca-tests/'])).stdout.split(/\r?\n/).filter(Boolean);
  const keep = [];
  for (const sha of new Set(pins)) if ((await commitWhole(aside, sha)) === 'whole') keep.push(sha);
  let fresh;
  try { ({ dir: fresh } = await ensureTestCopyLocked(key, { projectDir })); }
  catch (e) {
    if (!existsSync(dir)) await renameRetry(aside, dir).catch((e2) => console.warn(`workflow tests: could not put back ${dir}: ${e2.message}`));
    throw e;
  }
  try {
    for (const sha of keep) {
      if (!(await copyGit(fresh, ['cat-file', '-e', `${sha}^{commit}`])).ok) {
        await copyGit(fresh, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', aside, sha]);
      }
      if ((await copyGit(fresh, ['cat-file', '-e', `${sha}^{commit}`])).ok) await pinRef(fresh, sha);
    }
    return fresh;
  } finally {
    const why = await removeTree(aside);
    if (why) console.warn(`workflow tests: could not remove the damaged copy set aside at ${aside}: ${why}`);
  }
}

export async function behindCount({ projectDir, startSha, startRef }) {
  if (!startRef || !projectDir || !existsSync(projectDir) || !isSafeBranchName(startRef)) return null;
  const full = await startRefName(projectDir, startRef);
  if (!full) return null;
  const r = await git(projectDir, ['rev-list', '--count', `${startSha}..${full}`]);
  return r.ok ? Number(r.stdout.trim()) || 0 : null;
}

export async function treeBytes({ projectDir, sha }) {
  const r = await git(projectDir, ['ls-tree', '-r', '-l', '-z', sha]);
  if (!r.ok) return null;
  let n = 0;
  for (const entry of r.stdout.split('\0')) {
    const m = /^\d+ blob [0-9a-f]+ +(\d+)\t/.exec(entry);
    if (m) n += Number(m[1]);
  }
  return n;
}

export async function freeDiskBytes(dir = worcaHome()) {
  try {
    await mkdir(dir, { recursive: true });
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch { return null; }
}

export async function dirBytes(dir, { maxEntries = 300_000 } = {}) {
  let bytes = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let names;
    try { names = await readdir(d); } catch { continue; }
    for (const name of names) {
      seen += 1;
      if (seen > maxEntries) return null;
      const p = join(d, name);
      let st;
      try { st = await lstat(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(p); else bytes += st.size;
    }
  }
  return bytes;
}

export async function listBranches(projectDir, { max = 50 } = {}) {
  const current = (await git(projectDir, ['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim() || null;
  const r = await git(projectDir, ['for-each-ref', '--sort=-committerdate', `--count=${max}`,
    '--format=%(refname:short)%00%(objectname)%00%(committerdate:iso-strict)%00%(contents:subject)', 'refs/heads']);
  if (!r.ok) return [];
  const out = r.stdout.split('\n').filter(Boolean).map((line) => {
    const [name, sha, at, subject] = line.split('\0');
    return { name, sha, at: new Date(at).toISOString(), subject: subject || null, current: name === current };
  });
  return out.sort((x, y) => Number(y.current) - Number(x.current));
}

const removeCopyFolder = (dir) => removeFolderTree(testCopiesRoot(), dir);

export async function removeTree(dir, { rmImpl = removeCopyFolder, attempts = 5, waitMs = 500 } = {}) {
  for (let i = 1; ; i += 1) {
    try { await rmImpl(dir, RM); return null; }
    catch (e) {
      if (i >= attempts || !RETRY_CODES.has(e && e.code)) return e && e.message ? e.message : String(e);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

export async function removeTryCheckout({ copyDir, worktreeDir = null, branch = null, runRoot = null, pipelineId = null, rmImpl } = {}) {
  const errors = [];
  if (worktreeDir && existsSync(worktreeDir) && !insideRunFolder(worktreeDir, pipelineId)) {
    errors.push(`Worca did not remove ${worktreeDir}: it is outside the try's run folder`);
    worktreeDir = null;
  }
  if (worktreeDir && existsSync(worktreeDir)) {
    const e = await removeTree(worktreeDir, { rmImpl: rmImpl || removeRunFolder });
    if (e) errors.push(e);
  }
  const inCopy = async () => {
    if (!(await ownRepo(copyDir))) { errors.push(notACopy(copyDir)); return; }
    await copyGit(copyDir, ['worktree', 'prune']);
    if (branch && /^[^-]/.test(branch)) {
      // Why: update-ref also deletes a branch that a checkout uses, so without the listing nothing may go.
      const wl = await copyGit(copyDir, ['worktree', 'list', '--porcelain']);
      const user = wl.ok ? checkoutOf(wl.stdout, branch) : null;
      const d = !wl.ok ? wl : user ? { ok: false, stderr: `cannot delete branch '${branch}' used by worktree at '${user}'` }
        : await copyGit(copyDir, ['update-ref', '-d', `refs/heads/${branch}`]);
      if (!d.ok) errors.push(`Worca could not delete the branch ${branch} in its copy of the project: ${firstLine(d.stderr)}`);
    }
  };
  if (copyDir && existsSync(copyDir)) {
    const key = testCopyKeyOf(copyDir);
    if (key) await withKeyLock(key, inCopy);
    // Why: Not one of Worca's copies: git here would change a repository of the person.
    else errors.push(notACopy(copyDir));
  }
  if (runRoot && pipelineId && existsSync(runRoot)) {
    const r = await rmGuarded(runRoot, { worcaHome: worcaHome(), pipelineId });
    if (!r.removed && existsSync(runRoot)) errors.push(r.reason || 'the run folder stayed');
  }
  return { removed: !errors.length, error: errors[0] || null };
}

function checkoutOf(porcelain, branch) {
  let at = null;
  for (const line of String(porcelain || '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) at = line.slice('worktree '.length);
    else if (line === `branch refs/heads/${branch}`) return at || '?';
  }
  return null;
}

function insideRunFolder(dir, pipelineId) {
  const runs = join(worcaHome(), 'runs');
  if (pipelineId != null && !/^[A-Za-z0-9._-]+$/.test(String(pipelineId))) return false;
  const base = pipelineId ? join(runs, String(pipelineId)) : runs;
  const realDir = realOrNull(dir);
  const realBase = realOrNull(base);
  if (realDir && realBase) return within(realDir, realBase);
  return within(resolve(dir), resolve(base));
}

// Why: Only at boot: this also deletes a clone that a start is making right now.
export async function sweepTestCopies({ log = () => {} } = {}) {
  const out = { copies: 0, branches: 0 };
  let entries = [];
  try { entries = (await readdir(testCopiesRoot(), { withFileTypes: true })).filter((e) => e.isDirectory()); }
  catch { return out; }
  for (const e of entries.filter((x) => x.name.startsWith('.clone-'))) {
    const why = await removeTree(join(testCopiesRoot(), e.name));
    if (why) log('warn', `workflow tests: could not remove the half made copy ${e.name}: ${why}`);
    else log('info', `workflow tests: removed the half made copy ${e.name}`);
  }
  const names = entries.filter((e) => PROJECT_KEY_RE.test(e.name)).map((e) => e.name);
  for (const name of names) {
    const dir = join(testCopiesRoot(), name);
    await withKeyLock(name, async () => {
      if (!(await ownRepo(dir))) { log('warn', `workflow tests: ${notACopy(dir)}`); return; }
      out.copies += 1;
      // Why: Another Worca on this home may be running a try: its checkout would be deleted.
      if (!copyBusy(name)) await clearCheckouts(dir); else await copyGit(dir, ['worktree', 'prune']);
      const held = new Set((await copyGit(dir, ['worktree', 'list', '--porcelain'])).stdout.split('\n')
        .filter((l) => l.startsWith('branch refs/heads/')).map((l) => l.slice('branch refs/heads/'.length)));
      const r = await copyGit(dir, ['for-each-ref', '--format=%(refname)', 'refs/heads/worca-cc/']);
      for (const ref of r.stdout.split(/\r?\n/).filter((x) => x.startsWith('refs/heads/'))) {
        const b = ref.slice('refs/heads/'.length);
        if (held.has(b)) continue;
        if ((await copyGit(dir, ['update-ref', '-d', ref])).ok) out.branches += 1;
        else log('warn', `workflow tests: could not delete the leftover branch ${b} in ${dir}`);
      }
    });
  }
  if (out.branches) log('info', `workflow tests: removed ${out.branches} leftover try branch(es) in ${out.copies} copy(ies) of a project`);
  return out;
}

export async function headOf(projectDir) {
  const sha = (await git(projectDir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).stdout.trim();
  if (!sha) return null;
  const branch = (await git(projectDir, ['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim() || null;
  return { branch, sha, at: await commitDate(projectDir, sha), subject: await commitSubject(projectDir, sha) };
}

// Why: Unchecked, git show takes an id that starts with a dash as an option, and --output writes a file.
const isSha = (sha) => typeof sha === 'string' && /^[0-9a-f]{7,64}$/i.test(sha);

export async function commitExists(projectDir, sha) {
  return isSha(sha) && (await git(projectDir, ['cat-file', '-e', `${sha}^{commit}`])).ok;
}

export async function remoteUrl(projectDir, name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name)) return null;
  const r = await git(projectDir, ['remote', 'get-url', name]);
  return r.ok ? r.stdout.trim().split(/\r?\n/)[0] || null : null;
}

export function commitSubject(projectDir, sha) {
  return subjectOf(projectDir, sha, git);
}

export function copySubject(key, sha) {
  if (!PROJECT_KEY_RE.test(String(key ?? '')) || !isSha(sha)) return Promise.resolve(null);
  const dir = testCopyDirFor(key);
  return existsSync(join(dir, '.git')) ? subjectOf(dir, sha, copyGit) : Promise.resolve(null);
}

const SUBJECT_TIMEOUT_MS = 3_000;
const SUBJECTS_MAX = 500;
const SUBJECT_MISS_MS = 30_000;
const subjects = new Map();
const subjectKey = (dir, sha) => `${resolve(dir)}\0${String(sha).toLowerCase()}`;
function subjectOf(dir, sha, run) {
  if (!isSha(sha)) return Promise.resolve(null);
  const k = subjectKey(dir, sha);
  const hit = subjects.get(k);
  if (hit && (hit.kept || Date.now() - hit.at < SUBJECT_MISS_MS)) { subjects.delete(k); subjects.set(k, hit); return hit.p; }
  const entry = { at: Date.now(), kept: false, p: null };
  entry.p = run(dir, ['show', '-s', '--format=%s', sha], { timeout: SUBJECT_TIMEOUT_MS }).then((r) => {
    const s = r.ok && r.stdout.trim() ? r.stdout.trim().split(/\r?\n/)[0].slice(0, 200) : null;
    entry.kept = s !== null;
    return s;
  }, () => null);
  subjects.set(k, entry);
  while (subjects.size > SUBJECTS_MAX) subjects.delete(subjects.keys().next().value);
  return entry.p;
}

export async function commitDate(projectDir, sha) {
  if (!isSha(sha)) return null;
  const r = await git(projectDir, ['show', '-s', '--format=%cI', sha]);
  const d = r.ok ? Date.parse(r.stdout.trim()) : NaN;
  return Number.isFinite(d) ? new Date(d).toISOString() : null;
}

export async function copyStamp(key) {
  try { return (await readRegularText(join(testCopyDirFor(key), '.git', COPY_STAMP_FILE))).trim() || 'none'; } catch { return 'none'; }
}

function beforeGit(cwd, args) {
  const e = { ...process.env };
  for (const k of GIT_ENV_DROP) delete e[k];
  e.GIT_CEILING_DIRECTORIES = resolve(beforeRoot());
  return git(cwd, withSafeGitArgs(args), { env: tryGitEnv({ env: e }) });
}

export async function cloneForBefore({ key, startCommit, dir }) {
  const copyDir = testCopyDirFor(key);
  const fail = (r) => testError(`Worca could not copy the project to run the command before the change: ${firstLine(r.stderr)}`, 'NOT_READY');
  if (!isSha(startCommit)) throw fail({ stderr: 'the start commit is not a commit id' });
  await mkdir(beforeRoot(), { recursive: true });
  const c = await withKeyLock(key, () => beforeGit(beforeRoot(), ['clone', '--quiet', '--local', '--no-checkout', '--no-tags', '--', copyDir, dir]));
  if (!c.ok) throw fail(c);
  for (const args of [['remote', 'remove', 'origin'], ['config', 'core.longpaths', 'true'], ['config', 'gc.auto', '0'], ['config', 'maintenance.auto', 'false']]) {
    const r = await beforeGit(dir, args);
    if (!r.ok) throw fail(r);
  }
  let co = await beforeGit(dir, ['checkout', '--quiet', '--detach', startCommit]);
  if (!co.ok) {
    const f = await beforeGit(dir, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', copyDir, startCommit]);
    if (!f.ok) throw fail(f);
    co = await beforeGit(dir, ['checkout', '--quiet', '--detach', startCommit]);
    if (!co.ok) throw fail(co);
  }
}

export const _testing = Object.freeze({
  commitWhole, copyBusy, isDamage, remakeCopy,
  seamGit(fn) { gitSeam = fn; return () => { gitSeam = null; }; },
  SUBJECTS_MAX, clearSubjects: () => subjects.clear(), subjectsSize: () => subjects.size,
});
