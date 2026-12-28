---
name: stopped-run-is-parked
description: Read before you touch code that reads a run's status "stopped", makes a run go on, ends or removes a run, looks for the copy a run worked in, or before you writ
paths: src/core/run-harness.mjs, src/core/run-finish.mjs, src/core/run-teardown.mjs, src/core/runs/**, src/core/tasks/**, src/core/scheduler.mjs, src/core/checkout.mjs, ui/server/**, ui/routes/tasks/**, test/**
updated: 2026-12-28T15:31:16.323Z
author: Denislav Prinov
---

**A person's Stop is not the status `stopped`.** The row is `paused` with `resume_point.pauseReason = 'stopped'` and
`resume_point.stopped = { by, at }`. Ask `stoppedByPerson`, `hasEnded`, `shownStatus` (`src/shared/run-status.mjs`) or `sqlShownStatus()`;
`ENDED_SET.has(row.status)` misses it without an error. The plain status `stopped` is left for old rows, workflow tries, scans, memory runs,
a start without a row, and the REVIEWER's own stop (`outcome: 'stopped'` in the graph), which is another thing.

**Only a press may make it go on, and the gate believes the caller.** `resumeRun` (`ui/server/resume.mjs`) refuses a stopped run only when the
call names itself as automatic: `auto`, `autoLimitResume` or `resumeCause`. A new timer, watch or sweep that calls `resumeRun(id, { by })` goes
straight through. Pass `resumeCause`, and skip rows whose point holds `stopped` where you pick them (a row can still read `interrupted` there:
the server ended between the press and the parking; `reconcileStaleRunning` parks it at the next start).

**"Nothing changed in the copy" needs proof before anything is removed.** `changedInCopy` answers null, and `changesInCopies` throws, when it
cannot tell. A sandbox whose `syncBack` failed only logs it, so its copy looks untouched: ask `execEnv.filesBack`. `purgePipeline` deletes the
run's branch by its record also when the person had that branch before (`reusedExisting`): take `feature` out of the record first.

**`withRunLock` cannot be taken twice, and a run that ends takes it itself:** stop and wait outside the lock, look and remove inside it.

**Holding a mock run in a server test:**
- At a step: replace `_testing.runClaude` of `src/core/graph/executor.mjs` with a function that waits for a promise or `o.signal`, then calls the
  real `runClaude`. `o.cwd` is the copy.
- In the setup: wrap `RunHarness.prototype._setupRunRoot`, before and after the real call.
- `schedulerTick` is on `mod._testing.ctx`, not on `mod._testing`. A planned `POST /api/tasks` answers 202 with `plannedId`. `wf_quick-fix`
  is not there in a test home: write a workflow with `writeGraphWorkflow` (it takes `wires`, not `edges`).
- Wait for `entry.settled`, not for the status: the parking goes on after the status frame.

**`done` comes after the save, not before it** (`finishWork`, `src/core/run-finish.mjs`): save, tests, result, then `done`; the teardown runs after it.
- What must hold before a task reads "ready" goes into `finishWork`. In the teardown it is too late: everybody has heard `done`. There a finished
  run is not committed again, it takes the answer in `host._savedWork.get(key).commit`; a file written after the save ends up in a patch only.
- A point with `finish: true` branches off in `_resume` before the crew, the sign-in, the budget and the slot. What you add to `_resume` below that
  line does not run for it: add it to `finishAgain` too.
- Scans, memory runs, workflow tries and runs without a project (`endsWithProof` false) still commit in the teardown: check both ways.
- In a test: a mock run starts no tests (`runCheck` answers `ran: false`). Set `orch.claude.mock = false` inside a wrapped `orch._finishWork`, after
  the last step, never before. Make git refuse a commit with `[commit] cleanup = no-such-mode` in the test repository's `.git/config`; a hook that
  fails is passed by. A fake checkout must be a real `git worktree add`: an empty folder counts as gone.

**The copy of a finished run stays (`src/core/tasks/keep.mjs`), so its branch is held by a worktree.**
- Never read `br.worktreeDir` or `br.copyDir` alone: a copy at rest (`br.rested`) has no folder. `openCopy(id)` brings it back; under the run's
  lock use `openCopyUnderLock`. `checkoutRecordsFor` leaves out a copy that only stays; `copyRecordsFor` has it.
- Work on a run outside of its run (a harness made only to save or measure, such as in `rest.mjs`) needs BOTH `host._pausedHandoff` and
  `host._handedOff` set to true. With one of them `_buildResults` still persists `host.state` and empties the row's resume point, silently.
- Anything slow put between the first read of a row and its claim in a resume opens the race with Stop: a fresh read then holds the new
  `stopped.at`, and the claim takes it for known. Keep what the FIRST read said (`wasStopped`, `stopSeen`). Row: `test/api-stop-paused.test.mjs`
  "a resume and a stop racing", red only now and then, so run it five times.
- In a test: `git worktree add <x> <branch of a finished run>` fails. Work in `state.branch.worktreeDir`, or `restCopy(id)` first. A copy made by
  hand is named with `checkoutNameIn(key, repo)` (`worktree.mjs`): long names are cut, and temp paths on a Mac are long enough.
