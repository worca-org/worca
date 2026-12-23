// src/core/ask/worktrees.mjs
// Per-thread detached git worktrees of the Ask Worca chat
// (ask-worca-worktrees-design.md §3-§5): registry rows in ask_worktrees,
// checkouts under <worcaHome>/ask/<threadId>/wt/<wtId>. Git mechanics come from
// ../worktree.mjs (DB-free primitives); this module owns rows, paths, caps and
// the sweep. Synchronous DB via getDb()/prepare() — the store.mjs conventions;
// ids are shape-checked before they reach any path (the store.mjs doctrine:
// these paths feed recursive removes).
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve as resolvePath, sep } from 'node:path';
import { getDb, prepare } from '../db.mjs';
import { listProjects } from '../projects.mjs';
import { readStoreMeta, findPipelineRowById } from '../artifacts.mjs';
import { branchExists } from '../git-info.mjs';
import { liveFeature } from '../workspace-prs.mjs';
import { createDetachedWorktree, removeWorktree, worktreeHead, isValidSourceRef, runGitCapture } from '../worktree.mjs';
import { resolveSourceRef, fetchRemote, INTERACTIVE_TTL_MS } from '../git-sync.mjs';
import { effectiveSyncSettings } from '../project-sync.mjs';
import { ASK_ID_RE, askRoot } from './store.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { isNoProjectKey } from '../store.mjs';
import { noProjectRunText } from './scope.mjs';

export const WT_ID_RE = /^wt_[0-9a-f]{8}$/;
// The shared ASK_ID_RE (store.mjs) is the loose /^[a-z]+_[0-9a-f]{8}$/; a thread
// id that becomes a filesystem path is re-checked here against the strict
// ask_-anchored form (matches askWorktreeAllowRules), so a `wt_…`/other-prefix id
// can never reach a path.
const ASK_THREAD_RE = /^ask_[0-9a-f]{8}$/;

export class AskWorktreeError extends Error {
  constructor(message) { super(message); this.name = 'AskWorktreeError'; }
}

const newWtId = () => `wt_${randomBytes(4).toString('hex')}`;
const now = () => new Date().toISOString();
const parse = (v, fallback) => { if (v == null) return fallback; try { return JSON.parse(v); } catch { return fallback; } };

/**
 * `<askRoot>/<threadId>/wt` — refuses a thread id the store never minted, and
 * REALPATHS the dir once it exists. openAskWorktree stores a realpath'd
 * worktree_dir (git emits realpaths; the base is realpath'd), so without this
 * every later `worktreeDirFor`/lookup would MISS on a symlinked home (macOS
 * `/var` -> `/private/var`, any home on a symlinked mount).
 */
export function worktreesDir(threadId) {
  if (typeof threadId !== 'string' || !ASK_THREAD_RE.test(threadId)) {
    throw new Error('worktreesDir: refusing a thread id the store never minted');
  }
  const dir = join(askRoot(), threadId, 'wt');
  try { return realpathSync(dir); } catch { return dir; }   // realpath'd once it exists
}

/** `<askRoot>/<threadId>/wt/<wtId>` — both ids shape-checked. */
export function worktreeDirFor(threadId, wtId) {
  if (typeof wtId !== 'string' || !WT_ID_RE.test(wtId)) {
    throw new Error('worktreeDirFor: refusing a worktree id the store never minted');
  }
  return join(worktreesDir(threadId), wtId);
}

function rowToWorktree(r) {
  return {
    worktreeId: r.id, threadId: r.thread_id, projectKey: r.project_key,
    projectDir: r.project_dir, ref: r.ref, commit: r.resolved_commit,
    runId: r.run_id ?? null, path: r.worktree_dir,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export function listAskWorktrees(threadId) {
  getDb();
  return prepare('SELECT * FROM ask_worktrees WHERE thread_id = ? ORDER BY created_at, id')
    .all(threadId).map(rowToWorktree);
}

export function getAskWorktree(threadId, wtId) {
  getDb();
  const r = prepare('SELECT * FROM ask_worktrees WHERE thread_id = ? AND id = ?').get(threadId, wtId);
  return r ? rowToWorktree(r) : null;
}

/** (projectKey, ref) directly, or runId → the record's feature branch;
 *  workspace records need projectKey to pick the member (§5 steps 1-3). */
async function resolveTarget({ projectKey, ref, runId }) {
  if (runId) {
    const row = findPipelineRowById(runId);
    if (!row) throw new AskWorktreeError(`run not found: ${runId}`);
    if (isNoProjectKey(row.project_key)) throw new AskWorktreeError(noProjectRunText(row.id));   // SEAMS S35: no branch to check out
    // Workflow tests 3a (final review round 2): a try's branch lives only in Worca's copy; never the person's folder.
    if (row.is_test) throw new AskWorktreeError(`run ${row.id} is a workflow-test try: its branch stays in Worca's copy of the project`);
    const isWs = row.target === 'workspace' || !!row.workspace_key;
    if (isWs) {
      const meta = parse(row.workspace_meta, {}) || {};
      const members = Array.isArray(meta.projects) ? meta.projects : [];
      if (!projectKey) {
        throw new AskWorktreeError(`run ${runId} is a workspace run; pass projectKey to pick the member (one of: ${members.map((m) => m.projectKey).join(', ') || 'none'})`);
      }
      const member = members.find((m) => m.projectKey === projectKey);
      const b = (meta.branches || {})[projectKey];
      if (!member || !b || !liveFeature(b)) throw new AskWorktreeError(`run ${runId} has no member ${projectKey} with a feature branch`);
      if (!(await branchExists(member.projectDir, b.feature))) {
        throw new AskWorktreeError(`branch ${b.feature} no longer exists; use get_run_diff for the recorded diff`);
      }
      return { projectKey, projectDir: member.projectDir, ref: b.feature, runId };
    }
    const branch = parse(row.branch, {}) || {};
    if (!liveFeature(branch)) throw new AskWorktreeError(`run ${runId} has no feature branch`);
    const meta = readStoreMeta(row.project_key);
    const projectDir = meta && meta.path;
    if (!projectDir) throw new AskWorktreeError(`run ${runId}: project directory unknown`);
    if (!(await branchExists(projectDir, branch.feature))) {
      throw new AskWorktreeError(`branch ${branch.feature} no longer exists; use get_run_diff for the recorded diff`);
    }
    return { projectKey: row.project_key, projectDir, ref: branch.feature, runId };
  }
  if (!projectKey || !ref) throw new AskWorktreeError('open_worktree: give (projectKey and ref) or runId');
  const projects = await listProjects();
  const p = projects.find((x) => x.key === projectKey);
  if (!p) throw new AskWorktreeError(`unknown projectKey: ${projectKey}; see list_projects`);
  return { projectKey, projectDir: p.path, ref, runId: null };
}

/** The chats holding checkout slots, most first, for the global-cap error. By id, never by title: the model reads
 *  this error, and on a shared install the holder can be another person's chat. */
function describeCapHolders() {
  const MAX_CHATS = 5;
  const holders = prepare(`SELECT w.thread_id AS id, count(*) AS n
                           FROM ask_worktrees w
                           GROUP BY w.thread_id ORDER BY n DESC, w.thread_id`).all();
  const label = (h) => `${h.id} (${h.n})`;
  const shown = holders.slice(0, MAX_CHATS).map(label).join(', ');
  return holders.length > MAX_CHATS ? `${shown}, … (+${holders.length - MAX_CHATS} more chats)` : shown;
}

export async function openAskWorktree({ threadId, projectKey, ref, runId, signal } = {}) {
  getDb();
  if (typeof threadId !== 'string' || !ASK_ID_RE.test(threadId)
      || !prepare('SELECT 1 FROM ask_threads WHERE id = ?').get(threadId)) {
    throw new AskWorktreeError('unknown thread');
  }
  const perThread = prepare('SELECT count(*) AS n FROM ask_worktrees WHERE thread_id = ?').get(threadId).n;
  if (perThread >= ASK_LIMITS.worktreesPerThread) {
    throw new AskWorktreeError(`worktree cap reached (${ASK_LIMITS.worktreesPerThread} per chat); remove one with remove_worktree, or reuse one from list_worktrees`);
  }
  const globalCount = prepare('SELECT count(*) AS n FROM ask_worktrees').get().n;
  if (globalCount >= ASK_LIMITS.worktreesGlobal && !(await freeIdleAskWorktree(threadId))) {
    throw new AskWorktreeError(`global worktree cap reached (${ASK_LIMITS.worktreesGlobal}): every checkout is in use or holds something that would go with it (changes, commits of its own, a submodule or a lock). Held by: ${describeCapHolders()}. Remove one in the Worktrees list of the chat that holds it.`);
  }
  const t = await resolveTarget({
    projectKey: projectKey || undefined, ref: ref || undefined, runId: runId || undefined,
  });
  if (!existsSync(join(t.projectDir, '.git'))) {
    throw new AskWorktreeError(`project ${t.projectKey} has no git repository at ${t.projectDir}`);
  }
  let resolvedFrom = null, refStale = null;
  if (!(await isValidSourceRef(t.projectDir, t.ref))) {
    // #527: a bare branch name that only the remote has — fetch once (shared TTL) and use <remote>/<ref>.
    const remote = effectiveSyncSettings(t.projectKey).remote;
    const STALE_NOTE = ' (the remote could not be fetched, the branch may exist; try again or check list_branches)';
    if (!t.runId && t.ref.startsWith(`${remote}/`)) {
      // <remote>/<name> for a branch pushed since the last fetch: resolveSourceRef would look up
      // refs/remotes/<remote>/<remote>/<name>, so fetch and re-check the ref as given.
      const f = await fetchRemote(t.projectDir, { remote, maxAgeMs: INTERACTIVE_TTL_MS });
      const unfetched = !f.ok && f.kind !== 'no-remote' && f.kind !== 'bad-remote';   // no remote: nothing to retry
      if (!(await isValidSourceRef(t.projectDir, t.ref))) {
        throw new AskWorktreeError(`ref does not resolve: ${JSON.stringify(t.ref)}${unfetched ? STALE_NOTE : ''}`);
      }
    } else {
      const r = !t.runId ? await resolveSourceRef(t.projectDir, t.ref, { remote }) : { ok: false };
      if (!r.ok || !r.remoteOnly) {
        throw new AskWorktreeError(`ref does not resolve: ${JSON.stringify(t.ref)}${r.kind === 'stale' ? STALE_NOTE : ''}`);
      }
      resolvedFrom = t.ref;
      t.ref = r.ref;
      // The worktree opens on the LAST fetched commit: tell the model (stale is not missing).
      if (r.stale) refStale = { stale: true, fetchedAt: r.fetchedAt || null };
    }
  }
  const wtId = newWtId();
  mkdirSync(worktreesDir(threadId), { recursive: true });
  // Re-read AFTER mkdir: worktreesDir() realpaths an existing dir, so the stored
  // worktree_dir matches BOTH what `git worktree list` reports AND every later
  // worktreesDir()/worktreeDirFor() lookup. Reading `base` before mkdir would get
  // the un-realpath'd form and every subsequent lookup would miss on a symlinked
  // home (macOS /var -> /private/var). The createWorktree precedent.
  const baseReal = worktreesDir(threadId);
  const dir = join(baseReal, wtId);
  if (!dir.startsWith(baseReal + sep)) throw new AskWorktreeError('worktree path escapes base'); // belt-and-braces
  const { commit } = await createDetachedWorktree({ projectDir: t.projectDir, worktreeDir: dir, ref: t.ref, signal });
  const ts = now();
  // The thread may have been DELETED while `git worktree add` ran (the DELETE
  // route stops the turn, but an in-flight open_worktree in the MCP child still
  // completes): registering the row would fail or orphan, and the checkout
  // would sit in the user's repo until the next sweep. Roll it back instead.
  try {
    if (!prepare('SELECT 1 FROM ask_threads WHERE id = ?').get(threadId)) throw new AskWorktreeError('unknown thread');
    prepare(`INSERT INTO ask_worktrees (id, thread_id, project_key, project_dir, ref, resolved_commit, run_id, worktree_dir, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(wtId, threadId, t.projectKey, t.projectDir, t.ref, commit ?? '', t.runId, dir, ts, ts);
  } catch (err) {
    try { await removeWorktree({ projectDir: t.projectDir, worktreeDir: dir, branch: null, force: true }); } catch { /* best-effort */ }
    throw err instanceof AskWorktreeError ? err : new AskWorktreeError(`worktree could not be registered: ${err && err.message ? err.message : err}`);
  }
  const wt = getAskWorktree(threadId, wtId);
  return wt && resolvedFrom ? { ...wt, resolvedFrom, ...(refStale || {}) } : wt;
}

/**
 * `git status` arguments that see every change whatever the repo's own settings say (`status.showUntrackedFiles`,
 * a submodule's `ignore`): what decides that a checkout may be deleted must not be configurable by the repo.
 */
const CLEAN_CHECK_ARGS = Object.freeze(['-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none']);
const GIT_DIR_ARGS = Object.freeze(['rev-parse', '--absolute-git-dir', '--show-toplevel']);
const REFLOG_MAX_TIPS = 500;

/**
 * What in the checkout's own git folder keeps it from automatic freeing: a non-empty `modules` folder (an initialised
 * submodule's commits, branches and stash live there and go with the checkout) or a `locked` file (git worktree lock).
 * A path the index records as a gitlink (mode 160000) that holds a `.git` folder of its own is a hold too: that nested
 * repository's commits and stash live inside the checkout.
 * Anything that cannot be read is `'unknown'`: keep. Never throws.
 * @param {(args:string[]) => Promise<{ok:boolean, stdout:string, truncated?:boolean}>} probe  runs git in the checkout
 * @returns {Promise<'submodule'|'locked'|'unknown'|null>}
 */
export async function gitDirHold(probe) {
  try {
    const r = await probe([...GIT_DIR_ARGS]);
    if (!r || !r.ok || r.truncated) return 'unknown';
    const [dir, top, ...extra] = String(r.stdout).split('\n').map((l) => l.trim()).filter(Boolean);
    if (!dir || !top || extra.length || !isAbsolute(dir) || !isAbsolute(top)) return 'unknown';
    try {
      if (readdirSync(join(dir, 'modules')).length) return 'submodule';
    } catch (err) { if (!err || err.code !== 'ENOENT') return 'unknown'; }
    try { statSync(join(dir, 'locked')); return 'locked'; } catch (err) { if (!err || err.code !== 'ENOENT') return 'unknown'; }
    const ls = await probe(['ls-files', '--stage', '-z']);
    if (!ls || !ls.ok || ls.truncated) return 'unknown';
    const links = new Set();
    for (const rec of String(ls.stdout).split('\0').filter(Boolean)) {
      const tab = rec.indexOf('\t');
      if (tab < 0) return 'unknown';
      if (rec.startsWith('160000 ')) links.add(rec.slice(tab + 1));
    }
    for (const path of links) {
      try { if (lstatSync(join(top, path, '.git')).isDirectory()) return 'submodule'; }
      catch (err) { if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) return 'unknown'; }
    }
    return null;
  } catch { return 'unknown'; }
}

/**
 * The commits to test for "on no branch": HEAD, and every commit MADE in this checkout per its own HEAD reflog, so
 * one left behind by switching away is seen. Entries that only moved HEAD (the first one, checkout, reset) made
 * nothing. Null when git cannot tell or the reflog is too long to check: keep the checkout.
 * @param {(args:string[]) => Promise<{ok:boolean, stdout:string, truncated?:boolean}>} probe
 */
async function ownCommitTips(probe) {
  const r = await probe(['reflog', 'show', '--format=%H%x09%gs', 'HEAD']);
  if (!r || !r.ok || r.truncated) return null;
  const made = r.stdout.split('\n').filter((l) => l && !/^[0-9a-f]+\t(?:$|checkout: |reset: )/.test(l)).map((l) => l.split('\t')[0]);
  const tips = [...new Set(made)];
  return tips.length > REFLOG_MAX_TIPS ? null : ['HEAD', ...tips];
}

/** Is `cwd` the folder `dir` or inside it? Compared resolved, on a separator boundary (`wt1` is not `wt10`),
 *  case-folded on win32, and by realpath too (a symlinked cwd leans toward "inside"). */
function cwdInside(cwd, dir) {
  const norm = (p) => { const r = resolvePath(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
  const real = (p) => { try { return norm(realpathSync(p)); } catch { return null; } };
  const forms = (p) => [norm(p), real(p)].filter(Boolean);
  const inside = (c, root) => c === root || c.startsWith(root.endsWith(sep) ? root : root + sep);
  const roots = forms(dir);
  return forms(cwd).some((c) => roots.some((r) => inside(c, r)));
}

/** A terminal the database has as running is open in `dir`. */
const terminalOpenIn = (dir) => prepare("SELECT cwd FROM terminal_sessions WHERE status = 'running'").all().some((s) => cwdInside(s.cwd, dir));

/**
 * At the global cap: remove the oldest checkout of ANOTHER chat that is idle (neither the chat nor the checkout
 * changed within ASK_LIMITS.worktreeCapIdleMs), clean (CLEAN_CHECK_ARGS: a person can edit in it from the chat's
 * terminal), holds no commit that no branch, remote branch or tag has, has no submodule, nested repository or lock
 * (gitDirHold), and has no open terminal. The times and the terminals are read again right before the removal: a chat
 * can wake while git checks. A check that fails keeps it. Nothing else is lost but ignored files: the chat's history
 * is in the database. Returns the freed worktree, or null when none qualifies. This runs in the chat's MCP child,
 * which cannot see the server's live turns, so a turn that outlasts the idle time without moving its checkout can lose it.
 */
async function freeIdleAskWorktree(exceptThreadId) {
  const cutoff = new Date(Date.now() - ASK_LIMITS.worktreeCapIdleMs).toISOString();
  const stillIdle = (wt) => !!prepare(`SELECT 1 FROM ask_worktrees w JOIN ask_threads t ON t.id = w.thread_id
                                       WHERE w.id = ? AND w.updated_at < ? AND t.updated_at < ?`).get(wt.worktreeId, cutoff, cutoff);
  const rows = prepare(`SELECT w.* FROM ask_worktrees w JOIN ask_threads t ON t.id = w.thread_id
                        WHERE w.thread_id != ? AND w.updated_at < ? AND t.updated_at < ?
                        ORDER BY max(w.updated_at, t.updated_at), w.created_at`).all(exceptThreadId, cutoff, cutoff);
  for (const wt of rows.map(rowToWorktree)) {
    if (existsSync(wt.path)) {
      const probe = (args) => runGitCapture(wt.path, args);
      if (await gitDirHold(probe)) continue;
      const st = await probe(CLEAN_CHECK_ARGS);
      if (!st.ok || st.stdout.trim()) continue;
      const tips = await ownCommitTips(probe);
      if (!tips) continue;
      const own = await probe(['log', '-n', '1', '--format=%H', ...tips, '--not', '--branches', '--remotes', '--tags']);
      if (!own.ok || own.stdout.trim()) continue;
    }
    try {
      if (!stillIdle(wt) || terminalOpenIn(wt.path)) continue;
      await removeAskWorktree({ threadId: wt.threadId, wtId: wt.worktreeId });
      return wt;
    } catch { /* raced away or could not be removed — try the next one */ }
  }
  return null;
}

export async function removeAskWorktree({ threadId, wtId } = {}) {
  const wt = typeof wtId === 'string' && WT_ID_RE.test(wtId) ? getAskWorktree(threadId, wtId) : null;
  if (!wt) throw new AskWorktreeError('worktree not found');
  const res = await removeWorktree({ projectDir: wt.projectDir, worktreeDir: wt.path, branch: null, force: true });
  prepare('DELETE FROM ask_worktrees WHERE thread_id = ? AND id = ?').run(threadId, wtId);
  return { ok: true, steps: res.steps };
}

/** Thread-delete cascade step (§5): git-proper removal of every row BEFORE the
 *  SQL cascade + the thread-dir rmSync backstop. Never throws — a dead source
 *  repo degrades to removeWorktree's rm-rf + prune best effort. */
export async function removeThreadWorktrees(threadId) {
  if (typeof threadId !== 'string' || !ASK_ID_RE.test(threadId)) return { removed: 0 };
  let removed = 0;
  for (const wt of listAskWorktrees(threadId)) {
    try {
      await removeAskWorktree({ threadId, wtId: wt.worktreeId });
      removed += 1;
    } catch { /* row raced away or repo gone — the rmSync backstop covers the dir */ }
  }
  return { removed };
}

/** After a successful checkout/switch: re-read HEAD and stamp the row so
 *  list_worktrees and the UI always show where the checkout actually points. */
export async function noteWorktreeNavigation(threadId, wtId, { ref } = {}) {
  const wt = getAskWorktree(threadId, wtId);
  if (!wt) return null;
  const head = await worktreeHead(wt.path);
  prepare('UPDATE ask_worktrees SET ref = ?, resolved_commit = ?, updated_at = ? WHERE thread_id = ? AND id = ?')
    .run(ref ?? wt.ref, head ?? wt.commit, now(), threadId, wtId);
  return getAskWorktree(threadId, wtId);
}

/** Recover the source repo of an orphan dir from its `.git` gitdir pointer
 *  (`gitdir: <repo>/.git/worktrees/<name>`), or null. */
function repoDirOfOrphan(dir) {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(dir, '.git'), 'utf8'));
    if (!m) return null;
    // git writes the pointer with `/` on every platform (on Windows too, where `sep` is `\`).
    const gitdir = m[1].trim().replace(/\\/g, '/');
    const marker = '/.git/worktrees/';
    const i = gitdir.lastIndexOf(marker);
    return i > 0 ? gitdir.slice(0, i) : null;
  } catch { return null; }
}

/**
 * Boot/doctor sweep (§5): reconcile rows vs dirs BOTH ways. Three-state
 * doctrine — a DB failure aborts the sweep with nothing removed (failed > 0),
 * never "no rows ⇒ reclaim everything".
 * @param {{log?: (level:string, msg:string) => void}} [opts]
 */
export async function sweepAskWorktrees({ log = () => {} } = {}) {
  const summary = { removedDirs: 0, prunedRows: 0, failed: 0 };
  let rows;
  try {
    getDb();
    rows = prepare('SELECT * FROM ask_worktrees').all().map(rowToWorktree);
  } catch (err) {
    summary.failed += 1;
    log('warn', `ask-worktrees: row scan failed; nothing swept (${err.message})`);
    return summary;
  }
  const live = new Set();
  for (const wt of rows) {
    if (existsSync(wt.path)) {
      live.add(await realpath(wt.path).catch(() => wt.path));
      continue;
    }
    try {
      // dir already gone: this is prune + registration cleanup only
      await removeWorktree({ projectDir: wt.projectDir, worktreeDir: wt.path, branch: null, force: true });
      prepare('DELETE FROM ask_worktrees WHERE thread_id = ? AND id = ?').run(wt.threadId, wt.worktreeId);
      summary.prunedRows += 1;
      log('info', `ask-worktrees: dropped stale row ${wt.worktreeId} (dir missing)`);
    } catch (err) {
      summary.failed += 1;
      log('warn', `ask-worktrees: row ${wt.worktreeId} skipped (${err.message})`);
    }
  }
  let root;
  try { root = askRoot(); } catch { return summary; }
  let threads = [];
  try {
    threads = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && ASK_ID_RE.test(d.name)).map((d) => d.name);
  } catch { return summary; }                                 // no ask root yet — nothing to do
  for (const tid of threads) {
    const base = join(root, tid, 'wt');
    let entries = [];
    try {
      entries = readdirSync(base, { withFileTypes: true })
        .filter((d) => d.isDirectory() && WT_ID_RE.test(d.name)).map((d) => d.name);
    } catch { continue; }                                     // thread has no wt/ dir
    for (const wtId of entries) {
      const dir = join(base, wtId);
      const real = await realpath(dir).catch(() => dir);
      if (live.has(real)) continue;
      const repoDir = repoDirOfOrphan(dir);
      try {
        await removeWorktree({ projectDir: repoDir ?? dir, worktreeDir: dir, branch: null, force: true });
        if (!existsSync(dir)) {
          summary.removedDirs += 1;
          log('info', `ask-worktrees: removed orphan dir ${dir}`);
        } else {
          summary.failed += 1;
          log('warn', `ask-worktrees: orphan ${dir} could not be removed`);
        }
      } catch (err) {
        summary.failed += 1;
        log('warn', `ask-worktrees: orphan ${dir} skipped (${err.message})`);
      }
    }
  }
  return summary;
}
