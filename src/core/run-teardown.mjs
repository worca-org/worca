// src/core/run-teardown.mjs — what a live run leaves behind when it ends: the agents' work committed onto its branch,
// Worca's own files taken out of the checkouts, the checkouts removed or kept (a commit that failed, a keep policy), and
// the run root cleaned.
//
// Each function is a method of the run harness (`host`), which keeps the state and one line per method; they call each
// other through it, so a method replaced on a harness is the one that runs.
import { resolve, join, dirname, basename } from 'node:path';
import { existsSync } from 'node:fs';
import { realpath, lstat } from 'node:fs/promises';
import { appendAudit } from './runs/run-record.mjs';
import { recordArtifact } from './runs/artifact-index.mjs';
import { staleGitLockNote } from './git-lock.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { inRealFolder } from './real-folder.mjs';
import { openCheckout } from './mount-folder.mjs';
import { readRegularText } from './regular-file.mjs';
import { retainedWorkPatchName } from './results.mjs';
import { WORK_DIR_NAME, NO_PROJECT_KEY } from '../shared/no-project.mjs';
import { harvestWork, WORK_ARTIFACT_KIND } from './no-project-work.mjs';
import { worcaHome } from './projects.mjs';
import {
  stripClaudeMdFence, removeRunMcpConfig, RETAIN_REASONS, rescueModifiedMounts, removeInjectedPaths,
  updateRunManifest, removeRunScratch, scanStrayEntries, copyRunManifestTo, rmGuarded, appendRunManifestWarnings,
} from './run-manifest.mjs';
import { writesProjectOf, nothingChangedOf, notWrittenText } from '../shared/graph/writes-project.mjs';
import { removeWorktree, snapshotWorktreePatch, deleteBranchIfAt } from './worktree.mjs';
import { removingWorktreesIn } from './worktree-registry.mjs';
import { tryProfileOf } from './workflow-tests/try-profile.mjs';
import { createRedactor } from './redact.mjs';
import { readStagedChanges, buildRunCommitMessage } from './commit-message.mjs';
import { errStreamAttr, ERR_STREAM } from './run-text.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';

/** The parenthetical of a workspace member's teardown audit line. Scan + kept wording is
 *  unchanged; an unchanged member's dropped branch says why. */
function memberBranchNote(branch, { readOnly, dropped, merged = false }) {
  if (merged) return `deleted branch \`${branch}\`; merged back into its source`;
  if (readOnly) return `deleted branch \`${branch}\``;
  if (dropped) return `deleted branch \`${branch}\`; no changes`;
  return `kept branch \`${branch}\``;
}

/**
 * Tear down the per-pipeline worktree (C1). Retention policy:
 *   - Remove the checkout and keep the feature branch after a successful (or
 *     unnecessary) commit. If git status/add/commit fails, retain the checkout
 *     so its uncommitted work remains recoverable.
 * Always force:true — agents have edited files, so the non-force path would
 * refuse and leak. Idempotent; safe to call when setup never ran.
 */
export async function teardownWorktree(host) {
  const info = host.branchInfo;
  if (!info || !info.worktreeDir) return;
  host.branchInfo = null; // guard against a double teardown
  await host._teardownMember(host.members[0]?.projectKey ?? null, info, host.state.branch, { detached: false, label: null });
  host.workDir = host.projectDir;
  await host._persist();
}

/**
 * End one member's checkout: the same steps for the three teardown loops. A failed commit is stored on the member's
 * record before anything is taken out of its checkout, so a crash in between still finds the work.
 * The caller guards against a second teardown, rescues edited mounts first and says when a branch goes whatever is
 * on it (`readOnly`); a member it kept for its checks stays in `workDirs`, every other one leaves it.
 * @param {string|null} key the member; null (no member known) has no diff-base ref and no mounts to drop
 * @param {{worktreeDir:string, branch:string}} info
 * @param {object|null} branchRecord the persisted record: a single run's `state.branch`, a member's `state.branches[key]`
 * @param {{detached:boolean, label:string|null, readOnly?:boolean}} o `label` names the member in the log and audit
 *   lines; null: a single legacy run, whose lines name none
 * @returns {Promise<{retained:boolean, kept:boolean, merged:boolean, dropped:boolean, commit:object}>}
 */
export async function teardownMember(host, key, info, branchRecord, { detached, label, readOnly = false }) {
  const wt = info.worktreeDir;
  if (detached) await host._stripClaudeMdSections(key, wt);   // before the commit: that file is not excluded from it
  // Commit the agent's work onto the feature branch BEFORE removal. Without
  // this, removeWorktree(force:true) discards the working tree and the kept
  // branch carries no changes (the staging in _stageWorkingTree is intent-to-add
  // for the reviewer's diff only — it never creates a commit). On error/stop this
  // is what captures the partial work made up to that point.
  const ec = await host._engineConfigState(wt, { ignoreAbort: true });
  const commit = await host._commitWork(info, branchRecord,
    { excludePathspecs: host._excludePathspecs(key), forcePaths: ec.forced, unstagePaths: ec.owned });
  if (key) await host._dropMergeBaseRef(key);
  const retained = await host._recordCommitFailure(commit, { key: label, info, branchRecord });
  // Remove what worca-cc injected, so nothing can be committed dangling, ride the retained-work snapshot or
  // outlive the run root. An engine config file worca did not write stays (_injectedFor).
  if (key) await host._removeMounts(key, wt);
  const merged = await host._mergeBack(key, info, branchRecord, { retained });
  if (branchRecord && !merged && !readOnly && info.branch) {
    // Where the run leaves the branch, for Archive: a commit that is on it later is somebody else's (runs/branch-keep.mjs). A
    // branch that was there before and that the run never moved is not known as one it left.
    const tip = await host._git(['rev-parse', '--verify', '--quiet', `refs/heads/${info.branch}^{commit}`], { cwd: resolve(host.memberByKey.get(key)?.projectDir || host.projectDir), ignoreAbort: true });
    if (tip.ok && tip.stdout.trim() !== branchRecord.startHead) branchRecord.tipSha = tip.stdout.trim();
  }
  const end = { retained, kept: false, merged, dropped: false, commit };
  if (retained) {
    await host._snapshotRetained(info, label);
    return end;
  }
  // Workflow tests 3a (D43): a project try keeps its checkout, and so its run root, until its checks have run; the runner
  // removes both (project-copy.mjs removeTryCheckout). The commit above is on the try's branch in Worca's copy.
  if (detached && tryProfileOf(host).keepCheckout) {
    if (branchRecord) branchRecord.worktreeKept = true;
    return { ...end, kept: true };
  }
  // The branch is kept (done/error/stopped alike), except on a read-only Workspace scan (D5) and after a merge back:
  // the source then holds the same commit and the hidden branch is redundant. A branch this run created and never
  // moved is dropped below (C14).
  const dropBranch = readOnly || merged;
  const res = await removeWorktree({
    projectDir: resolve(host.memberByKey.get(key)?.projectDir || host.projectDir),
    worktreeDir: wt,
    branch: dropBranch ? info.branch : null,
    force: true,
    ...(host._tryGitEnv() ? { gitEnv: host._tryGitEnv() } : {}),
  });
  const who = label === null ? '' : `${label} `;
  for (const s of res.steps.filter((x) => !x.ok)) {
    host._log('worktree', 'warn', `teardown ${who}${s.step} failed: ${s.stderr || 'unknown error'}`, errStreamAttr(s.stderr));
  }
  const dropped = !dropBranch && await host._dropUnchangedMemberBranch(key, info, branchRecord);
  if (host.pipeline) {
    await appendAudit(host.pipeline.dir, label === null
      ? `Worktree removed at \`${wt}\` (${dropped ? `deleted branch \`${info.branch}\`; no changes` : `${merged ? 'deleted' : 'kept'} branch \`${info.branch}\``}).`
      : `Worktree \`${label}\` removed at \`${wt}\` (${memberBranchNote(info.branch, { readOnly, dropped, merged })}).`);
  }
  // Reflect the post-teardown reality in state for any late observer.
  if (branchRecord) {
    branchRecord.worktreeRemoved = true;
    branchRecord.branchKept = !dropBranch && !dropped;
  }
  return { ...end, dropped };
}

/** Take worca-cc's own fenced section out of every CLAUDE.md it wrote into member `key`'s checkout. */
export async function stripClaudeMdSections(host, key, wt) {
  for (const e of host.injectedPaths?.[key] ?? []) {
    if (e?.kind !== 'claudeMdSection' || !e.path) continue;
    try {
      // A project may link its CLAUDE.md inside the checkout; one that leads out of it is not worca's to rewrite.
      const [root, file] = await Promise.all([realpath(wt), realpath(join(wt, e.path))]);
      await inRealFolder(root, dirname(file), async (d) => {
        const at = d.at(basename(file));
        const before = await readRegularText(at);
        const after = stripClaudeMdFence(before, host.pipeline?.id);
        if (after !== before) await writeFileAtomic(at, after, { mode: (await lstat(at)).mode & 0o777 });
      }, { create: false });
    } catch { /* best-effort: a missing file needs no strip */ }
  }
}

/**
 * Workspace teardown (C1, N times): per member, commit its work onto its feature
 * branch (in its own repo), remove its checkout, and KEEP the branch — except a member
 * this run never changed (its branch is dropped) and a read-only Workspace scan (deletes
 * every branch, D5) — done, error, or stopped alike. Each member's SHA + survival flags are recorded on
 * state.branches[projectKey]. Idempotent (guards against a double teardown by
 * clearing branchInfos); best-effort (never throws). Iterated serially so the
 * teardown commits don't contend on interleaved git index locks across repos.
 */
export async function teardownWorktreeAll(host) {
  if (host.branchInfos.size === 0) return;
  const entries = [...host.branchInfos.entries()]; // [projectKey, info]
  host.branchInfos = new Map(); // guard against a double teardown
  let anyRetained = false;
  for (const [projectKey_, info] of entries) {
    if (!info || !info.worktreeDir) continue;
    const branchRecord = (host.state.branches && host.state.branches[projectKey_]) || null;
    const { retained } = await host._teardownMember(projectKey_, info, branchRecord,
      { detached: false, label: projectKey_, readOnly: host._isWorkspaceScan() });   // D5: a scan leaves no branch behind
    if (retained) anyRetained = true;
    host.workDirs.delete(projectKey_);
  }
  // Keep the scalar mirror coherent for late observers — but never claim a
  // retained checkout was removed (the detached twin guards the same way,
  // via !retainedMembers.length).
  if (!anyRetained) host._mirrorPrimaryBranchTeardown();
  host.branchInfo = null;
  host.workDir = host.projectDir;
  await host._persist();
}

/**
 * Run on the source branch (branch.sameAsSource): fast-forward the member's source to the hidden
 * branch this run committed on — only for a `done` run whose work committed (D4). Records
 * branchRecord.mergeBack ({ merged:true, sha, commits, at } | { merged:false, kind, reason, at }) and
 * returns true when the source now holds the work (the caller then deletes the hidden branch).
 * false, recording nothing, for every other run. Never throws: a throw in the teardown loop would
 * skip its final _persist.
 */
export async function mergeBack(host, key, info, branchRecord, { retained = false } = {}) {
  // A test try never merges back (it never starts on its source branch; this keeps it so): no fast-forward, no post-merge hook.
  if (!branchRecord || branchRecord.sameAsSource !== true || host._isWorkspaceScan() || host._isTestTry()) return false;
  const source = branchRecord.source;
  const at = new Date().toISOString();
  const notMerged = async (kind, reason, paths = null, holder = null) => {
    // paths: the worktree(s) holding the source checked out (kind in-use): the banner's commands run there.
    // holder: the run whose Worca checkout that worktree is (checkout.mjs fastForwardSource), so the page can name it.
    branchRecord.mergeBack = { merged: false, kind, reason, at, ...(Array.isArray(paths) && paths.length ? { paths } : {}),
      ...(holder ? { holder } : {}) };
    host._log('worktree', 'warn', `${key}: not merged back into ${source} (${kind}): ${reason}`);
    if (host.pipeline) {
      await appendAudit(host.pipeline.dir, `Not merged back into \`${source}\` (\`${key}\`): ${reason}. The work stays on \`${info.branch}\`.`);
    }
    return false;
  };
  try {
    if (retained) return await notMerged('commit-failed', 'the run\'s last changes could not be committed');
    // The PROJECT dir (the user's checkout), never the run worktree: syncStatus's "checked out here"
    // is that dir's own HEAD.
    const dir = resolve(host.memberByKey.get(key)?.projectDir || host.projectDir);
    const tip = await host._git(['rev-parse', '--verify', '--quiet', `refs/heads/${info.branch}^{commit}`], { cwd: dir, ignoreAbort: true });
    const to = tip.ok ? tip.stdout.trim() : '';
    if (host.state.status !== 'done') {
      // A run that ended before committing anything left nothing behind: the source already holds all of it
      // (merged, 0 commits), so no "not merged back" warning and the caller drops the empty hidden branch.
      const ahead = to ? await host._git(['rev-list', '--count', `refs/heads/${source}..${to}`], { cwd: dir, ignoreAbort: true }) : null;
      if (ahead && ahead.ok && ahead.stdout.trim() === '0') {
        branchRecord.mergeBack = { merged: true, sha: to, commits: 0, at };
        host._log('worktree', 'info', `${key}: nothing to merge back into ${source} (the run ended ${host.state.status || 'early'} with no commits)`);
        if (host.pipeline) {
          await appendAudit(host.pipeline.dir, `Nothing to merge back into \`${source}\` (\`${key}\`): the run made no commits.`);
        }
        return true;
      }
      return await notMerged('not-done', `the run ended ${host.state.status || 'early'}`);
    }
    if (!to) return await notMerged('failed', `could not read ${info.branch}`);
    // Lazy: checkout.mjs reads the DB (which run's checkout holds the source); no import cycle, no cost when unused.
    const { fastForwardSource } = await import('./checkout.mjs');
    const r = await fastForwardSource({ projectDir: dir, base: source, to, message: `worca: fast-forward ${source} to run ${host.pipeline?.id || ''}` });
    if (!r.ok) return await notMerged(r.kind, r.error, r.paths, r.holder);
    branchRecord.mergeBack = { merged: true, sha: r.to, commits: r.commits, at, ...(r.holder ? { holder: r.holder } : {}) };
    const where = r.holder ? ` in the local copy of run ${r.holder}` : '';
    host._log('worktree', 'info', `${key}: merged back into ${source}${where} (${r.commits} commit(s), now ${r.to.slice(0, 10)})`);
    if (host.pipeline) {
      await appendAudit(host.pipeline.dir, `Merged back: \`${source}\` fast-forwarded to \`${r.to.slice(0, 10)}\`${where} (${r.commits} commit(s), \`${key}\`).`);
    }
    return true;
  } catch (err) {
    return notMerged('failed', (err && err.message) || String(err));
  }
}

/** The run's MCP side is over. §10: run.json writes still queued on the chain land before the manifest is copied and
 *  the run root removed, and the chain closes: an agent event that arrives later (a sibling still streaming after a
 *  failure) must not recreate the removed root. The MCP config goes, it holds secrets. */
export async function closeMcp(host) {
  host._mcpClosed = true;
  await host._mcpTail;
  if (host.runRoot) await removeRunMcpConfig(host.runRoot).catch(() => {});
}

/**
 * The ONLY owner of normal-path teardown, wired into BOTH terminal `finally`
 * blocks (run()'s and resume()'s — the latter is an identical bare per-member
 * teardown today, so wiring only run()'s would keep legacy teardown on every
 * detached run finishing after a resume, i.e. every crash-interrupted run).
 * Still skipped entirely when the run paused (§8.13) — the caller guards.
 *
 * Under `legacy` this delegates to today's _teardownWorktree / _teardownWorktreeAll
 * verbatim, except that both now commit with the §8.8 exclusion set (the memory mount)
 * and remove the mount after the commit attempt. Under `detached`, per member, in NORMATIVE order:
 *   1. modified-mount rescue (§8.20) — read-only, so it survives any later failure
 *   2. strip every claudeMdSection fenced block (must precede the commit — that
 *      file is deliberately NOT in the exclusion pathspecs)
 *   3. _commitWork with the §8.8 exclusion set (+ status recheck, hook retry)
 *   4. remove this worktree's remaining injected paths
 *   5. removeWorktree(force:true) — the branch is kept, except on a read-only Workspace scan
 *      (deleted, D5) and a workspace member this run never changed (dropped)
 * then, at the run-root level: (6) the same rescue for run-root mounts, (7) the
 * §8.11 stray scan, (8) the run.json durability copy, (9) guarded rm -rf (§8.13).
 */
export async function teardownRunRoot(host) {
  await host._closeMcp();   // first, so no later step that fails or keeps the run root leaves the MCP config's secrets behind
  if (host.runRootMode !== 'detached') {
    if (host.isWorkspace) await host._teardownWorktreeAll();
    else await host._teardownWorktree();
    if (noteNothingChanged(host)) await host._persist();
    return;
  }
  // The agents make worktrees of any member's repository anywhere below the run root, the scratch folder included.
  await removingWorktreesIn(host.runRoot, host.members.map((m) => m.projectDir), () => teardownDetached(host));
}

async function teardownDetached(host) {
  const pipelineDir = host.pipeline?.dir || null;
  const entries = [...host.branchInfos.entries()];   // [projectKey, info]
  host.branchInfos = new Map();                      // guard against a double teardown
  const retainedMembers = [];
  const at = new Date().toISOString();
  let keptForChecks = false;   // 3a D43
  for (const m of host.members) {                              // the folder arm, per member (S23)
    if (host._memberWorkMode(m.projectKey) !== 'folder') continue;
    const t = await host._teardownFolderMember(m.projectKey);
    if (t.pending) retainedMembers.push({ projectKey: m.projectKey, copyDir: t.copyDir, reason: RETAIN_REASONS.FOLDER_APPLY, at });
  }
  for (const [key, info] of entries) {
    if (!info || !info.worktreeDir) continue;
    const wt = info.worktreeDir;
    // (1) rescue FIRST — read-only, so a later step failing cannot lose the edit.
    await host._rescueMounts(key, wt);
    // (2) to (5): _teardownMember.
    // Single-project rows persist state.branch; workspace rows persist the
    // per-member map inside workspace_meta. Updating state.branches for a
    // single run would be in-memory-only on the DB round trip.
    const branchRecord = host.isWorkspace
      ? ((host.state.branches && host.state.branches[key]) || null)
      : host.state.branch;
    const { retained, kept, commit } = await host._teardownMember(key, info, branchRecord,
      { detached: true, label: key, readOnly: host._isWorkspaceScan() });   // D5: a scan leaves no branch behind
    if (kept) { keptForChecks = true; continue; }
    if (retained) {
      retainedMembers.push({
        projectKey: key,
        worktreeDir: wt,
        branch: info.branch,
        step: commit.step,
        message: commit.message,
        at: branchRecord?.commitFailed?.at || new Date().toISOString(),
      });
    }
    host.workDirs.delete(key);
  }
  // Keep the scalar mirror coherent for late observers (never on a retained member).
  // P5: a pending Folder member (folder-apply) is no reason to leave a Git primary's mirror unstamped; a Folder primary has none.
  const commitRetained = retainedMembers.some((r) => (r.reason ?? RETAIN_REASONS.COMMIT_FAILED) === RETAIN_REASONS.COMMIT_FAILED);
  if (!commitRetained && !keptForChecks && host.workMode === 'git' && host._memberWorkMode(host.members[0]?.projectKey) === 'git') host._mirrorPrimaryBranchTeardown();
  host.branchInfo = null;
  host.workDir = host.projectDir;

  if (host.runRoot && host.workMode === 'none') {
    const work = join(host.runRoot, WORK_DIR_NAME);
    // P3-D19: rescue and remove only inside the run's own work/ — never through one an agent swapped for a link (the
    // harvest below refuses that one and keeps the root)
    const own = await host._openCheckout(work);
    if (own) {
      // rescue FIRST (read-only), as the git and folder arms do: an agent's edit to a mounted skill is never lost
      const rescued = await rescueModifiedMounts({
        baseDir: own, entries: host.injectedPaths?.[NO_PROJECT_KEY] ?? [], pipelineDir, scope: NO_PROJECT_KEY, pipelineId: host.pipeline?.id,
      });
      for (const w of rescued) await host._recordRunWarning(w);
      await removeInjectedPaths(own, host._injectedFor(NO_PROJECT_KEY, work)).finally(() => own.close());
    }
    const h = await harvestWork({ workDir: work, pipelineDir });
    if (h.ok) {
      for (const f of h.files) host._artifact(WORK_ARTIFACT_KIND, join(pipelineDir, ...f.split('/')));
      if (h.files.length) await appendAudit(pipelineDir, `Kept ${h.files.length} file${h.files.length === 1 ? '' : 's'} from work/ as artifacts.`);
      await updateRunManifest(host.runRoot, { workHarvested: { files: h.files.length, bytes: h.bytes, unindexed: h.unindexed, at } });
    } else {
      retainedMembers.push({ projectKey: NO_PROJECT_KEY, copyDir: work, workMode: 'none', reason: RETAIN_REASONS.WORK_COPY_FAILED, at });
      host._log('worktree', 'warn', `work/ could not be copied (${h.error}); the run root is kept at ${host.runRoot}.`);
    }
    host.workDirs.delete(NO_PROJECT_KEY);
  }
  if (host.runRoot) {
    // (6) run-root mounts (the workspace skill mount) — `.claude/` is whitelisted
    // by the §8.11 known set, so only this rescue can catch edits inside it.
    const rootRescued = await rescueModifiedMounts({
      baseDir: host.runRoot, entries: host.injectedPaths?.runRoot ?? [], pipelineDir,
      scope: 'runRoot', pipelineId: host.pipeline?.id, links: false,
    });
    for (const w of rootRescued) await host._recordRunWarning(w);
    // A retained root keeps its checkouts for the person; the scratch folder is only the agents' throwaways.
    await removeRunScratch(host.runRoot);
    // (7) §8.11 stray scan — nothing outside the known set is silently lost.
    const strays = await scanStrayEntries({ runRoot: host.runRoot, pipelineDir });
    for (const w of strays) await host._recordRunWarning(w);
    // Persist the retention decision before copying the manifest. The copy is
    // the durable explanation after a normal teardown removes the run root.
    await updateRunManifest(host.runRoot, {
      retain: retainedMembers.length ? { reason: retainedMembers.some((r) => (r.reason ?? RETAIN_REASONS.COMMIT_FAILED) === RETAIN_REASONS.COMMIT_FAILED) ? RETAIN_REASONS.COMMIT_FAILED : retainedMembers[0].reason, at: retainedMembers[0].at, members: retainedMembers } : null,
    });
    // (8) §5.2 durable ledger: the run root is about to disappear.
    await copyRunManifestTo(host.runRoot, pipelineDir);
    // (9) guarded removal (§8.13).
    if (retainedMembers.length && retainedMembers.some((r) => (r.reason ?? RETAIN_REASONS.COMMIT_FAILED) === RETAIN_REASONS.COMMIT_FAILED)) {
      host._log('worktree', 'warn',
        `Run root retained at ${host.runRoot} because ${retainedMembers.length} worktree commit(s) failed.`);
    } else if (retainedMembers.length && retainedMembers.every((r) => r.reason === RETAIN_REASONS.WORK_COPY_FAILED)) {
      // P3: a no-project run whose work/ could not be copied — logged at the harvest, the root stays
    } else if (retainedMembers.length) {
      host._log('worktree', 'info',
        `Run root retained at ${host.runRoot} until ${retainedMembers.length} Folder project(s) are applied or discarded.`);
    } else if (keptForChecks) {
      host._log('worktree', 'info', `Run root kept at ${host.runRoot} until the test's checks have run.`);
    } else {
      const removal = await rmGuarded(host.runRoot, {
        worcaHome: worcaHome(), pipelineId: host.pipeline?.id,
      });
      if (removal.removed) {
        host._log('worktree', 'info', `Run root removed at ${host.runRoot}.`);
      } else {
        host._log('worktree', 'warn', `run root NOT removed: ${removal.reason}`);
      }
    }
  }
  noteNothingChanged(host);
  await host._persist();
}

/**
 * Record `state.nothingChanged` on a done run that had a build step and delivered nothing: every branch record the teardown
 * just wrote says so (nothingChangedOf). A fact beside the status, which it never changes; a Run after and a run sequence
 * read it. The caller persists it.
 * @returns {boolean} true when the run was noted
 */
function noteNothingChanged(host) {
  if (host.state.status !== 'done') return false;
  const records = host.isWorkspace ? Object.values(host.state.branches || {}) : [host.state.branch];
  if (!nothingChangedOf({ manifest: host.state.stepper, workMode: host.workMode, scan: host._isWorkspaceScan(), records })) return false;
  host.state.nothingChanged = true;
  return true;
}

/**
 * Append a warning to BOTH durable sinks (§5.2's ledger rules): the run log (which
 * survives teardown inside the pipeline artifact dir) and `run.json.warnings` (the
 * live manifest, copied out before removal). Never throws.
 */
export async function recordRunWarning(host, text, attr = null) {
  if (host.mcpLayer?.redact.length) text = createRedactor(host.mcpLayer.redact).text(text);   // MCP registry §5.5.3
  host._log('worktree', 'warn', text, attr);
  await appendRunManifestWarnings(host.runRoot, [text]);
}

/**
 * Best-effort durable copy of the retained work, written the moment retention
 * is decided — a crash or manual deletion before an explicit discard must not
 * leave the checkout as the only copy. Failure (or a clean tree) keeps the
 * worktree as the source of truth (same failure class as the commit itself).
 */
export async function snapshotRetained(host, info, key = null) {
  const pipelineDir = host.pipeline?.dir;
  if (!pipelineDir || !info?.worktreeDir) return;
  const name = retainedWorkPatchName(host.isWorkspace ? key : null);
  const tryEnv = host._tryGitEnv();   // final review round 2: a try's snapshot runs the copy's programs only under the guard
  const snap = await snapshotWorktreePatch(info.worktreeDir, join(pipelineDir, name), tryEnv ? { gitEnv: tryEnv } : {});
  for (const lock of snap.clearedLocks || []) await host._recordRunWarning(staleGitLockNote(lock));
  if (snap.ok && snap.file) {
    recordArtifact(host.pipeline.id, 'retained-work-patch', name);
    host._log('git', 'info', `Retained-work recovery patch saved: ${name}`);
  } else if (snap.ok) {
    host._log('git', 'info', 'Retained-work snapshot skipped: nothing uncommitted to save.');
  } else {
    host._log('git', 'warn',
      `retained-work patch not saved (git ${snap.step}: ${snap.message}); the worktree is the only copy`,
      snap.fromStderr ? ERR_STREAM : null);
  }
}

/**
 * Stamp a failed teardown commit on its persisted branch record and emit both
 * human-readable durable traces. Returns true when the caller must keep the
 * checkout containing the uncommitted work.
 */
export async function recordCommitFailure(host, result, { key = null, info, branchRecord } = {}) {
  if (result?.ok !== false) return false;
  const message = result.message || `git ${result.step || 'commit'} failed`;
  const notWritten = result.code === RETAIN_REASONS.NOT_WRITTEN;   // 07-3 C18.8: nothing failed, the run kept its files
  const record = {
    code: result.code || RETAIN_REASONS.COMMIT_FAILED,
    step: result.step,
    message,
    at: new Date().toISOString(),
  };
  let target = branchRecord;
  if (!target) {
    // Synthesize the record: retention must ALWAYS be visible to
    // retainedWorkFor/archive/discard, not only to a human reading warnings.
    // branchRecord came FROM state.branches[key] / state.branch, so a null one
    // means that slot is empty — this never overwrites a non-null record.
    target = { feature: info?.branch || null, worktreeDir: info?.worktreeDir || null };
    if (host.isWorkspace && key != null) {
      host.state.branches[key] = target;
    } else {
      host.state.branch = target;
    }
    await host._recordRunWarning(
      `${key ? `${key}: ` : ''}commit failed at git ${result.step} (${message}) with no branch record; ` +
      `synthesized one for the retained worktree at ${info?.worktreeDir || '(unknown)'}`,
      result.fromStderr ? ERR_STREAM : null,
    );
  }
  target.commitFailed = record;
  target.worktreeRemoved = false;
  target.branchKept = true;
  const prefix = key ? `${key}: ` : '';
  host._log('git', 'warn', notWritten
    ? `${prefix}${message}; keeping the checkout at ${info?.worktreeDir}`
    : `${prefix}commit failed at git ${result.step} (${message}); KEEPING the worktree at ${info?.worktreeDir}`,
    result.fromStderr ? ERR_STREAM : null);
  if (host.pipeline) {
    await appendAudit(host.pipeline.dir, notWritten ? message
      : `Commit FAILED for \`${info?.branch || '(unknown)'}\` at git ${result.step}: ${message}. ` +
      `Worktree RETAINED at \`${info?.worktreeDir || '(unknown)'}\`.`);
  }
  // Persist NOW. The callers' later _persist() is best-effort/swallowed; the
  // retention stamp must not ride on it (F2's crash window). _persist() also
  // swallows internally, so write past it to observe a real failure.
  try {
    await host._timedWrite(host.pipeline?.dir ?? null, host.state);
  } catch (e) {
    host._log('git', 'error',
      `retention stamp could not be persisted (${e?.message || e}); ` +
      'the run.json retain record is the only durable copy');
  }
  return true;
}

/** Keep policy (issue #529, D10): re-create the checkout the teardown just removed. */
export async function keepCheckoutByPolicy(host) {
  // 3a: a try's checkout belongs to its test, and a try never fetches. The persisted fact, not only opts: a stopped paused
  // try's harness carries no opts.workflowTest (final review C1).
  if (host._isTestTry()) return;
  if (host.workMode !== 'git') return;
  if (host._isWorkspaceScan() || host.state.status !== 'done' || !host.state.id) return;
  const { keepAfterRun } = await import('./checkout.mjs');   // lazy: no import cycle, no cost when unused
  const kept = await keepAfterRun({ pipelineId: host.state.id, log: (m) => host._log('worktree', 'info', m) });
  if (!kept) return;
  // _teardownRunRoot already _persist()ed the pre-checkout branch record. keepAfterRun stamped the
  // checkout with a targeted UPDATE, so mirror it into memory: a later _persist() must not erase it.
  await host._mirrorBranchRecords();
}

/** A targeted UPDATE (checkout.mjs updateBranchRecords) wrote branch records: copy them into memory so a later
 *  _persist() (writeState re-serializes branch / workspace_meta) never erases them. */
export async function mirrorBranchRecords(host) {
  const { findPipelineRowById } = await import('./runs/run-rows.mjs');
  const row = findPipelineRowById(host.state.id);
  const parse = (t) => { try { return typeof t === 'string' ? JSON.parse(t) : t; } catch { return null; } };
  if (row?.target === 'workspace') {
    const branches = parse(row.workspace_meta)?.branches || {};
    for (const [k, v] of Object.entries(branches)) if (host.state.branches?.[k]) host.state.branches[k] = v;
  } else if (row?.branch) {
    const br = parse(row.branch);
    if (br) host.state.branch = br;
  }
}

/** #620 (D9): after teardown the branch holds the run's final commit; check it against its fetched base. */
export async function checkBaseAfterRun(host) {
  // 3a: a try's branch lives in Worca's copy, and a try never fetches. The persisted fact, not only opts: a stopped paused
  // try's harness carries no opts.workflowTest (final review C1).
  if (host._isTestTry()) return;
  if (host.workMode !== 'git') return;
  if (host._isWorkspaceScan() || !host.state.id || !ENDED_SET.has(host.state.status)) return;
  const { afterRunBaseCheck } = await import('./base-conflicts.mjs');   // lazy, like checkout.mjs
  await afterRunBaseCheck(host.state.id, { log: (m) => host._log('git', 'info', m) });
  await host._mirrorBranchRecords();
}

/**
 * At TERMINAL teardown — after the commit step, on the non-retained path, once the checkout
 * is gone — a branch this run CREATED and never moved carries no change, so it is deleted
 * instead of left behind: a workspace member ("affected projects only") and a single-project
 * run alike (07-3 C14), done, stopped or failed.
 * `baseSha` is the "this run created it" proof: it is stamped only on a fresh start
 * (_setupRunRoot), never on a pre-existing/reused branch, and survives resume via
 * workspace_meta. (`reusedExisting` is NOT usable: a setup replay re-attaches the
 * branch its own first attempt created and reports true.) The primary is treated like
 * any other member. A scan run keeps its own unconditional delete. Returns true when the
 * branch was deleted; any doubt keeps it. Never throws.
 */
export async function dropUnchangedMemberBranch(host, key, info, branchRecord) {
  if (host._isWorkspaceScan()) return false;
  const sha = branchRecord?.baseSha;
  if (!sha || !info?.branch) return false;
  const projectDir = resolve(host.memberByKey.get(key)?.projectDir || host.projectDir);
  let res;
  try {
    res = await deleteBranchIfAt({ projectDir, branch: info.branch, sha });
  } catch (e) {
    res = { deleted: false, reason: e?.message || String(e) };
  }
  if (!res.deleted) {
    // 'moved' is the ordinary "this project changed" outcome — nothing to say.
    if (res.reason !== 'moved') {
      host._log('worktree', 'info', `${key}: kept branch ${info.branch} (${res.reason}${res.stderr ? `: ${res.stderr}` : ''})`);
    }
    return false;
  }
  branchRecord.branchDeleted = { reason: 'unchanged', at: new Date().toISOString() };
  host._log('worktree', 'info', `${key}: no changes; deleted branch ${info.branch}`);
  return true;
}

/** Keep the scalar `state.branch` (the `pipelines.branch` column) coherent after a
 *  non-retaining teardown. On a workspace run it mirrors the PRIMARY member's real
 *  outcome — kept, or dropped as unchanged; a single-project run is kept unless merged back or dropped as
 *  unchanged (C14: its own record already carries branchDeleted). */
export function mirrorPrimaryBranchTeardown(host) {
  if (!host.state.branch) return;
  host.state.branch.worktreeRemoved = true;
  const primary = host.isWorkspace ? host.state.branches?.[host.members[0]?.projectKey] : null;
  host.state.branch.branchKept = primary && typeof primary.branchKept === 'boolean'
    ? primary.branchKept
    : !host._isWorkspaceScan() && host.state.branch.mergeBack?.merged !== true   // merged back: the hidden branch is gone
      && !host.state.branch.branchDeleted;                                         // C14: dropped as unchanged
  if (primary?.branchDeleted) host.state.branch.branchDeleted = primary.branchDeleted;
}

/**
 * Commit every change in the worktree onto the feature branch so the kept
 * branch actually carries the agent's work after the worktree is removed.
 * Best-effort: never throws; returns a discriminated result. Skips
 * cleanly when the working tree is clean (no diff from the checkpoint), which
 * is the truthful "no change needed" outcome. Records the SHA on state.branch.
 * @param {{worktreeDir:string, branch:string}} info the branch being kept
 * @param {object} [branchRecord] the state branch object to stamp .commit onto
 *   (defaults to the scalar host.state.branch; a workspace member passes its own
 *   state.branches[projectKey] so per-member SHAs are recorded distinctly).
 * @param {{excludePathspecs?:string[]}} [opts] §8.8 exclusion set for this
 *   worktree. Since the native-rules revision every run passes one (the memory mount),
 *   so the argv is `git add -A -- . :(exclude).claude/rules/worca`, preceded by a
 *   `git rm -r --cached --ignore-unmatch -- .claude/rules/worca` that unstages anything an
 *   agent force-staged there (`git add -A` with an exclude never unstages); the DEFAULT empty
 *   array (a refused mount) still reproduces the bare `git add -A`. The detached
 *   `_teardownRunRoot` path commits through this same method, so it is covered too.
 * @returns {Promise<{ok:true,committed:boolean,sha:string|null}|
 *                   {ok:false,step:'status'|'add'|'commit',message:string,fromStderr:boolean}|
 *                   {ok:false,step:'not-written',code:'not_written',message:string,files:string[],fromStderr:false}>}
 *   `fromStderr` records whether `message` embeds real stderr bytes (vs. the
 *   `exit N` fallback), so the caller's warn can tag its provenance truthfully.
 */
export async function commitWork(host, info, branchRecord = host.state.branch, { excludePathspecs = [], forcePaths = [], unstagePaths = [] } = {}) {
  const cwd = info?.worktreeDir;
  if (!cwd) return { ok: true, committed: false, sha: null };
  if (host._isWorkspaceScan()) {
    host._log('git', 'info', 'Read-only workspace scan: nothing is committed.');
    return { ok: true, committed: false, sha: null };
  }
  // A link an agent put at the checkout's path leads to another repository, maybe another person's: nothing is committed there.
  const own = await openCheckout(cwd);
  await own?.close();
  if (!own && existsSync(cwd)) {
    await host._recordRunWarning(`nothing was committed: the checkout at ${cwd} is not the run's own folder`);
    return { ok: true, committed: false, sha: null };
  }
  // ignoreAbort on every call: teardown runs after stop/error has aborted the
  // signal, so binding it would no-op these commands and lose the partial work.
  const gitOpts = { cwd, ignoreAbort: true };
  const status = await host._git(['status', '--porcelain'], gitOpts);
  if (!status.ok) {
    if (!existsSync(cwd)) {
      // The checkout is gone: there is no work to retain, and stamping
      // commitFailed would create an unclearable phantom retention (F15).
      host._log('git', 'warn', `commit skipped: worktree missing at ${cwd}`);
      return { ok: true, committed: false, sha: null };
    }
    const message = status.stderr.trim() || `exit ${status.code}`;
    host._log('git', 'warn', `commit skipped: git status failed: ${message}`, errStreamAttr(status.stderr));
    return { ok: false, step: 'status', message, fromStderr: !!status.stderr.trim() };
  }
  // 07-3 C18.7 (S29): a run whose agent steps all say writesProject: false (asked of its own manifest, so a resumed run
  // answers as it started) stages and commits nothing. A file changed anyway is kept uncommitted in the checkout.
  if (!writesProjectOf(host.state.stepper)) {
    const changed = await host._changedProjectFiles(cwd, { excludePathspecs, unstagePaths });
    if (changed === null) return { ok: false, step: 'status', message: 'git status failed', fromStderr: false };
    if (!changed.length) {
      host._log('git', 'info', 'Nothing to commit: this run\'s steps do not change the project.');
      return { ok: true, committed: false, sha: null };
    }
    return { ok: false, step: 'not-written', code: RETAIN_REASONS.NOT_WRITTEN, message: notWrittenText(changed), files: changed, fromStderr: false };
  }
  if (!status.stdout.trim() && !forcePaths.length) {   // porcelain never lists an ignored deliverable (forcePaths)
    host._log('git', 'info', 'No changes to commit (working tree clean).');
    return { ok: true, committed: false, sha: null };
  }
  // `git add -A -- . :(exclude)X` does not UNSTAGE what is already in the index: an agent that
  // ran `git add -f .claude/rules/worca` (the one way past the mount's `.gitignore` sentinel)
  // would otherwise put memory files on the kept branch, and on a resume the tracked guard would
  // then refuse the mount for the rest of the run. Drop the exclusion set from the index first —
  // a no-op (exit 0) when nothing under it is staged, thanks to --ignore-unmatch.
  if (excludePathspecs.length) {
    await host._gitIndexWrite(['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--',
      ...excludePathspecs.map((s) => s.replace(/^:\(exclude\)/, ''))], gitOpts);
  }
  const addEx = await host._addableExcludes(excludePathspecs, gitOpts);
  const add = addEx.length
    ? await host._gitIndexWrite(['add', '-A', '--', '.', ...addEx], gitOpts)
    : await host._gitIndexWrite(['add', '-A'], gitOpts);
  if (!add.ok) {
    const message = add.stderr.trim() || `exit ${add.code}`;
    host._log('git', 'warn', `commit skipped: git add failed: ${message}`, errStreamAttr(add.stderr));
    return { ok: false, step: 'add', message, fromStderr: !!add.stderr.trim() };
  }
  // An agent's own engine config file (.cursor, .gemini) that only worca's info/exclude line hides (_engineConfigState): force-staged.
  if (forcePaths.length) {
    const f = await host._gitIndexWrite(['add', '-f', '--', ...forcePaths], gitOpts);
    if (!f.ok) host._log('git', 'warn', `git add -f ${forcePaths.join(' ')}: ${f.stderr.trim() || `exit ${f.code}`}`, errStreamAttr(f.stderr));
  }
  // worca's own engine config files, whatever staged them (a user rule un-ignoring them, an agent's `git add -f`).
  if (unstagePaths.length) {
    await host._gitIndexWrite(['rm', '--cached', '-q', '--ignore-unmatch', '--', ...unstagePaths], gitOpts);
  }
  // §8.8 status recheck: with mounts present the porcelain gate above is never
  // clean, so a run whose agent changed nothing would attempt a commit that fails
  // with "nothing to commit". Re-check what actually got staged.
  if (excludePathspecs.length || forcePaths.length || unstagePaths.length) {
    const staged = await host._git(['diff', '--cached', '--quiet'], gitOpts);
    if (staged.ok) {   // exit 0 => nothing staged
      host._log('git', 'info', 'No changes to commit (working tree clean).');
      return { ok: true, committed: false, sha: null };
    }
  }
  // The run's commit message (commit-message.mjs, #1143): no model call; a summary shared by every member,
  // this commit's own staged stats, and a Worca-Run trailer. Apply to branch rebuilds the same message.
  const title = host.state.title || host.baseName || 'changes';
  const changes = await readStagedChanges((args) => host._git(args, gitOpts));
  const summary = host.pipeline ? await host._commitSummary() : '';
  const msg = buildRunCommitMessage({ title, runId: host.pipeline?.id || null, summary, changes });
  // Plain commit first (uses the repo's configured identity); fall back to a
  // local identity so a repo with no user.name/email still commits — mirrors
  // _ensureGitCheckpoint's belt-and-braces.
  // The one place worca runs the project's own commit hooks (git-guard.mjs: never under agent isolation). A sandbox
  // run's code came from an untrusted machine: no repo hook runs on this one for it, with the server's keys in its
  // environment (the sync also refuses hook changes, remote-env.mjs). Local runs keep their hooks.
  const hooks = !host._execBackend;
  if (!hooks) host._log('git', 'info', `committing without git hooks: this run's code came from the ${host._execBackend.label}`);
  let commit = await host._gitIndexWrite(['commit', '-m', msg], { ...gitOpts, hooks });
  if (!commit.ok) {
    commit = await host._git(
      ['-c', 'user.email=orchestrator@local', '-c', 'user.name=orchestrator', 'commit', '-m', msg],
      { ...gitOpts, hooks },
    );
  }
  if (!commit.ok && host.runRootMode === 'detached') {
    // §8.8 (detached runs only — legacy keeps its verbatim commit even now that it carries an
    // exclusion set): a failing hook
    // must never silently delete an agent's work. Teardown removeWorktree(force:true)s
    // the checkout right after a successful commit, so this commit is the ONLY thing
    // that carries the work onto the kept branch. A diff artifact does now survive
    // every terminal path (run()/resume() build results on stopped and error too),
    // but that is a read-only snapshot in the store — not a branch to check out,
    // rebase or push. Detached worktrees make hook failure MORE likely (§8.1:
    // husky/lint-staged resolve through an ancestor node_modules today and do not
    // detached). Retry ONCE with hooks disabled for that invocation only, logging
    // both facts. The gate is the MODE, not the exclusion set: before the native-rules
    // revision a detached default-workflow run recorded no injected path at all and was
    // silently excluded from the retry — exactly the runs §8.1 is about.
    const hookErr = commit.stderr.trim() || `exit ${commit.code}`;
    host._log('git', 'warn', `commit failed with hooks enabled: ${hookErr}`, errStreamAttr(commit.stderr));
    const retry = await host._git(
      ['-c', 'core.hooksPath=', '-c', 'user.email=orchestrator@local', '-c', 'user.name=orchestrator',
       'commit', '-m', msg],
      gitOpts,
    );
    if (retry.ok) {
      host._log('git', 'warn', 'retried the commit with hooks BYPASSED (core.hooksPath=) so the agent work is not lost');
      await host._recordRunWarning(
        `commit hooks failed (${hookErr}); retried with hooks bypassed so the work was not lost.`,
      );
      commit = retry;
    }
  }
  if (!commit.ok) {
    const message = commit.stderr.trim() || `exit ${commit.code}`;
    host._log('git', 'warn', `commit failed: ${message}`, errStreamAttr(commit.stderr));
    return { ok: false, step: 'commit', message, fromStderr: !!commit.stderr.trim() };
  }
  const ref = await host._git(['rev-parse', 'HEAD'], gitOpts);
  const sha = ref.ok ? ref.stdout.trim() : null;
  if (branchRecord) branchRecord.commit = sha;
  if (sha && host.pipeline) {
    await appendAudit(
      host.pipeline.dir,
      `Committed agent work to \`${info.branch}\` at \`${sha.slice(0, 10)}\`.`,
    );
  }
  return { ok: true, committed: true, sha };
}
