// Re-create a finished run's worktree from its branch on demand (issue #529).
// DB-aware orchestration like pipeline-delete.mjs; worktree.mjs reads no run itself (its registry asks runs/freed-branches.mjs).
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, unlink } from 'node:fs/promises';
import { dirname, basename, join, relative, resolve, sep } from 'node:path';
import { getDb, tx } from './db.mjs';
import { asGitWrites, pathInside, realOnDisk } from './fs-scope.mjs';
import { worcaHome } from './projects.mjs';
import { checkoutNameIn, commitOf, createWorktree, removeWorktree, snapshotWorktreePatch, withUncommittedWork } from './worktree.mjs';
import { branchHolder, forgetGoneWorktrees, holderText, holdsWorktree, removingWorktreesIn, worktreePathForBranch } from './worktree-registry.mjs';
import { gitBusyError, onIndexCopy, staleGitLockNote } from './git-lock.mjs';
import { createKeyedQueue } from './keyed-queue.mjs';
import { readRunManifest, writeRunManifest, updateRunManifest, releaseRunRoot, RETAIN_REASONS, liveRetainMembers } from './run-manifest.mjs';
import { findPipelineRowById, runDirForRow, projectDirOfRow as projectDirOfSavedRow } from './runs/run-rows.mjs';
import { branchRecordsOf, retainedWorkFor, checkoutRecordsFor, folderApplyRetainFor } from './runs/run-state.mjs';
import { isPersons } from './runs/freed-branches.mjs';
import { retainedWorkPatchName } from './results.mjs';
import { copyRegularFile } from './regular-file.mjs';
import { openFolder } from './real-folder.mjs';
import { readPrState, appendAuditById } from './runs/run-record.mjs';
import { isNoProjectKey, NO_PROJECT_NAME } from '../shared/no-project.mjs';
import { branchExists, branchPushedTo, restoreBranchFromRemote, prLifecycleState } from './git-info.mjs';
import { actionsSettings } from './settings.mjs';
import { busyRunIdsFromPidFile, actionsPidFile } from './actions/registry.mjs';
import { terminalPidFile } from './terminal/paths.mjs';
import { gitAvailable } from './git-available.mjs';
import { fastForwardTo } from './git-sync.mjs';
import { TRY_STAYS_IN_COPY_TEXT } from '../shared/workflow-tests/project-text.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';
import { branchWent } from '../shared/run-bulk.mjs';

const runLocks = createKeyedQueue();
/** One job per run at a time in this process: a double click is safe, and Update branch (#620) never races a Check out or
 *  a Discard of the run. The name of a run's folder names the same run (findPipelineRowById). */
export const withRunLock = (id, fn) => {
  let row = null;
  try { row = findPipelineRowById(id); } catch { /* no database: the name as it is */ }
  return runLocks.run(row?.id ?? id, fn);
};
const cerr = (msg, code, extra = {}) => Object.assign(new Error(msg), { code, ...extra });
const parse = (t) => { if (t && typeof t === 'object') return t; try { return JSON.parse(t); } catch { return null; } };
/** D27: git prints realpaths; the Worca home or a temp dir may sit behind a symlink (/var → /private/var). For a path that is
 *  used; two paths are compared as they stand on the disk (samePlace). */
export const canon = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const compared = (p) => asGitWrites(realOnDisk(p));
const samePlace = (a, b) => compared(a) === compared(b);

/** Runs with a live action process or an open terminal (#573): the cap and until-pr never touch their checkout. */
export const busyRunIds = (extra = []) => new Set([
  ...busyRunIdsFromPidFile(actionsPidFile(worcaHome())), ...busyRunIdsFromPidFile(terminalPidFile(worcaHome())), ...extra]);

/** The project dir of a single-project row, exactly as rowToState derives it (runs/run-state.mjs). Workflow tests 3a
 *  (final review C1): a test try ran in Worca's copy of the project, so its row resolves there (store.mjs runProjectDir),
 *  never to the person's folder. */
const projectDirOfRow = (row) => projectDirOfSavedRow(row);

/** A test try's row: its branch lives only in Worca's copy (3a, final review C1). Check out, Update branch and the keep
 *  policy refuse it with code TEST_TRY. */
export const isTestRow = (row) => !!(row && row.is_test);
export function assertNotTestRow(row) {
  if (isTestRow(row)) throw cerr(TRY_STAYS_IN_COPY_TEXT, 'TEST_TRY');
}

/** A run on its source branch whose work was merged back: the hidden branch it committed on was
 *  fast-forwarded into the source and deleted, so it has no branch of its own to check out. Likewise a branch
 *  dropped at teardown because the run never moved it (branchDeleted, 07-3 C14). */
const branchOf = (br) => (br && ((br.sameAsSource === true && br.mergeBack?.merged === true) || br.branchDeleted) ? { ...br, feature: null } : br);

/** Members of a run as { projectKey, projectName, projectDir, br } (br = the live branch record; a merged-back
 *  member's `feature` is null, and so is a dropped one's: Check out, Try it, the keep policy and the actions card see
 *  "no branch"). */
export function membersOfRow(row) {
  const wm = parse(row.workspace_meta);
  if (row.target === 'workspace' && wm?.branches) {
    const projects = Array.isArray(wm.projects) ? wm.projects : [];
    return projects.map((p) => ({ projectKey: p.projectKey, projectName: p.projectName, projectDir: p.projectDir, br: branchOf(wm.branches[p.projectKey] || null) }));
  }
  const dir = isNoProjectKey(row.project_key) ? null : projectDirOfRow(row);   // P3: its store_meta path is <worcaHome>/runs, never a project
  const projectName = isNoProjectKey(row.project_key) ? NO_PROJECT_NAME : dir ? basename(dir) : null;   // P3: never the store's `runs`
  return [{ projectKey: row.project_key, projectName, projectDir: dir, br: branchOf(parse(row.branch)) }];
}

/** Where the checkout goes: the recorded worktreeDir, else derived from the recorded mode (D6). */
export function checkoutPathFor(row, member) {
  if (member.br?.worktreeDir) return resolve(member.br.worktreeDir);
  const mode = member.br?.runRootMode || parse(row.workspace_meta)?.runRootMode || 'legacy';
  return mode === 'detached'
    ? join(worcaHome(), 'runs', row.id, 'repos', checkoutNameIn(member.projectKey, member.projectDir))   // createWorktree's name (#411)
    : join(member.projectDir, '.worca-cc', 'worktrees', row.id);
}

function assertEligible(row, isLive) {
  if (!row || row.archived_at) throw cerr('pipeline not found', 'NOT_FOUND');
  assertNotTestRow(row);
  if (isLive(row.id) || !ENDED_SET.has(row.status)) throw cerr('Check out is available once the run has finished.', 'NOT_FINISHED');
  if (retainedWorkFor(row)) throw cerr('This run kept uncommitted work in its worktree. Recover or discard it first.', 'RETAINED');
}

/**
 * Check out a finished run. Idempotent. `members` limits a workspace run to those keys.
 * Returns { members:[{projectKey, worktreeDir, branch, state, external?}], warnings }.
 * The setup command is NOT run here; the server runs it right after (it owns the registry, D25).
 * useExisting: when the branch is already checked out in another folder (the person's own clone), link
 * that folder instead of refusing. A linked folder is never Worca's: it is recorded as checkout.dir (never
 * br.worktreeDir, which teardown and the run-root sweep may delete), and Discard only unlinks it.
 */
export function checkoutRun(opts) {
  return withRunLock(opts.id, () => checkoutRunUnderLock(opts));
}

/** Checkout implementation for callers that already hold `withRunLock(id)`; never call it unlocked. */
export async function checkoutRunUnderLock({ id, members = null, by = null, policy = 'on-demand', isLive = () => false, isFinishing = () => false, useExisting = false }) {
    const row = findPipelineRowById(id);
    assertEligible(row, isLive);
    const all = membersOfRow(row);
    const want = all.filter((m) => !members || members.includes(m.projectKey));
    if (!want.length) throw cerr('no such member in this run', 'BAD_REQUEST');
    // D30: the harness sets status 'done' (DB and runs-Map entry) BEFORE its `finally` teardown commits and
    // removes the worktree (run-harness.mjs `_run()`: its done step vs its `finally`). isFinishing(id) is true while this
    // server's run()/resume() promise for the run has not settled (entry.settled, Step 10). Adopting the
    // worktree then would let teardown commit setup output (package-lock.json) into the branch and delete
    // the folder under a running `npm ci`. The worktreeRemoved stamp is NOT used: teardown can skip it.
    if (isFinishing(row.id)) throw cerr('The run is still finishing: its worktree is being cleaned up. Try again in a moment.', 'NOT_FINISHED');
    const out = []; const warnings = []; const kept = [];
    for (const m of want) {
      const feature = m.br?.feature;
      if (!feature || !m.projectDir) { out.push({ projectKey: m.projectKey, state: 'no-branch' }); continue; }
      const target = checkoutPathFor(row, m);
      await forgetGoneWorktrees(m.projectDir, { dir: target, branch: feature });   // a hand-deleted one is not "checked out elsewhere"
      const holder = await worktreePathForBranch(m.projectDir, feature);
      if (holder && existsSync(target) && samePlace(holder, target)) {   // already checked out here (D27)
        kept.push({ m, target: canon(target), feature }); continue;
      }
      // Already linked to this folder (an earlier useExisting): the same link again, not a refusal.
      const linked = m.br?.checkout?.external && m.br.checkout.dir && holder && samePlace(m.br.checkout.dir, holder);
      if (holder && holdsWorktree(holder) && (useExisting || linked)) { kept.push({ m, target: canon(holder), feature, external: true }); continue; }
      if (holder) {
        // Two codes: the card answers the first by offering that folder, and shows the message of the second.
        const there = holdsWorktree(holder);
        throw cerr(`Can't check out: ${feature} is already checked out in ${holderText(holder)}.${there ? ' Use that folder, or switch it to another branch and check out again.' : ''}`,
          there ? 'BRANCH_CHECKED_OUT' : 'BRANCH_OUT_OF_REACH', { holder, projectKey: m.projectKey });
      }
      if (existsSync(target)) throw cerr(`${target} already exists and is not this run's checkout. Move or delete it, then try again.`, 'TARGET_EXISTS');
      const there = await branchExists(m.projectDir, feature, { must: true })
        .catch((err) => { throw cerr(`The branch ${feature} could not be checked: ${err.message}. Try again.`, err.code); });
      const restored = !there;
      if (restored) {
        const pushed = await branchPushedTo(m.projectDir, feature);
        // A run on its source branch whose own branch is gone: its work landed on the source after a refused merge
        // back (runs/run-state.mjs settleLandedMergeBack reads it as merged), so it has no branch, as membersOfRow says of
        // a recorded merge back.
        if (!pushed && m.br.sameAsSource === true) { out.push({ projectKey: m.projectKey, state: 'no-branch' }); continue; }
        if (!pushed || !(await restoreBranchFromRemote(m.projectDir, feature, pushed.remote))) {
          throw cerr(`The branch ${feature} no longer exists locally or on a remote.`, 'BRANCH_MISSING');
        }
      }
      // The branch exists now, so createWorktree takes its `worktree add <dir> <branch>` path.
      // sourceBranch only has to be present and differ from the feature name (its same-name guard).
      // The reuse path does not rev-parse sourceBranch (createWorktree's `reusedExisting` arm); it only has to be
      // non-empty and differ by sanitized name.
      const made = await createWorktree({ projectDir: m.projectDir, pipelineId: row.id,
        sourceBranch: m.br.source && m.br.source !== feature ? m.br.source : 'HEAD',
        featureBranch: feature, baseDir: dirname(target), checkoutName: basename(target) }).catch(async (err) => {
        // git keeps a branch for a rebase and for a bisect too, and names no worktree that has it then.
        const at = await branchHolder(m.projectDir, feature).catch(() => null);
        if (!at || samePlace(at, target)) throw gitBusyError(err.message) || err;
        throw cerr(`Can't check out: a rebase or a bisect of ${feature} is not finished in ${holderText(at)}.`, 'BRANCH_OUT_OF_REACH', { holder: at, projectKey: m.projectKey });
      });
      const dir = made.worktreeDir;                                        // realpath'd base + name (D27)
      if (process.platform === 'win32' && dir.length > 120) {
        warnings.push(`The checkout path is ${dir.length} characters long; node_modules inside it may pass Windows' 260-character limit. Enable long paths or move the Worca home.`);
      }
      kept.push({ m, target: dir, feature, restored, fresh: true });
    }
    if (kept.length) {
      // D27: the stamped worktreeDir is the path on disk, so a path derived for an old row becomes the record.
      const dirOf = Object.fromEntries(kept.map((k) => [k.m.projectKey, k.target]));
      const own = kept.filter((k) => !k.external);
      const ownBranch = [];
      for (const k of own) if (k.restored || await isWhereArchiveSawIt(k)) ownBranch.push(k.m.projectKey);
      stampCheckout(row, dirOf, { at: new Date().toISOString(), by, policy, fresh: kept.filter((k) => k.fresh).map((k) => k.m.projectKey),
        external: kept.filter((k) => k.external).map((k) => k.m.projectKey), ownBranch });
      if (own.some((k) => pathInside(compared(join(worcaHome(), 'runs', row.id)), compared(k.target)))) await writeCheckoutManifest(row, own, policy);
      if (own.length) appendAuditById(row.id, `Checked out ${own.map((k) => `\`${k.feature}\``).join(', ')} (${policy}).`, { actor: by });
      for (const k of kept.filter((x) => x.external)) appendAuditById(row.id, `Linked ${k.target} as the checkout of \`${k.feature}\` (the branch was already checked out there).`, { actor: by });
    }
    for (const k of kept) out.push({ projectKey: k.m.projectKey, worktreeDir: k.target, branch: k.feature, state: 'checked-out', ...(k.external ? { external: true } : {}) });
    return { members: out, warnings };
}

/** Whether the branch of a run that was archived and restored is still the one Archive looked at: nobody deleted it, and
 *  nobody committed on it since. */
async function isWhereArchiveSawIt({ m, feature }) {
  const seen = m.br.archiveBranch;
  return !!seen && !branchWent(m.br) && await commitOf(m.projectDir, `refs/heads/${feature}`) === seen.tip;
}

/** Targeted UPDATE (releaseRetainedTargets pattern, pipeline-delete.mjs): never writeState. mutate(br, projectKey). */
export function updateBranchRecords(rowId, keys, mutate) {
  if (!keys.length) return;
  tx(() => {
    const fresh = getDb().prepare('SELECT target, branch, workspace_meta FROM pipelines WHERE id = ?').get(rowId);
    if (!fresh) return;
    if (fresh.target === 'workspace') {
      const wm = parse(fresh.workspace_meta);
      if (!wm?.branches) return;
      for (const k of keys) if (wm.branches[k]) mutate(wm.branches[k], k);
      getDb().prepare('UPDATE pipelines SET workspace_meta = ? WHERE id = ?').run(JSON.stringify(wm), rowId);
    } else {
      const br = parse(fresh.branch);
      if (!br) return;
      mutate(br, keys[0]);
      getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify(br), rowId);
    }
  });
}

/**
 * dirOf = { [projectKey]: worktreeDir actually on disk }. `fresh` = keys whose folder was just created:
 * a marker left over from a hand-deleted or half-discarded checkout must not carry `setup: ok` into it (D25).
 * `ownBranch` = keys whose branch is sure to be the run's: Archive's note about it goes. With the note, a later Archive leaves
 * the branch alone, for somebody else may have made it since.
 */
function stampCheckout(row, dirOf, { at, by, policy, fresh = [], external = [], ownBranch = [] }) {
  updateBranchRecords(row.id, Object.keys(dirOf), (br, k) => {
    if (external.includes(k)) {
      // A linked folder: its own field, and br.worktreeDir / worktreeRemoved stay as they were. Setup does not
      // run by itself in the person's own clone (status skipped; "Run setup" stays on the card).
      const prev = br.checkout?.external && br.checkout.dir === dirOf[k] ? br.checkout : {};
      br.checkout = { at: prev.at || at, by: prev.by || by, policy: 'external', external: true, dir: dirOf[k], setup: prev.setup || { status: 'skipped' } };
      return;
    }
    const prev = fresh.includes(k) ? {} : (br.checkout || {});
    br.checkout = { at: prev.at || at, by: prev.by || by, policy: prev.policy && prev.policy !== 'on-demand' ? prev.policy : policy,
      setup: prev.setup || { status: 'pending' } };
    br.worktreeDir = dirOf[k];                   // D27: record the real path (derived paths included)
    if (ownBranch.includes(k)) delete br.archiveBranch;   // pipeline-delete.mjs
    br.worktreeRemoved = false;
    delete br.workSettled;                       // from now on a person works there
  });
}

export function setSetupState(runId, projectKey, setup) {
  updateBranchRecords(runId, [projectKey], (br) => { if (br.checkout) br.checkout.setup = setup; });
}

/** Boot (D25): a setup that was running when the server died can never finish; mark it re-runnable. */
export function markInterruptedSetups() {
  let n = 0;
  for (const { row, rec } of checkedOutRows()) {
    const stale = rec.members.filter((m) => m.setup?.status === 'running').map((m) => m.projectKey);
    if (!stale.length) continue;
    updateBranchRecords(row.id, stale, (br) => { if (br.checkout?.setup) br.checkout.setup = { ...br.checkout.setup, status: 'interrupted' }; });
    n += stale.length;
  }
  return n;
}

async function writeCheckoutManifest(row, kept, policy) {
  const runRoot = join(worcaHome(), 'runs', row.id);
  await mkdir(runRoot, { recursive: true });
  const cur = await readRunManifest(runRoot, { strict: true });
  const now = new Date().toISOString();
  const entries = kept.map((k) => ({ projectKey: k.m.projectKey, projectName: k.m.projectName, projectDir: k.m.projectDir, worktreeDir: k.target }));
  const retainMembers = kept.map((k) => ({ projectKey: k.m.projectKey, worktreeDir: k.target, branch: k.feature, policy, at: now }));
  const merge = (a = [], b) => [...a.filter((x) => !b.some((y) => y.projectKey === x.projectKey)), ...b];
  // updateRunManifest is a SHALLOW merge: `retain` is always written whole.
  if (!cur) {
    await writeRunManifest(runRoot, { pipelineId: row.id, runRootMode: 'detached', isWorkspace: row.target === 'workspace',
      members: entries, retain: { reason: RETAIN_REASONS.CHECKOUT, at: now, members: retainMembers } });
  } else {
    await updateRunManifest(runRoot, { members: merge(cur.members, entries),
      retain: { reason: cur.retain?.reason || RETAIN_REASONS.CHECKOUT, at: cur.retain?.at || now, members: merge(cur.retain?.members, retainMembers) } });
  }
}

/** The checkouts of a run that hold work nobody committed, where no record says that they are kept: a server that stopped
 *  between the end of a run and the commit of its work left them, and so does a run that is paused or was interrupted. What
 *  removes a run's folder asks first. `untold`: withUncommittedWork (worktree.mjs). */
export function uncommittedCheckoutsOf(row, { untold = null } = {}) {
  const own = (row && !row.archived_at && !row.is_test ? branchRecordsOf(row) : []).map(([, br]) => br).filter((br) => br?.worktreeDir && !isPersons(br));
  const dirsOf = (records) => new Set(records.map((br) => br.worktreeDir));
  return withUncommittedWork(dirsOf(own), { settled: dirsOf(own.filter((br) => br.workSettled === true)), untold });
}

/** What is said of checkouts where git cannot tell (`untold` above), for example because Worca refuses the project's config. */
export const cannotTellText = (where) => `git cannot tell whether all changes in ${where} are committed`;

/** D14: where the patch of uncommitted work goes that Worca removes: never the run root, which discard removes, nor the run's
 *  own folder, which Archive removes. */
export async function patchDirFor(id) {
  const dir = join(worcaHome(), 'actions', 'patches', id);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** The patches in a run's folder that may be the only copy of what they hold: of a checkout or of kept work that was discarded,
 *  and of what a sandbox run could not give back. */
const SAVED_PATCH_RE = /^(checkout-discard-.+|retained-work.*|e2b-unapplied-.+)\.patch$/;
/** Copies them out of `runDir`, the run's folder in the store, before something removes that folder. Not the patch of kept
 *  work that is on the branch since. Throws when one cannot be copied. @returns {Promise<string|null>} where they are, or null when there is none */
export async function keepSavedPatches(row, runDir) {
  const store = join(worcaHome(), 'store');
  const from = runDir ? await openFolder(store, relative(store, runDir).split(sep)) : null;
  if (!from) return null;
  try {
    const applied = branchRecordsOf(row).filter(([, br]) => br?.retainedApplied).map(([k]) => retainedWorkPatchName(row.target === 'workspace' ? k : null));
    const names = (await readdir(from.at())).filter((n) => SAVED_PATCH_RE.test(n) && !applied.includes(n));
    if (!names.length) return null;
    const dir = await patchDirFor(row.id);
    for (const n of names) await copyRegularFile(from.at(n), join(dir, n));
    return dir;
  } finally { await from.close(); }
}

/** Stop services (callback), snapshot dirty work, remove the checkout, clear the marker. Branch kept. */
export function discardCheckout({ id, members = null, force = false, stopServices = async () => {}, by = null }) {
  return withRunLock(id, async () => {
    const row = findPipelineRowById(id);
    if (!row) throw cerr('pipeline not found', 'NOT_FOUND');
    const recs = (checkoutRecordsFor(row)?.members || []).filter((m) => !members || members.includes(m.projectKey));
    const own = recs.filter((r) => !r.external);                            // a linked folder: never snapshot, never remove
    const unlinked = recs.filter((r) => r.external).map((r) => r.projectKey);
    const patches = []; const removed = []; let failure = null;
    const patchDir = recs.length ? await patchDirFor(row.id) : null;
    const savedText = () => (patches.length ? ` Saved patches: ${patches.join(', ')}` : '');
    /** Saves what is not committed in `rec`'s checkout. `file`: the patch, null for a clean tree; `refused`: the error when a
     *  part could not be saved and nobody said yes to losing it, and then there is no patch: the checkout stays. What is
     *  staged in it stays as it was: saving stages all, in a copy of the index. */
    const save = async (rec) => {
      const out = join(patchDir, `checkout-discard-${rec.projectKey}-${Date.now()}.patch`);
      const snap = await onIndexCopy(rec.worktreeDir, `${out}.index`,        // {ok,file,bytes,leftOut?} | {ok:false,step,message}
        (gitEnv) => snapshotWorktreePatch(rec.worktreeDir, out, { gitEnv }));
      for (const lock of snap.clearedLocks || []) appendAuditById(row.id, `${rec.projectKey}: ${staleGitLockNote(lock)}`, { actor: by });
      const unsaved = snap.ok ? snap.leftOut : snap.message || snap.step;
      if (!unsaved || force) return { file: snap.file ?? null };
      if (snap.file) await unlink(snap.file).catch(() => {});
      const where = unsaved.includes(rec.worktreeDir) ? '' : ` in ${rec.worktreeDir}`;
      return { refused: cerr(`Could not save uncommitted changes${where} (${unsaved}). Discard anyway to lose them.${savedText()}`, 'SNAPSHOT_FAILED') };
    };
    for (const rec of recs) await stopServices(rec.projectKey, row.id);     // FIRST (acceptance); the cap evicts other runs
    // Of several, none goes unless the changes of each can be saved. This only finds that out: an edit can come in while the
    // others are looked at, so each is saved again right before it goes.
    for (const rec of own.length > 1 && !force ? own : []) {
      const { file, refused } = await save(rec);
      if (refused) throw refused;
      if (file) await unlink(file).catch(() => {});
    }
    for (const rec of own) {
      const { file, refused } = await save(rec);
      if (refused) { failure = refused; break; }
      if (file) patches.push(file);
      const m = membersOfRow(row).find((x) => x.projectKey === rec.projectKey);
      // removeWorktree never throws (worktree.mjs): check ok, or the marker would be cleared
      // while the folder is still on disk and no longer protected from the sweep.
      const rm = await removeWorktree({ projectDir: m.projectDir, worktreeDir: rec.worktreeDir, branch: null, force: true });
      if (!rm.ok && existsSync(rec.worktreeDir)) {
        const why = rm.steps.filter((s) => !s.ok).map((s) => `${s.step}: ${String(s.stderr || '').trim()}`).join('; ');
        // Record what was already removed (below) before reporting, so no marker points at a deleted folder.
        failure = cerr(`Could not remove the checkout at ${rec.worktreeDir} (${why}).${savedText()}`, 'REMOVE_FAILED');
        break;
      }
      removed.push(rec.projectKey);
    }
    if (unlinked.length) {
      updateBranchRecords(row.id, unlinked, (br) => { if (br.checkout?.external) delete br.checkout; });
      appendAuditById(row.id, `Unlinked the folder used as the checkout (${unlinked.join(', ')}); it was left as it was.`, { actor: by });
    }
    if (removed.length) {
      updateBranchRecords(row.id, removed, (br) => { delete br.checkout; br.worktreeRemoved = true; br.branchKept = true; });
      const runRoot = join(worcaHome(), 'runs', row.id);
      // undefined: nobody can tell for now which other checkouts it names, so all of it stays for the next sweep
      const cur = existsSync(runRoot) ? await readRunManifest(runRoot, { strict: true }).catch(() => undefined) : undefined;
      if (cur !== undefined) {
        // P5: a pending Folder member of a mixed workspace keeps the root by its copyDir (it has no worktreeDir)
        const left = liveRetainMembers({ members: (cur?.retain?.members || []).filter((x) => !removed.includes(x.projectKey)) });
        // Its copy keeps the root on the row's word too: an end that never tore the run down wrote no retain for it.
        const copies = folderApplyRetainFor(findPipelineRowById(row.id));
        if (left.length) await updateRunManifest(runRoot, { retain: { ...cur.retain, members: left } });
        else if (copies) await updateRunManifest(runRoot, { retain: copies });
        else if (!(await uncommittedCheckoutsOf(findPipelineRowById(row.id))).length) {
          const pipelineDir = await runDirForRow(row);
          const { ok, reason, warnings } = await removingWorktreesIn(runRoot, membersOfRow(row).map((m) => m.projectDir), () => releaseRunRoot(runRoot, { worcaHome: worcaHome(), pipelineId: row.id, pipelineDir }));
          for (const said of [...warnings, ...(ok ? [] : [reason])]) appendAuditById(row.id, said, { actor: by });
        }
      }
      appendAuditById(row.id, `Discarded the checkout${patches.length ? ` (uncommitted changes saved as ${patches.join(', ')})` : ''}.`, { actor: by });
    } else if (patches.length) appendAuditById(row.id, `Could not remove the checkout; its uncommitted changes are saved as ${patches.join(', ')}.`, { actor: by });
    if (failure) throw failure;
    return { removed, patches, unlinked };
  });
}

/** Keep policy right after teardown (D10). Called by the harness; never throws into it. */
export async function keepAfterRun({ pipelineId, log = () => {} }) {
  const { keep, maxCheckouts } = actionsSettings();
  if (keep === 'never') return null;
  const row = findPipelineRowById(pipelineId);
  if (!row || row.status !== 'done' || isTestRow(row) || retainedWorkFor(row)) return null;
  const r = await checkoutRun({ id: pipelineId, by: 'keep-policy', policy: keep });
  log(`checkout kept by policy (${keep})`);
  // The cap never evicts a run with a live action (pid file) nor the run just kept (D12).
  if (maxCheckouts) await enforceCheckoutCap({ max: maxCheckouts, busy: busyRunIds([pipelineId]) });
  return r;
}

/** Non-archived rows with a live checkout: [{ row, rec }]. */
function checkedOutRows() {
  const rows = getDb().prepare(
    `SELECT * FROM pipelines WHERE archived_at IS NULL AND (branch LIKE '%"checkout"%' OR workspace_meta LIKE '%"checkout"%')`).all();
  return rows.map((row) => ({ row, rec: checkoutRecordsFor(row) })).filter((x) => x.rec);
}

/** Worca's own checkouts (never a linked folder) of `projectDir` that hold `branch` at `holder`: [{ row, rec }]. One
 *  match is a checkout Worca provably owns; none or several leave the folder alone. */
function ownedCheckoutsAt({ projectDir, branch, holder }) {
  const matches = [];
  for (const { row, rec } of checkedOutRows()) {
    for (const member of membersOfRow(row)) {
      const held = rec.members.find((x) => x.projectKey === member.projectKey);
      if (!held || held.external === true || held.branch !== branch) continue;
      if (!member.projectDir || !samePlace(member.projectDir, projectDir)) continue;
      if (!samePlace(held.worktreeDir, holder)) continue;
      matches.push({ row, rec: held });
    }
  }
  return matches;
}

/** Git goes on counting a worktree as the holder of `branch` after a person deleted its folder by hand, and nothing is
 *  left for Discard then: every use of the branch would be refused for good. This drops that registration: of a checkout that
 *  a finished run records as its own, whichever branch it was on, and of a worktree the person had made, where nothing says that
 *  its disk may come back (forgetGoneWorktrees). They may have moved it as well, with commits of theirs: dropping the
 *  registration takes nothing from the branch it held, and that branch is noted first, so that Archive keeps it
 *  (runs/freed-branches.mjs). Best effort, never throws: what stays registered is refused as before. */
export async function forgetDeletedCheckouts({ projectDir, branch }) {
  if (!projectDir || !branch) return;
  try {
    const gone = [];
    const rows = getDb().prepare(`SELECT * FROM pipelines WHERE archived_at IS NULL
      AND (branch LIKE '%"worktreeDir"%' OR workspace_meta LIKE '%"worktreeDir"%')`).all();
    for (const row of rows.filter((r) => ENDED_SET.has(r.status))) {
      for (const { projectDir: dir, br } of membersOfRow(row)) {
        if (br?.worktreeDir && !existsSync(br.worktreeDir) && dir && samePlace(dir, projectDir)) gone.push(br.worktreeDir);
      }
    }
    await forgetGoneWorktrees(projectDir, { branch, among: gone });
  } catch { /* nothing was dropped */ }
}

/**
 * A merge back's fast-forward (run-harness _mergeBack, pipeline-delete finishMergeBack): fastForwardTo in the project.
 * When git refuses because `base` is checked out in Worca's own checkout of another run (a feature's earlier round,
 * checked out to try it), it fast-forwards in that checkout, under that run's lock, with fastForwardTo's own guards
 * (clean tree, --ff-only, nothing ignored overwritten): Worca's checkout never blocks Worca's merge back, and it then
 * shows the new work. A checkout with a running action or an open terminal (`busy`) is left alone. The result is
 * fastForwardTo's, plus `holder` (that run's id) whenever the folder was Worca's checkout. Never throws.
 */
export async function fastForwardSource({ projectDir, base, to, message = null, busy = null }) {
  await forgetDeletedCheckouts({ projectDir, branch: base });
  const r = await fastForwardTo(projectDir, { base, to, message });
  if (r.ok || r.kind !== 'in-use' || !Array.isArray(r.paths) || r.paths.length !== 1) return r;
  const holder = r.paths[0];
  const owned = ownedCheckoutsAt({ projectDir, branch: base, holder });
  if (owned.length !== 1) return r;
  const id = owned[0].row.id;
  if ((busy || busyRunIds()).has(id)) {
    return { ...r, holder: id, error: `${base} is checked out in the local copy of run ${id}, which has a running action or an open terminal` };
  }
  return withRunLock(id, async () => {
    // A Discard that took the lock first removed the checkout: the branch is free, so the plain fast-forward runs.
    if (ownedCheckoutsAt({ projectDir, branch: base, holder }).length !== 1) return fastForwardTo(projectDir, { base, to, message });
    const inCopy = await fastForwardTo(holder, { base, to, message });
    return { ...inCopy, holder: id, ...(inCopy.ok || (Array.isArray(inCopy.paths) && inCopy.paths.length) ? {} : { paths: [holder] }) };
  }).catch((e) => ({ ok: false, kind: 'failed', error: (e && e.message) || String(e), holder: id, paths: [holder] }));
}

export async function freeBranchCheckout({ projectDir, branch, busy = new Set(), stopServices = async () => {}, by = 'pr-watch' }) {
  if (!projectDir || !branch) throw cerr('projectDir and branch are required', 'BAD_REQUEST');
  if (branch === 'main' || branch === 'master') throw cerr('The default branch cannot be released.', 'MAIN_BRANCH');
  await forgetDeletedCheckouts({ projectDir, branch });
  const holder = await worktreePathForBranch(projectDir, branch);
  if (!holder) return { released: false };
  const matches = ownedCheckoutsAt({ projectDir, branch, holder });
  if (matches.length !== 1) throw cerr('The branch checkout is not uniquely owned by Worca.', matches.length ? 'AMBIGUOUS_HOLDER' : 'FOREIGN_HOLDER');
  const { row, rec } = matches[0];
  if (busy.has(row.id)) throw cerr('The branch checkout is in use by a live or finishing run.', 'BUSY');
  await discardCheckout({ id: row.id, members: [rec.projectKey], force: false, stopServices, by });
  return { released: true, runId: row.id, projectKey: rec.projectKey };
}

/**
 * Archive's one-click path: a checkout with nothing uncommitted is released first (services stopped, folder
 * removed, a linked folder only unlinked), so Archive never asks the person to Discard by hand. A checkout with
 * uncommitted edits is left as it was and refused (RETAINED_WORKTREE): Archive never takes work of the person's.
 * No checkout: a no-op. Call it OUTSIDE withRunLock (not re-entrant).
 */
export async function releaseCheckoutForArchive({ id, stopServices = async () => {}, by = null }) {
  const row = findPipelineRowById(id);
  // A live, test or archived row is left to archivePipeline's own refusal; nothing is touched first.
  if (!row || row.archived_at || isTestRow(row) || retainedWorkFor(row) || !ENDED_SET.has(String(row.status || '').toLowerCase())) return { released: [] };
  const recs = checkoutRecordsFor(row)?.members || [];
  if (!recs.length) return { released: [] };
  const untold = new Set();
  const [dirty] = await withUncommittedWork(recs.filter((rec) => !rec.external).map((rec) => rec.worktreeDir), { untold });
  if (untold.has(dirty)) throw cerr(`cannot archive: ${cannotTellText(`the checkout at ${dirty}`)}; look there, then discard the checkout first`, 'RETAINED_WORKTREE');
  if (dirty) throw cerr(`cannot archive: the checkout at ${dirty} has uncommitted changes; commit or discard them first`, 'RETAINED_WORKTREE');
  const out = await discardCheckout({ id, force: false, stopServices, by });
  // An edit landed between the check and the discard.
  if (out.patches.length) throw cerr(`cannot archive: uncommitted changes were found and saved as ${out.patches.join(', ')}; archive again to go on`, 'RETAINED_WORKTREE');
  return { released: [...out.removed, ...out.unlinked] };
}

/** All live checkouts, oldest first: [{ runId, at, policy }]. */
export function listCheckouts() {
  // A linked folder (useExisting) is the person's own: the cap and the keep policy never unlink it.
  return checkedOutRows()
    .filter(({ rec }) => rec.members.some((m) => !m.external))
    .map(({ row, rec }) => ({ runId: row.id, at: rec.members.map((m) => m.at || '').sort()[0] || '', policy: rec.members[0].policy }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

export async function enforceCheckoutCap({ max, busy = busyRunIds(), stopServices = async () => {} }) {
  if (!gitAvailable()) return { evicted: [] };   // the patch that saves uncommitted edits needs git
  const all = listCheckouts();
  const evicted = [];
  let over = all.length - max;
  for (const c of all) {
    if (over <= 0) break;
    if (busy.has(c.runId)) continue;
    await discardCheckout({ id: c.runId, stopServices, by: 'checkout cap' })   // edits that cannot be saved keep it
      .then(() => { evicted.push(c.runId); over--; }).catch(() => {});
  }
  return { evicted };
}

/** until-pr (D11): release checkouts whose PR merged or closed. */
export async function releaseKeptCheckouts({ busy = busyRunIds(), stopServices = async () => {}, prState = prLifecycleState } = {}) {
  if (!gitAvailable()) return { released: [] };  // the patch that saves uncommitted edits needs git
  const released = [];
  for (const c of listCheckouts().filter((x) => x.policy === 'until-pr' && !busy.has(x.runId))) {
    const pr = readPrState(c.runId);                                     // { url, number, state } | null
    if (!pr?.url) continue;
    const row = findPipelineRowById(c.runId);
    const projectDir = membersOfRow(row).find((m) => m.projectDir)?.projectDir;
    if (!projectDir) continue;
    const state = await prState({ projectDir, prUrl: pr.url });
    if (state === 'MERGED' || state === 'CLOSED') {
      await discardCheckout({ id: c.runId, stopServices, by: `keep policy (PR ${state.toLowerCase()})` })
        .then(() => { released.push(c.runId); }).catch(() => {});   // edits that cannot be saved keep it; the next hour asks again
    }
  }
  return { released };
}
