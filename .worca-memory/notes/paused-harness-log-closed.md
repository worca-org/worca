---
name: paused-harness-log-closed
description: Why a "no warn line" check on a paused harness passes for nothing, and why a sandbox resume's copy check proves nothing.
paths: test/orchestrator-memory.test.mjs, src/core/run-harness.mjs
updated: 2026-11-29T17:58:44.736Z
author: Denislav Prinov
---

**A paused harness writes nothing more to its run log.** `run()` closes `this.logWriter` in its `finally`, and
`push` does nothing after `close()` (`src/core/run-log.mjs`). The `warnLines(orch, re)` helper in
`test/orchestrator-memory.test.mjs` reads the run log file. So after `pausedRun()`, every line that
`orch._mountMemory({ resume: true })` or `orch._syncMemory(...)` writes on that same orch never reaches the file.
A "no such warn line" check there passes whether the line is written or not.

Seen on 2026-11-29 (p5t1, I4 resume rule): the mutant that always writes the rebuild warn line stayed green. Make a
same-orch check read events: attach `orch.on('log', (l) => logs.push(l))` before the call. Prove the listener works
with one positive check (for example the `Memory frozen for this run` info line). `warnLines` is fine on a twin that
ran `resume()` to `done`, because its own writer flushes at the end.

**A sandbox run's resume cannot show its writable copy was rebuilt.** `captureProposals`
(`src/core/memory-proposals.mjs`) puts the writable copy back to the frozen set by itself. So "the copy is the frozen
set after the resume" holds whether the resume kept the copy or rebuilt it. The kept baseline is wrong there
(`_proposeMemoryWith` returns no `baseline`), but that shows only at the NEXT sync: `captureProposals` then throws on
`baseline[key]`, `_syncMemory` catches it, and the proposal is lost silently. Write a second file, run
`orch._syncMemory(...)` again, and check that the proposal is listed.
