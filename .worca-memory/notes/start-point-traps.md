---
name: start-point-traps
description: Read before a test starts a run in a temp folder or waits for its id, before a row says "nothing was made" after a refused start, before a new way to start a ru
paths: test/**, src/core/tasks/start-point.mjs, src/core/run-git-setup.mjs, src/core/run-teardown.mjs, src/core/workspace-prs.mjs, src/core/runs/*.mjs, ui/server/**, ui/routes/**
updated: 2026-12-28T12:00:31.675Z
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

Where `ui/server/start-door.mjs` exists (every start goes through `startTask`):
- **`pipelineId` of an entry in `ctx.runs` stands there before the row does.** `findPipelineRowById(entry.pipelineId)` is null for the first moments, and
  an `UPDATE pipelines` with it changes nothing, both without an error. Ask `rowIdOf(entry)` (`ui/server/live-entry.mjs`), in tests that wait too.
- **A new start made by the server calls `ctx.startHere` / `ctx.startByCaller`.** `ctx.startRun` and `invokeStartRun` are only for runs that have a branch of
  their own (scan, try, round, merge, memory). Called by mistake they start on a branch nobody was asked about, and no test goes red.
- **An answer that is copied by hand loses the question.** Whoever passes on a refused start hands on `code`, `needs` AND `ask`; without `ask` the page
  shows a text that cannot be answered. Probe: name a branch that is gone, read `ask.series[0].id` from the outermost answer.
- **`git grep` does not see files that are not tracked yet**, and a run commits nothing: a search over "who calls this" needs `--untracked`.
