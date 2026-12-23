---
name: run-checkout-cleanup-traps
description: Before changing how a run's checkouts, branches or Folder copies are removed or kept (teardown, Archive, boot sweep, prune) or what results.json says after a ch
paths: src/core/worktree.mjs, src/core/worktree-registry.mjs, src/core/checkout.mjs, ui/routes/runs/runs.mjs, src/core/pipeline-delete.mjs, src/core/run-teardown.mjs, src/core/run-harness.mjs, src/core/results.mjs, src/core/runs/run-state.mjs, src/core/runs/freed-branches.mjs, test/worktree.test.mjs, test/run-harness-lost-member.test.mjs
updated: 2026-12-23T13:38:39.205Z
author: Denislav Prinov
---

- **`git worktree prune` acts on the whole repository.** It drops the registration of EVERY worktree whose folder cannot be seen now: a
  person's own on an unmounted disk or in a moved folder too. That registration is the only thing that makes `git branch -D` refuse. A
  prune before a branch delete therefore loses commits a person made on the run's branch.
  - Drop one entry only: `forgetGoneWorktrees(projectDir, { dir, branch })` (`worktree-registry.mjs`). Git's refusal on the branch then becomes
    the warning.
  - **Never do that with `git worktree remove --force <path>`, not even after an `lstat` said "gone".** Git deletes what stands at the
    path when it runs and follows a link; its only check is a `.git` file there that names the entry, which an agent can copy. Remove the entry itself,
    `<git common dir>/worktrees/<id>`, through an open parent (`removeTreeEntry`); keep it when it holds `locked`. Pin it with a `git`
    stand-in on PATH that plants the link right before the real call.
  - A prune also hid leftovers that now need their own step: worktrees an agent made BELOW the checkout or run root (list them before
    the removal, drop them after: `removingWorktreesIn(root, projectDirs, remove)`; ones the agent already removed with `rm -rf` count
    too), and a kept checkout deleted by hand (`forgetDeletedCheckouts` before every "who holds this branch" look).
  - **A MOVED checkout looks exactly like a deleted one.** Dropping its entry takes away git's refusal, so the next Archive deletes the
    branch with the person's commits, 0 warnings. The archived run's own record is not enough: a second run on the same branch, or
    the run whose branch the person switched to in that checkout, deletes it. So the branch is noted per repository before the
    entry goes (`letGo` -> `runs/freed-branches.mjs`), one that a paused rebase goes back to as well, and `whyKept` reads the note.
    Pin the whole chain (move, Watch PR or merge back, Archive of this run and of the other), not the drop alone.
  - **"May this branch go?" is asked right before the delete**, over all runs of the project, and the delete names the tip
    (`update-ref -d <ref> <tip>`). Asked before the run folder is removed, a run that starts in those seconds loses its branch.
  - Tell a run's own checkout from an agent's worktree by the record (`br.worktreeDir`), never by folder names: `git worktree add
    ../mine` lands in `repos/` too, and `<home>/runs` can be a link to a folder with another name.
  - After "something else stands there now", no clean-up by path may follow: `undo` deleted the folder the message said it left alone.
  - A no-project run's project folder is INSIDE its run root: any git call for it asks the repository around Worca's home. Pinned by
    the "0 git spawns" rows of `test/orchestrator-no-project.test.mjs`.
  - **Git's own command checks more than its path.** `git worktree remove` refuses a folder whose `.git` does not name the entry. A
    hand-written removal in its place needs the same check, or a rewritten `gitdir` file sends it into another run's folder
    (`clearCheckouts`, `workflow-tests/project-copy.mjs`). Any git call that overwrites files with `cwd` = a checkout path has the link
    hole too (`reset --hard`, `merge --abort`): open the folder, read its `.git` (`worktreeEntryOf`), bind git to that entry.
  - Branches go LAST in an archive: a worktree an agent made anywhere in the run root can hold one until that root is gone.
  - **"The run's own recorded path" is no safe key alone:** Check out puts a PERSON's checkout at the same `br.worktreeDir` and stamps
    `br.checkout`. Archive drops the entry only without that stamp (`goneCheckoutOf`, `pipeline-delete.mjs`).
  - `checkoutRecordsFor` is no guard: it skips a checkout whose folder does not exist.
  - The test needs a SECOND worktree, renamed away, with a commit on the branch (`test/helpers/own-worktree.mjs`).
- **"The checkouts stay where they are, and Archive removes them" is true for git checkouts with changes only.** The boot sweep
  (`sweepRunRoots`) removes an ended run's root first. It looks for unsaved work in git checkouts; a Folder copy is kept by
  `folderApplyRetainFor(row)` (`runs/run-state.mjs`) until its changes are applied or discarded, a copy whose changes were never listed
  included. It does not see a no-project run's `work/`: ask `unharvestedWorkFor(row)` too.
- **"Is this work nowhere else?" is asked in five places with five lists:** `sweepRunRoots`, `whyKept` (`run-retention.mjs`),
  `refuseUntold` (`ui/routes/runs/runs.mjs`), `archivePipeline`, `unappliedCopyFact`. Each review cycle found one that lacked a
  reason another had. A new reason goes in all five; probe "boot sweep keeps it, then `pruneOldRuns` and bulk Archive".
- **Walk a way out that a message names to its end.** "Restore, then apply or discard" answered 404 for a Folder copy: Archive had
  removed its `changes.json` with the store folder.
- **macOS: git writes worktree paths in NFC, `realpath` gives the form on the disk** (Finder makes NFD). Compare them after
  `.normalize('NFC')`, or a home with an accent never drops an entry.
- **"One checkout is gone" and "all are gone" take different code paths**, and all at once is the usual case: a run's checkouts share
  `~/.worca-cc/runs/<id>`. `_buildResults` returns early when no member can be measured, so what comes after that line never sees it.
  Every row about a lost member needs a twin with all members lost.
- **Every caller that removes a run's files takes `withRunLock(id)`**, the single DELETE route, `POST /api/runs/bulk` and
  `pruneOldRuns` alike: Check out and Folder Apply hold it. `releaseCheckoutForArchive` stays outside (not re-entrant).
- **A stamp written before the work is a claim, not a proof.** With `archived_at` set first, a reader that takes it for "the files are
  gone" (`alreadyArchived`, `purgePipeline`) strands them after a server stop. Look at the disk, or finish the work again.
  - Finishing again must not act by NAME on what the first pass already removed, or a newer run's branch of the same name goes. The
    record is `br.archiveBranch { tip, gone }`, written after the claim. **Never `branchDeleted` for this**: it means "the run changed
    nothing", so a restored run cannot be checked out.
  - A lookup for a sweep needs a third answer beside "status" and "no row": `statusOf` says `'archived'`. Read as missing, a half-removed
    root was renamed to `<id>.orphan-*` by the boot sweep and by `worca doctor` (no run lock), where nothing looks again.
    But "archived" is no licence to delete without looking: a moved checkout put back, or a `runs` disk that was away during the
    Archive, brings work into that root (`cameBackFor`). "The person was asked" holds only for what could be seen when they were:
    a copy that was away is marked (`unseenAtArchive`).
- **A confirm in the page is not a check.** The bulk route decides again from the state at that moment: a run shown as "Skipped" that ends
  while the dialog is open is archived with its unapplied copy. The page sends the ids the person was warned about (`unapplied`); the
  server refuses the rest (`refuseUntold`), under the lock: outside it, a run whose Apply is still writing reads as unapplied. To test
  the window between two locked steps, hold `withRunLock(id)`, send the request, wait 300 ms, queue your change, let go.
- **`changes.state === 'pending'` misses the copy that was never listed** (no `changes` record at all). Ask `folderApplyRetainFor(row)` on the server and
  `hasUnappliedCopy` (`ui/public/folder-changes.mjs`) in the page.
- A probe in a bare node script needs `await gitState()` (`src/core/git-available.mjs`) first, or every git call answers
  "git is not installed" and both trees look alike.
