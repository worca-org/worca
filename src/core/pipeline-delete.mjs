// src/core/pipeline-delete.mjs
// ARCHIVE a finished pipeline: reclaim everything that costs disk — its store
// folder, its shared plan/review markdown (resolved EXACTLY via the artifacts
// index, no more baseName guessing), its detached run root, and its local branch
// + worktree — then SOFT-DELETE the DB row by stamping archived_at. The remote
// branch is never touched. Best-effort on git: filesystem store removal always
// proceeds; git failures are reported as warnings, not thrown.
//
// The pipelines row is PERMANENT: it is the run's statistical record (cost,
// duration, status), so it is never DELETEd and no FK ON DELETE CASCADE fires.
// Its steps/events/clarify/reviews children stay for the same reason. The only
// child rows removed are `artifacts` — that index points at the exact files this
// function just unlinked, so leaving it would strand dead pointers.
// List and count reads filter on `archived_at IS NULL`; by-id reads still resolve.

import { access, constants, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join, isAbsolute, resolve } from 'node:path';

import { projectKey, projectStorePath } from './store.mjs';
import { listArtifacts, recordArtifact } from './runs/artifact-index.mjs';
import { readPipelineByKey } from './runs/run-lookup.mjs';
import { persistPrState, appendAuditById, readMemberPrStates, persistMemberPrState } from './runs/run-record.mjs';
import { retainedWorkFor, checkoutRecordsFor, branchRecordsOf, folderApplyRetainFor, cameBackFor, execEnvOfRow, outOfSight } from './runs/run-state.mjs';
import { branchHoldsOthersWork, branchNeeded, keepsSource } from './runs/branch-keep.mjs';
import { findPipelineRowById, findRunDir, projectDirOfRow } from './runs/run-rows.mjs';
import { claimForArchive, dropArchiveClaim } from './runs/run-ownership.mjs';
import { TRY_STAYS_IN_COPY_TEXT } from '../shared/workflow-tests/project-text.mjs';
import { LIVE_SET } from '../shared/run-status.mjs';
import { branchWent, deletedBranches } from '../shared/run-bulk.mjs';
import { unreadableFile } from '../shared/error-text.mjs';
import { workspaceMembers, liveFeature } from './workspace-prs.mjs';
import { worcaHome } from './projects.mjs';
import { realOnDisk } from './fs-scope.mjs';
import { mayBeThere, removeFolderTree } from './real-folder.mjs';
import { getDb, tx } from './db.mjs';
import { gitPathOf, injectedRecordsOf, isFolderName, openCheckout } from './mount-folder.mjs';
import { memberCheckoutDir, removeWorktree, snapshotWorktreePatch, commitStagedWork, commitOf, headHas, indexTracks, deleteBranchIfAt } from './worktree.mjs';
import { branchTip, holderText, removingWorktreesIn } from './worktree-registry.mjs';
import { canon, keepSavedPatches, membersOfRow, patchDirFor, uncommittedCheckoutsOf, updateBranchRecords, withRunLock, fastForwardSource } from './checkout.mjs';
import { MEMORY_RULES_REL } from './memory-sync.mjs';
import { staleGitLockNote } from './git-lock.mjs';
import {
  rmGuarded, readRunManifest, updateRunManifest, rescueModifiedMounts, scanStrayEntries, copyRunManifestTo, RETAIN_REASONS, RUN_MANIFEST_FILE,
} from './run-manifest.mjs';
import { anyPrHost, findPrForBranch } from './git-info.mjs';
import { retainedWorkPatchName } from './results.mjs';
import { buildRunCommitMessage, readCommitSummary } from './commit-message.mjs';
import { deleteCommentsForRun } from './diff-comments.mjs';
import { byActor } from './identity.mjs';
import { workModeOfRow } from './project-kind.mjs';
import { parseJsonOr } from './json-file.mjs';
import { writeChangesRecordInTx } from './folder-apply.mjs';

/**
 * Final PR observation while the branches still exist (spec §6.8.3). A workspace run
 * is observed PER MEMBER into pipeline_member_prs (whose write refreshes the row's
 * pr_* rollup) — never through persistPrState with the primary member's branch,
 * which would let the row and the member table diverge. Exported for tests.
 */
export async function refreshFinalPrs(row, state) {
  if (state?.target === 'workspace') {
    const members = workspaceMembers(state).filter((m) => m.projectDir && m.feature);
    if (members.length && (await anyPrHost())) {
      const known = readMemberPrStates(row.id);
      for (const m of members) {
        const pr = await findPrForBranch({ projectDir: m.projectDir, head: m.feature, prUrl: known[m.memberKey]?.url || null });
        if (pr) persistMemberPrState(row.id, m.memberKey, pr);
      }
      return;
    }
    if (members.length) return;                 // members known but no gh: nothing to observe
    // A legacy workspace row with no member facts falls through to the primary-only arm (today's behaviour).
  }
  const branch = liveFeature(state?.branch);   // 07-3 C14: never a dropped (maybe reused) name
  if (branch && state?.projectDir && await anyPrHost()) {   // unchanged condition order
    const pr = await findPrForBranch({ projectDir: state.projectDir, head: branch, prUrl: row.pr_url || null });
    if (pr) persistPrState(row.id, pr);
  }
}

/** The run's own checkout folder once it is gone, so git forgets it and lets go of the branch. Null for one that a person may
 *  have work in: gone from there it may only have been moved, with commits of theirs on the branch. */
const goneCheckoutOf = (br) => (br?.worktreeDir && !br.checkout && !br.commitFailed ? br.worktreeDir : null);
/** Whether archive may delete the run's branch at all, by the run's own record: its name, or null. An archive that deleted it,
 *  or was about to, has said so (archiveBranch): whatever has that name since may not be this run's. */
const ownBranchOf = (br) => { const name = liveFeature(br); return name && !keepsSource(br, name) && !branchWent(br) ? name : null; };
/** The copies that could not be seen when the run was archived, nor now, and whose list of changes the run's own folder
 *  holds: when one comes back, Apply and Discard of the restored run need that list. Delete keeps nothing. */
const waitsForCopy = (row) => branchRecordsOf(row).filter(([, br]) => br?.unseenAtArchive && br.copyDir && br.changes?.state === 'pending' && outOfSight(row, br)).map(([, br]) => br.copyDir);

function err(message, code) { return Object.assign(new Error(message), { code }); }

/**
 * Resolve the pipelines row for a store key + (short id | run-dir basename). Mirrors
 * artifacts.lookupPipelineRow's WHERE logic: exact id first, then the 8-hex id parsed
 * from a run-dir basename. A workspace key ("workspaces/<wk>") filters on workspace_key.
 */
function lookupRow(storeKey, id) {
  const isWs = typeof storeKey === 'string' && storeKey.startsWith('workspaces/');
  const col = isWs ? 'workspace_key' : 'project_key';
  const val = isWs ? storeKey.slice('workspaces/'.length) : storeKey;
  let row = getDb().prepare(`SELECT * FROM pipelines WHERE ${col} = ? AND id = ?`).get(val, id);
  if (row) return row;
  const m = /-([0-9a-f]{8})$/i.exec(String(id));
  if (m) row = getDb().prepare(`SELECT * FROM pipelines WHERE ${col} = ? AND id = ?`).get(val, m[1].toLowerCase());
  return row || null;
}

/**
 * Resolve an indexed artifact's absolute path. The artifacts index encodes scope by
 * convention (recordArtifact / orchestrator._artifact): plans/ and reviews/ are
 * store-root-relative (the shared markdown, a sibling of pipelines/); everything else
 * (prompt.md, manual-tests-checklist.md, webui-review-cycleN.md, extras/*) is
 * pipeline-dir-relative.
 */
function artifactAbsPath(relPath, pipelineDir, storeRootDir) {
  if (isAbsolute(relPath)) return relPath;
  // Rows are indexed with '/' (see _recordArtifact); rows written by earlier
  // Windows builds carry '\\' — normalise before the layout check so those
  // shared plan/review files are still re-rooted (and unlinked) correctly.
  const rel = relPath.replace(/\\/g, '/');
  if (rel.startsWith('plans/') || rel.startsWith('reviews/')) return join(storeRootDir, rel);
  return join(pipelineDir, rel);
}

/** The checkouts run.json says are still retained, [{ projectKey, worktreeDir }]. An agent can write that file, so nothing else
 *  is taken from it, and a folder counts only where Worca makes the run's checkouts, with no link on the way. */
async function retainedInManifest(row, manifest) {
  const out = [];
  const own = membersOfRow(row);
  // run.json can have a folder as it was typed, with its links resolved, or as it stands on the disk.
  const forms = (p) => [resolve(p), canon(p), realOnDisk(p)];
  const repos = forms(worcaHome()).map((home) => join(home, 'runs', row.id, 'repos'));
  for (const m of Array.isArray(manifest?.retain?.members) ? manifest.retain.members : []) {
    if (typeof m?.worktreeDir !== 'string' || !isAbsolute(m.worktreeDir)) continue;
    const dir = resolve(m.worktreeDir);
    const at = (p) => p && basename(p) === basename(dir) && forms(dirname(p)).includes(dirname(dir));
    if (!(repos.includes(dirname(dir)) && isFolderName(basename(dir))) && !own.some((o) => at(o.br?.worktreeDir) || at(o.projectDir && join(o.projectDir, '.worca-cc', 'worktrees', row.id)))) continue;
    // One that is there and cannot be opened is still retained: nobody can say that its work may go.
    if (!(await openCheckout(dir).then(async (folder) => { await folder?.close(); return !!folder; }, () => true))) continue;
    out.push({ projectKey: m.projectKey ?? null, worktreeDir: dir });
  }
  return out;
}

/** P5: archivePipeline refuses this row for retained work — the DB records, or run.json's retain block (written before
 *  teardown's last-chance DB stamp). The DELETE route closes a run's terminals only when the archive will go ahead. */
export async function archiveKeepsWork(row) {
  if (!row) return false;
  if (retainedWorkFor(row) || checkoutRecordsFor(row)) return true;
  const runRoot = join(worcaHome(), 'runs', row.id);
  if (!existsSync(runRoot)) return false;
  return (await retainedInManifest(row, await readRunManifest(runRoot, { strict: true }))).length > 0;
}

/** Why a run with kept work is refused, and what to do first. Git's last answer about a member can say that it may not read a
 *  file there: as long as that is so, Apply and Discard are refused too. */
async function keptWorkText(cannot, members = []) {
  for (const { message, worktreeDir } of members) {
    const closed = unreadableFile(message, worktreeDir);
    const still = closed && await access(join(worktreeDir, closed.file), constants.R_OK).then(() => false, (e) => e.code === 'EACCES' || e.code === 'EPERM');
    if (still) return `${cannot} while retained uncommitted work exists, which cannot be applied or discarded yet: ${closed.text}`;
  }
  return `${cannot} while retained uncommitted work exists; recover it or discard the worktree first`;
}

/**
 * @param {{ projectDir?:string, key?:string, workspaceKey?:string, id:string, forGood?:boolean }} args  `forGood`: for Delete (purgePipeline)
 * @returns {Promise<null | { ok, id, archived, pipelineDir, planFiles, reviewFiles, branch, worktree, warnings }
 *                        | { ok, id, alreadyArchived, warnings }>}
 *          null => no pipeline with that id (404). Throws err(code:'RUNNING'|'BAD_REQUEST') for guards.
 *          An already-archived row short-circuits to { alreadyArchived: true } — the FS was
 *          reclaimed by the first call, so a second pass has nothing to do (idempotent). One whose
 *          archive was cut short (the server stopped in it) still has files: this call finishes it.
 *
 * Call it inside `withRunLock(id)`: it looks at the run, waits for the forge, and then removes, so a Check out, an Apply
 * or a Restore in between would lose files, and an archive still at work would read as one that was cut short.
 *
 * When `workspaceKey` is set the pipeline lives in the workspace store
 * (store/workspaces/<workspaceKey>/); branch/worktree cleanup iterates the
 * per-project `state.branches` map (each entry {feature,worktreeDir} keyed by
 * projectKey) against the matching `state.projects[].projectDir`, instead of the
 * single scalar `state.branch`. The state is reconstructed from the DB row by the
 * same reader history uses. Result warnings[] aggregates per-project failures.
 */
export async function archivePipeline({ projectDir = null, key = null, workspaceKey = null, id, by = null, forGood = false } = {}) {
  if (!id || typeof id !== 'string') throw err('id is required', 'BAD_REQUEST');

  // Resolve the store key ONCE so the run dir and the shared plan/review files are
  // always read from the same store root. A workspace pipeline lives under the
  // literal "workspaces/<workspaceKey>" segment (projectStorePath joins it under
  // storeRoot()), so the dir/plan/review resolution below is reused as-is.
  const storeKey = workspaceKey
    ? `workspaces/${workspaceKey}`
    : (key || (projectDir ? projectKey(projectDir) : null));
  if (!storeKey) throw err('projectKey, projectDir or workspaceKey is required', 'BAD_REQUEST');

  const row = lookupRow(storeKey, id);
  if (!row) return null;
  const cannot = forGood ? 'cannot delete' : 'cannot archive';
  if (LIVE_SET.has(String(row.status || '').toLowerCase())) {
    throw err('cannot delete a running pipeline', 'RUNNING');
  }
  // The real on-disk run dir (markdown + extras live here). Resolve by the -<id> suffix.
  const storeRootDir = projectStorePath(storeKey);
  const pipelinesDir = join(storeRootDir, 'pipelines');
  const runDir = await findRunDir(pipelinesDir, row.id);
  const runRoot = join(worcaHome(), 'runs', row.id);
  // Idempotent: the first archive already reclaimed the FS. Re-running the unlink /
  // worktree / rm passes would only produce noise (and warnings) over gone paths.
  // The stamp alone does not say so: it is written before anything goes. The run's folder goes after everything else on
  // the disk, and its artifact rows after that.
  if (row.archived_at && (!runDir || (!forGood && waitsForCopy(row).length)) && !existsSync(runRoot) && !(await listArtifacts(row.id)).length) {
    return { ok: true, id: row.id, alreadyArchived: true, warnings: [] };
  }
  // Archive took the run while none of this could be seen, or it would have refused as below. A copy that came back goes on
  // the word of the person, who is asked about it.
  const back = cameBackFor(row);
  const trees = back?.members.map((m) => m.worktreeDir).filter(Boolean);
  if (trees?.length) throw err(`${cannot}: ${trees.join(', ')} came back after the run was archived, and may hold work that is nowhere else; ${back.wayOut}`, 'RETAINED_WORKTREE');
  // UI state is advisory. Enforce the no-data-loss rule here as well, because a
  // stale client or a direct API caller could otherwise force-remove the very
  // checkout that was retained after its commit failed.
  const kept = retainedWorkFor(row);
  if (kept) throw err(await keptWorkText(cannot, kept.members), 'RETAINED_WORKTREE');
  if (checkoutRecordsFor(row)) throw err(`${cannot} while the run is checked out; discard the checkout first`, 'RETAINED_WORKTREE');
  // The run root is the one thing archive destroys that can still hold retained
  // checkouts (detached members live at runs/<id>/repos/<key>).
  // Fail CLOSED on unreadable retention metadata — but ONLY while the run root
  // still exists. With it gone, archive's per-member cleanup is already a no-op
  // for an unparseable column (rowToState yields branches:{} / a null branch), so
  // refusing forever would only wedge the row: discard cannot clear it
  // (retainedWorkFor returns null) and the UI hides the Discard button. Naming
  // the path keeps the refusal hand-clearable.
  const unreadable = (col) => {
    if (typeof col !== 'string' || !col.trim()) return false;
    // A JSON *string* branch ("worca/foo") is a SUPPORTED legacy shape
    // (rowToHistoryEntry reads it) — it carries no retention, so it is readable.
    try { const p = JSON.parse(col); return p === null || (typeof p !== 'object' && typeof p !== 'string'); }
    catch { return true; }
  };
  const metaUnreadable = row.target === 'workspace' ? unreadable(row.workspace_meta) : unreadable(row.branch);
  if (metaUnreadable && existsSync(runRoot)) {
    throw err(
      `${cannot}: retention metadata is unreadable, so retained uncommitted work inside ${runRoot} cannot be ruled out; inspect and remove that run root, then try again`,
      'RETAINED_WORKTREE',
    );
  }
  // The DB stamp is teardown's LAST best-effort write; the run.json retain block
  // is written earlier. Trust either representation (the sweep already does).
  if (existsSync(runRoot)) {
    const guardManifest = await readRunManifest(runRoot, { strict: true });
    if ((await retainedInManifest(row, guardManifest)).length) {
      if (guardManifest.retain.reason === RETAIN_REASONS.CHECKOUT) {
        throw err(`${cannot} while the run is checked out; discard the checkout first`, 'RETAINED_WORKTREE');
      }
      throw err(await keptWorkText(cannot), 'RETAINED_WORKTREE');
    }
  }

  // Reconstruct state (branch/branches/projects) via the same reader history uses.
  const { state } = (await readPipelineByKey(storeKey, row.id)) || { state: null };

  const report = {
    ok: true, id: row.id, archived: true, pipelineDir: runDir,
    planFiles: [], reviewFiles: [], branch: null, worktree: null, runRoot: null, warnings: [],
  };
  if (metaUnreadable) {
    report.warnings.push('retention metadata was unreadable; per-member branch/worktree cleanup was skipped');
  }

  // Final PR observation (spec §6.8.3); workspace runs per member — see refreshFinalPrs.
  // A merge after archive is never observed — accepted. A workflow-test try never had a pull request: no forge call. An
  // archive that was cut short had looked already.
  try {
    if (!row.is_test && !row.archived_at) await refreshFinalPrs(row, state);
  } catch (e) {
    // Named `e`, not `err`: `err` is this module's error-factory helper and a catch
    // parameter would shadow it for the whole block.
    report.warnings.push(`pr refresh failed: ${e?.message || e}`);
  }

  // Where each branch is now. An archive that is finished later goes by this and not by the name alone: that can be a newer
  // run's by then, or have a commit nobody asked to delete.
  const targets = reclaimTargets(row, state, projectDir).filter((t) => t.projectDir);
  const tips = new Map();
  for (const t of row.archived_at ? [] : targets) {
    const name = ownBranchOf(t.br);
    const tip = name && !t.br.archiveBranch ? await branchTip(t.projectDir, name) : null;
    if (tip) tips.set(t.key, tip);
  }

  // Nothing is gone yet, and the looks above can take seconds: a resume may have taken the run meanwhile. An archive that is
  // being finished has its claim already, and keeps it whatever happens now.
  const claim = row.archived_at ? null : claimForArchive(row.id);
  if (!claim && !row.archived_at) {
    if (findPipelineRowById(row.id)?.archived_at) return { ok: true, id: row.id, alreadyArchived: true, warnings: [] };
    throw err('cannot delete a running pipeline', 'RUNNING');
  }
  try {
    updateBranchRecords(row.id, [...tips.keys()], (br, k) => { br.archiveBranch = { tip: tips.get(k) }; });
    if (claim) {   // for the next start, when it is there again (cameBackFor)
      const unseen = new Set(branchRecordsOf(row).filter(([, br]) => outOfSight(row, br)).map(([k]) => k));
      const keys = branchRecordsOf(row).filter(([k, br]) => unseen.has(k) || br?.unseenAtArchive).map(([k]) => k);
      updateBranchRecords(row.id, keys, (br, k) => { if (unseen.has(k)) br.unseenAtArchive = true; else delete br.unseenAtArchive; });
    }
    for (const t of targets) if (tips.has(t.key)) t.br.archiveBranch = { tip: tips.get(t.key) };
    const waiting = forGood ? [] : waitsForCopy(findPipelineRowById(row.id));
    return await reclaimArchived({ row, state, report, targets, tips, runDir, runRoot, storeRootDir, pipelinesDir, waiting, by });
  } catch (e) {
    if (claim) {
      updateBranchRecords(row.id, [...tips.keys()], (br) => { if (!branchWent(br)) delete br.archiveBranch; });
      dropArchiveClaim(row.id, claim);
    }
    throw e;
  }
}

/** The repositories an archived run worked in: [{ key, projectDir, br, label }], `label` what its warnings start with. */
function reclaimTargets(row, state, projectDir) {
  if (state?.target === 'workspace') {
    // Per-project: iterate state.branches keyed by projectKey, cleaning each
    // member's worktree+branch in its OWN repo (state.projects[].projectDir).
    const branches = state.branches && typeof state.branches === 'object' ? state.branches : {};
    const dirByKey = new Map((Array.isArray(state.projects) ? state.projects : []).map((p) => [p.projectKey, p.projectDir]));
    return Object.entries(branches).map(([key, br]) => ({ key, br, projectDir: dirByKey.get(key) || null, label: `${key}: ` }));
  }
  // 3a (final review round 2): a test try's branch and checkout live in Worca's copy; never the caller's folder.
  const dir = row.is_test ? projectDirOfRow(row) : (state?.projectDir || projectDir || null);
  return [{ key: row.project_key, br: state?.branch, projectDir: dir, label: '' }];
}

/** What a run's archive takes off the disk, once the run is the archive's (claimForArchive). It can start over what an
 *  earlier one, cut short, left: a part that is gone already is no work. @returns {Promise<object>} `report` */
async function reclaimArchived({ row, state, report, targets, tips, runDir, runRoot, storeRootDir, pipelinesDir, waiting, by }) {
  // Before anything goes: a patch of work that was discarded can be all that is left of it.
  const patches = await keepSavedPatches(row, runDir);
  if (patches) {
    report.warnings.push(`its saved patches are kept in ${patches}`);
    appendAuditById(row.id, `Kept the run's saved patches in \`${patches}\`.`, { actor: by });
  }
  // The copies that hold the only version of the run's changes: said in the audit below, once they are gone.
  const unapplied = new Set((folderApplyRetainFor(row)?.members || []).map((m) => m.projectKey));
  // 1) Unlink the EXACT indexed markdown (no baseName-derivation). Pipeline-local
  //    artifacts (prompt/extras/checklist/webui) live INSIDE runDir and are cleared
  //    by the removal of runDir below; only the shared store-rooted plan/review md need an
  //    explicit unlink here.
  const arts = await listArtifacts(row.id);
  for (const a of arts) {
    const abs = artifactAbsPath(a.relPath, runDir || join(pipelinesDir, row.id), storeRootDir);
    if (!abs || (runDir && abs.startsWith(runDir))) continue; // pipeline-local goes with runDir
    try {
      if (existsSync(abs)) { await rm(abs, { force: true }); }
      if (a.kind === 'plan') report.planFiles.push(abs);
      else if (a.kind === 'review') report.reviewFiles.push(abs);
    } catch { /* best-effort */ }
  }

  // 2) Local branch(es) + worktree(s) (remote untouched). Best-effort. Reads the
  //    reconstructed state (branch / branches / projects from the row's JSON columns).
  const warn = (t, res) => { for (const stp of res.steps.filter((x) => !x.ok)) report.warnings.push(`${t.label}${stp.step}: ${stp.stderr || 'failed'}`); };
  const branches = [];
  const before = report.warnings.length;
  await removingWorktreesIn(runRoot, targets.map((t) => t.projectDir), async () => {
    for (const t of targets) {
      const wt = t.br?.worktreeDir || null;
      const liveWt = wt && existsSync(wt) ? wt : null;                 // skip already-removed worktrees
      const feature = liveFeature(t.br);        // 07-3 C14: a dropped name may be a newer run's branch
      // Skip merged/deleted. The commit just noted says that it is there: whether it still is, is asked when it is deleted.
      // null: git did not say, so it is not taken for gone, and nothing is said of it that only holds where it is there. A
      // project whose folder is away has no branch to delete or to name.
      const at = feature && existsSync(t.projectDir) ? tips.get(t.key) ?? await branchTip(t.projectDir, feature) : '';
      const branch = at === '' ? null : ownBranchOf(t.br);
      if (branch) branches.push({ t, branch });
      else if (at && t.br.archiveBranch?.gone) report.warnings.push(`${t.label}kept ${feature}: it was made again after an archive of this run had deleted it; delete it yourself when nothing needs it`);
      else if (at !== '' && t.br.archiveBranch?.deleting) report.warnings.push(`${t.label}left ${feature} alone: Worca had stopped while an archive was deleting it, and a person may have made it again since; if it is there, delete it yourself when nothing needs it`);
      if (liveWt || branch) warn(t, await removeWorktree({ projectDir: t.projectDir, worktreeDir: liveWt ?? goneCheckoutOf(t.br), force: true }));
      if (state?.target !== 'workspace') report.worktree = liveWt;
    }

    // 2b) The detached run root, under the same §8.13 assertions rmGuarded enforces
    //     everywhere (`<worcaHome>/runs/` prefix + basename === pipelineId). Without
    //     this, archiving a paused or interrupted detached run from the UI would leave
    //     the generated CLAUDE.md, mcp.json, run.json, the workspace skill mount and
    //     the emptied repos/ shell on disk permanently. Archiving KEEPS the pipelines
    //     row, so the boot sweep can still resolve this id — but the run root is gone
    //     and unreclaimable-by-id later, so it must be removed here, not deferred.
    //     A legacy run simply has no such dir, so this is a no-op there.
    if (existsSync(runRoot)) {
      const res = await rmGuarded(runRoot, { worcaHome: worcaHome(), pipelineId: row.id });
      if (res.removed) report.runRoot = runRoot;
      else if (existsSync(runRoot)) report.warnings.push(`run-root: ${res.reason || 'removal refused'}`);
    }
  });
  // 2c) The branches last: a worktree an agent made anywhere in the run root can hold one, and git keeps it until then. The
  //     removal can take minutes, so what is known of a branch is asked for only now, and again right before it goes.
  for (const { t, branch } of branches) {
    const tip = t.br.archiveBranch?.tip;
    const keep = () => branchNeeded(row, t, branch);
    const byHand = 'delete it yourself when nothing needs it';
    const why = await keep() || (tip ? await branchHoldsOthersWork(row, t, branch, tip) : `it is not known what the branch was at when the archive began; ${byHand}`);
    // Something else may have deleted it since the archive began: then nothing was kept.
    const now = why ? await branchTip(t.projectDir, branch) : null;
    const mark = (is) => updateBranchRecords(row.id, [t.key], (br) => { br.archiveBranch = { tip, ...is }; });
    // A commit that a person made can be on it: the record says which one the branch is at, so there is a way back. It says so
    // right before the branch goes: Worca may stop right after, and nobody can tell then who deleted a branch that is not there.
    const keepOrNote = async () => {
      const needed = await keep();
      if (needed) return needed;
      mark({ deleting: true });
      appendAuditById(row.id, `${t.label}Deleting the local branch \`${branch}\`, which is at \`${tip}\`.`, { actor: by });
      return null;
    };
    const res = !why ? await deleteBranchIfAt({ projectDir: t.projectDir, branch, sha: tip, keep: keepOrNote }) : now === '' ? { reason: 'missing' }
      : tip || now ? { reason: 'needed', why } : { reason: 'no-answer', stderr: `git gave no answer about ${branch}; if it is there, ${byHand}` };
    if (res.deleted) {
      mark({ gone: true });
      if (state?.target !== 'workspace') report.branch = branch;
    } else if (res.reason === 'needed') report.warnings.push(`${t.label}kept ${branch}: ${res.why}`);
    else if (res.reason === 'moved' || res.reason === 'unknown-base') report.warnings.push(`${t.label}kept ${branch}: it has moved since the run was archived; ${byHand}`);
    else if (res.reason === 'checked-out') report.warnings.push(`${t.label}branch-delete: git keeps ${branch} for its checkout in ${holderText(res.holder)}`);
    else if (res.reason !== 'missing') report.warnings.push(`${t.label}branch-delete: ${res.stderr || 'failed'}`);
    // Git refused at the last moment. Where it went all the same, or git does not say, the mark stays.
    if (res.reason === 'update-ref' && await branchTip(t.projectDir, branch)) mark({});
  }

  // 3) The run folder itself (prompt.md, pipeline.md header, extras/, any
  //    pipeline-local md). Everything else lives inside it.
  if (runDir && waiting.length) report.warnings.push(`kept the list of its changes: ${waiting.join(', ')} cannot be found now; if it comes back, restore the run to apply or discard them`);
  else if (runDir) {
    await removeFolderTree(join(worcaHome(), 'store'), runDir).catch((e) => {
      if (e?.code !== 'ENOTDIR' && !e?.closed) throw e;
      report.warnings.push(`run folder: ${e.message}; what is left of it stays`);   // an agent's link: never followed; or a folder it closed to Worca
    });
  }

  // 4) Soft delete: the run's statistical record is permanent (spec §6.7). The
  //    FS was reclaimed above; the row, stamped archived_at by the claim, now only carries history. The artifacts
  //    INDEX rows are deleted explicitly — their files were just unlinked, and
  //    the CASCADE that used to clear them no longer fires (no row DELETE).
  //    pipeline_steps and the other children stay: stats fallback sums need them.
  // P1 (P1b S17, P5 S8): archiving a PENDING Folder run is Discard + archive — its copy went with the run root above,
  // the folder is never touched. The audit lands after the tx: appendAuditById opens its own tx(), and a nested one
  // throws (swallowed), so inside this tx it would silently never land.
  // A copy whose changes were never listed has no record to settle, and goes with a line of its own. One that was out of sight
  // has not gone: its changes still wait.
  const folderDiscarded = [];
  const neverListed = [];
  const settle = (key, rec, dir, discard) => {
    if (rec?.unseenAtArchive && !unapplied.has(key)) return;
    if (rec?.changes?.state === 'pending') { discard(); folderDiscarded.push(dir); }
    else if (unapplied.has(key)) neverListed.push(dir);
  };
  tx(() => {
    if (row.target === 'workspace') {
      // P5: every pending Folder member (workspace_meta.projects[i].workMode), whatever the run's own mode
      const wm = parseJson(getDb().prepare('SELECT workspace_meta FROM pipelines WHERE id = ?').get(row.id)?.workspace_meta);
      const discardedAt = new Date().toISOString();
      for (const p of Array.isArray(wm?.projects) ? wm.projects : []) {
        const rec = p?.workMode === 'folder' ? wm.branches?.[p.projectKey] : null;
        settle(p?.projectKey, rec, rec?.realDir || p?.projectDir || '', () => {
          writeChangesRecordInTx(row.id, { state: 'discarded', discardedAt }, { memberKey: p.projectKey });
        });
      }
    } else if (workModeOfRow(row) === 'folder') {
      const cur = parseJson(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(row.id)?.branch);
      settle(row.project_key, cur, cur?.realDir || state?.projectDir || '', () => {
        getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?')
          .run(JSON.stringify({ ...cur, changes: { ...cur.changes, state: 'discarded', discardedAt: new Date().toISOString() } }), row.id);
      });
    }
    getDb().prepare('DELETE FROM artifacts WHERE pipeline_id = ?').run(row.id);
    // The run dir (and with it diff-patch.patch) was just removed, so nothing could
    // re-anchor these comments and creation is refused from here on. They die with
    // the artifacts index rather than lingering as unreachable rows — the declared
    // pipelines cascade cannot do it, because the pipelines row is never DELETEd
    // (see this file's header).
    deleteCommentsForRun(row.id);
  });
  const left = existsSync(runRoot);   // the warning above says why
  for (const dir of folderDiscarded) appendAuditById(row.id, `Discarded the run's changes (archived)${byActor(by)}; \`${dir}\` was not touched.${left ? ' Its copy could not all be deleted.' : ''}`, { actor: by });
  for (const dir of neverListed) appendAuditById(row.id, `${left ? 'Could not delete all of' : 'Deleted'} the run's copy with changes that were never listed (archived)${byActor(by)}; \`${dir}\` was not touched.`, { actor: by });
  // Nobody sees the answer of an archive that the server finishes at its start, or of the clean-up's.
  for (const w of report.warnings.slice(before)) appendAuditById(row.id, `Left in place by the archive: ${w}.`, { actor: by });

  return report;
}

/**
 * The inverse of archivePipeline: clear a soft-deleted row's `archived_at` so the run
 * is listed (and chain-gated) again. Nothing on disk comes back — the archive contract
 * reclaimed the run dir, the branch and the artifacts, so a restored run is a read-only
 * record with a working PR link and its audit timeline — never resumable (its resume
 * point is cleared; a paused row comes back interrupted). Mirrors the archive preamble
 * (same store-key resolution, same lookupRow, same guards) so the two routes stay
 * symmetrical.
 * @param {{ projectDir?:string, key?:string, workspaceKey?:string, id:string }} args
 * @returns {Promise<null | { ok, id, restored, warnings } | { ok, id, alreadyActive, warnings }>}
 *          null => no pipeline with that id (404). Throws err(code:'RUNNING') for the
 *          defensive active-status guard (an archived run cannot be live, so this only
 *          fires on a corrupt row — the HTTP route refuses live runs earlier anyway).
 *          An active (never-archived, or already restored) row short-circuits to
 *          { alreadyActive: true } — idempotent, like archive's alreadyArchived.
 */
export async function restorePipeline({ projectDir = null, key = null, workspaceKey = null, id } = {}) {
  if (!id || typeof id !== 'string') throw err('id is required', 'BAD_REQUEST');

  const storeKey = workspaceKey
    ? `workspaces/${workspaceKey}`
    : (key || (projectDir ? projectKey(projectDir) : null));
  if (!storeKey) throw err('projectKey, projectDir or workspaceKey is required', 'BAD_REQUEST');

  const row = lookupRow(storeKey, id);
  if (!row) return null;
  if (LIVE_SET.has(String(row.status || '').toLowerCase())) {
    throw err('cannot restore a running pipeline', 'RUNNING');
  }
  if (row.deleted_at) throw err('pipeline was deleted', 'DELETED');
  if (!row.archived_at) {
    return { ok: true, id: row.id, alreadyActive: true, warnings: [] };
  }
  // Archive reclaimed the run dir a resume runs out of, so the resume point is dead
  // weight: drop it, and a PAUSED row becomes interrupted (the db.mjs v2-upgrade idiom;
  // Statistics buckets the two together). Left paused it would sit in Needs you for
  // good, offering a Resume that can only fail.
  const wasPaused = String(row.status || '').toLowerCase() === 'paused';
  tx(() => {
    getDb().prepare(`UPDATE pipelines SET archived_at = NULL, resume_point = NULL${wasPaused ? ", status = 'interrupted'" : ''} WHERE id = ?`).run(row.id);
  });
  return { ok: true, id: row.id, restored: true, ...(wasPaused ? { wasPaused: true } : {}), warnings: [] };
}

/** The retained members, each with its repository: a workspace member's from state.projects, else the run's. */
function retainedTargets(state, retained, projectDir = null) {
  const projects = Array.isArray(state.projects) ? state.projects : [];
  const dirByKey = new Map(projects.map((p) => [p.projectKey, p.projectDir]));
  return retained.members.map((member) => ({
    ...member,
    projectDir: state.target === 'workspace'
      ? (dirByKey.get(member.projectKey) || null)
      : (state.projectDir || projectDir || null),
  }));
}

/** Saves with the run what an agent changed in the files Worca mounted at `scope`. The warnings; `unsaved` gets what could not
 *  be looked at or copied for now. */
function rescueScope({ row, state, targets, runDir, unsaved }, scope, entries) {
  const runRoot = join(worcaHome(), 'runs', row.id);
  return rescueModifiedMounts({
    baseDir: scope === 'runRoot' ? runRoot : memberCheckoutDir(targets, scope, join(runRoot, 'repos')),
    entries, pipelineDir: runDir, scope, pipelineId: row.id, links: (state?.branches?.[scope] ?? state?.branch)?.mountLinks, unsaved,
  });
}

/**
 * The release half shared by Discard worktree and Apply to branch. It does four things in order:
 *   - rescues edited mounts and stray files out of the run root and copies its run.json (while it exists);
 *   - removes each target's worktree, plus `target.dropBranch`: the hidden branch of a run merged back into its source;
 *   - stamps each removed member's record through `stamp(br, projectKey)` in ONE targeted UPDATE;
 *   - removes the run root once nothing is retained (`report.remaining === 0`).
 * It fills `report.worktrees`, `report.remaining`, `report.warnings` and `report.runRoot` in place.
 */
async function releaseRetainedTargets({ row, state, targets, runDir, report, stamp }) {
  const runRoot = join(worcaHome(), 'runs', row.id);
  const unsaved = [];
  if (existsSync(runRoot) && runDir) {
    const manifest = await readRunManifest(runRoot, { strict: true }).catch((err) => {
      unsaved.push(RUN_MANIFEST_FILE);
      report.warnings.push(`what an agent changed in the files Worca mounted could not be looked for: ${err.message}`);
      return null;
    });
    for (const [scope, entries] of Object.entries(injectedRecordsOf(manifest))) {
      report.warnings.push(...await rescueScope({ row, state, targets, runDir, unsaved }, scope, entries));
    }
    report.warnings.push(...await scanStrayEntries({ runRoot, pipelineDir: runDir, unsaved }));
    await copyRunManifestTo(runRoot, runDir);
  }

  const clearedKeys = [];
  for (const target of targets) {
    const result = await removeWorktree({
      projectDir: target.projectDir, worktreeDir: target.worktreeDir, branch: target.dropBranch || null, force: true,
    });
    for (const step of result.steps.filter((s) => !s.ok)) {
      report.warnings.push(`${target.projectKey || 'project'}: ${step.step}: ${step.stderr || 'failed'}`);
    }
    if (!existsSync(target.worktreeDir)) {
      report.worktrees.push(target.worktreeDir);
      clearedKeys.push(target.projectKey ?? null);
    } else {
      report.remaining += 1;
      report.warnings.push(`${target.projectKey || 'project'}: worktree still exists at ${target.worktreeDir}`);
    }
  }

  // Targeted update: stamp ONLY the released members. A full writeState would
  // restamp updated_at (the stats terminal-write proxy), NULL resume_point, and
  // rewrite pipeline_steps — none of which a checkout reclaim may touch.
  if (clearedKeys.length) {
    const parse = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
    tx(() => {
      const fresh = getDb().prepare('SELECT branch, workspace_meta FROM pipelines WHERE id = ?').get(row.id);
      if (state.target === 'workspace') {
        const wm = typeof fresh?.workspace_meta === 'string' ? parse(fresh.workspace_meta) : fresh?.workspace_meta;
        // NEVER write a rebuilt {} here: workspace_meta carries the whole §5.2
        // superset (projects/projectKeys/checkpointRefs/runRootMode). Unreadable
        // or branch-less meta is reported, not overwritten.
        if (!wm || typeof wm !== 'object' || !wm.branches || typeof wm.branches !== 'object') {
          // A NULL column is the manifest-only case (Task 11) — nothing to clear,
          // nothing to warn about. Warn only when a non-null column is corrupt.
          if (fresh?.workspace_meta != null) {
            report.warnings.push('retention stamp not cleared: workspace metadata is unreadable');
          }
          return;
        }
        let touched = false;
        for (const k of clearedKeys) { const br = wm.branches[k]; if (br) { stamp(br, k); touched = true; } }
        if (touched) {
          getDb().prepare('UPDATE pipelines SET workspace_meta = ? WHERE id = ?')
            .run(JSON.stringify(wm), row.id);
        }
      } else {
        const br = typeof fresh?.branch === 'string' ? parse(fresh.branch) : fresh?.branch;
        if (!br || typeof br !== 'object') {
          if (fresh?.branch != null) { // NULL column = manifest-only discard: silent skip
            report.warnings.push('retention stamp not cleared: branch metadata is unreadable');
          }
          return;
        }
        stamp(br, clearedKeys[0]);
        getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify(br), row.id);
      }
    });
  }
  // The run root goes only once nothing is retained AND the rescue above ran. Discard refuses a missing
  // pipeline directory before getting here; Apply tolerates one, so it keeps the run root and says why.
  // P5: a mixed workspace's pending Folder member lives in the same run root: keep it until that member is applied or discarded.
  // So does a checkout whose work nobody committed (the server stopped before the run could)
  const pending = !!folderApplyRetainFor(row) || (await uncommittedCheckoutsOf(findPipelineRowById(row.id))).length > 0;
  if (existsSync(runRoot) && report.remaining === 0 && runDir && !unsaved.length && !pending) {
    const removal = await removingWorktreesIn(runRoot, reclaimTargets(row, state).map((t) => t.projectDir),
      () => rmGuarded(runRoot, { worcaHome: worcaHome(), pipelineId: row.id }));
    if (removal.removed) report.runRoot = runRoot;
    else report.warnings.push(`run-root: ${removal.reason || 'removal refused'}`);
  } else if (existsSync(runRoot) && report.remaining === 0 && !pending) {
    report.warnings.push(runDir ? `run-root kept until the next start of Worca: ${unsaved.join(', ')} could not be copied out of it`
      : 'run-root kept: the pipeline directory to rescue it into is missing');
  }
}

/**
 * Explicitly reclaim worktrees retained after a teardown commit failure while
 * preserving the pipeline row and artifact directory. Every live checkout is
 * snapshotted first; any snapshot failure aborts before removal.
 */
export async function discardRetainedWorktrees({ projectDir = null, key = null, workspaceKey = null, id, by = null } = {}) {
  if (!id || typeof id !== 'string') throw err('id is required', 'BAD_REQUEST');
  const storeKey = workspaceKey
    ? `workspaces/${workspaceKey}`
    : (key || (projectDir ? projectKey(projectDir) : null));
  if (!storeKey) throw err('projectKey, projectDir or workspaceKey is required', 'BAD_REQUEST');

  const row = lookupRow(storeKey, id);
  if (!row) return null;
  if (row.is_test) throw err(TRY_STAYS_IN_COPY_TEXT, 'TEST_TRY');   // 3a (final review round 2): the runner cleans a try's checkout
  if (LIVE_SET.has(String(row.status || '').toLowerCase())) {
    throw err('cannot discard a running pipeline worktree', 'RUNNING');
  }
  const runRoot = join(worcaHome(), 'runs', row.id);
  let retained = retainedWorkFor(row);
  if (!retained && existsSync(runRoot)) {
    // The DB stamp is teardown's LAST best-effort write and can be lost (F2's
    // crash window). The run.json retain ledger is written earlier — honor it so
    // manifest-only retention is still discardable instead of a permanent wedge
    // (archive refuses it; this is the only exit). existsSync keeps it
    // self-clearing, same contract as retainedWorkFor.
    const manifest = await readRunManifest(runRoot, { strict: true });
    const live = await retainedInManifest(row, manifest);
    if (live.length) retained = { reason: manifest.retain.reason || 'unknown', members: live };
  }
  if (!retained) {
    return { ok: true, id: row.id, discarded: false, remaining: 0, worktrees: [], patches: [], runRoot: null, warnings: [] };
  }

  const { state } = (await readPipelineByKey(storeKey, row.id)) || { state: null };
  if (!state) throw err('pipeline state is unavailable', 'BAD_REQUEST');
  const storeRootDir = projectStorePath(storeKey);
  const runDir = await findRunDir(join(storeRootDir, 'pipelines'), row.id);   // null: an archive took it before the work came back

  const targets = retainedTargets(state, retained, projectDir);
  if (targets.some((t) => !t.projectDir)) {
    throw err('cannot discard retained work: a member repository could not be resolved', 'SNAPSHOT_FAILED');
  }

  // Snapshot ALL members before deleting ANY member, straight to their final
  // files. This prevents a later snapshot failure from leaving a half-discarded
  // workspace, without ever holding a whole patch in memory.
  const patchDir = runDir || await patchDirFor(row.id);
  await mkdir(patchDir, { recursive: true });
  const patches = [];
  const lockNotes = [];
  for (const target of targets) {
    const name = retainedWorkPatchName(state.target === 'workspace' ? (target.projectKey || 'member') : null);
    const snap = await snapshotWorktreePatch(target.worktreeDir, join(patchDir, name));
    for (const lock of snap.clearedLocks || []) lockNotes.push(staleGitLockNote(lock));
    const unsaved = snap.ok ? snap.leftOut : `git ${snap.step} failed: ${snap.message}`;
    if (unsaved) throw err(`cannot save recovery patch for ${target.projectKey || target.worktreeDir}: ${unsaved}`, 'SNAPSHOT_FAILED');
    if (snap.file) { // a clean tree yields no patch — nothing to record
      if (runDir) recordArtifact(row.id, 'retained-work-patch', name);
      patches.push(snap.file);
    }
  }

  const report = {
    ok: true, id: row.id, discarded: false, remaining: 0, worktrees: [], patches,
    runRoot: null, warnings: lockNotes,
  };
  await releaseRetainedTargets({ row, state, targets, runDir, report,
    stamp: (br) => { delete br.commitFailed; br.worktreeRemoved = true; br.branchKept = true; } });
  // 07-3 Δ8 (README Q12): a run whose steps do not change the project kept files, not commits — its branch never moved.
  // Discard drops them and the branch; only a branch this run created (baseSha) that still points there. A record found
  // only in run.json carries no code and keeps its branch.
  const dropped = [];
  for (const t of targets) {
    if (t.code !== RETAIN_REASONS.NOT_WRITTEN || !report.worktrees.includes(t.worktreeDir)) continue;
    const rec = state.target === 'workspace' ? state.branches?.[t.projectKey] : state.branch;
    const res = await deleteBranchIfAt({ projectDir: t.projectDir, branch: t.branch, sha: rec?.baseSha });
    if (res.deleted) dropped.push(t.projectKey ?? null);
  }
  if (dropped.length) {
    const at = new Date().toISOString();
    updateBranchRecords(row.id, dropped, (br) => { br.branchKept = false; br.branchDeleted = { reason: 'unchanged', at }; });
  }
  report.discarded = report.remaining === 0;
  appendAuditById(row.id,
    `Discarded ${report.worktrees.length} retained worktree(s)${byActor(by)} after saving recovery patch(es): ` +
    patches.map((p) => `\`${p}\``).join(', '), { actor: by });
  return report;
}

/** JSON column or already-parsed value → object, else null. */
const parseJson = (t) => (typeof t === 'object' ? t : parseJsonOr(t, null));

/**
 * The merge back teardown would have done (run-harness `_mergeBack`) for a run on its source branch whose
 * retained work was just committed: fast-forward the source to the hidden branch, only for a run that
 * ended `done`. Returns the record to store on `branch.mergeBack`. Never throws.
 */
async function finishMergeBack({ row, projectDir, br, branch }) {
  const at = new Date().toISOString();
  const notMerged = (kind, reason, paths = null, holder = null) => ({ merged: false, kind, reason, at,
    ...(Array.isArray(paths) && paths.length ? { paths } : {}), ...(holder ? { holder } : {}) });
  if (row.status !== 'done') return notMerged('not-done', `the run ended ${row.status || 'early'}`);
  try {
    const to = await commitOf(projectDir, `refs/heads/${branch}`);
    if (!to) return notMerged('failed', `could not read ${branch}`);
    const r = await fastForwardSource({ projectDir, base: br.source, to, message: `worca: fast-forward ${br.source} to run ${row.id}` });
    if (!r.ok) return notMerged(r.kind, r.error, r.paths, r.holder);
    return { merged: true, sha: r.to, commits: r.commits, at, ...(r.holder ? { holder: r.holder } : {}) };
  } catch (e) {
    return notMerged('failed', e?.message || String(e));
  }
}

/**
 * Apply to branch (the summary card's worktree notice). It retries the end-of-run commit that failed in each
 * retained worktree (worktree.mjs commitStagedWork: the teardown commit, its hook bypass for detached runs
 * only). Then it does what teardown does after a good commit:
 *   - records the commit;
 *   - finishes the merge back of a run on its source branch;
 *   - releases the worktree, and the run root once nothing is retained, through Discard's own tail.
 * A member whose commit fails again keeps its worktree and its stamp, refreshed with git's new message.
 * results.json is not touched: its counts were frozen before teardown and already include this work.
 * The work runs under the run lock (checkout.mjs), so it never races a Check out, a Discard of the checkout,
 * an Update branch or a Discard worktree (its route takes the same lock, Task 4). The post-run base check
 * runs after the lock is released.
 * @returns {Promise<null | { ok, id, applied:[{projectKey, branch, sha, committed, hooksBypassed, mergeBack?}],
 *   failed:[{projectKey, branch, step, message}], remaining, worktrees, runRoot, warnings }>}
 *   null => no pipeline with that id (404). Throws err(code: 'BAD_REQUEST'|'RUNNING').
 */
export async function applyRetainedWork({ projectDir = null, key = null, workspaceKey = null, id, by = null } = {}) {
  if (!id || typeof id !== 'string') throw err('id is required', 'BAD_REQUEST');
  const storeKey = workspaceKey
    ? `workspaces/${workspaceKey}`
    : (key || (projectDir ? projectKey(projectDir) : null));
  if (!storeKey) throw err('projectKey, projectDir or workspaceKey is required', 'BAD_REQUEST');
  const found = lookupRow(storeKey, id);
  if (!found) return null;
  const report = await withRunLock(found.id, () => applyRetainedUnderLock({ storeKey, id: found.id, projectDir, by }));
  if (report && report.applied.length) {
    // Teardown's post-run base check (D9) on the branch's new tip, outside the lock (it may fetch). Lazy import, as the harness does.
    const { afterRunBaseCheck } = await import('./base-conflicts.mjs');
    await afterRunBaseCheck(report.id).catch(() => {});
  }
  return report;
}

/**
 * Which of the files Worca put in the kept checkout `t` are still there. `mounts` are its records of them
 * (`commitFailed.mountsLeft`: teardown could not take them out). They are not the run's work (a skill may be the person's
 * own, never committed), so its commit leaves them out. What the branch has already stays. Throws when git cannot tell.
 */
async function mountsLeftIn(t, mounts) {
  const left = [];
  for (const e of mounts) {
    const rel = e.kind === 'claudeMdSection' || e.kind === 'engineConfig' ? null : gitPathOf(t.worktreeDir, e.path);
    if (!rel || !mayBeThere(join(t.worktreeDir, rel))) continue;
    const has = await headHas(t.worktreeDir, rel);
    if (has === null) throw new Error(`git cannot tell whether the branch has ${rel}`);
    if (!has) left.push(rel);
  }
  return left;
}

async function applyRetainedUnderLock({ storeKey, id, projectDir, by }) {
  const row = lookupRow(storeKey, id);          // re-read under the lock: a Discard may have won the race
  if (!row) return null;
  if (row.is_test) throw err(TRY_STAYS_IN_COPY_TEXT, 'TEST_TRY');   // 3a (final review round 2): a try's work never lands on a branch
  if (LIVE_SET.has(String(row.status || '').toLowerCase())) {
    throw err('cannot apply the work of a running pipeline', 'RUNNING');
  }
  const report = { ok: true, id: row.id, applied: [], failed: [], remaining: 0, worktrees: [], runRoot: null, warnings: [] };
  const retained = retainedWorkFor(row);
  if (!retained) return report;                 // nothing (left) to apply: idempotent
  const { state } = (await readPipelineByKey(storeKey, row.id)) || { state: null };
  if (!state) throw err('pipeline state is unavailable', 'BAD_REQUEST');
  const runDir = await findRunDir(join(projectStorePath(storeKey), 'pipelines'), row.id);
  const targets = retainedTargets(state, retained, projectDir);
  if (targets.some((t) => !t.projectDir)) {
    throw err('cannot apply retained work: a member repository could not be resolved', 'BAD_REQUEST');
  }
  const records = new Map(branchRecordsOf(row));
  const modeOf = (br) => br?.runRootMode || parseJson(row.workspace_meta)?.runRootMode || 'legacy';
  // The run's commit message, rebuilt now with teardown's builder (commit-message.mjs): one summary for every
  // member, each member's own staged stats, and the Worca-Run trailer. Teardown: title || baseName || 'changes'.
  const summary = await readCommitSummary({ pipelineId: row.id, pipelineDir: runDir, storeRoot: projectStorePath(storeKey) });
  const title = row.title || row.base_name || 'changes';
  const message = (changes) => buildRunCommitMessage({ title, runId: row.id, summary, changes });
  const at = new Date().toISOString();
  const outcome = new Map();                     // projectKey -> { sha, hooksBypassed, mergeBack }
  const saved = [];                              // what the rescue of edited mounts said
  const released = [];
  for (const t of targets) {
    const br = records.get(t.projectKey) || {};
    // Teardown excludes the memory mount only when the run mounted it, and the mount is refused on a checkout
    // that tracks the path: there, `rm --cached` of the exclude would commit the deletion of the project's own files.
    const exclude = new Set((await indexTracks(t.worktreeDir, MEMORY_RULES_REL)) === false ? [MEMORY_RULES_REL] : []);
    // Only for a checkout that still has Worca's files in it: what else stands where one was is the project's.
    const mounts = br.commitFailed?.mountsLeft;
    if (mounts) {
      try {
        for (const rel of await mountsLeftIn(t, mounts)) exclude.add(rel);
        // Before the commit: the checkout goes after it, and what cannot be saved for now would go with it.
        const unsaved = [];
        const edited = await rescueScope({ row, state, targets, runDir, unsaved }, t.projectKey, mounts);
        saved.push(...edited);
        if (!runDir && edited.length) throw new Error('what an agent changed in the files Worca put there cannot be saved: the folder of the run is not found');
        if (unsaved.length) throw new Error(`what an agent changed in ${unsaved.join(', ')} could not be saved`);
      } catch (e) {
        report.failed.push({ projectKey: t.projectKey, branch: t.branch, step: 'status', message: e.message });
        continue;
      }
    }
    // A sandbox run's retained work came from an untrusted machine: commit it with no repo hook, as teardown does.
    const remote = !!execEnvOfRow(row) && execEnvOfRow(row) !== 'local';
    const c = await commitStagedWork(t.worktreeDir, { message, exclude: [...exclude], bypassHooks: modeOf(br) === 'detached', hooksOff: remote, branch: t.branch });
    if (!c.ok) {
      report.failed.push({ projectKey: t.projectKey, branch: t.branch, step: c.step, message: c.message });
      continue;
    }
    const mergeBack = br.sameAsSource === true ? await finishMergeBack({ row, projectDir: t.projectDir, br, branch: t.branch }) : null;
    outcome.set(t.projectKey, { sha: c.sha, hooksBypassed: c.hooksBypassed, unseen: c.unseen, mergeBack });
    report.applied.push({ projectKey: t.projectKey, branch: t.branch, sha: c.sha, committed: c.committed,
      hooksBypassed: c.hooksBypassed, ...(mergeBack ? { mergeBack: { ...mergeBack, source: br.source || null } } : {}) });
    released.push({ ...t, dropBranch: mergeBack?.merged === true ? t.branch : null });
  }
  // What teardown records after a good commit. This happens even when the worktree removal below fails:
  // the work is safely on the branch now. A member that failed again gets git's newest message.
  updateBranchRecords(row.id, [...outcome.keys()], (br, k) => {
    const o = outcome.get(k);
    delete br.commitFailed;
    if (!o.unseen) br.workSettled = true;   // as in teardownMember
    if (o.sha) br.commit = o.sha;
    if (o.mergeBack) br.mergeBack = o.mergeBack;
    br.retainedApplied = { at, ...(o.sha ? { sha: o.sha } : {}), ...(o.hooksBypassed ? { hooksBypassed: true } : {}) };
  });
  updateBranchRecords(row.id, report.failed.map((f) => f.projectKey), (br, k) => {
    const f = report.failed.find((x) => x.projectKey === k) || report.failed[0];
    br.commitFailed = { ...(br.commitFailed || {}), code: br.commitFailed?.code || RETAIN_REASONS.COMMIT_FAILED,
      step: f.step, message: f.message, at };
  });
  report.remaining = report.failed.length;      // a member that failed again keeps the run root alive
  if (released.length) {
    await releaseRetainedTargets({ row, state, targets: released, runDir, report,
      stamp: (br, k) => { br.worktreeRemoved = true; br.branchKept = outcome.get(k)?.mergeBack?.merged !== true; } });
  }
  report.warnings.push(...saved.filter((w) => !report.warnings.includes(w)));   // the release says the same, unless run.json is gone
  // The run.json retain ledger must forget the applied members too: Archive's guard and the boot sweep trust
  // it as much as the DB stamp. Their work is on the branch now, even when a worktree removal failed and kept
  // the folder (and with it the run root). A member that failed again stays listed. `retain: null` is what
  // teardown writes when nothing is retained.
  const runRoot = join(worcaHome(), 'runs', row.id);
  if (released.length && existsSync(runRoot)) {
    const cur = await readRunManifest(runRoot);
    if (Array.isArray(cur?.retain?.members)) {
      const appliedDirs = new Set(released.map((t) => t.worktreeDir));
      const left = cur.retain.members.filter((m) => !appliedDirs.has(m?.worktreeDir));
      await updateRunManifest(runRoot, { retain: left.length ? { ...cur.retain, members: left } : null });
    }
  }
  for (const a of report.applied) {
    appendAuditById(row.id, `Applied the retained work${byActor(by)}: ${a.committed && a.sha ? `committed \`${a.sha.slice(0, 10)}\` on` : 'nothing new to commit on'} \`${a.branch}\``
      + `${a.hooksBypassed ? ' (commit hooks bypassed, as at the end of a detached run)' : ''}`
      + `${a.mergeBack ? (a.mergeBack.merged ? `; merged back into \`${a.mergeBack.source}\`` : `; not merged back into \`${a.mergeBack.source}\`: ${a.mergeBack.reason}`) : ''}.`, { actor: by });
  }
  for (const f of report.failed) {
    appendAuditById(row.id, `Apply to branch failed for \`${f.branch}\`${byActor(by)} at git ${f.step}: ${f.message}. The worktree stays.`, { actor: by });
  }
  return report;
}

// Compat alias. The server now calls `archivePipeline` directly; this name is
// kept for the pre-existing suites (test/pipeline-delete.test.mjs,
// test/persist-roundtrip.test.mjs) that assert the FS/branch reclamation half
// under the old name — which archive still performs in full.
/** Delete (runs redesign §3.2): permanent. archivePipeline removes the run's files, worktree and local branch (remote
 *  branches and PRs are never touched); then the row is anonymised in place and stamped deleted_at. The row itself
 *  stays so its cost stays in Statistics, which sums every pipelines row. Inside `withRunLock(id)`, as archivePipeline. */
export async function purgePipeline({ projectDir = null, key = null, workspaceKey = null, id, by = null } = {}) {
  const db = getDb();
  const row = db.prepare('SELECT deleted_at FROM pipelines WHERE id = ?').get(String(id));
  if (!row) throw Object.assign(new Error('pipeline not found'), { code: 'NOT_FOUND' });
  if (row.deleted_at) return { ok: true, id, alreadyDeleted: true, deleted: true, warnings: [] };
  // An archived run too: the stamp does not say that its files are gone (archivePipeline), and nothing leads to them after this.
  const report = await archivePipeline({ projectDir, key, workspaceKey, id, by, forGood: true });
  if (!report) return null;            // archivePipeline found no row for this scope: the bulk wrapper reports "run not found"
  delete report.alreadyArchived;       // not a no-op: the row is deleted now
  // No list and no page leads to the run's record after this.
  const records = branchRecordsOf(findPipelineRowById(id)).map(([, br]) => br);
  for (const b of deletedBranches(records)) console.log(`[worca] run ${id} is deleted; its local branch ${b.name} was at ${b.tip}`);
  const ts = new Date().toISOString();
  tx(() => {
    db.prepare(`UPDATE pipelines SET title = 'deleted run', prompt = NULL,
      credit_key = COALESCE(credit_key, LOWER(started_by)), started_by = NULL, started_by_source = NULL,
      archived_at = COALESCE(archived_at, ?), deleted_at = ? WHERE id = ?`).run(ts, ts, String(id));
    db.prepare('DELETE FROM run_tags WHERE pipeline_id = ?').run(String(id));
    db.prepare('DELETE FROM run_labels WHERE pipeline_id = ?').run(String(id));
    db.prepare('DELETE FROM run_tag_events WHERE pipeline_id = ?').run(String(id));   // tag history is part of the record
    db.prepare('DELETE FROM run_group_members WHERE pipeline_id = ?').run(String(id));
  });
  return { ...report, deleted: true };
}

export { archivePipeline as deletePipeline };
