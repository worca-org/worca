---
name: stopped-run-is-parked
description: Read before you touch code that reads a run's status "stopped", makes a run go on, removes a run, or before you write a server test that holds a mock run at a s
paths: src/core/run-harness.mjs, src/core/runs/**, src/core/tasks/**, src/core/scheduler.mjs, ui/server/**, ui/routes/tasks/**, test/**
updated: 2026-12-28T12:58:42.942Z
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
