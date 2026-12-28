---
name: start-point-traps
description: Read before a test starts a run in a temp folder, before a row says "nothing was made" after a refused start, or before code reads br.source or counts source..f
paths: test/**, src/core/tasks/start-point.mjs, src/core/run-git-setup.mjs, src/core/run-teardown.mjs, src/core/workspace-prs.mjs, src/core/runs/*.mjs, ui/server/run-start-targets.mjs
updated: 2026-12-28T10:46:26.139Z
author: Denislav Prinov
---
Holds where `src/core/tasks/start-point.mjs` exists.

- **A run in an empty temp folder is refused** ("<name> has no saved version yet."): no start runs `git init` or commits any more, and a missing
  folder is not made. A run test takes `gitDir()` (`test/helpers/git-dir.mjs`), which has a first commit.
- **After a failed setup `orch.workDirs` and `orch.branchInfos` are always empty**, because the teardown clears them. A row that reads them to show
  "no copy was made" stays green when copies were made. Read `Object.values(orch.getState().branches).filter((b) => b.worktreeDir)`: the records stay.
- **`br.source` may name a branch that is only on the remote.** No start makes a local one, so `refs/heads/<source>` and `<source>..<feature>` fail in git,
  and a caller that takes a failed count for "unknown" or 0 goes wrong without a word. Count with `workOf` and `startedFrom`
  (`src/core/workspace-prs.mjs`). A reused branch has `diffBase` and no `baseSha`.
