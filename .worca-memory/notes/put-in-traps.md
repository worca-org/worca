---
name: put-in-traps
description: Before you change how finished work goes into a person's branch, is undone or taken out (src/core/tasks/put-in*.mjs, take-out.mjs), or read "merged back" of a r
paths: src/core/tasks/put-in*.mjs, src/core/tasks/take-out.mjs, src/core/run-teardown.mjs, src/core/pipeline-delete.mjs, src/core/workspace-prs.mjs
updated: 2026-12-28T16:43:58.808Z
author: Denislav Prinov
---

**"Merged back" does not mean "the branch is gone".** The branch and the copy of a run on the source branch stay, else nothing could be taken
back; only runs from before that lost it (`branchKept === false`, or `survived: false` in a history row).
- "Can it go out as a pull request, be published, be checked against its base?": `branchForPr` / `isMergedBack` (`workspace-prs.mjs`).
- "Is the branch there?": `branchKept`, `survived`. A new reader that asks `mergeBack.merged` for this is wrong.

**Neither the queue of a repository nor `withRunLock` can be entered twice.** Order: all queues sorted by key, then the runs' locks sorted by id;
nobody who holds a run's lock asks for a queue. Code under a run's lock that wants to put in waits for itself for ever without an error: give
the lock back first (as `applyRetainedWork` does). Joining and tests run without a lock, marked by `pipelines.finishing` (`joining`);
`ctx.isFinishingRun` is true for that time, so a verb must excuse its own mark (`marks.holds`) and drop it before it starts a correction.

**After a git move only the disk decides, never the exit code.** A `git merge --ff-only` that was ended half way leaves the branch where it was,
some files new, cut off or missing, and its `index.lock`; `git checkout -B` does not compare the old place, so a commit made in between is
seen only in `<branch>@{1}`.

**Tests of a stop at a chosen step** (`spawn` of one verb in a child that ends itself): write the child's script once at the top of the file. Two
tests that rewrite it while the other starts it give `spawn ENOEXEC`, now and then. Compare the whole folder, the index, the stash and `*.lock`
before and after. With two processes racing assert "at most one", then press again: a third may win the first round.
