// src/core/run-git-setup.mjs — the start of a live run in git: the checkpoint its diff is measured from, the branch names,
// the sync of the base branch, and the run root with one checkout per project.
//
// Each function is a method of the run harness (`host`), which keeps the state and one line per method; they call each
// other through it, so a method replaced on a harness is the one that runs.
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { appendAudit } from './runs/run-record.mjs';
import { slugify } from '../shared/slug.mjs';
import { readMountLinks } from './mount-folder.mjs';
import {
  worcaHome, getProjectByFolder, enclosingRepoOf, nestedInRepoMessage, worcaNestedRepoOf, worcaNestedRepoHint,
} from './projects.mjs';
import { runRootMode } from './settings.mjs';
import { writeRunManifest } from './run-manifest.mjs';
import { mapWithCap, fanoutCap } from './fanout.mjs';
import {
  resolveDefaultBranch, suggestBranchName, sanitizeBranchName, isValidSourceRef, listLocalBranches, commitOf,
  createWorktree, worktreeHead, reusedBranchBase,
} from './worktree.mjs';
import { writeReadinessSnapshot } from './repo-readiness/snapshot.mjs';
import { deriveBranchName, uniqueBranch } from './naming.mjs';
import { flagEnabled } from './flags.mjs';
import {
  isSafeBranchName, ensureLocalBranch, fetchRemote, INTERACTIVE_TIMEOUT_MS, syncBaseForRun,
} from './git-sync.mjs';
import { SYNC_EXECUTION_ID } from '../shared/graph/constants.mjs';
import { claimRunDir } from './agent-pool.mjs';
import { markTerminal, isTerminal } from './failure-policy.mjs';
import { seedNodeModules } from './dep-seed.mjs';
import { gaveNoAnswer, noAnswerError, unsaid } from './git-run.mjs';
import { errStreamAttr } from './run-text.mjs';

/** A question to git on the way to the start: one that got no answer is asked once more, so a slow moment ends no run. */
const twice = (ask) => (...args) => ask(...args).catch(() => ask(...args));
const validSource = twice(isValidSourceRef);
const localBranches = twice(listLocalBranches);

/** Whether this set-up brings member `m`'s base up to date. A replay never does: it goes on from the start the first attempt put on record. */
const syncsBase = (host, m, replay) => host.syncOpts.memberFor(m.projectKey).enabled && !replay
  && !host._isWorkspaceScan() && !host.memoryScope;

/** The error a set-up of `members` ends with. Git that gave no answer is a pause, but not while one of them was to sync and
 *  has no start on record: a resume never syncs, so it would start from the old base, and past onDiverged 'fail'. */
const setupError = (host, members, err, replay) => (err.code === 'NO_ANSWER'
  && members.some((m) => host._memberWorkMode(m.projectKey) === 'git' && syncsBase(host, m, replay) && !host.state.branches[m.projectKey])
  ? markTerminal(new Error(`${err.message}. Start the run again.`, { cause: err })) : err);

/** `{ mountLinks }` of a fresh checkout for its branch record; `{}` when the project links none of the mount folders. */
export async function mountLinksOf(dir, projectDir) {
  const links = await readMountLinks(dir, { home: worcaHome(), projectDir });
  return Object.keys(links).length ? { mountLinks: links } : {};
}

/** Single-project branch resolution — VERBATIM _setupWorktree semantics.
 *  Deliberately NOT _resolveMemberBranches, which would (a) suffix an explicit
 *  feature with `-<projectName slug>` (breaking test/orchestrator-worktree.test.mjs,
 *  'explicit featureBranch is honored verbatim'), (b) derive suggested names from
 *  `opts.title + projectName` (suggestBranchName is title-first, so derived names
 *  would come from the project name instead of the prompt), and (c) silently swap
 *  an invalid --source for the default branch, where createWorktree's M1 gate must
 *  keep failing loudly. */
export async function resolveSingleBranches(host, { replay = false, named = replay } = {}) {
  const source = host.branchOpts.source || (await resolveDefaultBranch(host.projectDir));
  // P35: a workflow-test try always gets the plain worca-cc/ name (it lives only in Worca's copy, which the boot sweep
  // cleans by that prefix), so Smart run naming never applies to it.
  const legacy = host.branchOpts.legacy === true || host.opts.workflowTest === true;
  const derived = !host.branchOpts.feature || host.branchOpts.suggested === true;
  const args = { prompt: host.pipeline.promptText, title: host.opts.title || null, pipelineId: host.pipeline.id };
  let featureRaw = legacy ? suggestBranchName(args)
    : host.branchOpts.feature
      ? sanitizeBranchName(host.branchOpts.feature)
      : deriveBranchName({ ...args, ticket: host.opts.source?.taskId || '', projectDir: host.projectDir });
  // named: an earlier attempt of this set-up chose the name, and may have made the branch; re-checking would rename it.
  if (derived && !legacy && !named && flagEnabled('smartRunNaming')) {
    featureRaw = await uniqueBranch(host.projectDir, featureRaw, host.pipeline.id, localBranches);
  }
  return { source, featureRaw };
}

/**
 * Set up the run root + every member worktree (§5.2 step 5). Replaces
 * _setupWorktree / _setupWorktreeAll with ONE path for both targets.
 *
 * Detached-only in this step: run-root/`repos/` creation, the baseDir/checkoutName
 * inputs to createWorktree, and the manifest write. EVERYTHING else — branch
 * resolution, workDirs/branchInfos/state.branches registration, the scalar
 * mirrors, the mode stamp, the persist + emit — runs identically in both modes.
 */
export async function setupRunRoot(host, { replay = false } = {}) {
  if (host.workMode === 'folder') return host._setupFolderRunRoot({ replay });
  if (host.workMode === 'none') return host._setupNoProjectRoot();
  host.state.branches = host.state.branches || {};      // belt-and-braces for resumed/legacy shapes
  // A resume passes no opts.branch: a replay reads back what the run was told at its start (earlyBranch).
  if (replay) restoreBranchOpts(host);
  // ONE flag per run, from any persisted member record (pending or final), so every member — and the resolvers
  // below — agree.
  if (!host.branchOpts.sameAsSource
      && [host.state.branch, ...Object.values(host.state.branches)].some((b) => b && b.sameAsSource === true)) {
    host.branchOpts = { ...host.branchOpts, feature: null, sameAsSource: true };
  }
  // Never for a read-only Workspace scan or a memory defragment: neither lands work anywhere.
  const sameAsSource = host.branchOpts.sameAsSource === true && !host._isWorkspaceScan() && !host.memoryScope;
  // A resume REPLAY keeps the mode the row recorded — never the live flag — unless
  // the paused run never got far enough to record one (then this IS run()'s read).
  if (!replay || !host._modeRecorded) host.runRootMode = runRootMode(); // §10 flag, read ONCE, here, per pipeline
  // P5: a Folder member's copy lives in the run root — never inside the folder it copies.
  if (host.members.some((m) => host._memberWorkMode(m.projectKey) === 'folder') && host.runRootMode !== 'detached') {
    host._log('worktree', 'info', 'folder run: the copy lives in the run root (run-root mode legacy ignored)');
    host.runRootMode = 'detached';
  }
  // Workflow tests 3a (D43): a try's checkout lives in its run root, and only the detached teardown keeps it for the checks.
  if (host.opts.workflowTest === true && host.runRootMode !== 'detached') {
    host._log('worktree', 'info', 'test try: the checkout lives in the run root (run-root mode legacy ignored)');
    host.runRootMode = 'detached';
  }
  host.state.runRootMode = host.runRootMode;            // top-level pin → workspace_meta (runs/run-state.mjs)
  const detached = host.runRootMode === 'detached';
  host.runRoot = detached ? join(worcaHome(), 'runs', host.pipeline.id) : null;
  const reposBase = detached ? join(host.runRoot, 'repos') : null;
  if (detached) {
    await mkdir(host.runRoot, { recursive: true });
    claimRunDir(host.runRoot);                          // G19: this run's owner's agent only
    await mkdir(reposBase, { recursive: true });
  }

  host._log('worktree', 'info', `Resolving source/feature branches for ${host.members.length} member(s)…`);
  // Settle EVERY member before propagating any failure — carried VERBATIM from
  // _setupWorktreeAll. mapWithCap is Promise.all: it rejects the instant one
  // member throws and would abandon an in-flight sibling whose worktree
  // materializes AFTER run()'s finally has snapshotted branchInfos — an orphaned
  // checkout on disk. Under legacy that orphan sits INSIDE the user's repo with
  // the legacy sweep disabled, i.e. permanent. The partial-setup test
  // (test/orchestrator-workspace.test.mjs) guards exactly this.
  const setupFailures = [];
  const folderWarns = [];
  try {
    await mapWithCap(host.members, fanoutCap(), async (m) => {
      // Replay: a member whose checkout survived the pause is already re-attached by
      // resume() (workDirs/branchInfos/state.branches); `git worktree add` onto the
      // live dir would fail. (This skips the per-member "Worktree `<key>`" audit line
      // for kept members — say so in the run log instead.)
      const kept = replay ? host.workDirs.get(m.projectKey) : null;
      if (kept && existsSync(kept)) {
        host._log('orchestrator', 'info', `setup replay: ${m.projectKey} keeps its checkout ${kept}`);
        return;
      }
      if (host._memberWorkMode(m.projectKey) === 'folder') {
        // P5: a Folder member of a mixed workspace — its own copy; never a branch, sync, worktree or any git.
        try {
          const rec = await host._setupFolderMember(m, { copyDir: join(reposBase, m.projectKey), files: host._folderFilesFor(m.projectKey), replay, onWarn: (w) => folderWarns.push(w) });
          host.workDirs.set(m.projectKey, rec.copyDir);
          host._setFolderRecord(m.projectKey, rec);
        } catch (err) {
          setupFailures.push(err);
        }
        return;
      }
      try {
        // The project checkout's HEAD (_ensureGitCheckpointFor), or a replay's persisted base. Only
        // used to say in the audit whether the diff base differs from it — never as the base itself.
        const checkoutHead = host.checkpointRefs[m.projectKey] || null;
        // Replay (resume after a pausable setup failure): the first attempt persisted its planned
        // start below. Resume passes no `branch`, so without it a replay would re-resolve
        // resolveDefaultBranch and could start from — and record — another branch.
        const pending = replay ? host._pendingStart(m.projectKey) : null;
        const named = !!pending;   // a run paused before this has no name yet, and gets one as at a first start
        const resolved = host.isWorkspace
          ? await host._resolveMemberBranches(m, { replay, named })   // member-suffixed names; creates a remote-only source itself
          : await host._resolveSingleBranches({ replay, named });   // single: today's exact semantics
        const source = (pending && pending.source) || resolved.source;
        // Resume also passes no `title`, so a replay re-derives ANOTHER feature name. Take the
        // first attempt's planned name, so `pending.reuse` below describes the branch this
        // replay really uses.
        const featureRaw = (pending && pending.plannedFeature) || resolved.featureRaw;
        const { fellBack = false } = resolved;
        // Single mode never validated the source (workspace mode does it in _resolveMemberBranches):
        // only a name that resolves to nothing may be created from the remote. A tag or SHA source
        // resolves already and must not trigger a fetch or a same-named local branch.
        if (!host.isWorkspace && !(await validSource(resolve(m.projectDir), source))) {
          await host._ensureLocalSource(m, source, { replay });
        }
        host._checkAbort();
        // Refuse feature == source BEFORE the sync, so a doomed start never fast-forwards the shared
        // base first. Only when this member syncs: with sync off, createWorktree's own check
        // keeps today's outcome.
        if (host.syncOpts.memberFor(m.projectKey).enabled && !replay
            && sanitizeBranchName(featureRaw) === sanitizeBranchName(source)) {
          throw markTerminal(new Error(`featureBranch and sourceBranch both resolve to "${sanitizeBranchName(source)}"; they must differ`));
        }
        const synced = await host._syncMemberBase(m, source, { replay, fellBack, sameAsSource });
        // Run on the source branch: the work is fast-forwarded into `source` at teardown, so it must
        // be a real local branch — never a workspace member's silent fallback, a tag or a SHA.
        // isSafeBranchName: the merge back's syncStatus refuses any other name (bad-base), after all the work.
        if (sameAsSource && (fellBack || !isSafeBranchName(source)
            || !(await localBranches(resolve(m.projectDir))).includes(source))) {
          throw markTerminal(new Error(fellBack
            ? `Run on the source branch: ${m.projectName || m.projectKey} has no branch "${(m.branch && m.branch.source) || host.branchOpts.source}" to commit onto`
            : `Run on the source branch needs a local branch to commit onto; "${source}" is not one (a tag, a commit, a missing branch, or a name with characters worca will not fast-forward)`));
        }
        const startRef = synced.startRef || (pending && pending.startRef) || null;
        // createWorktree's feature == source guard compares NAMES; a startRef SHA slips past it,
        // and feature `dev` off source `dev` would reuse the shared `dev` itself.
        if (startRef && sanitizeBranchName(featureRaw) === sanitizeBranchName(source)) {
          // Terminal, not a pause (setup failures pause by default): resuming cannot change
          // the names, so every resume would replay into the same pause.
          throw markTerminal(new Error(`featureBranch and sourceBranch both resolve to "${sanitizeBranchName(source)}"; they must differ`));
        }
        // Will createWorktree REUSE an existing feature branch? A reused branch ignores
        // sourceBranch and sits on its old tip, so diffing it against a freshly synced base would
        // count every upstream commit as a deletion by this run. Decide it BEFORE moving the diff
        // base, so a paused setup can never persist a moved base for a reused branch. On a replay
        // the first attempt's answer wins: its own `worktree add -b` usually created the branch
        // (at the start point) before failing, which is not a reuse. The recorded answer is
        // trusted only for the SAME planned name; anything else is decided again.
        const willReuse = pending && typeof pending.reuse === 'boolean'
            && pending.plannedFeature === sanitizeBranchName(featureRaw)
          ? pending.reuse
          : (await localBranches(resolve(m.projectDir))).includes(sanitizeBranchName(featureRaw));
        // D17 / C3: when this run moved its start (fast-forward, remote start, a source created from
        // the remote), move the member's diff base NOW — before createWorktree — so a paused setup
        // persists it. The final base is set after createWorktree from the worktree itself (below).
        const moved = synced.record && ['fast-forwarded', 'remote-start', 'created'].includes(synced.record.result)
          ? synced.record.to : (host._createdSources.get(m.projectKey) || null);
        const baseMoved = !willReuse && (!!moved || !!(pending && pending.baseMoved));
        if (baseMoved && moved && host.checkpointRefs[m.projectKey] !== moved) host.checkpointRefs[m.projectKey] = moved;
        const syncRecord = synced.record || (pending && pending.sync) || null;
        // A REUSED branch ignores sourceBranch and sits on its old tip: its diff is every change on it
        // that <remote>/<source> has not merged (plus uncommitted work). Decided before createWorktree,
        // like the move above, so a paused setup persists it. NEVER stored as baseSha: that field is
        // the "this run created the branch" proof _dropUnchangedMemberBranch deletes by.
        const reuseBase = willReuse ? await host._reusedBranchBase(m, source, featureRaw, pending, syncRecord) : null;
        if (reuseBase && host.checkpointRefs[m.projectKey] !== reuseBase.sha) host.checkpointRefs[m.projectKey] = reuseBase.sha;
        // D1: a conflict run on a REUSED branch records the ref it was told to merge and where it pointed now. A fresh
        // branch starts from the source, so merging it is a no-op. A replay reads the pending record (no opts.branch).
        const mergeInRef = willReuse ? (pending?.mergeIn?.ref || host.branchOpts.mergeIn?.ref || null) : null;
        const mergeIn = mergeInRef
          ? { ref: mergeInRef, at: pending?.mergeIn?.at ?? await commitOf(resolve(m.projectDir), mergeInRef) }
          : null;
        // Pending record, persisted with the checkpoint if createWorktree fails pausably (mirrored
        // into state.branch before the throw, below). It has no worktreeDir: that marks it pending.
        // `plannedFeature`, not `feature`: readers treat `feature` as "a branch this run owns".
        host.state.branches[m.projectKey] = { source, plannedFeature: sanitizeBranchName(featureRaw), reuse: willReuse,
          ...(startRef ? { startRef } : {}),
          ...(baseMoved ? { baseMoved: true } : {}),
          ...(reuseBase ? { diffBase: reuseBase.sha, diffBaseFrom: reuseBase.against } : {}),
          ...(syncRecord ? { sync: syncRecord } : {}),
          ...(mergeIn ? { mergeIn } : {}),
          ...(sameAsSource ? { sameAsSource: true } : {}) };
        host._checkAbort();
        const tryGitEnv_ = host._tryGitEnv();
        const info = await createWorktree({
          projectDir: resolve(m.projectDir),              // the REAL dir: git runs here
          pipelineId: host.pipeline.id,
          ...(tryGitEnv_ ? { gitEnv: tryGitEnv_ } : {}),   // final review I2: a try's checkout runs no hook of the copy
          // detached ⇒ <runRoot>/repos/<projectKey>, uniqueness from the run root.
          // legacy   ⇒ both omitted, so worktree.mjs falls back to its retained
          //            default <projectDir>/.worca-cc/worktrees/<pipelineId> (§10).
          ...(detached ? { baseDir: reposBase, checkoutName: m.projectKey } : {}),
          // startRef (a SHA) only when the shared base must not move (diverged/dirty/in-use):
          // a SHA never auto-tracks, unlike `origin/<base>` (branch.autoSetupMerge).
          sourceBranch: startRef || source,
          featureBranch: featureRaw,
          signal: host.abort.signal,
        });
        // Register EAGERLY (Map.set is synchronous) so teardown always sees it.
        host.workDirs.set(m.projectKey, info.worktreeDir);
        host.branchInfos.set(m.projectKey, info);
        // `source` stays the LOCAL branch name (PR base, chains, metrics read it — C4);
        // info.sourceBranch would echo the startRef SHA on a remote start, so don't use it.
        // A fresh start: a new branch, or (replay) the branch the first attempt created at the
        // start point, which createWorktree now reports as reusedExisting. Only a branch that
        // existed BEFORE this run (willReuse) ignored sourceBranch.
        const freshStart = !willReuse;
        const baseSha = freshStart ? await worktreeHead(info.worktreeDir) : null;
        // A replayed reuse whose branch vanished while paused: createWorktree just re-created it
        // from the source, so its real start is the worktree HEAD, not the recorded fork point.
        const recreated = !freshStart && !info.reusedExisting;
        // THE diff base: where this worktree started — never the project checkout's HEAD, which can
        // sit on any other branch (sync off, up-to-date, no-upstream, a tag/SHA source, a workspace
        // fallback). A reused branch diffs from its fork point (above); with no common history, from
        // its tip, so upstream commits can never read as this run's changes.
        const diffBase = freshStart ? baseSha
          : recreated ? await worktreeHead(info.worktreeDir)
          : (reuseBase?.sha || await worktreeHead(info.worktreeDir));
        if (diffBase && host.checkpointRefs[m.projectKey] !== diffBase) host.checkpointRefs[m.projectKey] = diffBase;
        const keptStart = startRef && freshStart ? startRef : null;   // a reused branch ignored it
        // Where the checkout starts and where its base refs point now: _refreshMergeBases measures a later merge of,
        // or rebase onto, a base ref from these, so base-branch commits picked up during the run never count.
        const startHead = baseSha || await worktreeHead(info.worktreeDir);
        const baseRefs = await host._baseRefsNow(m.projectKey, resolve(m.projectDir), { source, sync: syncRecord, mergeIn });
        host.state.branches[m.projectKey] = { source, feature: info.branch,
                                              worktreeDir: info.worktreeDir,
                                              reusedExisting: info.reusedExisting,
                                              ...(baseSha ? { baseSha } : {}),
                                              ...(startHead ? { startHead } : {}),
                                              ...(Object.keys(baseRefs).length ? { baseRefs } : {}),
                                              ...(!freshStart && diffBase ? { diffBase, diffBaseFrom: recreated ? null : (reuseBase?.against || null) } : {}),
                                              ...(keptStart ? { startRef: keptStart } : {}),
                                              ...(syncRecord ? { sync: syncRecord } : {}),
                                              ...(host.branchOpts.resolves ? { resolves: host.branchOpts.resolves } : {}),
                                              ...(host.branchOpts.roundOf ? { roundOf: host.branchOpts.roundOf } : {}),
                                              ...(mergeIn ? { mergeIn } : {}),
                                              ...(sameAsSource ? { sameAsSource: true } : {}),
                                              ...await mountLinksOf(info.worktreeDir, resolve(m.projectDir)) };
        const short = (s) => String(s).slice(0, 10);
        if ((freshStart || recreated) && diffBase && (baseMoved || (checkoutHead && diffBase !== checkoutHead))) {
          const startAt = host.state.branches[m.projectKey]?.diffBase || diffBase;   // after the combine and base merge
          await appendAudit(host.pipeline.dir, `Diff base for \`${m.projectKey}\` moved to the run's start \`${short(startAt)}\`.`);
        } else if (!freshStart && !recreated && diffBase) {
          await appendAudit(host.pipeline.dir, reuseBase
            ? `Diff base for \`${m.projectKey}\` is \`${short(diffBase)}\`, where \`${info.branch}\` forks from \`${reuseBase.against}\` (reused branch).`
            : `Diff base for \`${m.projectKey}\` is the reused branch's tip \`${short(diffBase)}\` (no common commit with \`${source}\`).`);
        }
        const reuseNote = info.reusedExisting ? ' (resumed existing branch)' : '';
        await appendAudit(host.pipeline.dir,
          `Worktree \`${m.projectKey}\`: \`${info.branch}\` (off \`${keptStart ? `${source} @ ${keptStart.slice(0, 10)}` : source}\`)${reuseNote} at \`${info.worktreeDir}\`.`,
        );                                // per-member audit
        // Dependencies (dep-seed.mjs): clone the project's node_modules so agents need not install. Mock runs skip it.
        if (!host.claude.mock) {
          const seed = await seedNodeModules({ projectDir: resolve(m.projectDir), worktreeDir: info.worktreeDir });
          if (seed.seeded) await appendAudit(host.pipeline.dir, `Dependencies \`${m.projectKey}\`: cloned the project's node_modules into the checkout (${(seed.ms / 1000).toFixed(1)} s).`);
          else host._log('worktree', 'debug', `node_modules not cloned for ${m.projectKey}: ${seed.reason}`);
        }
      } catch (err) {
        setupFailures.push(setupError(host, [m], err, replay));
      }
    });
  } finally {
    host._closeSyncStage();                              // workspace, or a single member that threw
  }
  // Mirror the (possibly moved) diff bases BEFORE the failure throw: a paused setup writes its
  // resume point (single: rp.checkpointRef) / workspace_meta.checkpointRefs from these.
  host._mirrorPrimaryCheckpoint();
  const primaryKey = host.members[0]?.projectKey;
  // Single project: the pending member record rides the persisted `branch` column, so a replay
  // can read it (_pendingStart). The success path below overwrites it with the same object plus
  // the pin, exactly as today. Workspace members persist through workspace_meta.branches.
  if (!host.isWorkspace && primaryKey && host.state.branches[primaryKey]) {
    host.state.branch = { ...host.state.branches[primaryKey], runRootMode: host.runRootMode };
  }
  if (setupFailures.length) {
    host.state.branch = { ...host.state.branch, ...toldAtStart(host) };   // a resume sets up what is missing from it
    for (const w of folderWarns) await host._recordRunWarning(w);
    // A terminal failure (a diverged member under onDiverged 'fail', the feature == source guard)
    // must win over another member's pausable one: pausing would let a resume — which never
    // syncs — start that member from its local diverged base and bypass 'fail'.
    const first = setupFailures.find((e) => isTerminal(e)) || setupFailures[0];
    throw first instanceof Error ? first : new Error(String(first));
  }

  const primary = host.members[0];                      // members sorted by projectKey; single: the only one
  host.workDir = host.workDirs.get(primary.projectKey); // back-compat scalar (display, PR route)
  host.branchInfo = host.branchInfos.get(primary.projectKey);
  host.runCwd = (detached && host.isWorkspace)
    ? host.runRoot                                      // neutral cwd (§5.8)
    : host.workDirs.get(primary.projectKey);            // single-project detached, or either mode under legacy
  if (!host.isWorkspace) {
    // Single: the mode pin rides state.branch (pipelines.branch column).
    host.state.branch = { ...host.state.branches[primary.projectKey], runRootMode: host.runRootMode };
  } else {
    // Workspace: the scalar mirror is KEPT for display/back-compat readers. NOTE
    // the precise consumer set: workspace pipeline-delete iterates state.branches
    // per member; it is the SINGLE-project delete path that reads state.branch.
    // The pin rides workspace_meta.runRootMode via host.state.runRootMode + the
    // whitelist of runs/run-state.mjs.
    host.state.branch = host._primaryMirror(host.state.branches[primary.projectKey]);
  }
  // Minimal manifest, written HERE: the boot sweep and pipeline-delete need member
  // real dirs + worktree paths from the very first detached run, before any context
  // field exists. Legacy runs have no run root and therefore no manifest — the
  // sweeps fall back to the DB columns.
  if (detached) await writeRunManifest(host.runRoot, {
    pipelineId: host.pipeline.id,
    runRootMode: host.runRootMode,
    isWorkspace: host.isWorkspace,
    members: host.members.map((m) => (host._memberWorkMode(m.projectKey) === 'folder'
      ? { projectKey: m.projectKey, projectName: m.projectName, projectDir: resolve(m.projectDir), copyDir: host.workDirs.get(m.projectKey), workMode: 'folder' }
      : {
        projectKey: m.projectKey, projectName: m.projectName,
        projectDir: resolve(m.projectDir),               // the REAL repo — what `git worktree remove` needs
        worktreeDir: host.workDirs.get(m.projectKey),
      })),
  });
  // Agent-readiness snapshot of the primary project's REAL dir, for the run's own engine.
  // Merged right after the Phase-1 write so every later updateRunManifest keeps the key.
  // Best-effort and cache-free: a failure records nothing, and the Projects chip is untouched. Capped (SNAPSHOT_TIMEOUT_MS),
  // so a slow git never holds the run start.
  if (detached) await writeReadinessSnapshot({
    runRoot: host.runRoot, projectDir: primary.projectDir,
    projectKey: primary.projectKey, engine: host.claude.engine,
    folder: host._memberWorkMode(primary.projectKey) === 'folder',   // a Folder member: no git in it
  });
  // P5: a Folder member's copy warnings land AFTER the minimal manifest, which replaces run.json (P1's order).
  for (const w of folderWarns) await host._recordRunWarning(w);
  await host._persist();
  host._emit('state', host.getState());
}

/**
 * Resolve the worktree source/feature branch pair for ONE member (D2). The named
 * source (run-level or per-member) is used only when it resolves to a real commit
 * IN THAT member's repo; otherwise the member's own default branch. The feature is
 * the run-level featureBranch suffixed with the project slug (so members never
 * collide on one branch name), or a suggested name when none was given.
 * @param {{projectDir,projectKey,projectName,branch?:{source?,feature?}}} m
 * @returns {Promise<{source:string, featureRaw:string, fellBack:boolean}>}
 */
export async function resolveMemberBranches(host, m, { replay = false, named = replay } = {}) {
  const dir = resolve(m.projectDir);
  const told = (m.branch && m.branch.source) || host.branchOpts.source || null;
  // A remote-only source becomes a local tracking branch first (C14), so the silent
  // fallback below applies only when the branch exists nowhere.
  if (told && !(await validSource(dir, told))) await host._ensureLocalSource(m, told, { replay });
  const toldOk = !!told && (await validSource(dir, told));
  const source = toldOk ? told : await resolveDefaultBranch(dir);
  const fellBack = !!told && !toldOk;          // _syncMemberBase never syncs a fallback (D9)
  const feature = host.branchOpts.sameAsSource ? null
    : ((m.branch && m.branch.feature) || host.branchOpts.feature || null);
  const nameArgs = {
    prompt: host.pipeline.promptText,
    title: `${host.opts.title || ''} ${m.projectName}`.trim() || null,
    pipelineId: host.pipeline.id,
  };
  const legacy = host.branchOpts.legacy === true;
  let featureRaw = feature
    ? sanitizeBranchName(`${feature}-${slugify(m.projectName)}`)
    : legacy ? suggestBranchName(nameArgs)
      : deriveBranchName({ ...nameArgs, ticket: host.opts.source?.taskId || '', projectDir: m.projectDir });
  if (!feature && !legacy && !named && flagEnabled('smartRunNaming')) {
    featureRaw = await uniqueBranch(dir, featureRaw, host.pipeline.id, localBranches);
  }
  return { source, featureRaw, fellBack };
}

/**
 * Ensure `dir` is its OWN git repo with at least one commit, and return its
 * checkpoint ref (HEAD), or null when none could be established. Pure of state
 * writes — the caller wires checkpointRef(s)/state. Single-project and each
 * workspace member call this with their own dir (D3: never an enclosing repo).
 * Throws once the run is stopped, and starts no git after that. What was done by then stays: the next start goes on from it.
 * @param {string} dir
 * @returns {Promise<string|null>}
 */
export async function ensureGitCheckpointFor(host, dir) {
  // C2 / #693: `--is-inside-work-tree` is true even when dir merely sits *inside* an enclosing repo (no .git of its
  // own). Acting on that parent repo would create worca-cc/* branches + checkpoint commits in the developer's real
  // repo, and `git init` here (what ≤ 1.10.0 did) made an inner repo that lacks every branch of the real one, so the
  // worktree failed with "sourceBranch is not a valid ref". Require dir to BE the repo toplevel; a dir inside a repo
  // is refused (terminal: a resume would replay into the same refusal); only a dir in NO repo is `git init`ed.
  const projReal = await realpath(dir).catch(() => resolve(dir));
  // A git that gave no answer (too slow and ended, held by a pipe, its config refused) says nothing about the folder:
  // read as "no repository" or "no commit" it would be git-inited or get a commit of everything in it. The same holds
  // for one that a Stop ended.
  const ask = twice(async (...args) => {
    const r = await host._git(args, { cwd: dir });
    host._checkAbort();
    if (!gaveNoAnswer(r)) return r;
    throw noAnswerError(r, dir);
  });
  const top = await ask('rev-parse', '--show-toplevel');
  let topReal = null;
  if (top.ok && top.stdout.trim()) {
    topReal = await realpath(top.stdout.trim()).catch(() => top.stdout.trim());
  }
  const isOwnRepo = topReal === projReal;
  // A read-only Workspace scan (scan D5) never `git init`s or commits a member. Both scan routes
  // refuse such a member up front (workspaces.mjs scanMemberProblems); this refuses one that
  // changed since, on the first run and on the setup replay alike.
  if (host._isWorkspaceScan()) {
    const why = !isOwnRepo ? 'is not its own git repository'
      : (await ask('rev-parse', '--verify', '-q', 'HEAD')).ok ? null : 'has no commit';
    if (why) throw new Error(`read-only workspace scan: ${dir} ${why}`);
  }
  if (!isOwnRepo) {
    // git could not answer (e.g. a "dubious ownership" parent): the stat-only walk still finds an enclosing .git.
    const enc = topReal ? { repoRoot: topReal, partOf: getProjectByFolder(topReal)?.name ?? null }
      : enclosingRepoOf(dir, { gitOn: false });
    if (enc) {
      const err = markTerminal(new Error(nestedInRepoMessage(dir, enc)));
      err.code = 'NESTED_IN_REPO';
      throw err;
    }
    const ours = !existsSync(join(dir, '.git'));   // one that git could not open has its owner's identity
    await host._git(['init'], { cwd: dir });
    if (ours) {
      await host._git(['config', 'user.email', 'orchestrator@local'], { cwd: dir });
      await host._git(['config', 'user.name', 'orchestrator'], { cwd: dir });
    }
  } else {
    // #693: a repo an older worca git-inited inside the user's repo. Warn with the fix; change nothing on disk.
    const made = worcaNestedRepoOf(dir);
    if (made) {
      const hint = worcaNestedRepoHint(dir, made);
      host._log('git', 'warn', hint);
      if (host.pipeline) await appendAudit(host.pipeline.dir, `Warning: ${hint}`);
    }
  }
  // Is there any commit yet?
  const head = await ask('rev-parse', 'HEAD');
  if (!head.ok) {
    await host._gitIndexWrite(['add', '-A'], { cwd: dir });
    const commit = await host._git([
      '-c',
      'user.email=orchestrator@local',
      '-c',
      'user.name=orchestrator',
      'commit',
      '--allow-empty',
      '-m',
      'orchestrator: initial checkpoint',
    ], { cwd: dir });
    if (!commit.ok) {
      host._log('git', 'warn', `initial commit failed: ${commit.stderr.trim()}`, errStreamAttr(commit.stderr));
    }
  }
  const ref = await ask('rev-parse', 'HEAD');
  return ref.ok ? ref.stdout.trim() : null;
}

/**
 * The per-member map `checkpointRefs` is what the diffs read; the scalar and both copies on state follow it here, and
 * only here. A primary without a ref (a Folder member) leaves the scalar as it is.
 */
export function mirrorPrimaryCheckpoint(host) {
  const primaryKey = host.members?.[0]?.projectKey;
  if (primaryKey && host.checkpointRefs[primaryKey]) host.checkpointRef = host.checkpointRefs[primaryKey];
  host.state.checkpointRef = host.checkpointRef;
  host.state.checkpointRefs = { ...host.checkpointRefs };
}

/** Single-project checkpoint: own repo + commit, record the scalar ref + state. */
export async function ensureGitCheckpoint(host, { replay = false } = {}) {
  if (host.workMode !== 'git') return;
  host.checkpointRef = await host._ensureGitCheckpointFor(host.projectDir).catch((err) => { throw setupError(host, host.members, err, replay); });
  // Mirror into the per-member map so the unified _buildResults / _reposCtx
  // iteration reads ONE shape in both modes. Without this the unified iteration
  // hits `if (!base) continue` and silently writes empty results/diff on every
  // single-project run (§5.2 step 4).
  const onlyKey = host.members[0]?.projectKey;
  if (onlyKey) host.checkpointRefs[onlyKey] = host.checkpointRef;
  host._mirrorPrimaryCheckpoint();
  if (host.checkpointRef) {
    await appendAudit(
      host.pipeline.dir,
      `Git checkpoint at \`${host.checkpointRef.slice(0, 10)}\`.`,
    );
  } else {
    host._log('git', 'warn', 'No git checkpoint ref could be established (continuing).');
  }
}

/**
 * Workspace checkpoint: run _ensureGitCheckpointFor once per member (serial —
 * git is cheap and serial avoids interleaved index locks), record
 * host.checkpointRefs[projectKey], mirror the scalar host.checkpointRef to the
 * primary, and write state.checkpointRefs (+ scalar). Members are iterated in
 * sorted-projectKey order so the primary is members[0].
 */
export async function ensureGitCheckpointAll(host, { replay = false } = {}) {
  for (const m of host.members) {
    if (host._memberWorkMode(m.projectKey) !== 'git') continue;
    const ref = await host._ensureGitCheckpointFor(resolve(m.projectDir)).catch((err) => { throw setupError(host, host.members, err, replay); });
    host.checkpointRefs[m.projectKey] = ref;
    if (ref) {
      await appendAudit(
        host.pipeline.dir,
        `Git checkpoint for \`${m.projectKey}\` at \`${ref.slice(0, 10)}\`.`,
      );
    } else {
      host._log('git', 'warn', `No git checkpoint ref for ${m.projectKey} (continuing).`);
    }
  }
  host.checkpointRef = undefined;   // a primary without a ref (a Folder member) leaves none, not the one from before
  host._mirrorPrimaryCheckpoint();
  await host._persist();
}

const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
const orNull = (o) => (Object.keys(o).length ? o : null);

/** What the run was told about its branches, for a record that has no checkout yet: the round / resolve markers, by which the
 *  Runs list and a chat's run card fold a fix run under its origin, and the options of the start, for a resume. They are
 *  under `start`: a `source` beside them would read as a start that was tried (pendingStart). A workspace member's own
 *  pair is there only when it is another one than the run's. */
function toldAtStart(host) {
  const { roundOf, resolves, ...told } = host.branchOpts || {};
  const pair = (b) => ({ source: b?.source || null, feature: b?.feature || null });
  const own = host.members.filter((m) => m.branch && (pair(m.branch).source !== pair(told).source || pair(m.branch).feature !== pair(told).feature));
  return compact({ resolves, roundOf, start: orNull(compact({ ...told, members: orNull(Object.fromEntries(own.map((m) => [m.projectKey, pair(m.branch)]))) })) });
}

/** What is known of the branch before its worktree is set up, on state.branch from the first frame and the first save: what
 *  the run was told, and the branch it was told to work on, so that the archive of another run leaves it
 *  (runs/branch-keep.mjs). setupRunRoot replaces it. */
export function earlyBranch(host) {
  const { feature } = host.branchOpts || {};
  return orNull({ ...toldAtStart(host), ...(feature ? { plannedFeature: sanitizeBranchName(feature) } : {}) });
}

/** Take what the run was told at its start from its record, for a set-up that a pause cut off. */
function restoreBranchOpts(host) {
  const { start, roundOf, resolves } = host.state.branch || {};
  const { members = {}, ...told } = start || {};
  host.branchOpts = { ...host.branchOpts, ...told, ...(roundOf ? { roundOf } : {}), ...(resolves ? { resolves } : {}) };
  for (const m of host.members) if (Object.hasOwn(members, m.projectKey)) m.branch = members[m.projectKey];
}

/** The start a paused setup recorded for `key` before its createWorktree failed (replay only):
 *  a member record with no worktreeDir. Single-project runs read the persisted state.branch. */
export function pendingStart(host, key) {
  const b = (host.state.branches && host.state.branches[key]) || (!host.isWorkspace ? host.state.branch : null);
  return b && typeof b === 'object' && !b.worktreeDir && b.source ? b : null;
}

/** The diff base of a reused feature branch (see reusedBranchBase): measured against the remote the
 *  sync used (its record), else the member's configured sync remote (default origin) — even with
 *  sync off: the remote-tracking ref is read, never fetched. A replay keeps the first attempt's
 *  recorded answer: nothing was fetched since, and on a resume opts.sync is absent, so memberFor()
 *  would default the remote to origin. */
export async function reuseBaseOfMember(host, m, source, featureRaw, pending = null, syncRecord = null) {
  // Only for the SAME planned name — the rule willReuse already follows for pending.reuse.
  if (pending && pending.diffBase && pending.plannedFeature === sanitizeBranchName(featureRaw)) {
    return { sha: pending.diffBase, against: pending.diffBaseFrom || source };
  }
  return reusedBranchBase(resolve(m.projectDir), {
    feature: sanitizeBranchName(featureRaw), source,
    remote: syncRecord?.remote || host.syncOpts.memberFor(m.projectKey).remote,
  });
}

/** A remote-only source (picked from the Remote only group / proposed by Ask) becomes a local
 *  tracking branch before anything resolves or validates it (C14). Never on a read-only scan
 *  or a memory-defrag run. Records the created branch's sha for the diff-base move (D17). */
export async function ensureLocalSource(host, m, name, { replay = false } = {}) {
  if (!name || !isSafeBranchName(name) || host._isWorkspaceScan() || host.memoryScope) return;
  host._checkAbort();
  const cfg = host.syncOpts.memberFor(m.projectKey);
  const remote = cfg.remote;
  const dir = resolve(m.projectDir);
  const { signal } = host.abort;
  let c = await ensureLocalBranch(dir, { base: name, remote, signal });
  // A scheduled start skips the server's pre-check, so a source pushed after the last fetch
  // is not in the refs yet and a workspace member would silently fall back to its default
  // branch. With sync on for this member (never on a replay), fetch once and retry.
  // maxAgeMs 0: the TTL would skip exactly the fetch this exists for when the background
  // refresh or an Ask call fetched moments before the push. It runs only on a miss.
  if (!c.ok && (c.kind === 'missing' || c.uncompared) && cfg.enabled && !replay) {
    host._checkAbort();
    await fetchRemote(dir, { remote, maxAgeMs: 0, timeoutMs: INTERACTIVE_TIMEOUT_MS, signal });
    host._checkAbort();
    c = await ensureLocalBranch(dir, { base: name, remote, signal });
  }
  if (c.uncompared) throw unsaid(c.error);   // git gave no answer: a branch taken for missing would start the run elsewhere
  if (!(c.ok && c.created)) return;
  host._createdSources.set(m.projectKey, c.to);
  host._log('sync', 'info', `${m.projectKey}: created local ${name} tracking ${remote}/${name}`);
  await appendAudit(host.pipeline.dir, `Created local \`${name}\` in \`${m.projectKey}\` from \`${remote}/${name}\` (\`${String(c.to).slice(0, 10)}\`).`);
}

/**
 * Bring member `m`'s base up to date before its worktree exists. Returns
 * { startRef?, record? }; throws a TERMINAL error only for a diverged base under
 * onDiverged 'fail' (never a pause: resuming cannot fix a divergence).
 * Never on a replay/resume, a read-only scan, or a memory-defrag run.
 */
export async function syncMemberBase(host, m, source, { replay = false, fellBack = false, sameAsSource = false } = {}) {
  const cfg = host.syncOpts.memberFor(m.projectKey);
  if (!syncsBase(host, m, replay)) return {};
  const attr = { nodeId: 'sync', executionId: SYNC_EXECUTION_ID };
  const prefix = host.isWorkspace ? `${m.projectKey}: ` : '';
  // Say why a member is not synced. A workspace member whose named source exists nowhere
  // falls back to its default branch (_resolveMemberBranches); the interactive pre-check looked
  // at the NAMED branch, so syncing the fallback could fail a run nobody was asked about.
  if (fellBack || !isSafeBranchName(source)) {
    host._log('sync', 'info', `${prefix}not syncing ${JSON.stringify(String(source))}: ${fellBack ? 'the named source branch does not exist, so this is a fallback' : 'not a plain branch name'}`, attr);
    return {};
  }
  // isSafeBranchName rejects only full SHAs. A tag or short SHA resolves without being a
  // local branch: never sync it (no fetch, no record, no audit line). A name that resolves
  // to NOTHING still goes on: the Sync fetch may create it ('created').
  const mdir = resolve(m.projectDir);
  if (!(await localBranches(mdir)).includes(source) && (await validSource(mdir, source))) {
    host._log('sync', 'info', `${prefix}not syncing ${JSON.stringify(String(source))}: a tag or commit, not a branch`, attr);
    return {};
  }
  host._checkAbort();
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  // Members sync concurrently (mapWithCap): restore the previous stage label only when the
  // LAST in-flight sync finishes, so the status line never sticks on "Syncing…".
  if (host._syncing === 0) host._stageBeforeSync = host.state.setupStage || null;
  host._syncing += 1;
  host._setupStage('Syncing the base branch');
  let r;
  try {
    // Lazy, as run-teardown.mjs loads it: checkout.mjs reads the DB (whose checkout holds the source).
    await (await import('./checkout.mjs')).forgetDeletedCheckouts({ projectDir: mdir, branch: source });
    r = await syncBaseForRun(mdir, {
      base: source, remote: cfg.remote, timeoutMs: host.syncOpts.timeoutMs, onDiverged: cfg.onDiverged, signal: host.abort.signal });
  } finally {
    host._syncing -= 1;
    if (host._syncing === 0) host._setupStage(host._stageBeforeSync);
  }
  // A project with no such remote has nothing to sync (beforeRun defaults to true, so this is
  // every run of a local-only project): no record, no audit line, no Sync row.
  if (r.result === 'skipped' && (r.reason === 'no-remote' || r.reason === 'bad-remote')) return {};
  const quiet = r.result === 'skipped' || r.result === 'up-to-date' || r.result === 'no-upstream';
  if (!quiet) host._openSyncStage(startedAtMs);
  if (r.result === 'diverged') host._syncStageFailed = true;
  for (const line of r.log) host._log('sync', ['fetch-failed', 'diverged'].includes(r.result) || r.reason === 'uncompared' ? 'warn' : 'info', `${prefix}${line}`, attr);
  const record = {
    result: r.result, ...(r.reason ? { reason: r.reason } : {}), remote: cfg.remote,
    from: r.from || null, to: r.to || null, remoteSha: r.remoteSha || null,   // remote tip at start (resume / Ship-it measure from it)
    commits: r.commits || 0, ahead: r.ahead || 0, behind: r.behind || 0,
    stale: !!r.stale, fetchedAt: r.fetch?.fetchedAt || null, ...(r.fetch && !r.fetch.ok ? { fetchError: r.fetch.kind } : {}),
    policy: cfg.onDiverged, policySource: cfg.policySource,
    startedAt, endedAt: new Date().toISOString(), log: r.log.slice(0, 20),
  };
  await appendAudit(host.pipeline.dir, `Sync \`${m.projectKey}\`: ${source} ${r.result}${r.reason ? ` (${r.reason})` : ''}` +
    `${r.commits ? `, ${r.commits} commit(s)` : ''}${r.to ? ` → \`${String(r.to).slice(0, 10)}\`` : ''}` +
    ` (onDiverged ${cfg.onDiverged}, from ${cfg.policySource}).`);
  // Run on the source branch: the run fast-forwards `source` onto its own work at the end, so it must
  // START from `source` itself, brought up to date. A diverged base (either policy) or a remote start
  // (dirty checkout, a checkout in another worktree, onDiverged 'origin') leaves `source` behind —
  // refuse now (terminal: resuming never syncs) instead of a merge back that cannot work. Before the
  // diverged block, so its "choose Start from origin" advice never reaches such a run.
  if (sameAsSource && (r.result === 'diverged' || r.startRef)) {
    host._syncStageFailed = true;
    const why = r.reason || r.result;
    // No worktreeDir: previousBranchesOf never waits on this record (D9).
    host.state.branches[m.projectKey] = { source, sync: record, sameAsSource: true };
    const fix = why === 'dirty' ? `commit or stash the uncommitted changes in ${mdir}`
      : why === 'diverged' ? `${source} has local commits ${cfg.remote}/${source} lacks: push or reconcile them`
      : why === 'in-use' ? `${source} is checked out in another worktree: switch that worktree to another branch`
      : 'see the Sync log';
    throw markTerminal(new Error(`Sync: could not fast-forward ${source} to ${cfg.remote}/${source} (${why}). ` +
      `A run on the source branch must start from an up-to-date ${source}; ${fix}, then start again.`));
  }
  if (r.result === 'diverged') {
    // Keep the refusal on the run (header Sync button, Ask get_run): the terminal run's persisted
    // state.branch is mirrored from this before the setup-failure throw. No worktreeDir, so
    // every pending-record reader skips it.
    host.state.branches[m.projectKey] = { source, sync: record };
    throw markTerminal(new Error(`Sync: ${source} has diverged from ${cfg.remote}/${source} (${r.ahead} ahead, ${r.behind} behind). ` +
      'Worca never merges or resets a shared checkout; start again and choose "Start from origin", or set sync.onDiverged to "origin".'));
  }
  // Single project: close the row now so its time is the sync, not the worktree creation.
  // Workspace members share the row; it closes after the member loop.
  if (!host.isWorkspace) host._closeSyncStage();
  return { ...(r.startRef ? { startRef: r.startRef } : {}), record };
}
