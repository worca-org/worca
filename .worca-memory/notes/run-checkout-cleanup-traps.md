---
name: run-checkout-cleanup-traps
description: Before changing how a run's checkouts, branches or Folder copies are removed or kept (teardown, Archive, boot sweep, prune) or what results.json says after a ch
paths: src/core/worktree.mjs, src/core/pipeline-delete.mjs, src/core/run-teardown.mjs, src/core/run-harness.mjs, src/core/results.mjs, src/core/runs/run-state.mjs, test/worktree.test.mjs, test/run-harness-lost-member.test.mjs
updated: 2026-12-23T06:07:10.376Z
author: Denislav Prinov
---

Found 2026-12-23 in the review of cleanup plan 4 of 4. Each one was proven with a probe on the checkpoint and on the new tree.

- **`git worktree prune` acts on the whole repository.** It drops the registration of EVERY worktree whose folder cannot be seen now: a
  person's own on an unmounted disk or in a moved folder too. That registration is the only thing that makes `git branch -D` refuse. A
  prune before a branch delete therefore loses commits a person made on the run's branch, and Archive calls it a success.
  - Drop one entry only: `forgetGoneWorktrees(projectDir, { dir, branch })` (`worktree.mjs`; `git worktree remove --force <path>` works
    on a missing folder and leaves the others). Git's refusal on the branch then becomes the warning.
  - **"The run's own recorded path" is no safe key alone:** Check out puts a PERSON's checkout at the same `br.worktreeDir` and stamps
    `br.checkout`. Archive drops the entry only without that stamp (`goneCheckoutOf`, `pipeline-delete.mjs`).
  - `checkoutRecordsFor` is no guard: it skips a checkout whose folder does not exist. The automatic archive asks
    `onlyOnThisBranch` first; a manual Archive does not.
  - The test needs a SECOND worktree, renamed away, holding the branch with a commit (`test/helpers/own-worktree.mjs`). A row with
    only the run's own missing folder is green with the defect.
- **"The checkouts stay where they are, and Archive removes them" is true for git checkouts with changes only.** The boot sweep
  (`sweepRunRoots`) removes an ended run's root first. It looks for unsaved work in git checkouts; a Folder copy is kept by
  `folderApplyRetainFor(row)` (`runs/run-state.mjs`) until its changes are applied or discarded, a copy whose changes were never listed
  included. Every automatic clean-up of a run root must ask it (sweep, daily archive, Discard).
- **"One checkout is gone" and "all are gone" take different code paths**, and all at once is the usual case: a run's checkouts share
  `~/.worca-cc/runs/<id>`. `_buildResults` returns early when no member can be measured, so what comes after that line never sees it.
  Every row about a lost member needs a twin with all members lost, for the resume and for the stop.
- A probe in a bare node script needs `await gitState()` (`src/core/git-available.mjs`) first, or every git call answers
  "git is not installed" and both trees look alike.
