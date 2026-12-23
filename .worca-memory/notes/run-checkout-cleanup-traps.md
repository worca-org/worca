---
name: run-checkout-cleanup-traps
description: Before changing how a run's checkouts, branches or Folder copies are removed or kept (teardown, Archive, boot sweep, prune) or what results.json says after a ch
paths: src/core/worktree.mjs, src/core/worktree-registry.mjs, src/core/checkout.mjs, ui/routes/runs/runs.mjs, src/core/pipeline-delete.mjs, src/core/run-teardown.mjs, src/core/run-harness.mjs, src/core/results.mjs, src/core/runs/run-state.mjs, src/core/runs/freed-branches.mjs, src/core/runs/branch-keep.mjs, test/worktree.test.mjs, test/run-harness-lost-member.test.mjs
updated: 2026-12-23T16:13:43.105Z
author: Denislav Prinov
---

- **`git worktree prune` acts on the whole repository.** It drops the registration of EVERY worktree whose folder cannot be seen now: a
  person's own on an unmounted disk or in a moved folder too. Only that registration makes `git branch -D` refuse, so a
  prune before a branch delete loses commits a person made on the run's branch.
  - Drop one entry only: `forgetGoneWorktrees(projectDir, { dir, branch })` (`worktree-registry.mjs`).
  - **Never do that with `git worktree remove --force <path>`, not even after an `lstat` said "gone".** Git deletes what stands at the
    path when it runs and follows a link; its only check is a `.git` file there that names the entry, which an agent can copy. Remove the entry itself,
    `<git common dir>/worktrees/<id>`, through an open parent (`removeTreeEntry`); keep it when it holds `locked`.
  - A prune also hid leftovers that now need their own step: worktrees an agent made BELOW the checkout or run root (list them before
    the removal, drop them after: `removingWorktreesIn(root, projectDirs, remove)`; ones the agent already removed with `rm -rf` count
    too), and a kept checkout deleted by hand (`forgetDeletedCheckouts` before every "who holds this branch" look).
  - **A MOVED checkout looks exactly like a deleted one.** Dropping its entry takes away git's refusal, so the next Archive deletes the
    branch with the person's commits, 0 warnings. So the branch is noted per repository before the entry goes (`letGo` ->
    `runs/freed-branches.mjs`), one that a paused rebase goes back to as well, and `branchNeeded` reads the note. Pin the whole chain, not the drop alone.
  - **"May this branch go?" is asked right before the delete**, over all runs of the project, and the delete names the tip
    (`update-ref -d <ref> <tip>`). Branches go LAST: a run can start meanwhile.
  - **The name alone proves nothing:** a person can make the branch again. It goes only when a run is known to have left it at that very
    commit (`leftByARun`, `runs/branch-keep.mjs`), so code that moves a run's branch must save `br.tipSha`, but only when the branch stood
    where a run left it (Update branch stamped its merge over a person's commit). The tip says nothing of the commits BELOW it: a run on a
    person's own branch, or from a branch they went on with, needs the same question for `startHead`. Runs that WAIT need the branch too: scheduled runs, schedules, sequences, and a paused run that has no checkout yet (`branch.start`, `plannedFeature`).
  - Tell a run's own checkout from an agent's worktree by the record (`br.worktreeDir`), never by folder names: `git worktree add
    ../mine` lands in `repos/` too.
  - **Git's own command checks more than its path.** `git worktree remove` refuses a folder whose `.git` does not name the entry. A
    hand-written removal in its place needs the same check, or a rewritten `gitdir` file sends it into another run's folder
    (`clearCheckouts`, `workflow-tests/project-copy.mjs`). `reset --hard` and
    `merge --abort` with `cwd` = a checkout path have the link hole too: read its `.git` (`worktreeEntryOf`), bind git to that entry.
  - **"The run's own recorded path" is no safe key alone:** Check out puts a PERSON's checkout at the same `br.worktreeDir` and stamps
    `br.checkout`. Archive drops the entry only without that stamp (`goneCheckoutOf`, `pipeline-delete.mjs`).
- **The boot sweep (`sweepRunRoots`) removes an ended run's root before Archive does.** It looks for unsaved work in git checkouts; a Folder copy is kept by
  `folderApplyRetainFor(row)` (`runs/run-state.mjs`) until its changes are applied or discarded, a copy whose changes were never listed
  included. It does not see a no-project run's `work/`: ask `unharvestedWorkFor(row)` too.
- **"Is this work nowhere else?" is asked in five places with five lists:** `sweepRunRoots`, `whyKept` (`run-retention.mjs`),
  `refuseUntold` (`ui/routes/runs/runs.mjs`), `archivePipeline`, `unappliedCopyFact`. A new reason goes in all five; probe "boot sweep keeps it, then `pruneOldRuns` and bulk Archive".
  - "The person was asked" holds per KIND of loss: one `told` flag for all let a confirm about Folder changes delete a mixed workspace's
    uncommitted Git work. Probe each check with a run that has two kinds at once.
  - A plain `git status` in a run's checkout also lists Worca's own mounts (`?? .claude/` for an untracked skill): an untouched run reads dirty.
- **Walk a way out that a message names to its end.** "Restore, then apply or discard" answered 404 for a Folder copy: Archive had
  removed its `changes.json` with the store folder.
- **macOS: a `gitdir` file and `git worktree list` spell an accent in NFC;** `rev-parse` and `realpathSync.native` give the form on the
  disk (Finder makes NFD), plain `realpathSync` the form it was given. Compare through `asGitWrites` (fs-scope.mjs) or `.native` on both sides.
- **A patch of uncommitted work goes to `<home>/actions/patches/<runId>`** (`patchDirFor`), never into the run root or the run's store
  folder: Discard removes the one, Archive the other. An automatic clean-up never forces past a patch that could not be saved. A rescue copy
  before a removal skips an odd entry (a link, a folder) with a warning: a throw there blocks Archive and Delete for good.
- **"One checkout is gone" and "all are gone" take different code paths** (`_buildResults` returns early when no member can be measured), and
  all at once is the usual case. Every row about a lost member needs a twin with all members lost.
- **Every caller that removes a run's files takes `withRunLock(id)`**, the single DELETE route, `POST /api/runs/bulk` and
  `pruneOldRuns` alike: Check out and Folder Apply hold it. `releaseCheckoutForArchive` stays outside (not re-entrant).
- **A stamp written before the work is a claim, not a proof.** With `archived_at` set first, a reader that takes it for "the files are
  gone" (`alreadyArchived`, `purgePipeline`) strands them after a server stop. Look at the disk, or finish the work again.
  - Finishing again must not act by NAME on what the first pass already removed, or a newer run's branch of the same name goes. The
    record is `br.archiveBranch { tip, gone }`, written after the claim. **Never `branchDeleted` for this**: it means "the run changed
    nothing", so a restored run cannot be checked out.
  - A lookup for a sweep needs a third answer beside "status" and "no row": `statusOf` says `'archived'`. Read as missing, a half-removed
    root was renamed to `<id>.orphan-*`, where nothing looks again.
    But "archived" is no licence to delete without looking: a moved checkout put back, or a `runs` disk that was away during the
    Archive, brings work into that root (`cameBackFor`). "The person was asked" holds only for what could be seen when they were:
    a copy that was away is marked (`unseenAtArchive`).
- **A confirm in the page is not a check.** The bulk route decides again from the state at that moment: a run shown as "Skipped" that ends
  while the dialog is open is archived with its unapplied copy. The page sends the ids the person was warned about (`unapplied`); the
  server refuses the rest (`refuseUntold`), under the lock: outside it, a run whose Apply is still writing reads as unapplied.
- **`changes.state === 'pending'` misses the copy that was never listed** (no `changes` record at all). Ask `folderApplyRetainFor(row)` on the server and
  `hasUnappliedCopy` (`ui/public/folder-changes.mjs`) in the page.
- A probe in a bare node script needs `await gitState()` (`src/core/git-available.mjs`) first: without it git reads as not installed.
